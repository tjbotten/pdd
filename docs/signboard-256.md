# 2560×1440 multi-level signboard

Advertising-style LED/LCD parking board for levels **B2–B5**. Fixed canvas **2560×1440** CSS pixels (16:9; ~10× the earlier 256×144 prototype) — not the 65" portrait Level B1 layout.

Config filename `display-signboard-256.json` is kept so existing Pi `?config=` / default paths keep working; the file targets **2560×1440**. Optional `boardWidth` / `boardHeight` (or `board: "WxH"`) override the CSS defaults.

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

Default config: [`config/display-signboard-256.json`](../config/display-signboard-256.json).

Override broker / site with a custom config:

```
http://localhost:8080/kiosk/signboard/?cursor=1&config=../../config/display-signboard-256.json
```

Publish sample counts for B2–B5:

```bash
node scripts/publish-signboard-demo.mjs
# once: node scripts/publish-signboard-demo.mjs --once
```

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

Hard-refresh so CSS/JS are not cached (`Ctrl+Shift+R`, or quit Chromium and relaunch the kiosk script). Confirm the fixed canvas is **2560×1440** (DevTools → element `.app` size, or page title `PGS Signboard 2560×1440`).
