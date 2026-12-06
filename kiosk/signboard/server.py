"""One HTTP server for both floor stands. The display is `/`. Admin is `/admin`."""

from __future__ import annotations

import errno
import json
import socket
import sqlite3
import threading
import time
import urllib.parse
from datetime import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from . import news, store, traffic, weather
from .http_util import UpstreamError
from .config import (
    ANNOUNCEMENT_MAX_CHARS,
    ANNOUNCEMENT_MAX_POSTS,
    ANNOUNCEMENT_POLL_SECONDS,
    JOHANNESBURG,
    NEWS_GRACE_SECONDS,
    NEWS_TTL_SECONDS,
    STATIC,
    TEMPLATES,
    TRAFFIC_GRACE_SECONDS,
    TRAFFIC_TTL_SECONDS,
    WEATHER_GRACE_SECONDS,
    WEATHER_TTL_SECONDS,
    admin_password,
    cookie_secure,
    database_path,
    tomtom_api_key,
)
from .sessions import Sessions, password_matches

STATIC_TYPES = {
    ".css": "text/css; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".svg": "image/svg+xml",
    ".woff2": "font/woff2",
}

NOTICES = {
    "posted": "Posted. Both screens will show it within 30 seconds.",
    "removed": "Removed.",
}
ERRORS = {
    "auth": "That password is not right.",
    "unconfigured": "Set KIOSK_ADMIN_PASSWORD on the server, then try again.",
    "empty": "Write a notice before posting.",
    "long": f"Keep the notice to {ANNOUNCEMENT_MAX_CHARS} characters.",
    "limit": f"Remove an older notice before adding another. The board holds {ANNOUNCEMENT_MAX_POSTS}.",
    "csrf": "The form expired. Try again.",
    "locked": "Too many attempts. Wait a few minutes.",
}


class FeedCache:
    """Serve a cached payload, and keep the previous one if a refresh fails."""

    def __init__(self, ttl: float, grace: float, produce) -> None:
        self.ttl = ttl
        self.grace = grace
        self.produce = produce
        self._lock = threading.Lock()
        self._payload = None
        self._stored_at = 0.0

    def get(self) -> dict:
        with self._lock:
            now = time.monotonic()
            fresh_enough = self._payload is not None and now - self._stored_at < self.ttl
            if fresh_enough:
                return self._payload
            try:
                payload = self.produce()
            except Exception:
                payload = None
            if isinstance(payload, dict) and payload.get("available"):
                payload = dict(payload)
                payload["stale"] = False
                payload["fetchedAt"] = _now()
                self._payload = payload
                self._stored_at = now
                return payload
            if self._payload is not None and now - self._stored_at < self.grace:
                stale = dict(self._payload)
                stale["stale"] = True
                return stale
            if isinstance(payload, dict):
                failed = dict(payload)
                failed.setdefault("fetchedAt", _now())
                failed["stale"] = False
                return failed
            return {"available": False, "message": "Unavailable", "fetchedAt": _now(), "stale": False}


def _now() -> str:
    return datetime.now(JOHANNESBURG).isoformat(timespec="seconds")


class TileCache:
    """Keep map tiles in memory so the two kiosks share one upstream fetch."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._items: dict[tuple, tuple[float, bytes]] = {}

    def get(self, key: tuple, ttl: float, produce) -> bytes:
        now = time.monotonic()
        with self._lock:
            hit = self._items.get(key)
            if hit and now - hit[0] < ttl:
                return hit[1]
        data = produce()
        if not isinstance(data, (bytes, bytearray)) or not bytes(data).startswith(b"\x89PNG"):
            raise UpstreamError("not a png")
        stored = bytes(data)
        with self._lock:
            self._items[key] = (time.monotonic(), stored)
        return stored


class App:
    def __init__(self, db_path: Path | None = None) -> None:
        self.db_path = db_path or database_path()
        store.connect(self.db_path).close()
        self.sessions = Sessions()
        self.traffic = FeedCache(TRAFFIC_TTL_SECONDS, TRAFFIC_GRACE_SECONDS, traffic.build_report)
        self.weather = FeedCache(WEATHER_TTL_SECONDS, WEATHER_GRACE_SECONDS, weather.build_report)
        self.news = FeedCache(NEWS_TTL_SECONDS, NEWS_GRACE_SECONDS, news.build_report)
        self.tiles = TileCache()


def create_handler(app: App):
    class Handler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.0"

        def log_message(self, fmt: str, *args) -> None:
            # The format string from the stdlib includes the error text. Leave it out.
            path = getattr(self, "path", "") or ""
            path = path.split("?", 1)[0]
            command = getattr(self, "command", "") or "-"
            print(f"{command} {path}", flush=True)

        def handle_one_request(self) -> None:
            # BaseHTTPRequestHandler only traps TimeoutError. Anything else used to
            # unwind to the thread, which closes the socket with no status line.
            # Chromium reports that as net::ERR_EMPTY_RESPONSE.
            self._started = False
            try:
                super().handle_one_request()
            except _BadRequest:
                if not self._started:
                    self._fail(400, b"Bad request\n")
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, TimeoutError):
                return
            except Exception as exc:
                print(f"Request failed: {type(exc).__name__}", flush=True)
                if not self._started:
                    self._fail(500, b"Request failed\n")

        def send_response(self, code, message=None) -> None:
            self._started = True
            super().send_response(code, message)

        def _fail(self, status: int, body: bytes) -> None:
            try:
                self.send_response(status)
                self.send_header("Content-Type", "text/plain; charset=utf-8")
                self.send_header("Content-Length", str(len(body)))
                self.send_header("Cache-Control", "no-store")
                self.send_header("Connection", "close")
                self.end_headers()
                self.wfile.write(body)
            except Exception:
                return

        def do_GET(self) -> None:
            path = urllib.parse.urlparse(self.path).path
            if path == "/":
                self._file(TEMPLATES / "display.html", "text/html; charset=utf-8")
                return
            if path == "/admin":
                self._admin_page()
                return
            if path == "/api/traffic":
                self._json(200, app.traffic.get())
                return
            if path == "/api/weather":
                self._json(200, app.weather.get())
                return
            if path == "/api/news":
                self._json(200, app.news.get())
                return
            if path == "/api/announcements":
                self._json(200, self._announcement_payload())
                return
            if path == "/favicon.ico":
                self._empty(204)
                return
            if path.startswith("/tiles/"):
                self._tile(path)
                return
            if path.startswith("/static/"):
                self._static(path[len("/static/") :])
                return
            self._empty(404)

        def do_POST(self) -> None:
            path = urllib.parse.urlparse(self.path).path
            form = self._form()
            if path == "/admin/login":
                self._login(form)
                return
            if path == "/admin/logout":
                self._logout(form)
                return
            if path == "/admin/announcements":
                self._add_announcement(form)
                return
            prefix = "/admin/announcements/"
            if path.startswith(prefix) and path.endswith("/delete"):
                raw_id = path[len(prefix) : -len("/delete")]
                if raw_id.isdigit():
                    self._delete_announcement(form, int(raw_id))
                    return
            self._empty(404)

        def _session_token(self) -> str | None:
            header = self.headers.get("Cookie", "")
            for part in header.split(";"):
                name, _, value = part.strip().partition("=")
                if name == "kiosk_session" and value:
                    return value
            return None

        def _form(self) -> dict[str, str]:
            raw_length = self.headers.get("Content-Length", "0") or "0"
            try:
                length = int(raw_length)
            except ValueError as exc:
                raise _BadRequest from exc
            if length < 0 or length > 8192:
                raise _BadRequest
            raw = self.rfile.read(length) if length else b""
            parsed = urllib.parse.parse_qs(raw.decode("utf-8", errors="replace"), keep_blank_values=True)
            return {key: values[0] if values else "" for key, values in parsed.items()}

        def _client_ip(self) -> str:
            return self.client_address[0] if self.client_address else ""

        def _redirect(self, location: str, cookie: str | None = None, clear_cookie: bool = False) -> None:
            self.send_response(303)
            self.send_header("Location", location)
            self.send_header("Cache-Control", "no-store")
            if cookie is not None:
                self.send_header("Set-Cookie", _session_cookie(cookie, clear=False))
            if clear_cookie:
                self.send_header("Set-Cookie", _session_cookie("", clear=True))
            self.send_header("Content-Length", "0")
            self.end_headers()

        def _login(self, form: dict[str, str]) -> None:
            ip = self._client_ip()
            if not app.sessions.allow_attempt(ip):
                self._redirect("/admin?error=locked")
                return
            expected = admin_password()
            if not expected:
                self._redirect("/admin?error=unconfigured")
                return
            if not password_matches(form.get("password", ""), expected):
                app.sessions.note_failure(ip)
                self._redirect("/admin?error=auth")
                return
            app.sessions.clear_failures(ip)
            token, _csrf = app.sessions.create()
            self._redirect("/admin", cookie=token)

        def _require_session(self, form: dict[str, str]) -> str | None:
            token = self._session_token()
            if app.sessions.read(token) is None:
                self._redirect("/admin?error=auth")
                return None
            if not app.sessions.csrf_ok(token, form.get("csrf", "")):
                self._redirect("/admin?error=csrf")
                return None
            return token

        def _logout(self, form: dict[str, str]) -> None:
            token = self._require_session(form)
            if token is None:
                return
            app.sessions.destroy(token)
            self._redirect("/admin", clear_cookie=True)

        def _add_announcement(self, form: dict[str, str]) -> None:
            if self._require_session(form) is None:
                return
            try:
                store.add_post(app.db_path, form.get("body", ""))
            except ValueError as exc:
                code = str(exc)
                if code not in {"empty", "long", "limit"}:
                    code = "empty"
                self._redirect(f"/admin?error={code}")
                return
            self._redirect("/admin?notice=posted")

        def _delete_announcement(self, form: dict[str, str], post_id: int) -> None:
            if self._require_session(form) is None:
                return
            store.delete_post(app.db_path, post_id)
            self._redirect("/admin?notice=removed")

        def _announcement_payload(self) -> dict:
            try:
                posts = store.list_posts(app.db_path)
            except sqlite3.Error:
                return {
                    "available": False,
                    "message": "Announcements unavailable",
                    "posts": [],
                    "pollSeconds": ANNOUNCEMENT_POLL_SECONDS,
                    "fetchedAt": _now(),
                }
            return {
                "available": True,
                "message": None,
                "posts": posts,
                "pollSeconds": ANNOUNCEMENT_POLL_SECONDS,
                "fetchedAt": _now(),
            }

        def _admin_page(self) -> None:
            query = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
            notice = NOTICES.get(_first(query, "notice"), "")
            error = ERRORS.get(_first(query, "error"), "")
            token = self._session_token()
            session = app.sessions.read(token)
            if session is None:
                body = _login_html(error or notice, configured=bool(admin_password()))
            else:
                posts = store.list_posts(app.db_path)
                body = _manager_html(posts, session["csrf"], notice, error)
            page = (TEMPLATES / "admin.html").read_text(encoding="utf-8").replace("{{BODY}}", body)
            self._bytes(200, page.encode("utf-8"), "text/html; charset=utf-8")

        def _tile(self, path: str) -> None:
            parts = path.strip("/").split("/")
            if len(parts) != 5 or parts[0] != "tiles" or not parts[4].endswith(".png"):
                self._empty(404)
                return
            kind, zoom_text, x_text, y_text = parts[1], parts[2], parts[3], parts[4][:-4]
            if kind not in {"base", "flow"}:
                self._empty(404)
                return
            try:
                zoom, x, y = int(zoom_text), int(x_text), int(y_text)
            except ValueError:
                self._empty(404)
                return
            if not traffic.valid_tile(zoom, x, y):
                self._empty(404)
                return
            if kind == "flow" and not tomtom_api_key():
                self._empty(404)
                return
            try:
                png = app.tiles.get((kind, zoom, x, y), 1800 if kind == "flow" else 6 * 60 * 60, lambda: traffic.fetch_tile(kind, zoom, x, y))
            except (UpstreamError, OSError, ValueError):
                self._empty(502)
                return
            cache = "public, max-age=1800" if kind == "flow" else "public, max-age=21600"
            self._bytes(200, png, "image/png", cache=cache)

        def _static(self, relative: str) -> None:
            root = STATIC.resolve()
            candidate = (STATIC / relative).resolve()
            try:
                candidate.relative_to(root)
            except ValueError:
                self._empty(404)
                return
            if not candidate.is_file():
                self._empty(404)
                return
            content_type = STATIC_TYPES.get(candidate.suffix.lower())
            if content_type is None:
                self._empty(404)
                return
            self._file(candidate, content_type)

        def _file(self, path: Path, content_type: str) -> None:
            if not path.is_file():
                self._empty(404)
                return
            self._bytes(200, path.read_bytes(), content_type)

        def _json(self, status: int, payload: dict) -> None:
            self._bytes(
                status,
                json.dumps(payload, ensure_ascii=False).encode("utf-8"),
                "application/json; charset=utf-8",
            )

        def _bytes(self, status: int, body: bytes, content_type: str, cache: str = "no-store") -> None:
            self.send_response(status)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", cache)
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Referrer-Policy", "no-referrer")
            if content_type.startswith("text/html"):
                self.send_header("Content-Security-Policy", "default-src 'self'; style-src 'self'; script-src 'self'")
            self.end_headers()
            self.wfile.write(body)

        def _empty(self, status: int) -> None:
            self.send_response(status)
            self.send_header("Content-Length", "0")
            self.send_header("Cache-Control", "no-store")
            self.end_headers()

    return Handler


def _first(query: dict, key: str) -> str:
    values = query.get(key) or []
    return values[0] if values else ""


def _session_cookie(token: str, clear: bool) -> str:
    parts = [
        f"kiosk_session={token}",
        "HttpOnly",
        "SameSite=Lax",
        "Path=/",
        "Max-Age=0" if clear else "Max-Age=43200",
    ]
    if cookie_secure():
        parts.append("Secure")
    return "; ".join(parts)


def _when(iso: str) -> str:
    try:
        stamp = datetime.fromisoformat(iso)
    except ValueError:
        return iso
    return stamp.strftime("%d %b %Y, %H:%M")


def _escape(text: str) -> str:
    return (
        text.replace("&", "&amp;")
        .replace("<", "&lt;")
        .replace(">", "&gt;")
        .replace('"', "&quot;")
    )


def _login_html(message: str, configured: bool) -> str:
    banner = f'<p class="banner" role="status">{_escape(message)}</p>' if message else ""
    if not configured:
        return (
            banner
            + '<p class="banner">Set KIOSK_ADMIN_PASSWORD on the server before signing in. '
            "The password is not stored in the repo.</p>"
        )
    return (
        banner
        + """
        <form method="post" action="/admin/login">
          <label for="password">Password</label>
          <input id="password" name="password" type="password" autocomplete="current-password" required>
          <button type="submit">Sign in</button>
        </form>
        """
    )


def _manager_html(posts: list[dict], csrf: str, notice: str, error: str) -> str:
    message = notice or error
    banner = f'<p class="banner" role="status">{_escape(message)}</p>' if message else ""
    items = []
    for post in posts:
        items.append(
            "<li>"
            f'<p>{_escape(post["body"])}</p>'
            f'<p class="meta">{_escape(_when(post["createdAt"]))}</p>'
            f'<form method="post" action="/admin/announcements/{post["id"]}/delete">'
            f'<input type="hidden" name="csrf" value="{_escape(csrf)}">'
            '<button type="submit">Remove</button>'
            "</form>"
            "</li>"
        )
    listing = "<ul class=\"posts\">" + "".join(items) + "</ul>" if items else '<p class="empty">No announcements yet.</p>'
    return f"""
        {banner}
        <form method="post" action="/admin/announcements">
          <input type="hidden" name="csrf" value="{_escape(csrf)}">
          <label for="body">New notice</label>
          <textarea id="body" name="body" maxlength="{ANNOUNCEMENT_MAX_CHARS}" rows="4" required></textarea>
          <p class="meta">Up to {ANNOUNCEMENT_MAX_CHARS} characters. Shown on both screens.</p>
          <button type="submit">Post</button>
        </form>
        {listing}
        <form method="post" action="/admin/logout" class="logout">
          <input type="hidden" name="csrf" value="{_escape(csrf)}">
          <button type="submit">Sign out</button>
        </form>
    """


class _BadRequest(Exception):
    """The client sent a request we will not read. The response is 400."""


class AddressUnavailable(Exception):
    """The listen address is not assigned on this machine."""

    def __init__(self, host: str) -> None:
        super().__init__(host)
        self.host = host


# How long to wait between binds while the listen address is missing, and how
# often to check that the address is still local after the socket is open.
ADDRESS_RETRY_SECONDS = 5.0
ADDRESS_PROBE_SECONDS = 5.0
# accept() errors that mean one client went away, not that the listen socket did.
_TRANSIENT_ACCEPT = frozenset({errno.ECONNABORTED, errno.EAGAIN, errno.EWOULDBLOCK, errno.EINTR})


def address_is_local(host: str) -> bool:
    """True when `host` is an address this machine can bind."""
    if host in {"0.0.0.0", "::", ""}:
        return True
    family = socket.AF_INET6 if ":" in host else socket.AF_INET
    probe = socket.socket(family, socket.SOCK_DGRAM)
    try:
        probe.bind((host, 0))
    except OSError as exc:
        if exc.errno == errno.EADDRNOTAVAIL:
            return False
        raise
    finally:
        probe.close()
    return True


class KioskServer(ThreadingHTTPServer):
    """Threaded HTTP server that notices when its listen address disappears."""

    allow_reuse_address = True
    daemon_threads = True

    def __init__(
        self,
        server_address,
        RequestHandlerClass,
        bind_and_activate: bool = True,
        *,
        watch_host: str,
        probe=address_is_local,
        probe_interval: float = ADDRESS_PROBE_SECONDS,
    ) -> None:
        self.watch_host = watch_host
        self._probe = probe
        self._probe_interval = probe_interval
        self._last_probe = time.monotonic()
        super().__init__(server_address, RequestHandlerClass, bind_and_activate)

    def service_actions(self) -> None:
        super().service_actions()
        now = time.monotonic()
        if now - self._last_probe < self._probe_interval:
            return
        self._last_probe = now
        try:
            local = self._probe(self.watch_host)
        except Exception as exc:
            print(f"Address check failed: {type(exc).__name__}", flush=True)
            return
        if not local:
            raise AddressUnavailable(self.watch_host)

    def get_request(self):
        # socketserver ignores every OSError from accept() and keeps looping.
        # A deleted wg0 interface makes accept() fail on every wake, and the
        # process stays up without taking a connection. Rebind instead.
        try:
            return super().get_request()
        except OSError as exc:
            if exc.errno in _TRANSIENT_ACCEPT:
                raise
            try:
                local = self._probe(self.watch_host)
            except Exception as probe_exc:
                print(f"Address check failed: {type(probe_exc).__name__}", flush=True)
                local = True
            if not local:
                raise AddressUnavailable(self.watch_host) from exc
            raise


def listen(
    host: str,
    port: int,
    handler,
    *,
    sleep=time.sleep,
    retry_seconds: float = ADDRESS_RETRY_SECONDS,
    server_class=KioskServer,
    probe=address_is_local,
    probe_interval: float = ADDRESS_PROBE_SECONDS,
) -> KioskServer:
    """Bind to `host`. If that address is not assigned yet, wait and try again."""
    while True:
        try:
            server = server_class(
                (host, port),
                handler,
                watch_host=host,
                probe=probe,
                probe_interval=probe_interval,
            )
        except OSError as exc:
            if exc.errno != errno.EADDRNOTAVAIL:
                raise
            print(
                f"Kiosk address {host}:{port} is not assigned. Retrying in {retry_seconds}s.",
                flush=True,
            )
            sleep(retry_seconds)
            continue
        server.daemon_threads = True
        return server


def serve(host: str, port: int, db_path: Path | None = None) -> KioskServer:
    app = App(db_path)
    return listen(host, port, create_handler(app))


def main() -> None:
    import os

    from .config import load_dotenv

    load_dotenv()
    host = os.environ.get("KIOSK_HOST", "0.0.0.0")
    port = int(os.environ.get("PORT", "8080"))
    httpd = None
    try:
        while True:
            httpd = serve(host, port)
            print(f"Kiosk display http://{host}:{port}/", flush=True)
            print(f"Announcements http://{host}:{port}/admin", flush=True)
            try:
                httpd.serve_forever()
            except AddressUnavailable:
                print(f"Kiosk address {host} is no longer assigned. Waiting for it.", flush=True)
                httpd.server_close()
                httpd = None
                continue
            httpd.server_close()
            httpd = None
            return
    except KeyboardInterrupt:
        print("Stopping", flush=True)
    finally:
        if httpd is not None:
            httpd.server_close()
