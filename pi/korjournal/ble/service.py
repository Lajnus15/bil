"""korjournal-ble: Bluetooth LE-tjänst så att appen kan synka utan surfzon.

Startas av systemd (korjournal-ble.service). Om Bluetooth saknas eller BlueZ inte svarar
försöker tjänsten igen efter en stund – resten av systemet påverkas inte.
"""

from __future__ import annotations

import argparse
import asyncio
import logging
import signal
import sys

from .. import __version__
from ..config import load_config
from ..version import installed_version
from .dispatch import Dispatcher

log = logging.getLogger("korjournal.ble")


async def run(cfg) -> None:
    from .gatt import GattServer  # dbus-next behövs bara här

    dispatcher = Dispatcher(cfg)
    info = lambda: {"name": "Körjournal", "version": installed_version() or __version__}  # noqa: E731
    stop = asyncio.Event()
    loop = asyncio.get_running_loop()
    for sig in (signal.SIGTERM, signal.SIGINT):
        loop.add_signal_handler(sig, stop.set)
    while not stop.is_set():
        server = GattServer(dispatcher.handle, info)
        try:
            await server.start()
            pairing_task = None
            try:
                from .pairing import PanPairing
                pairing = PanPairing(cfg)
                await pairing.start(server.bus)
                pairing_task = asyncio.create_task(pairing.run(stop))
            except Exception as exc:  # noqa: BLE001 – internetdelning är ett tillval
                log.warning("Ihopkoppling för internetdelning är inte tillgänglig: %s", exc)
            await stop.wait()
            if pairing_task:
                await pairing_task
        except Exception as exc:  # noqa: BLE001
            log.error("Bluetooth kunde inte startas (%s) – försöker igen om 30 s", exc)
            await server.stop()
            try:
                await asyncio.wait_for(stop.wait(), 30)
            except asyncio.TimeoutError:
                continue
        else:
            await server.stop()
    await dispatcher.close()


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Körjournal – Bluetooth LE")
    ap.add_argument("--config")
    ap.add_argument("-v", "--verbose", action="store_true")
    args = ap.parse_args(argv)
    logging.basicConfig(level=logging.DEBUG if args.verbose else logging.INFO,
                        format="%(levelname)s %(name)s: %(message)s")
    asyncio.run(run(load_config(args.config)))
    return 0


if __name__ == "__main__":
    sys.exit(main())
