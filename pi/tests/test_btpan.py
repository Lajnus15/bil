"""Internet via Bluetooth: API, statusfiler, ihopkopplingsfönster och netwatch.sh (med falska kommandon)."""

import json
import os
import shutil
import subprocess
import time
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from korjournal import btpan
from korjournal.api.app import create_app
from korjournal.auth import hash_password
from korjournal.config import Config

ROOT = Path(__file__).resolve().parents[2]


@pytest.fixture
def cfg(tmp_path):
    c = Config()
    c.db_path = str(tmp_path / "k.db")
    c.backup_dir = str(tmp_path / "backups")
    c.status_path = str(tmp_path / "run" / "status.json")
    c.static_dir = str(tmp_path / "nostatic")
    c.tls_cert = str(tmp_path / "tls/server.crt")
    c.password_hash = hash_password("hemligt")
    return c


@pytest.fixture
def client(cfg):
    c = TestClient(create_app(cfg))
    tok = c.post("/api/auth/login", json={"password": "hemligt"}).json()["token"]
    c.headers["Authorization"] = f"Bearer {tok}"
    return c


def test_requires_auth(cfg):
    c = TestClient(create_app(cfg))
    assert c.get("/api/system/bt-pan").status_code == 401
    assert c.post("/api/system/bt-pan/pair").status_code == 401
    assert c.post("/api/system/bt-pan/forget", json={"address": "AA:BB:CC:DD:EE:FF"}).status_code == 401


def test_pair_request_and_status(client, cfg):
    st = client.get("/api/system/bt-pan").json()
    assert st == {"paired": [], "window_open": False, "window_left_s": 0, "error": None, "network": None}
    assert client.post("/api/system/bt-pan/pair").json()["window_s"] == btpan.PAIR_WINDOW_S
    req = btpan.take_request(cfg)
    assert req["action"] == "pair"
    assert btpan.take_request(cfg) is None          # tas bort när den lästs
    # BLE-tjänsten öppnar fönstret och skriver läget
    btpan.write_json(btpan.state_file(cfg), {"window_until": time.time() + 90})
    st = client.get("/api/system/bt-pan").json()
    assert st["window_open"] and 85 <= st["window_left_s"] <= 90


def test_old_request_ignored(cfg):
    btpan.write_json(btpan.request_file(cfg), {"action": "pair", "ts": time.time() - 600})
    assert btpan.take_request(cfg) is None


def test_paired_list_and_forget(client, cfg):
    btpan.add_paired(cfg, "aa:bb:cc:dd:ee:01", "Galaxy")
    btpan.add_paired(cfg, "AA-BB-CC-DD-EE-02", "Pixel")
    btpan.add_paired(cfg, "AA:BB:CC:DD:EE:01", "Galaxy S24")   # samma telefon igen hamnar först
    st = client.get("/api/system/bt-pan").json()
    assert [d["address"] for d in st["paired"]] == ["AA:BB:CC:DD:EE:01", "AA:BB:CC:DD:EE:02"]
    assert st["paired"][0]["name"] == "Galaxy S24"
    assert client.post("/api/system/bt-pan/forget", json={"address": "nonsens"}).status_code == 422
    st = client.post("/api/system/bt-pan/forget", json={"address": "aa:bb:cc:dd:ee:01"}).json()
    assert [d["address"] for d in st["paired"]] == ["AA:BB:CC:DD:EE:02"]
    assert btpan.take_request(cfg) == {"action": "forget", "address": "AA:BB:CC:DD:EE:01", "ts": pytest.approx(time.time(), abs=5)}
    # trasig fil ger tom lista
    btpan.pan_file(cfg).write_text("{inte json")
    assert btpan.read_paired(cfg) == []


def test_network_in_status(client, cfg):
    assert client.get("/api/status").json()["network"] is None
    p = btpan.network_file(cfg)
    btpan.write_json(p, {"via": "bluetooth", "internet": True, "bt_connected": True,
                         "addresses": [{"iface": "bnep0", "ip": "192.168.44.23"}, {"iface": "x"}]})
    net = client.get("/api/status").json()["network"]
    assert net == {"via": "bluetooth", "internet": True, "bt_connected": True,
                   "addresses": [{"iface": "bnep0", "ip": "192.168.44.23"}], "stale": False}
    old = time.time() - 600
    os.utime(p, (old, old))
    assert client.get("/api/system/bt-pan").json()["network"]["stale"] is True
    p.write_text('{"via": "hackat"}')
    assert btpan.read_network(cfg)["via"] == "none"
    p.write_text("trasig")
    assert btpan.read_network(cfg) is None


def test_pair_window_logic():
    t = [1000.0]
    w = btpan.PairWindow(clock=lambda: t[0], length_s=120)
    assert not w.accept()
    w.open()
    t[0] += 119
    assert w.accept() and w.left_s() == pytest.approx(1)
    t[0] += 2
    assert not w.accept() and w.left_s() == 0
    w.open()
    w.close()
    assert not w.accept()


# ---------------------------------------------------------------------- netwatch.sh
FAKE_NMCLI = r"""#!/bin/bash
S=$NW/state; touch $S/active $S/cons; echo "nmcli $*" >> $NW/calls
a="$*"
case "$a" in
  *"connection show --active"*) cat $S/active ;;
  *"connection show"*) cat $S/cons ;;
  *"connection add"*) echo "$6" >> $S/cons ;;
  *"connection up korjournal-btpan"*) [ -f $S/bt_ok ] && { echo "${a##* }" >> $S/active; exit 0; } || exit 4 ;;
  *"connection up korjournal-ap"*) echo korjournal-ap >> $S/active ;;
  *"connection up"*) exit 4 ;;
  *"connection down"*) grep -vx "${a##* }" $S/active > $S/a2; mv $S/a2 $S/active ;;
  *"connection delete"*) grep -vx "${a##* }" $S/cons > $S/c2; mv $S/c2 $S/cons ;;
esac
"""
FAKE_IP = r"""#!/bin/bash
if [ "$1 $2" = "route show" ]; then grep -q btpan $NW/state/active && echo "default via 192.168.44.1 dev bnep0 proto dhcp metric 50"; fi
if [ "$1" = "-4" ] && [ "$6" = "bnep0" ]; then echo "5: bnep0    inet 192.168.44.23/24 brd x"; fi
exit 0
"""


@pytest.fixture
def netwatch(tmp_path):
    if not shutil.which("bash") or not shutil.which("python3"):
        pytest.skip("bash/python3 saknas")
    bindir = tmp_path / "bin"
    bindir.mkdir()
    for name, body in {"nmcli": FAKE_NMCLI, "ip": FAKE_IP, "iw": "#!/bin/bash\nexit 0\n",
                       "timeout": '#!/bin/bash\nshift; [[ "$*" == *dev/tcp* ]] && exit 1; exec "$@"\n'}.items():
        f = bindir / name
        f.write_text(body)
        f.chmod(0o755)
    (tmp_path / "state").mkdir()
    (tmp_path / "sys" / "bnep0").mkdir(parents=True)
    env = {**os.environ, "NW": str(tmp_path), "PATH": f"{bindir}:{os.environ['PATH']}",
           "KORJOURNAL_RUN_DIR": str(tmp_path / "run"), "KORJOURNAL_PAN_FILE": str(tmp_path / "pan.json"),
           "KORJOURNAL_SYS_NET": str(tmp_path / "sys"), "KORJOURNAL_NETWATCH_ONCE": "1"}

    def run():
        subprocess.run(["bash", str(ROOT / "deploy/scripts/netwatch.sh")], env=env, check=True,
                       capture_output=True, timeout=60)
        return json.loads((tmp_path / "run" / "network.json").read_text())

    return tmp_path, run


def test_netwatch_ap_without_phones(netwatch):
    d, run = netwatch
    assert run()["via"] == "ap"
    assert "korjournal-ap" in (d / "state/active").read_text()


def test_netwatch_bluetooth_preferred(netwatch):
    d, run = netwatch
    (d / "pan.json").write_text('[{"address": "aa:bb:cc:dd:ee:ff", "name": "Galaxy"}]')
    # Internetdelningen avstängd i telefonen: anslutningen skapas, försöket misslyckas, åtkomstpunkt startas.
    net = run()
    assert net["via"] == "ap" and net["bt_connected"] is False
    assert "korjournal-btpan-aabbccddeeff" in (d / "state/cons").read_text()
    # Internetdelningen påslagen: Bluetooth används och åtkomstpunkten stängs.
    (d / "state/bt_ok").touch()
    (d / "state/active").write_text("")
    net = run()
    assert net["via"] == "bluetooth" and net["bt_connected"] is True
    assert net["addresses"] == [{"iface": "bnep0", "ip": "192.168.44.23"}]
    assert "korjournal-ap" not in (d / "state/active").read_text()
    # Glömd telefon: anslutningen tas bort.
    (d / "pan.json").write_text("[]")
    run()
    assert "korjournal-btpan" not in (d / "state/cons").read_text()
