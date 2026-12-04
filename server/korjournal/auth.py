"""Lösenord och API-tokens (endast standardbiblioteket)."""

from __future__ import annotations

import hashlib
import hmac
import secrets
import sqlite3

from .db import iso, utcnow

_ITER = 200_000


def hash_password(password: str) -> str:
    salt = secrets.token_hex(16)
    dk = hashlib.pbkdf2_hmac("sha256", password.encode(), bytes.fromhex(salt), _ITER)
    return f"pbkdf2_sha256${_ITER}${salt}${dk.hex()}"


def verify_password(password: str, stored: str) -> bool:
    try:
        algo, iters, salt, digest = stored.split("$")
    except ValueError:
        return False
    if algo != "pbkdf2_sha256":
        return False
    dk = hashlib.pbkdf2_hmac("sha256", password.encode(), bytes.fromhex(salt), int(iters))
    return hmac.compare_digest(dk.hex(), digest)


def _token_hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def issue_token(conn: sqlite3.Connection, label: str = "") -> str:
    token = secrets.token_urlsafe(32)
    conn.execute("INSERT INTO api_tokens (token_hash, label) VALUES (?, ?)", (_token_hash(token), label[:100]))
    return token


def check_token(conn: sqlite3.Connection, token: str | None) -> bool:
    if not token:
        return False
    h = _token_hash(token)
    row = conn.execute("SELECT last_used_at FROM api_tokens WHERE token_hash = ?", (h,)).fetchone()
    if row is None:
        return False
    now = iso(utcnow())
    if not row[0] or row[0][:13] != now[:13]:   # uppdatera högst en gång i timmen
        conn.execute("UPDATE api_tokens SET last_used_at = ? WHERE token_hash = ?", (now, h))
    return True


def revoke_all(conn: sqlite3.Connection) -> int:
    return conn.execute("DELETE FROM api_tokens").rowcount


def revoke_token(conn: sqlite3.Connection, token: str | None) -> None:
    if token:
        conn.execute("DELETE FROM api_tokens WHERE token_hash = ?", (_token_hash(token),))
