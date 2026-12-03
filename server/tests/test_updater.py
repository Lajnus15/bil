import json

import pytest
from fastapi.testclient import TestClient

from korjournal import updater
from korjournal.api.app import create_app
from korjournal.auth import hash_password
from korjournal.config import Config


@pytest.fixture
def env(tmp_path, monkeypatch):
    prefix = tmp_path / "opt"
    prefix.mkdir()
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


def test_api_endpoints(env, tmp_path, monkeypatch):
    _, prefix = env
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
    assert v["self_update"] is False
    assert http.get("/api/health").json()["version"] == "1.0.5"
    # I Docker uppdateras servern med docker compose pull.
    assert http.post("/api/system/update", headers=h).status_code == 404
    (prefix / "install-lxc.sh").write_text("#!/bin/bash\n")
    assert http.post("/api/system/update", headers=h).json()["status"] == "requested"
    assert json.loads(updater.request_path().read_text())["source"] == "github"
    assert http.get("/api/system/version", headers=h).json()["pending"] is True
    assert http.post("/api/system/update").status_code == 401
