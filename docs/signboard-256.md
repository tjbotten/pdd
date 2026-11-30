# 256×144 multi-level signboard

Compact advertising-style LED/LCD parking board for levels **B2–B5**. Fixed canvas **256×144** CSS pixels — not the 65" portrait Level B1 layout.

## Open locally

From the repo root (same static server as the portrait kiosk):

```bash
npm install
npm run broker:node          # or: docker compose up -d
python3 -m http.server 8080
```

Then open:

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

Header: **Welcome to Standard Bank Baker Street** (no “Free Bays” title). Handicapped column uses the accessibility icon in navy (`#1e4d9c`), not “HC” text.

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
