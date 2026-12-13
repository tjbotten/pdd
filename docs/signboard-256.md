# 256×144 multi-level signboard

Advertising-style LED/LCD parking board for levels **B2–B5**. Fixed canvas **256×144** CSS pixels (16:9) — not the 65" portrait Level B1 layout. The TB40 / LED player scales this logical canvas to the physical panel.

Config filename `display-signboard-256.json` is kept so existing Pi `?config=` / default paths keep working. Optional `boardWidth` / `boardHeight` (or `board: "WxH"`) override the CSS defaults.

## Open locally

From the repo root (same static server as the portrait kiosk):

```bash
npm install
npm run broker:node          # or: docker compose up -d
python3 -m http.server 8080
```

Then open (hard-refresh after pull: Ctrl+Shift+R / Cmd+Shift+R):

```
http://localhost:8080/kiosk/signboard/?cursor=1
```

**Static TB40 flicker test** (single self-contained HTML file — no JS, no external CSS/fonts, no MQTT):

```
http://<PI_IP>:8080/kiosk/signboard/static.html
```

Watch the bottom-left stamp `STATIC-v2 · no-js · no-ext-css · …`. If the board blanks and the stamp vanishes then returns, the TB40 WebView is repainting or reloading the document (not MQTT).

`python3 -m http.server` cannot set strong `Cache-Control` response headers; the static page includes meta no-cache hints. For production, serve via nginx with e.g. `Cache-Control: no-store` on `/kiosk/signboard/`.

Default config: [`config/display-signboard-256.json`](../config/display-signboard-256.json).

Override broker / site with a custom config:

```
http://localhost:8080/kiosk/signboard/?cursor=1&config=../../config/display-signboard-256.json
```

Publish sample counts for B2–B5:

```bash
node scripts/publish-signboard-demo.mjs
# once: node scripts/publish-signboard-demo.mjs --once
# stress (NOT for TB40 ops): node scripts/publish-signboard-demo.mjs --interval 2500
```

### Pi ops: publish interval vs display paint

| Piece | Default | Notes |
|-------|---------|-------|
| `publish-signboard-demo.mjs` | **30000 ms** | Older builds used **2500 ms**. If a 2.5s loop is still running on the Pi (`--interval 2500` or an old script), digits will look “irregular” unless the client coalesces. |
| Display client UI paint | **30000 ms** | `uiUpdateIntervalMs` in config, or `?uiInterval=30000`. MQTT may arrive faster; the board **coalesces** and paints digits at most every 30s (immediate once on first connect). |
| MQTT reconnect | 15s | Client backs off; retained floods no longer remount the board. |

**Never leave a 2.5s demo publisher aimed at production TB40** unless you are stress-testing — stop it (`Ctrl+C`) or use the 30s default.

## Point at Mosquitto WebSockets

Edit `broker.url` in the display config (or copy the JSON and pass `?config=`):

| Environment | Example `broker.url` |
|-------------|----------------------|
| Local Docker / `broker:node` | `ws://localhost:9001` |
| LAN Mosquitto host | `ws://192.168.x.x:9001` |
| TLS (when enabled) | `wss://broker.example:9001` |

The board is a **subscriber only**. Publishers (Node-RED, demo script) use MQTT TCP `:1883`; the browser uses WebSockets `:9001`.

## What it shows

| Level | Parking (`general`) | Handicapped icon (`disabled`) | EV (`ev`) |
|-------|---------------------|-------------------------------|-----------|
| B2 | yes | yes | yes |
| B3 | yes | yes | omitted |
| B4 | yes | yes | omitted |
| B5 | yes | yes | omitted |

Header: **Welcome to Standard Bank Baker Street** (no “Free Bays” title). Handicapped column uses the accessibility icon in navy (`#0a2a6b`), not “HC” text.

**Last-update clock** (top-left, `HH:mm:ss` local): prefers MQTT availability payload `ts` when present; otherwise wall clock at the moment the UI applies a coalesced paint (`uiUpdateIntervalMs`, default 30000). Updates in place with digits — not a page reload.

Wealth / special bays are ignored on this board.

## Topic map

Per level (retained):

```
pgs/{siteId}/levels/{levelId}/availability
```

Examples for `siteId: pgs-demo`:

- `pgs/pgs-demo/levels/B2/availability`
- `pgs/pgs-demo/levels/B3/availability`
- `pgs/pgs-demo/levels/B4/availability`
- `pgs/pgs-demo/levels/B5/availability`

Payload keys used here: `general`, `disabled`, optional `ev` (B2). See [mqtt-schema.md](mqtt-schema.md).

## Offline

Last-known counts stay on screen (memory + `localStorage`). A small amber dot appears when the WebSocket broker is unreachable.

## Pi hard-refresh

On the kiosk Chromium URL, after deploying this branch:

```
http://<pi-host>:8080/kiosk/signboard/?cursor=1
```

Hard-refresh so CSS/JS are not cached (`Ctrl+Shift+R`, or quit Chromium and relaunch the kiosk script). Confirm the fixed canvas is **256×144** (DevTools → element `.app` size, or page title `PGS Signboard 256×144`).

**Pi pull branch:** `cursor/tb40-signboard-compat-db75` (PR #8).

## Novastar TB40 (LED media player)

The signboard page is written for embedded WebViews that may not support ES modules. Canvas stays **256×144**; the player scales to the LED wall.

### Exact URL to program on the TB40

From the interim Pi on `172.17.9.0/24` (worker `pgs-display-pi`):

```
http://<PI_IP>:8080/kiosk/signboard/?cursor=1
```

Optional on-screen diagnostics:

```
http://<PI_IP>:8080/kiosk/signboard/?cursor=1&debug=1
```

Use **http** (not file://). Trailing path `/kiosk/signboard/` matters so relative `css/`, `js/`, `vendor/`, and `../../config/` resolve.

### TB40 checklist

1. **First paint without JS** — HTML shell shows header + B2–B5 placeholders (`--`). If the player shows a totally blank black frame, the URL/path or HTTP reachability is wrong, not MQTT.
2. **No ES modules** — scripts are classic (`vendor/mqtt.min.js` + `js/app.js`). Do not switch back to `type="module"`.
3. **`broker.url` must be reachable from the TB40** — the media player opens the WebSocket itself. `ws://localhost:9001` only works on the Pi. Prefer the Pi LAN address, e.g. `ws://172.17.9.x:9001`, in [`config/display-signboard-256.json`](../config/display-signboard-256.json). Mosquitto must listen on `0.0.0.0:9001` (or the LAN iface), not loopback-only.
4. **Config JSON** — fetched over HTTP from the same origin path (`../../config/display-signboard-256.json`). If it fails, the shell stays with dashes; open `?debug=1` to see the error strip.
5. **MQTT failure must not blank the board** — last UI / dashes stay; amber offline dot only after ~8s disconnect (no pulse / display:none).
5b. **UI paint coalesce** — digits refresh at most every **30000 ms** (`uiUpdateIntervalMs` / `?uiInterval=`), even if a demo publisher fires every 2.5s.
6. **CDN independence** — mqtt.js is vendored under `kiosk/signboard/vendor/` (no unpkg). Google Fonts are optional; system fallbacks keep text readable if fonts.googleapis.com is blocked.
7. **Debug strip** — `?debug=1` shows config URL, broker URL, and recent connect/subscribe/errors at the bottom of the board.
8. **Canvas** — logical size is **256×144** CSS pixels; TB40/LED player handles wall scaling. `html`/`body`/`.app` use `--board-w`/`--board-h` (256×144). Header gutters must not inflate nowrap title min-content past the canvas (`min-width: 0` + ellipsis); a prior symmetric `padding: 0 34px` pushed `scrollWidth` to ~303 and mis-scaled TB40.

### Likely blank-screen causes (historical)

| Cause | Symptom | Mitigation in this tree |
|-------|---------|-------------------------|
| `type="module"` unsupported | Completely blank | Classic scripts only |
| MQTT / WS fail before paint | Blank if render waited on connect | Shell in HTML; MQTT after paint |
| Modern JS (`?.`, `replaceAll`, …) | Parse error → blank | ES5-ish IIFE |
| Config fetch / CORS / wrong path | Blank or ERR only | Keep shell; `?debug=1` |
| `broker.url` = localhost | Counts stuck / offline | Use Pi LAN IP from TB40 |
| `file://` or wrong path | Blank / broken assets | `http://PI:8080/kiosk/signboard/` |
