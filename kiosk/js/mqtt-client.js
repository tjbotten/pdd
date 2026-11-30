/**
 * Thin MQTT-over-WebSockets wrapper around mqtt.js (global `mqtt`).
 */

export function connectMqtt(config, handlers = {}) {
  const brokerUrl = config.broker?.url;
  if (!brokerUrl) {
    throw new Error("Missing broker.url in display config");
  }
  if (typeof mqtt === "undefined") {
    throw new Error("mqtt.js failed to load");
  }

  const clientId = `${config.broker.clientIdPrefix || "pgs-kiosk"}-${config.displayId || "anon"}-${Math.random().toString(16).slice(2, 8)}`;

  const options = {
    clientId,
    clean: true,
    reconnectPeriod: 3000,
    connectTimeout: 8000,
    protocolVersion: 4,
  };

  if (config.broker.username) {
    options.username = config.broker.username;
    options.password = config.broker.password || "";
  }

  const client = mqtt.connect(brokerUrl, options);
  let intentionalClose = false;

  client.on("connect", () => {
    handlers.onStatus?.(true);
    for (const topic of resolveSubscribeTopics(config)) {
      client.subscribe(topic, { qos: 1 }, (err) => {
        if (err) console.warn("Subscribe failed", topic, err);
      });
    }
  });

  client.on("reconnect", () => handlers.onStatus?.(false));
  client.on("close", () => {
    if (!intentionalClose) handlers.onStatus?.(false);
  });
  client.on("offline", () => handlers.onStatus?.(false));
  client.on("error", (err) => {
    console.warn("MQTT error", err?.message || err);
    handlers.onStatus?.(false);
  });

  client.on("message", (topic, payload) => {
    const text = payload.toString();
    let data = text;
    try {
      data = JSON.parse(text);
    } catch {
      // keep raw string
    }
    handlers.onMessage?.(topic, data, text);
  });

  return {
    client,
    disconnect() {
      intentionalClose = true;
      client.end(true);
    },
  };
}

/**
 * Resolve MQTT topics to subscribe.
 * Supports single-level `topics.availability` (string or string[]),
 * optional `topics.screen`, and multi-level boards via `levels[]` + `siteId`
 * → `pgs/{siteId}/levels/{levelId}/availability`.
 */
export function resolveSubscribeTopics(config) {
  const topics = new Set();

  const availability = config.topics?.availability;
  if (Array.isArray(availability)) {
    for (const topic of availability) {
      if (topic) topics.add(topic);
    }
  } else if (availability) {
    topics.add(availability);
  }

  if (config.topics?.screen) {
    topics.add(config.topics.screen);
  }

  if (config.siteId && Array.isArray(config.levels)) {
    for (const level of config.levels) {
      const levelId = level?.id;
      if (!levelId) continue;
      topics.add(`pgs/${config.siteId}/levels/${levelId}/availability`);
    }
  }

  return [...topics];
}

/** Parse level id from an availability topic path. */
export function levelIdFromAvailabilityTopic(topic) {
  const match = String(topic).match(/^pgs\/[^/]+\/levels\/([^/]+)\/availability$/);
  return match ? match[1] : null;
}
