"""BlueZ GATT-server och LE-annonsering via D-Bus (dbus-next).

Exponerar en tjänst med tre egenskaper (se codec.py för UUID:n):

* REQ  – write / write-without-response: appen skriver ramar med krypterade anrop
* RESP – notify: bilenheten skickar ramar med krypterade svar
* INFO – read: okrypterad info (namn, version) för felsökning

Kräver BlueZ 5.50+ (Raspberry Pi OS Bookworm har 5.66).
"""

from __future__ import annotations

import asyncio
import json
import logging
from typing import Awaitable, Callable

from dbus_next import BusType, Variant
from dbus_next.aio import MessageBus
from dbus_next.service import PropertyAccess, ServiceInterface, dbus_property, method

from .codec import INFO_UUID, REQ_UUID, RESP_UUID, SERVICE_UUID, Reassembler, split_frames

log = logging.getLogger("korjournal.ble")

BLUEZ = "org.bluez"
APP_PATH = "/se/korjournal"
SERVICE_PATH = APP_PATH + "/service0"
ADV_PATH = APP_PATH + "/advertisement0"
DEFAULT_ATT_MTU = 23

Handler = Callable[[bytes], Awaitable[bytes | None]]


class _Service(ServiceInterface):
    def __init__(self):
        super().__init__("org.bluez.GattService1")

    @dbus_property(access=PropertyAccess.READ)
    def UUID(self) -> "s":  # noqa: N802,F821
        return SERVICE_UUID

    @dbus_property(access=PropertyAccess.READ)
    def Primary(self) -> "b":  # noqa: N802,F821
        return True


class _Characteristic(ServiceInterface):
    def __init__(self, path: str, uuid: str, flags: list[str]):
        super().__init__("org.bluez.GattCharacteristic1")
        self.path = path
        self._uuid = uuid
        self._flags = flags
        self._value = b""
        self.notifying = False

    @dbus_property(access=PropertyAccess.READ)
    def UUID(self) -> "s":  # noqa: N802,F821
        return self._uuid

    @dbus_property(access=PropertyAccess.READ)
    def Service(self) -> "o":  # noqa: N802,F821
        return SERVICE_PATH

    @dbus_property(access=PropertyAccess.READ)
    def Flags(self) -> "as":  # noqa: N802,F821
        return self._flags

    @dbus_property(access=PropertyAccess.READ)
    def Value(self) -> "ay":  # noqa: N802,F821
        return self._value

    def props(self) -> dict:
        return {"UUID": Variant("s", self._uuid), "Service": Variant("o", SERVICE_PATH),
                "Flags": Variant("as", self._flags)}


class _ReqChar(_Characteristic):
    def __init__(self, path: str, on_frame: Callable[[bytes, dict], None]):
        super().__init__(path, REQ_UUID, ["write", "write-without-response"])
        self._on_frame = on_frame

    @method()
    def WriteValue(self, value: "ay", options: "a{sv}"):  # noqa: N802,F821
        self._on_frame(bytes(value), options)


class _RespChar(_Characteristic):
    def __init__(self, path: str):
        super().__init__(path, RESP_UUID, ["notify"])

    @method()
    def StartNotify(self):  # noqa: N802
        self.notifying = True
        log.info("Appen prenumererar på svar")

    @method()
    def StopNotify(self):  # noqa: N802
        self.notifying = False

    def notify(self, data: bytes):
        self._value = data
        self.emit_properties_changed({"Value": data})


class _InfoChar(_Characteristic):
    def __init__(self, path: str, info: Callable[[], dict]):
        super().__init__(path, INFO_UUID, ["read"])
        self._info = info

    @method()
    def ReadValue(self, options: "a{sv}") -> "ay":  # noqa: N802,F821
        return json.dumps(self._info(), ensure_ascii=False).encode("utf-8")


class _ObjectManager(ServiceInterface):
    def __init__(self, chars: list[_Characteristic]):
        super().__init__("org.freedesktop.DBus.ObjectManager")
        self._chars = chars

    @method()
    def GetManagedObjects(self) -> "a{oa{sa{sv}}}":  # noqa: N802,F821
        objs = {SERVICE_PATH: {"org.bluez.GattService1": {
            "UUID": Variant("s", SERVICE_UUID), "Primary": Variant("b", True)}}}
        for c in self._chars:
            objs[c.path] = {"org.bluez.GattCharacteristic1": c.props()}
        return objs


class _Advertisement(ServiceInterface):
    """Annonserar bara tjänstens UUID (128-bit UUID + flaggor ryms i 31 byte; namnet gör det inte)."""

    def __init__(self):
        super().__init__("org.bluez.LEAdvertisement1")

    @dbus_property(access=PropertyAccess.READ)
    def Type(self) -> "s":  # noqa: N802,F821
        return "peripheral"

    @dbus_property(access=PropertyAccess.READ)
    def ServiceUUIDs(self) -> "as":  # noqa: N802,F821
        return [SERVICE_UUID]

    @method()
    def Release(self):  # noqa: N802
        log.info("Annonseringen släpptes av BlueZ")


class GattServer:
    def __init__(self, handler: Handler, info: Callable[[], dict], adapter: str = "hci0"):
        self.handler = handler
        self.adapter_path = f"/org/bluez/{adapter}"
        self.reassemblers: dict[str, Reassembler] = {}
        self.mtu: dict[str, int] = {}
        self.req = _ReqChar(SERVICE_PATH + "/char0", self._on_frame)
        self.resp = _RespChar(SERVICE_PATH + "/char1")
        self.info = _InfoChar(SERVICE_PATH + "/char2", info)
        self.bus: MessageBus | None = None
        self._send_lock = asyncio.Lock()
        self._loop: asyncio.AbstractEventLoop | None = None

    async def start(self):
        self._loop = asyncio.get_running_loop()
        self.bus = await MessageBus(bus_type=BusType.SYSTEM).connect()
        bus = self.bus
        bus.export(APP_PATH, _ObjectManager([self.req, self.resp, self.info]))
        bus.export(SERVICE_PATH, _Service())
        for c in (self.req, self.resp, self.info):
            bus.export(c.path, c)
        bus.export(ADV_PATH, _Advertisement())

        intro = await bus.introspect(BLUEZ, self.adapter_path)
        adapter = bus.get_proxy_object(BLUEZ, self.adapter_path, intro)
        props = adapter.get_interface("org.freedesktop.DBus.Properties")
        await props.call_set("org.bluez.Adapter1", "Powered", Variant("b", True))
        try:
            await props.call_set("org.bluez.Adapter1", "Alias", Variant("s", "Korjournal"))
        except Exception:  # noqa: BLE001 – inte kritiskt
            pass
        await adapter.get_interface("org.bluez.GattManager1").call_register_application(APP_PATH, {})
        await adapter.get_interface("org.bluez.LEAdvertisingManager1").call_register_advertisement(ADV_PATH, {})
        log.info("Bluetooth-tjänsten är igång (%s)", SERVICE_UUID)

    async def stop(self):
        if not self.bus:
            return
        try:
            intro = await self.bus.introspect(BLUEZ, self.adapter_path)
            adapter = self.bus.get_proxy_object(BLUEZ, self.adapter_path, intro)
            await adapter.get_interface("org.bluez.LEAdvertisingManager1").call_unregister_advertisement(ADV_PATH)
            await adapter.get_interface("org.bluez.GattManager1").call_unregister_application(APP_PATH)
        except Exception:  # noqa: BLE001
            pass
        self.bus.disconnect()

    # ------------------------------------------------------------------ trafik
    def _on_frame(self, frame: bytes, options: dict):
        device = str(options.get("device").value) if options.get("device") else "?"
        mtu = options.get("mtu")
        if mtu is not None:
            self.mtu[device] = int(mtu.value)
        r = self.reassemblers.setdefault(device, Reassembler())
        try:
            done = r.feed(frame)
        except Exception as exc:  # noqa: BLE001
            log.warning("Felaktig ram från %s: %s", device, exc)
            return
        if done and self._loop:
            msg_id, envelope = done
            self._loop.create_task(self._process(device, msg_id, envelope))

    async def _process(self, device: str, msg_id: int, envelope: bytes):
        try:
            reply = await self.handler(envelope)
        except Exception:  # noqa: BLE001
            log.exception("Fel vid hantering av Bluetooth-anrop")
            return
        if reply is None:
            return
        # ATT-huvudet tar 3 byte av MTU:n.
        max_frame = max(20, self.mtu.get(device, DEFAULT_ATT_MTU) - 3)
        async with self._send_lock:
            for i, f in enumerate(split_frames(msg_id, reply, max_frame)):
                self.resp.notify(f)
                # Ge BlueZ/kärnan tid att tömma kön så att inga notiser tappas.
                await asyncio.sleep(0.004 if i % 8 else 0.02)
