/**
 * 256×144 multi-level parking signboard (B2–B5).
 * Classic (non-module) script for Novastar TB40 / embedded WebViews.
 * First paint comes from index.html shell; this script upgrades counts + MQTT.
 * Avoids ES modules, optional chaining, replaceAll, structuredClone.
 */
(function (global) {
  "use strict";

  var STORAGE_KEY = "pgs-signboard-last-counts";
  var DEFAULT_BOARD_W = 256;
  var DEFAULT_BOARD_H = 144;
  var DEFAULT_TITLE = "Welcome to Standard Bank Baker Street";
  /** Digits on screen refresh at most this often (MQTT may arrive faster). */
  var DEFAULT_UI_MIN_INTERVAL_MS = 30000;
  var OFFLINE_GRACE_MS = 8000;

  if (typeof Number.isFinite !== "function") {
    Number.isFinite = function (n) {
      return typeof n === "number" && isFinite(n);
    };
  }

  /** Minimal query helpers — avoid depending solely on URLSearchParams. */
  function queryHas(name) {
    var q = String(window.location.search || "");
    return (
      q.indexOf("?" + name + "=") !== -1 ||
      q.indexOf("&" + name + "=") !== -1 ||
      q.indexOf("?" + name) !== -1 ||
      q.indexOf("&" + name) !== -1
    );
  }

  function queryGet(name) {
    if (typeof URLSearchParams !== "undefined") {
      try {
        var v = new URLSearchParams(window.location.search).get(name);
        if (v != null) return v;
      } catch (e) {
        /* fall through */
      }
    }
    var re = new RegExp("[?&]" + name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "=([^&]*)");
    var m = re.exec(window.location.search || "");
    return m ? decodeURIComponent(m[1].replace(/\+/g, " ")) : null;
  }

  /** Same path the Pi already uses — canvas is 256×144; config filename kept for compatibility. */
  var configUrl = queryGet("config") || "../../config/display-signboard-256.json";
  var debugEnabled = queryHas("debug");
  var uiMinIntervalMs = parseUiInterval(queryGet("uiInterval"));

  if (queryHas("cursor")) {
    document.body.classList.add("debug-cursor");
  }
  if (debugEnabled) {
    document.body.classList.add("debug-on");
  }

  var boardRoot = document.getElementById("board-root");
  var offlineEl = document.getElementById("offline-indicator");
  var lastUpdateEl = document.getElementById("last-update");
  var debugEl = document.getElementById("debug-strip");

  var config = null;
  /** @type {Record<string, Record<string, number>>} */
  var countsByLevel = {};
  var mqttHandle = null;
  var debugLines = [];
  /** Cached digit nodes — never rebuild chrome on telemetry. */
  var countEls = {};
  var persistTimer = null;
  var lastMqttOnline = null;
  var boardHydrated = false;
  var lastUiPaintAt = 0;
  var uiPaintTimer = null;
  var uiPaintPending = false;
  /** First MQTT-driven paint after connect bypasses the 30s cap once. */
  var mqttFirstPaintPending = true;
  var offlineTimer = null;
  var offlineVisible = false;
  /** Newest MQTT availability `ts` (ms) seen since boot; preferred for the clock. */
  var latestPayloadTsMs = null;

  function parseUiInterval(raw) {
    var n = Number(raw);
    if (!Number.isFinite(n) || n < 0) return DEFAULT_UI_MIN_INTERVAL_MS;
    return Math.floor(n);
  }

  function resolveUiInterval(cfg) {
    if (queryGet("uiInterval") != null && queryGet("uiInterval") !== "") {
      return uiMinIntervalMs;
    }
    var fromCfg = cfg && cfg.uiUpdateIntervalMs;
    var n = Number(fromCfg);
    if (Number.isFinite(n) && n >= 0) return Math.floor(n);
    return DEFAULT_UI_MIN_INTERVAL_MS;
  }

  function debugLog(msg, level) {
    var line = String(msg || "");
    var entry = {
      t: new Date().toISOString().slice(11, 19),
      level: level || "info",
      msg: line,
    };
    debugLines.push(entry);
    if (debugLines.length > 40) debugLines.shift();
    if (typeof console !== "undefined") {
      if (level === "error") console.error("[signboard]", line);
      else if (level === "warn") console.warn("[signboard]", line);
      else console.log("[signboard]", line);
    }
    renderDebugStrip();
  }

  function renderDebugStrip() {
    if (!debugEl) return;
    if (!debugEnabled) {
      debugEl.hidden = true;
      return;
    }
    debugEl.hidden = false;
    var html = [];
    html.push('<div class="debug-strip-inner">');
    html.push('<strong>TB40 debug</strong> · ');
    html.push(escapeHtml(configUrl));
    if (config && config.broker && config.broker.url) {
      html.push(" · broker ");
      html.push(escapeHtml(config.broker.url));
    }
    html.push('<ul class="debug-log">');
    for (var i = Math.max(0, debugLines.length - 12); i < debugLines.length; i++) {
      var e = debugLines[i];
      html.push(
        '<li class="debug-' +
          escapeAttr(e.level) +
          '"><span class="debug-t">' +
          escapeHtml(e.t) +
          "</span> " +
          escapeHtml(e.msg) +
          "</li>"
      );
    }
    html.push("</ul></div>");
    debugEl.innerHTML = html.join("");
  }

  /* ---------- icons (inlined; no ES imports) ---------- */

  function iconSvg(name, color) {
    var stroke = color || "currentColor";
    if (name === "car") {
      return (
        '<svg viewBox="0 0 64 64" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">' +
        '<path d="M16 40h32l-3.5-12.5a6 6 0 0 0-5.7-4.5H25.2a6 6 0 0 0-5.7 4.5L16 40Z" stroke="' +
        stroke +
        '" stroke-width="3.5" stroke-linejoin="round"/>' +
        '<path d="M20 28h24" stroke="' +
        stroke +
        '" stroke-width="3" stroke-linecap="round"/>' +
        '<circle cx="22" cy="44" r="4.5" stroke="' +
        stroke +
        '" stroke-width="3"/>' +
        '<circle cx="42" cy="44" r="4.5" stroke="' +
        stroke +
        '" stroke-width="3"/>' +
        '<path d="M26 22c2.2-3.5 4.8-5 6-5s3.8 1.5 6 5" stroke="' +
        stroke +
        '" stroke-width="3" stroke-linecap="round"/>' +
        '<path d="M28 34h8" stroke="' +
        stroke +
        '" stroke-width="2.5" stroke-linecap="round"/>' +
        "</svg>"
      );
    }
    if (name === "accessibility") {
      return (
        '<svg viewBox="0 0 64 64" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">' +
        '<circle cx="32" cy="14" r="5.5" fill="' +
        stroke +
        '"/>' +
        '<path d="M22 26h20" stroke="' +
        stroke +
        '" stroke-width="4" stroke-linecap="round"/>' +
        '<path d="M32 26v10l-8 16" stroke="' +
        stroke +
        '" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/>' +
        '<path d="M32 36l10 8" stroke="' +
        stroke +
        '" stroke-width="4" stroke-linecap="round"/>' +
        '<path d="M20 48c2.5 6 7 9 12 9s9.5-3 12-9" stroke="' +
        stroke +
        '" stroke-width="4" stroke-linecap="round"/>' +
        "</svg>"
      );
    }
    if (name === "ev") {
      return (
        '<svg viewBox="0 0 64 64" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">' +
        '<rect x="18" y="12" width="22" height="36" rx="3" stroke="' +
        stroke +
        '" stroke-width="3.5"/>' +
        '<path d="M26 22h6l-4 10h6l-8 14 2-10h-6l4-14Z" fill="' +
        stroke +
        '"/>' +
        '<path d="M40 20h6a4 4 0 0 1 4 4v10" stroke="' +
        stroke +
        '" stroke-width="3.5" stroke-linecap="round"/>' +
        '<circle cx="50" cy="38" r="3.5" fill="' +
        stroke +
        '"/>' +
        '<path d="M24 52h10" stroke="' +
        stroke +
        '" stroke-width="3.5" stroke-linecap="round"/>' +
        "</svg>"
      );
    }
    return "";
  }

  /* ---------- MQTT helpers (classic; uses global mqtt from vendor) ---------- */

  function resolveSubscribeTopics(cfg) {
    var topics = {};
    var add = function (t) {
      if (t) topics[t] = true;
    };

    var availability = cfg.topics && cfg.topics.availability;
    if (Array.isArray(availability)) {
      for (var i = 0; i < availability.length; i++) add(availability[i]);
    } else if (availability) {
      add(availability);
    }

    if (cfg.topics && cfg.topics.screen) add(cfg.topics.screen);

    if (cfg.siteId && Array.isArray(cfg.levels)) {
      for (var j = 0; j < cfg.levels.length; j++) {
        var level = cfg.levels[j];
        var levelId = level && level.id;
        if (!levelId) continue;
        add("pgs/" + cfg.siteId + "/levels/" + levelId + "/availability");
      }
    }

    var out = [];
    for (var key in topics) {
      if (Object.prototype.hasOwnProperty.call(topics, key)) out.push(key);
    }
    return out;
  }

  function levelIdFromAvailabilityTopic(topic) {
    var match = String(topic).match(/^pgs\/[^/]+\/levels\/([^/]+)\/availability$/);
    return match ? match[1] : null;
  }

  function connectMqtt(cfg, handlers) {
    handlers = handlers || {};
    var brokerUrl = cfg.broker && cfg.broker.url;
    if (!brokerUrl) {
      throw new Error("Missing broker.url in display config");
    }
    if (typeof mqtt === "undefined") {
      throw new Error("mqtt.js failed to load (vendor/mqtt.min.js)");
    }

    var prefix = (cfg.broker && cfg.broker.clientIdPrefix) || "pgs-kiosk";
    var displayId = cfg.displayId || "anon";
    var clientId =
      prefix + "-" + displayId + "-" + Math.random().toString(16).slice(2, 8);

    var options = {
      clientId: clientId,
      clean: true,
      // Slow reconnect — 3s + retained floods looked like irregular blanking on TB40.
      reconnectPeriod: 15000,
      connectTimeout: 10000,
      protocolVersion: 4,
    };

    if (cfg.broker && cfg.broker.username) {
      options.username = cfg.broker.username;
      options.password = cfg.broker.password || "";
    }

    var client = mqtt.connect(brokerUrl, options);
    var intentionalClose = false;

    client.on("connect", function (connack) {
      var isSessionPresent = connack && connack.sessionPresent;
      if (lastMqttOnline !== true) {
        debugLog("MQTT connected " + brokerUrl);
        lastMqttOnline = true;
      }
      // Allow one immediate digit paint after (re)connect, then 30s coalesce.
      mqttFirstPaintPending = true;
      if (handlers.onStatus) handlers.onStatus(true);
      var list = resolveSubscribeTopics(cfg);
      for (var i = 0; i < list.length; i++) {
        (function (topic) {
          client.subscribe(topic, { qos: 0 }, function (err) {
            if (err) {
              debugLog("Subscribe failed " + topic + ": " + err, "warn");
            }
          });
        })(list[i]);
      }
      if (isSessionPresent) {
        /* retained may still arrive; coalesce handles storms */
      }
    });

    client.on("reconnect", function () {
      if (lastMqttOnline !== false) {
        debugLog("MQTT reconnecting…", "warn");
        lastMqttOnline = false;
      }
      if (handlers.onStatus) handlers.onStatus(false);
    });
    client.on("close", function () {
      if (!intentionalClose) {
        if (lastMqttOnline !== false) {
          debugLog("MQTT closed", "warn");
          lastMqttOnline = false;
        }
        if (handlers.onStatus) handlers.onStatus(false);
      }
    });
    client.on("offline", function () {
      if (lastMqttOnline !== false) {
        debugLog("MQTT offline", "warn");
        lastMqttOnline = false;
      }
      if (handlers.onStatus) handlers.onStatus(false);
    });
    client.on("error", function (err) {
      var msg = err && err.message ? err.message : String(err);
      debugLog("MQTT error: " + msg, "error");
      lastMqttOnline = false;
      if (handlers.onStatus) handlers.onStatus(false);
    });

    client.on("message", function (topic, payload) {
      var text = payload.toString();
      var data = text;
      try {
        data = JSON.parse(text);
      } catch (e) {
        // keep raw string
      }
      if (handlers.onMessage) handlers.onMessage(topic, data, text);
    });

    return {
      client: client,
      disconnect: function () {
        intentionalClose = true;
        client.end(true);
      },
    };
  }

  /* ---------- config / counts ---------- */

  function loadConfig(url) {
    return fetch(url, { cache: "no-store" }).then(function (res) {
      if (!res.ok) {
        throw new Error("Failed to load config: " + url + " (" + res.status + ")");
      }
      return res.json();
    });
  }

  function resolveBoardSize(cfg) {
    var w = Number(cfg && cfg.boardWidth);
    var h = Number(cfg && cfg.boardHeight);
    if (
      (!Number.isFinite(w) || w <= 0 || !Number.isFinite(h) || h <= 0) &&
      cfg &&
      typeof cfg.board === "string"
    ) {
      var m = /^(\d+)\s*[x×]\s*(\d+)$/i.exec(cfg.board.trim());
      if (m) {
        w = Number(m[1]);
        h = Number(m[2]);
      }
    }
    return {
      width: Number.isFinite(w) && w > 0 ? Math.floor(w) : DEFAULT_BOARD_W,
      height: Number.isFinite(h) && h > 0 ? Math.floor(h) : DEFAULT_BOARD_H,
    };
  }

  function applyBoardSize(cfg) {
    var size = resolveBoardSize(cfg);
    var root = document.documentElement;
    root.style.setProperty("--board-w", size.width + "px");
    root.style.setProperty("--board-h", size.height + "px");
    var vp = document.querySelector('meta[name="viewport"]');
    if (vp) {
      vp.setAttribute(
        "content",
        "width=" +
          size.width +
          ", height=" +
          size.height +
          ", initial-scale=1, maximum-scale=1, user-scalable=no"
      );
    }
    document.title = "PGS Signboard " + size.width + "\u00d7" + size.height;
  }

  function storageKey(cfg) {
    return STORAGE_KEY + ":" + ((cfg && cfg.displayId) || "signboard-256");
  }

  function cloneDefaults(defaults) {
    var out = {};
    if (!defaults || typeof defaults !== "object") return out;
    var levelIds = Object.keys(defaults);
    for (var i = 0; i < levelIds.length; i++) {
      var levelId = levelIds[i];
      var values = defaults[levelId] || {};
      var copy = {};
      var keys = Object.keys(values);
      for (var j = 0; j < keys.length; j++) {
        copy[keys[j]] = values[keys[j]];
      }
      out[levelId] = copy;
    }
    return out;
  }

  function mergeLevelCounts(base, incoming) {
    var out = cloneDefaults(base);
    if (!incoming || typeof incoming !== "object") return out;
    var levelIds = Object.keys(incoming);
    for (var i = 0; i < levelIds.length; i++) {
      var levelId = levelIds[i];
      var values = incoming[levelId];
      if (!values || typeof values !== "object") continue;
      var merged = {};
      var prev = out[levelId] || {};
      var pk = Object.keys(prev);
      for (var a = 0; a < pk.length; a++) merged[pk[a]] = prev[pk[a]];
      var ik = Object.keys(values);
      for (var b = 0; b < ik.length; b++) merged[ik[b]] = values[ik[b]];
      out[levelId] = merged;
    }
    return out;
  }

  function loadLastCounts(cfg) {
    var defaults = cloneDefaults(cfg && cfg.defaults);
    try {
      var raw = localStorage.getItem(storageKey(cfg));
      if (!raw) return defaults;
      var parsed = JSON.parse(raw);
      return mergeLevelCounts(defaults, parsed);
    } catch (e) {
      return defaults;
    }
  }

  function persistCounts(cfg, next) {
    // Debounce disk writes — telemetry can tick every ~2.5s for all levels.
    if (persistTimer) {
      window.clearTimeout(persistTimer);
    }
    persistTimer = window.setTimeout(function () {
      persistTimer = null;
      try {
        localStorage.setItem(storageKey(cfg), JSON.stringify(next));
      } catch (e) {
        // ignore quota / private mode
      }
    }, 750);
  }

  function showOfflineDot(show) {
    if (!offlineEl) return;
    // Class + visibility only — never display:none / opacity pulse on TB40.
    offlineEl.removeAttribute("hidden");
    if (show) offlineEl.classList.add("is-visible");
    else offlineEl.classList.remove("is-visible");
    offlineVisible = !!show;
  }

  function setOffline(isOffline) {
    if (!offlineEl) return;
    if (!isOffline) {
      if (offlineTimer) {
        window.clearTimeout(offlineTimer);
        offlineTimer = null;
      }
      if (offlineVisible) showOfflineDot(false);
      return;
    }
    // Grace period — brief reconnect flaps must not flash the indicator.
    if (offlineTimer || offlineVisible) return;
    offlineTimer = window.setTimeout(function () {
      offlineTimer = null;
      showOfflineDot(true);
    }, OFFLINE_GRACE_MS);
  }

  function handleMessage(topic, data) {
    if (!config) return;
    var levelId = levelIdFromAvailabilityTopic(topic);
    if (!levelId) return;
    var levels = config.levels || [];
    var known = false;
    for (var i = 0; i < levels.length; i++) {
      if (levels[i].id === levelId) {
        known = true;
        break;
      }
    }
    if (!known) return;
    applyAvailability(levelId, data);
  }

  /** Parse availability payload `ts` (ISO string or unix sec/ms) → ms, or null. */
  function parsePayloadTs(data) {
    if (!data || data.ts == null || data.ts === "") return null;
    var raw = data.ts;
    if (typeof raw === "number") {
      if (!Number.isFinite(raw)) return null;
      return raw < 1e12 ? Math.floor(raw * 1000) : Math.floor(raw);
    }
    var parsed = Date.parse(String(raw));
    return Number.isFinite(parsed) ? parsed : null;
  }

  function pad2(n) {
    return n < 10 ? "0" + n : String(n);
  }

  /** Short local clock for 256×144: HH:mm:ss */
  function formatClockLocal(ms) {
    var d = new Date(ms);
    if (!Number.isFinite(d.getTime())) return "--:--";
    return pad2(d.getHours()) + ":" + pad2(d.getMinutes()) + ":" + pad2(d.getSeconds());
  }

  /** In-place text only — never remount chrome. */
  function paintLastUpdate(ms) {
    if (!lastUpdateEl) return;
    var next = formatClockLocal(ms);
    if (lastUpdateEl.textContent === next) return;
    lastUpdateEl.textContent = next;
  }

  /**
   * Merge telemetry into memory only. Screen digits update via requestUiPaint
   * (≤1 paint / uiMinIntervalMs after the first connect flush).
   */
  function applyAvailability(levelId, data) {
    if (!data || typeof data !== "object" || Array.isArray(data)) {
      return;
    }

    var source = data;
    if (data.counts && typeof data.counts === "object" && !Array.isArray(data.counts)) {
      source = {};
      var dk = Object.keys(data);
      for (var i = 0; i < dk.length; i++) source[dk[i]] = data[dk[i]];
      var ck = Object.keys(data.counts);
      for (var j = 0; j < ck.length; j++) source[ck[j]] = data.counts[ck[j]];
    }

    var tsMs = parsePayloadTs(data);
    var tsNewer = false;
    if (tsMs != null && (latestPayloadTsMs == null || tsMs > latestPayloadTsMs)) {
      latestPayloadTsMs = tsMs;
      tsNewer = true;
    }

    var prev = countsByLevel[levelId] || {};
    var next = {};
    var pk = Object.keys(prev);
    for (var a = 0; a < pk.length; a++) next[pk[a]] = prev[pk[a]];

    var changed = false;
    var bayTypes = config.bayTypes || [];
    for (var b = 0; b < bayTypes.length; b++) {
      var bay = bayTypes[b];
      if (!Object.prototype.hasOwnProperty.call(source, bay.id)) continue;
      var n = Number(source[bay.id]);
      if (!Number.isFinite(n)) continue;
      var value = Math.max(0, Math.floor(n));
      if (next[bay.id] !== value) {
        next[bay.id] = value;
        changed = true;
      }
    }

    if (!changed && !tsNewer) return;

    if (changed) {
      var updated = {};
      var existingLevels = Object.keys(countsByLevel);
      for (var e = 0; e < existingLevels.length; e++) {
        updated[existingLevels[e]] = countsByLevel[existingLevels[e]];
      }
      updated[levelId] = next;
      countsByLevel = updated;
      persistCounts(config, countsByLevel);
    }
    requestUiPaint(changed ? "mqtt" : "mqtt-ts");
  }

  function requestUiPaint(reason) {
    uiPaintPending = true;
    // First MQTT flush after connect (counts and/or payload ts) bypasses the 30s cap once.
    if (
      mqttFirstPaintPending &&
      reason &&
      String(reason).indexOf("mqtt") === 0
    ) {
      mqttFirstPaintPending = false;
      flushUiPaint("first-connect");
      return;
    }
    var now = Date.now();
    var elapsed = now - lastUiPaintAt;
    if (lastUiPaintAt === 0 || elapsed >= uiMinIntervalMs) {
      flushUiPaint(reason || "interval");
      return;
    }
    if (!uiPaintTimer) {
      var wait = uiMinIntervalMs - elapsed;
      uiPaintTimer = window.setTimeout(function () {
        uiPaintTimer = null;
        flushUiPaint("coalesced");
      }, wait);
    }
  }

  function flushUiPaint(reason) {
    if (uiPaintTimer) {
      window.clearTimeout(uiPaintTimer);
      uiPaintTimer = null;
    }
    if (!uiPaintPending && reason !== "hydrate") return;
    uiPaintPending = false;
    lastUiPaintAt = Date.now();
    paintAllCounts();
    // Prefer newest MQTT payload ts; else wall clock when this coalesced paint applies.
    var clockMs =
      latestPayloadTsMs != null ? latestPayloadTsMs : lastUiPaintAt;
    paintLastUpdate(clockMs);
    if (debugEnabled && reason && reason !== "hydrate") {
      debugLog(
        "UI paint (" +
          reason +
          ") interval=" +
          uiMinIntervalMs +
          "ms · clock=" +
          formatClockLocal(clockMs) +
          (latestPayloadTsMs != null ? " (payload ts)" : " (wall)")
      );
    }
  }

  function padCount(value, width) {
    var n = Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0;
    var w = width == null ? 2 : width;
    var s = String(n);
    while (s.length < w) s = "0" + s;
    return s;
  }

  function levelShowsEv(level) {
    return !!(level && level.showEv);
  }

  function countKey(levelId, bayId) {
    return levelId + ":" + bayId;
  }

  function cacheCountEls() {
    countEls = {};
    if (!boardRoot) return;
    var nodes = boardRoot.querySelectorAll("[data-count-for]");
    for (var i = 0; i < nodes.length; i++) {
      var node = nodes[i];
      var key = node.getAttribute("data-count-for");
      if (key) countEls[key] = node;
    }
  }

  function boardStructureOk(cfg) {
    if (!boardRoot || !boardRoot.querySelector(".board-grid")) return false;
    if (!boardRoot.querySelector(".board-title")) return false;
    var levels = (cfg && cfg.levels) || [];
    var bayTypes = (cfg && cfg.bayTypes) || [];
    for (var i = 0; i < levels.length; i++) {
      var level = levels[i];
      for (var j = 0; j < bayTypes.length; j++) {
        var bay = bayTypes[j];
        var show = bay.id !== "ev" || levelShowsEv(level);
        if (!show) continue;
        if (
          !boardRoot.querySelector(
            '[data-count-for="' +
              cssEscape(level.id) +
              ":" +
              cssEscape(bay.id) +
              '"]'
          )
        ) {
          return false;
        }
      }
    }
    return true;
  }

  /**
   * Patch the HTML first-paint shell in place. Never clears innerHTML / remounts —
   * a missing node is skipped (chrome stays visible).
   */
  function hydrateBoard() {
    if (!boardRoot || !config) return;

    if (!boardStructureOk(config)) {
      debugLog(
        "Shell structure incomplete vs config — keeping existing chrome; digits may be partial",
        "warn"
      );
    }

    var titleEl = boardRoot.querySelector(".board-title");
    if (titleEl) {
      var nextTitle = config.title || DEFAULT_TITLE;
      if (titleEl.textContent !== nextTitle) {
        titleEl.textContent = nextTitle;
      }
    }
    cacheCountEls();
    uiPaintPending = true;
    flushUiPaint("hydrate");
    boardHydrated = true;
  }

  function paintAllCounts() {
    if (!config) return;
    var levels = config.levels || [];
    for (var i = 0; i < levels.length; i++) {
      var levelId = levels[i].id;
      updateLevelCounts(levelId, countsByLevel[levelId] || {});
    }
  }

  /** Update digit text only — never touch chrome / headers / icons. */
  function updateLevelCounts(levelId, levelCounts) {
    if (!config) return;
    var bayTypes = config.bayTypes || [];
    for (var i = 0; i < bayTypes.length; i++) {
      var bay = bayTypes[i];
      var key = countKey(levelId, bay.id);
      var el = countEls[key];
      if (!el && boardRoot) {
        el = boardRoot.querySelector(
          '[data-count-for="' + cssEscape(levelId) + ":" + cssEscape(bay.id) + '"]'
        );
        if (el) countEls[key] = el;
      }
      if (!el) continue;
      if (!Object.prototype.hasOwnProperty.call(levelCounts, bay.id)) continue;
      var next = padCount(levelCounts[bay.id], bay.pad);
      if (el.textContent === next) continue;
      // textContent only — no class toggles, no forced reflow, no scale/opacity
      el.textContent = next;
    }
  }

  function cssEscape(value) {
    if (typeof CSS !== "undefined" && typeof CSS.escape === "function") {
      return CSS.escape(value);
    }
    return String(value).replace(/["\\]/g, "\\$&");
  }

  function escapeHtml(value) {
    return String(value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function escapeAttr(value) {
    return escapeHtml(value).replace(/'/g, "&#39;");
  }

  function startMqttSafely() {
    // Do not blank/hide the board while connecting — only arm offline grace.
    setOffline(true);
    try {
      mqttHandle = connectMqtt(config, {
        onStatus: function (online) {
          setOffline(!online);
        },
        onMessage: handleMessage,
      });
    } catch (err) {
      var msg = err && err.message ? err.message : String(err);
      debugLog("MQTT start failed: " + msg + " — keeping last UI", "error");
      setOffline(true);
    }
  }

  function main() {
    debugLog("Boot classic signboard; config=" + configUrl);
    renderDebugStrip();

    return loadConfig(configUrl)
      .then(function (cfg) {
        config = cfg;
        uiMinIntervalMs = resolveUiInterval(config);
        applyBoardSize(config);
        countsByLevel = loadLastCounts(config);
        hydrateBoard();
        debugLog(
          "Config OK · levels=" +
            ((config.levels && config.levels.length) || 0) +
            " · broker=" +
            ((config.broker && config.broker.url) || "(missing)") +
            " · uiInterval=" +
            uiMinIntervalMs +
            "ms" +
            (boardHydrated ? " · hydrated in place" : "")
        );
        startMqttSafely();
      })
      .catch(function (err) {
        var msg = err && err.message ? err.message : String(err);
        debugLog("Config failed: " + msg + " — keeping HTML shell", "error");
        setOffline(true);
        // Keep the inlined first-paint shell (dashes) visible — never clear it.
      });
  }

  global.PGSSignboard = {
    getCounts: function () {
      try {
        return JSON.parse(JSON.stringify(countsByLevel));
      } catch (e) {
        return countsByLevel;
      }
    },
    getConfig: function () {
      return config;
    },
    getDebugLog: function () {
      return debugLines.slice();
    },
    getUiIntervalMs: function () {
      return uiMinIntervalMs;
    },
    getLastUpdateMs: function () {
      return latestPayloadTsMs;
    },
    forcePaint: function () {
      uiPaintPending = true;
      flushUiPaint("force");
    },
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", function () {
      main();
    });
  } else {
    main();
  }
})(typeof window !== "undefined" ? window : this);
