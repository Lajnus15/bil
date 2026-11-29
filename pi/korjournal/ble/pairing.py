"""Klassisk Bluetooth-ihopkoppling för internetdelning (BlueZ Agent1 via dbus-next).

Bilenheten är bara synlig och godkänner bara ihopkoppling under ett kort fönster som
appen öppnar (POST /api/system/bt-pan/pair). Nya telefoner markeras som betrodda och
sparas i bt-pan.json, så att netwatch.sh kan ansluta till deras internetdelning.
"""

from __future__ import annotations

import asyncio
import logging
import time

from dbus_next import DBusError, Variant
from dbus_next.aio import MessageBus
from dbus_next.service import ServiceInterface, method

from .. import btpan

log = logging.getLogger("korjournal.ble")

BLUEZ = "org.bluez"
AGENT_PATH = "/se/korjournal/agent"
REJECTED = "org.bluez.Error.Rejected"


class _Agent(ServiceInterface):
    def __init__(self, window: btpan.PairWindow):
        super().__init__("org.bluez.Agent1")
        self.window = window

    def _check(self, what: str, device: str):
        if not self.window.accept():
            log.info("Avvisar %s från %s (ihopkopplingsfönstret är stängt)", what, device)
            raise DBusError(REJECTED, "Ihopkoppling är inte öppen")
        log.info("Godkänner %s från %s", what, device)

    @method()
    def Release(self):  # noqa: N802
        pass

    @method()
    def RequestPinCode(self, device: "o") -> "s":  # noqa: N802,F821
        raise DBusError(REJECTED, "PIN stöds inte")

    @method()
    def DisplayPinCode(self, device: "o", pincode: "s"):  # noqa: N802,F821
        self._check("PIN", device)

    @method()
    def RequestPasskey(self, device: "o") -> "u":  # noqa: N802,F821
        raise DBusError(REJECTED, "Lösenkod stöds inte")

    @method()
    def DisplayPasskey(self, device: "o", passkey: "u", entered: "q"):  # noqa: N802,F821
        pass

    @method()
    def RequestConfirmation(self, device: "o", passkey: "u"):  # noqa: N802,F821
        self._check(f"kod {passkey:06d}", device)

    @method()
    def RequestAuthorization(self, device: "o"):  # noqa: N802,F821
        self._check("ihopkoppling", device)

    @method()
    def AuthorizeService(self, device: "o", uuid: "s"):  # noqa: N802,F821
        # Tjänster från redan betrodda enheter godkänns av BlueZ utan att fråga agenten.
        self._check(f"tjänst {uuid}", device)

    @method()
    def Cancel(self):  # noqa: N802
        pass


class PanPairing:
    """Agent + fönster + bevakning av begäranfilen. Körs i BLE-tjänstens händelseloop."""

    def __init__(self, cfg, adapter: str = "hci0"):
        self.cfg = cfg
        self.adapter_path = f"/org/bluez/{adapter}"
        self.window = btpan.PairWindow()
        self.agent = _Agent(self.window)
        self.bus: MessageBus | None = None
        self._known: set[str] = set()

    async def start(self, bus: MessageBus):
        self.bus = bus
        bus.export(AGENT_PATH, self.agent)
        intro = await bus.introspect(BLUEZ, "/org/bluez")
        mgr = bus.get_proxy_object(BLUEZ, "/org/bluez", intro).get_interface("org.bluez.AgentManager1")
        await mgr.call_register_agent(AGENT_PATH, "DisplayYesNo")
        await mgr.call_request_default_agent(AGENT_PATH)
        await self._set_visible(False)
        self._write_state()

    async def _adapter_props(self):
        intro = await self.bus.introspect(BLUEZ, self.adapter_path)
        return self.bus.get_proxy_object(BLUEZ, self.adapter_path, intro).get_interface("org.freedesktop.DBus.Properties")

    async def _set_visible(self, on: bool):
        props = await self._adapter_props()
        if on:
            await props.call_set("org.bluez.Adapter1", "DiscoverableTimeout", Variant("u", btpan.PAIR_WINDOW_S))
            await props.call_set("org.bluez.Adapter1", "PairableTimeout", Variant("u", btpan.PAIR_WINDOW_S))
        await props.call_set("org.bluez.Adapter1", "Pairable", Variant("b", on))
        await props.call_set("org.bluez.Adapter1", "Discoverable", Variant("b", on))

    async def _devices(self) -> dict[str, dict]:
        intro = await self.bus.introspect(BLUEZ, "/")
        om = self.bus.get_proxy_object(BLUEZ, "/", intro).get_interface("org.freedesktop.DBus.ObjectManager")
        objs = await om.call_get_managed_objects()
        out = {}
        for path, ifaces in objs.items():
            dev = ifaces.get("org.bluez.Device1")
            if dev and path.startswith(self.adapter_path + "/"):
                out[path] = {k: v.value for k, v in dev.items()}
        return out

    def _write_state(self, error: str | None = None):
        left = self.window.left_s()
        btpan.write_json(btpan.state_file(self.cfg), {"window_until": time.time() + left if left else 0, "error": error})

    async def open_window(self):
        self._known = {p for p, d in (await self._devices()).items() if d.get("Paired")}
        self.window.open()
        try:
            await self._set_visible(True)
            self._write_state()
            log.info("Ihopkoppling öppen i %d s", btpan.PAIR_WINDOW_S)
        except Exception as exc:  # noqa: BLE001
            self.window.close()
            self._write_state(f"Kunde inte göra bilenheten synlig: {exc}")
            raise

    async def close_window(self):
        self.window.close()
        try:
            await self._set_visible(False)
        finally:
            self._write_state()

    async def forget(self, address: str):
        mac = btpan.normalize_mac(address)
        for path, d in (await self._devices()).items():
            if str(d.get("Address", "")).upper() == mac:
                intro = await self.bus.introspect(BLUEZ, self.adapter_path)
                adapter = self.bus.get_proxy_object(BLUEZ, self.adapter_path, intro).get_interface("org.bluez.Adapter1")
                await adapter.call_remove_device(path)
                log.info("Glömde telefonen %s", mac)

    async def _collect_new(self):
        for path, d in (await self._devices()).items():
            if d.get("Paired") and path not in self._known:
                self._known.add(path)
                intro = await self.bus.introspect(BLUEZ, path)
                props = self.bus.get_proxy_object(BLUEZ, path, intro).get_interface("org.freedesktop.DBus.Properties")
                await props.call_set("org.bluez.Device1", "Trusted", Variant("b", True))
                name = str(d.get("Alias") or d.get("Name") or "")
                btpan.add_paired(self.cfg, str(d.get("Address")), name)
                log.info("Ny telefon för internetdelning: %s (%s)", name, d.get("Address"))
                await self.close_window()
                return

    async def tick(self):
        req = btpan.take_request(self.cfg)
        if req and req.get("action") == "pair":
            await self.open_window()
        elif req and req.get("action") == "forget":
            await self.forget(req.get("address", ""))
        if self.window.is_open():
            await self._collect_new()
        elif self.window.until:
            await self.close_window()

    async def run(self, stop: asyncio.Event):
        while not stop.is_set():
            try:
                await self.tick()
            except Exception as exc:  # noqa: BLE001
                log.warning("Bluetooth-ihopkoppling: %s", exc)
            try:
                await asyncio.wait_for(stop.wait(), 2)
            except asyncio.TimeoutError:
                pass
