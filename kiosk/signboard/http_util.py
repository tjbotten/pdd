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


def _read(url: str, request: urllib.request.Request, timeout: float) -> bytes:
    """Fetch the body and close the socket, including an HTTP error response.

    ``HTTPError`` is the response object. ``urlopen`` raises it before a
    ``with`` block can close it, and the socket stays open until collection.
    """
    response = None
    try:
        response = urllib.request.urlopen(request, timeout=timeout, context=_ssl_context(url))
        return response.read()
    except urllib.error.HTTPError as exc:
        try:
            raise UpstreamError(f"HTTP {exc.code}") from exc
        finally:
            exc.close()
    except urllib.error.URLError as exc:
        raise UpstreamError("connection failed") from exc
    except TimeoutError as exc:
        raise UpstreamError("timed out") from exc
    finally:
        if response is not None:
            response.close()


def get_bytes(url: str, timeout: float = 8, headers: dict | None = None) -> bytes:
    request_headers = {"User-Agent": USER_AGENT, "Accept": "*/*"}
    if headers:
        request_headers.update(headers)
    request = urllib.request.Request(url, headers=request_headers)
    return _read(url, request, timeout)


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
    raw = _read(url, request, timeout)
    try:
        return json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise UpstreamError("response was not JSON") from exc
