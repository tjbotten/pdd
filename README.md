# PGS Displays

Borderless Chromium-on-Pi parking bay availability kiosk driven by MQTT.

The Pi is a **subscriber/renderer only** — it never talks to the main database. Counts arrive over MQTT (WebSockets in the browser); labels, icons, level, and branding come from a per-display JSON config.

## Quick local demo

Requirements: Node 18+, a modern browser, and either **Docker** or a local **Mosquitto** install.

```bash
# 1. Install publisher dependency
npm install

# 2. Start Mosquitto (MQTT :1883 + WebSockets :9001)
docker compose up -d
# If Docker is unavailable:
#   mosquitto -c mosquitto/mosquitto.conf
# Or a tiny Node fallback: npm run broker:node

# 3. Serve the static kiosk + config (repo root)
python3 -m http.server 8080
# → http://localhost:8080/kiosk/?cursor=1

# 4. In another terminal, publish sample counts
npm run publish
```

Open the kiosk URL in a tall/narrow window (or DevTools device mode) to approximate the 55" portrait panel. Add `?cursor=1` while developing so the mouse stays visible.

You should see Level B1 rows update as the publisher wanders the counts. Stop the broker to verify the subtle offline indicator and last-known values.

### Screen switch stub

```bash
node scripts/publish-demo.mjs --once --screen welcome
node scripts/publish-demo.mjs --once --screen bay-counts
```

Or open `http://localhost:8080/kiosk/?screen=welcome`.

## Layouts

- **Portrait pillar (B1):** matches the client mockup — level header, GENERAL / DISABLED / EV / WEALTH rows, Standard Bank-style footer. Open `kiosk/`.
- **256×144 multi-level signboard (B2–B5):** fixed 256×144 CSS canvas (16:9; LED player scales) — Parking + handicapped on every level, EV only on B2. Open `kiosk/signboard/`. See [docs/signboard-256.md](docs/signboard-256.md).

```bash
# Signboard demo (same broker + static server as above)
npm run publish:signboard
# → http://localhost:8080/kiosk/signboard/?cursor=1
```

Point `broker.url` in [`config/display-signboard-256.json`](config/display-signboard-256.json) at Mosquitto WebSockets, e.g. `ws://192.168.1.10:9001`. (Filename kept for Pi default path; canvas is 256×144.)

**Novastar TB40:** use `http://<PI_IP>:8080/kiosk/signboard/?cursor=1` (add `&debug=1` for an on-screen log). Classic scripts + first-paint shell; digits coalesce to **30s** (`uiUpdateIntervalMs`). `broker.url` must be reachable **from the TB40** (e.g. `ws://172.17.9.x:9001`), not `localhost`. Stop any 2.5s `publish-signboard-demo` loop on the Pi. **Static flicker test (single-file HTML, no MQTT/JS/ext CSS):** `http://<PI_IP>:8080/kiosk/signboard/static.html` — watch stamp `STATIC-v2`. See [docs/signboard-256.md](docs/signboard-256.md#novastar-tb40-led-media-player).

## Docs

- [MQTT topic & payload schema](docs/mqtt-schema.md)
- [256×144 signboard run notes](docs/signboard-256.md)
- [Pi Chromium kiosk runbook](docs/pi-kiosk-runbook.md)
- Per-display config examples: [`config/display-b1.json`](config/display-b1.json), [`config/display-signboard-256.json`](config/display-signboard-256.json)

## Repo map

| Path | Role |
|------|------|
| `kiosk/` | Portrait bay-count Chromium kiosk |
| `kiosk/signboard/` | 256×144 multi-level LED/LCD board |
| `config/` | Per-display JSON (level(s), broker, topics, branding) |
| `mosquitto/` | Local demo broker config (WS enabled) |
| `scripts/publish-demo.mjs` | Sample B1 count publisher |
| `scripts/publish-signboard-demo.mjs` | Sample B2–B5 count publisher |
| `docker-compose.yml` | Local Mosquitto |

## Production notes

- Point `broker.url` at the shared LAN Mosquitto WebSocket listener (`wss://` when TLS is enabled).
- Auth, ACLs, TLS, and the DB→MQTT bridge are out of scope for this prototype.
- Alternate welcome/info screens are stubbed via config / MQTT `screen` topic; designs come later case by case.
