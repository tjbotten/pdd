#!/usr/bin/env node
/**
 * Demo publisher for the 256×144 multi-level signboard (B2–B5).
 *
 * Usage:
 *   node scripts/publish-signboard-demo.mjs
 *   node scripts/publish-signboard-demo.mjs --once
 *   node scripts/publish-signboard-demo.mjs --url mqtt://localhost:1883
 */

import mqtt from "mqtt";

const args = parseArgs(process.argv.slice(2));
const url = args.url || process.env.MQTT_URL || "mqtt://localhost:1883";
const siteId = args.site || "pgs-demo";
const once = Boolean(args.once);
// Default 30s to match the display client's UI coalesce. Rapid fire (e.g. 2500)
// still works for stress tests — the TB40 page ignores paint more often than uiUpdateIntervalMs.
const intervalMs = Number(args.interval || 30000);

const levels = [
  {
    id: "B2",
    state: { general: 42, disabled: 3, ev: 2 },
    ranges: {
      general: [20, 80, 3],
      disabled: [0, 10, 1],
      ev: [0, 8, 1],
    },
  },
  {
    id: "B3",
    state: { general: 88, disabled: 5 },
    ranges: {
      general: [40, 140, 4],
      disabled: [0, 12, 1],
    },
  },
  {
    id: "B4",
    state: { general: 112, disabled: 4 },
    ranges: {
      general: [50, 160, 4],
      disabled: [0, 12, 1],
    },
  },
  {
    id: "B5",
    state: { general: 67, disabled: 6 },
    ranges: {
      general: [30, 120, 3],
      disabled: [0, 14, 1],
    },
  },
];

const client = mqtt.connect(url, {
  clientId: `pgs-signboard-publisher-${Math.random().toString(16).slice(2, 8)}`,
  clean: true,
});

client.on("connect", () => {
  console.log(`Connected to ${url}`);
  publishAll();

  if (once) {
    setTimeout(() => shutdown(0), 500);
    return;
  }

  console.log(`Publishing B2–B5 availability every ${intervalMs}ms (Ctrl+C to stop)`);
  setInterval(tick, intervalMs);
});

client.on("error", (err) => {
  console.error("MQTT error:", err.message || err);
});

function tick() {
  for (const level of levels) {
    for (const [key, range] of Object.entries(level.ranges)) {
      const [min, max, step] = range;
      level.state[key] = wander(level.state[key], min, max, step);
    }
  }
  publishAll();
}

function publishAll() {
  for (const level of levels) {
    const topic = `pgs/${siteId}/levels/${level.id}/availability`;
    const payload = JSON.stringify({
      levelId: level.id,
      ts: new Date().toISOString(),
      ...level.state,
    });
    client.publish(topic, payload, { qos: 1, retain: true }, (err) => {
      if (err) console.error(err);
      else console.log(`${topic} → ${payload}`);
    });
  }
}

function wander(value, min, max, step) {
  const delta = Math.floor(Math.random() * (step * 2 + 1)) - step;
  return Math.min(max, Math.max(min, value + delta));
}

function shutdown(code) {
  client.end(false, {}, () => process.exit(code));
}

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--once") out.once = true;
    else if (a === "--url") out.url = argv[++i];
    else if (a === "--site") out.site = argv[++i];
    else if (a === "--interval") out.interval = argv[++i];
  }
  return out;
}
