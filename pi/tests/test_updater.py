import hashlib
import io
import json
import subprocess
import tarfile
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from korjournal import updater
from korjournal.api.app import create_app
from korjournal.auth import hash_password
from korjournal.config import Config


def make_bundle(path: Path, version="1.0.9", bad=False):
    with tarfile.open(path, "w:gz") as tf:
        def add(name, data: bytes, mode=0o644):
            ti = tarfile.TarInfo(name)
            ti.size = len(data)
            ti.mode = mode
            tf.addfile(ti, io.BytesIO(data))
        add("VERSION", version.encode())
        add("wheels/korjournal-1.0.0-py3-none-any.whl", b"wheel")
        add("app-dist/index.html", b"<html>")
        if not bad:
            add("deploy/install.sh", b"#!/bin/bash\nexit 0\n", 0o755)
    return hashlib.sha256(path.read_bytes()).hexdigest()


@pytest.fixture
def env(tmp_path, monkeypatch):
    prefix = tmp_path / "opt"
    (prefix / "venv").mkdir(parents=True)
    (prefix / "venv" / "marker").write_text("gammal")
    (prefix / "app").mkdir()
    (prefix / "VERSION").write_text("1.0.5")
    monkeypatch.setattr(updater, "STATE_DIR", tmp_path / "state")
    monkeypatch.setattr(updater, "PREFIX", prefix)
    monkeypatch.setenv("KORJOURNAL_VERSION_FILE", str(prefix / "VERSION"))
    return tmp_path, prefix


def test_version_compare():
    assert updater.is_newer("1.0.10", "1.0.9")
    assert not updater.is_newer("1.0.9", "1.0.10")
    assert not updater.is_newer("1.0.9", "1.0.9")
    assert updater.is_newer("1.0.1", None)
    assert updater.is_newer("1.0.1", "dev-abc123")
    assert not updater.is_newer(None, "1.0.1")


def test_install_bundle_success(env):
    tmp, prefix = env
    sha = make_bundle(tmp / "b.tar.gz")
    seen = {}

    def runner(script):
        seen["script"] = script
        assert (script.parent.parent / "wheels").is_dir()
        (prefix / "VERSION").write_text("1.0.9")

    updater.install_bundle(tmp / "b.tar.gz", sha, "1.0.9", runner=runner, prefix=prefix)
    assert seen["script"].name == "install.sh"
    assert (prefix / "VERSION").read_text() == "1.0.9"


def test_install_bundle_bad_checksum(env):
    tmp, prefix = env
    make_bundle(tmp / "b.tar.gz")
    with pytest.raises(updater.UpdateError, match="kontrollsumman"):
        updater.install_bundle(tmp / "b.tar.gz", "00" * 32, "1.0.9", runner=lambda s: None, prefix=prefix)


def test_install_bundle_missing_installer(env):
    tmp, prefix = env
    sha = make_bundle(tmp / "b.tar.gz", bad=True)
    with pytest.raises(updater.UpdateError, match="install.sh"):
        updater.install_bundle(tmp / "b.tar.gz", sha, "1.0.9", runner=lambda s: None, prefix=prefix)


def test_failed_install_restores_previous(env):
    tmp, prefix = env
    sha = make_bundle(tmp / "b.tar.gz")

    def runner(script):
        (prefix / "venv" / "marker").write_text("trasig")
        (prefix / "VERSION").write_text("1.0.9")
        raise subprocess.CalledProcessError(1, "install.sh", output="pip misslyckades", stderr="")

    with pytest.raises(updater.UpdateError, match="återställdes"):
        updater.install_bundle(tmp / "b.tar.gz", sha, "1.0.9", runner=runner, prefix=prefix)
    assert (prefix / "venv" / "marker").read_text() == "gammal"
    assert (prefix / "VERSION").read_text() == "1.0.5"


def test_run_update_up_to_date_and_unreachable(env, monkeypatch):
    monkeypatch.setattr(updater, "fetch_manifest", lambda url, timeout=10: {"version": "1.0.5"})
    st = updater.run_update({"source": "github"})
    assert st["state"] == "up_to_date"

    def boom(url, timeout=10):
        raise OSError("no route")
    monkeypatch.setattr(updater, "fetch_manifest", boom)
    with pytest.raises(updater.UpdateError, match="når inte GitHub"):
        updater.run_update({"source": "github"})


def test_main_from_request_writes_status(env, monkeypatch):
    tmp, prefix = env
    sha = make_bundle(tmp / "b.tar.gz")
    updater.STATE_DIR.mkdir(parents=True)
    updater.request_path().write_text(json.dumps({"source": "file", "file": str(tmp / "b.tar.gz"),
                                                  "sha256": sha, "version": "1.0.9"}))
    monkeypatch.setattr(subprocess, "run", lambda *a, **k: (prefix / "VERSION").write_text("1.0.9"))
    assert updater.main(["--from-request"]) == 0
    assert not updater.request_path().exists()
    st = updater.read_status()
    assert st["state"] == "done" and st["target"] == "1.0.9" and st["installed"] == "1.0.9"


def test_api_endpoints(env, tmp_path, monkeypatch):
    c = Config()
    c.db_path = str(tmp_path / "k.db")
    c.static_dir = str(tmp_path / "none")
    c.password_hash = hash_password("hemligt")
    monkeypatch.setattr(updater, "fetch_manifest", lambda url, timeout=10: {"version": "1.0.9"})
    http = TestClient(create_app(c))
    tok = http.post("/api/auth/login", json={"password": "hemligt"}).json()["token"]
    h = {"Authorization": f"Bearer {tok}"}
    v = http.get("/api/system/version", headers=h).json()
    assert v["installed"] == "1.0.5" and v["latest"] == "1.0.9" and v["update_available"] is True
    assert http.get("/api/health").json()["version"] == "1.0.5"
    assert http.post("/api/system/update", headers=h).json()["status"] == "requested"
    assert json.loads(updater.request_path().read_text())["source"] == "github"
    assert http.get("/api/system/version", headers=h).json()["pending"] is True
    # Uppladdat paket med kontrollsumma
    sha = make_bundle(tmp_path / "up.tar.gz")
    data = (tmp_path / "up.tar.gz").read_bytes()
    r = http.post(f"/api/system/update-bundle?version=1.0.9&sha256={sha}", content=data,
                  headers={**h, "Content-Type": "application/octet-stream"})
    assert r.status_code == 200 and r.json()["bytes"] == len(data)
    req = json.loads(updater.request_path().read_text())
    assert req["source"] == "file" and Path(req["file"]).read_bytes() == data
    r = http.post("/api/system/update-bundle?sha256=" + "00" * 32, content=data, headers=h)
    assert r.status_code == 422
    assert http.post("/api/system/update").status_code == 401
