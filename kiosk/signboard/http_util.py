"""Small HTTP helper. Upstream errors stay here so callers can degrade one band."""

from __future__ import annotations

import json
import ssl
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

USER_AGENT = "RosebankKiosk/1.0 (lobby display)"
# SABC News sends GeoTrust TLS RSA CA G1, which did not issue its leaf.
# This public intermediate is the one named on the leaf, and it chains to
# DigiCert TLS RSA4096 Root G5, already in the system trust store.
_SABC_INTERMEDIATE = (
    Path(__file__).resolve().parent / "certs" / "geotrust_g5_tls_rsa4096_sha384_2022_ca1.pem"
)


class UpstreamError(Exception):
    """An upstream call failed. The message is safe to log; it has no secrets."""


def _ssl_context(url: str) -> ssl.SSLContext:
    context = ssl.create_default_context()
    host = (urllib.parse.urlparse(url).hostname or "").lower()
    if host in {"sabcnews.com", "www.sabcnews.com"}:
        context.load_verify_locations(cafile=str(_SABC_INTERMEDIATE))
    return context


def get_bytes(url: str, timeout: float = 8, headers: dict | None = None) -> bytes:
    request_headers = {"User-Agent": USER_AGENT, "Accept": "*/*"}
    if headers:
        request_headers.update(headers)
    request = urllib.request.Request(url, headers=request_headers)
    try:
        with urllib.request.urlopen(request, timeout=timeout, context=_ssl_context(url)) as response:
            return response.read()
    except urllib.error.HTTPError as exc:
        raise UpstreamError(f"HTTP {exc.code}") from exc
    except urllib.error.URLError as exc:
        raise UpstreamError("connection failed") from exc
    except TimeoutError as exc:
        raise UpstreamError("timed out") from exc


def get_json(url: str, timeout: float = 8, headers: dict | None = None):
    raw = get_bytes(url, timeout=timeout, headers=headers)
    try:
        return json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise UpstreamError("response was not JSON") from exc


def post_json(url: str, payload: dict, timeout: float = 8, headers: dict | None = None):
    body = json.dumps(payload).encode("utf-8")
    request_headers = {
        "User-Agent": USER_AGENT,
        "Accept": "application/json",
        "Content-Type": "application/json",
    }
    if headers:
        request_headers.update(headers)
    request = urllib.request.Request(url, data=body, headers=request_headers)
    try:
        with urllib.request.urlopen(request, timeout=timeout, context=_ssl_context(url)) as response:
            raw = response.read()
    except urllib.error.HTTPError as exc:
        raise UpstreamError(f"HTTP {exc.code}") from exc
    except urllib.error.URLError as exc:
        raise UpstreamError("connection failed") from exc
    except TimeoutError as exc:
        raise UpstreamError("timed out") from exc
    try:
        return json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise UpstreamError("response was not JSON") from exc
