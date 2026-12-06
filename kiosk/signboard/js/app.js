/**
 * 2560×1440 multi-level parking signboard (B2–B5).
 * Reuses shared MQTT client; layout is independent of the portrait B1 kiosk.
 * Canvas size comes from CSS defaults, overridden by config.board / boardWidth / boardHeight.
 */

import {
  connectMqtt,
  levelIdFromAvailabilityTopic,
} from "../../js/mqtt-client.js";
import { iconSvg } from "../../js/icons.js";

const STORAGE_KEY = "pgs-signboard-last-counts";
const DEFAULT_BOARD_W = 2560;
const DEFAULT_BOARD_H = 1440;
const params = new URLSearchParams(window.location.search);
/** Same path the Pi already uses — file targets 2560×1440; name kept for compatibility. */
const configUrl = params.get("config") || "../../config/display-signboard-256.json";

if (params.has("cursor")) {
  document.body.classList.add("debug-cursor");
}

const boardRoot = document.getElementById("board-root");
const offlineEl = document.getElementById("offline-indicator");

let config = null;
/** @type {Record<string, Record<string, number>>} */
let countsByLevel = {};

async function main() {
  config = await loadConfig(configUrl);
  applyBoardSize(config);
  countsByLevel = loadLastCounts(config);
  renderBoard();
  setOffline(true);

  try {
    connectMqtt(config, {
      onStatus: (online) => setOffline(!online),
      onMessage: handleMessage,
    });
  } catch (err) {
    console.error(err);
    setOffline(true);
  }
}

async function loadConfig(url) {
  const res = await fetch(url, { cache: "no-store" });
  if (!res.ok) throw new Error(`Failed to load config: ${url} (${res.status})`);
  return res.json();
}

/**
 * Resolve canvas CSS pixels from config.
 * Prefers boardWidth/boardHeight; else parses board like "2560x1440".
 */
function resolveBoardSize(cfg) {
  let w = Number(cfg?.boardWidth);
  let h = Number(cfg?.boardHeight);
  if ((!Number.isFinite(w) || w <= 0 || !Number.isFinite(h) || h <= 0) && typeof cfg?.board === "string") {
    const m = /^(\d+)\s*[x×]\s*(\d+)$/i.exec(cfg.board.trim());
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
  const { width, height } = resolveBoardSize(cfg);
  const root = document.documentElement;
  root.style.setProperty("--board-w", `${width}px`);
  root.style.setProperty("--board-h", `${height}px`);
  const vp = document.querySelector('meta[name="viewport"]');
  if (vp) {
    vp.setAttribute(
      "content",
      `width=${width}, height=${height}, initial-scale=1, maximum-scale=1, user-scalable=no`
    );
  }
  document.title = `PGS Signboard ${width}×${height}`;
}

function loadLastCounts(cfg) {
  const defaults = cloneDefaults(cfg.defaults);
  try {
    const raw = localStorage.getItem(storageKey(cfg));
    if (!raw) return defaults;
    const parsed = JSON.parse(raw);
    return mergeLevelCounts(defaults, parsed);
  } catch {
    return defaults;
  }
}

function cloneDefaults(defaults) {
  const out = {};
  if (!defaults || typeof defaults !== "object") return out;
  for (const [levelId, values] of Object.entries(defaults)) {
    out[levelId] = { ...(values || {}) };
  }
  return out;
}

function mergeLevelCounts(base, incoming) {
  const out = cloneDefaults(base);
  if (!incoming || typeof incoming !== "object") return out;
  for (const [levelId, values] of Object.entries(incoming)) {
    if (!values || typeof values !== "object") continue;
    out[levelId] = { ...(out[levelId] || {}), ...values };
  }
  return out;
}

function persistCounts(cfg, next) {
  try {
    localStorage.setItem(storageKey(cfg), JSON.stringify(next));
  } catch {
    // ignore quota / private mode
  }
}

function storageKey(cfg) {
  return `${STORAGE_KEY}:${cfg.displayId || "signboard-256"}`;
}

function setOffline(isOffline) {
  if (!offlineEl) return;
  offlineEl.hidden = !isOffline;
}

function handleMessage(topic, data) {
  if (!config) return;
  const levelId = levelIdFromAvailabilityTopic(topic);
  if (!levelId) return;
  if (!config.levels?.some((level) => level.id === levelId)) return;
  applyAvailability(levelId, data);
}

function applyAvailability(levelId, data) {
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    console.warn("Ignoring non-object availability payload", data);
    return;
  }

  const source =
    data.counts && typeof data.counts === "object" && !Array.isArray(data.counts)
      ? { ...data, ...data.counts }
      : data;

  const prev = { ...(countsByLevel[levelId] || {}) };
  const next = { ...prev };
  const changed = new Set();

  for (const bay of config.bayTypes || []) {
    if (!Object.prototype.hasOwnProperty.call(source, bay.id)) continue;
    const n = Number(source[bay.id]);
    if (!Number.isFinite(n)) continue;
    const value = Math.max(0, Math.floor(n));
    if (next[bay.id] !== value) {
      next[bay.id] = value;
      changed.add(bay.id);
    }
  }

  countsByLevel = {
    ...countsByLevel,
    [levelId]: next,
  };
  persistCounts(config, countsByLevel);

  if (changed.size) {
    updateLevelCounts(levelId, next, changed);
  }
}

function padCount(value, width) {
  const n = Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0;
  return String(n).padStart(width ?? 2, "0");
}

function levelShowsEv(level) {
  return Boolean(level?.showEv);
}

function renderColHead(bay) {
  const title = escapeAttr(bay.hint || bay.label || bay.id);
  const color = bay.color || "currentColor";
  if (bay.icon) {
    return `<div class="col-head col-head-icon" data-bay="${escapeAttr(bay.id)}" title="${title}" style="color:${escapeAttr(color)}"><span class="col-head-glyph" aria-label="${escapeAttr(bay.label || bay.id)}">${iconSvg(bay.icon, color)}</span></div>`;
  }
  return `<div class="col-head" data-bay="${escapeAttr(bay.id)}" title="${title}" style="color:${escapeAttr(color)}">${escapeHtml(bay.label)}</div>`;
}

function renderBoard() {
  const levels = config.levels || [];
  const bayTypes = config.bayTypes || [];
  const title = escapeHtml(
    config.title || "Welcome to Standard Bank Baker Street"
  );

  const heads = bayTypes.map(renderColHead).join("");

  const rows = levels
    .map((level) => {
      const levelCounts = countsByLevel[level.id] || {};
      const cells = bayTypes
        .map((bay) => {
          const show =
            bay.id !== "ev" || levelShowsEv(level);
          if (!show) {
            return `<div class="cell is-empty" data-level="${escapeAttr(level.id)}" data-bay="${escapeAttr(bay.id)}" aria-hidden="true"><span class="count"></span></div>`;
          }
          return `<div class="cell" data-level="${escapeAttr(level.id)}" data-bay="${escapeAttr(bay.id)}"><span class="count" data-count-for="${escapeAttr(level.id)}:${escapeAttr(bay.id)}" style="color:${escapeAttr(bay.color)}">${padCount(levelCounts[bay.id], bay.pad)}</span></div>`;
        })
        .join("");

      return `
        <div class="level-label">${escapeHtml(level.label || level.id)}</div>
        ${cells}`;
    })
    .join("");

  boardRoot.innerHTML = `
    <section class="board" aria-label="Multi-level parking availability">
      <header class="board-header">
        <h1 class="board-title">${title}</h1>
      </header>
      <div class="board-grid">
        <div class="corner" aria-hidden="true"></div>
        ${heads}
        ${rows}
      </div>
    </section>`;
}

function updateLevelCounts(levelId, levelCounts, changedIds) {
  for (const bay of config.bayTypes || []) {
    const el = boardRoot.querySelector(`[data-count-for="${cssEscape(levelId)}:${cssEscape(bay.id)}"]`);
    if (!el) continue;
    const next = padCount(levelCounts[bay.id], bay.pad);
    if (el.textContent === next) continue;
    el.textContent = next;
    if (!changedIds || changedIds.has(bay.id)) {
      el.classList.remove("updated");
      void el.offsetWidth;
      el.classList.add("updated");
      window.setTimeout(() => el.classList.remove("updated"), 200);
    }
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
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function escapeAttr(value) {
  return escapeHtml(value).replaceAll("'", "&#39;");
}

window.PGSSignboard = {
  getCounts: () => structuredClone(countsByLevel),
  getConfig: () => config,
};

main().catch((err) => {
  console.error(err);
  boardRoot.innerHTML = `<section class="board"><h1 class="board-title">ERR</h1><p style="font-size:100px;padding:80px;color:#ff8080">${escapeHtml(String(err.message || err))}</p></section>`;
});
