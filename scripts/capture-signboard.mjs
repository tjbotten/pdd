#!/usr/bin/env node
/**
 * Capture 256×144 signboard screenshots for demo evidence.
 * Optional: npm install --save-dev puppeteer
 * Tip: SIGNBOARD_DPR=2 for a 512×288 preview PNG.
 */
import puppeteer from "puppeteer";
import { mkdir } from "node:fs/promises";
import path from "node:path";

const outDir = process.argv[2] || "/cursor/stores/self/media";
const base =
  process.env.SIGNBOARD_URL ||
  "http://127.0.0.1:8080/kiosk/signboard/?cursor=1";
const BOARD_W = 256;
const BOARD_H = 144;
/** Use 1× for native canvas; set SIGNBOARD_DPR=2 for a 2× scaled preview PNG. */
const DPR = Number(process.env.SIGNBOARD_DPR || 1);

await mkdir(outDir, { recursive: true });

const browser = await puppeteer.launch({
  headless: true,
  executablePath: process.env.CHROME_PATH || "/usr/local/bin/google-chrome",
  args: ["--no-sandbox", "--disable-setuid-sandbox", "--disable-dev-shm-usage"],
});

async function shot(name, url, waitMs = 2000) {
  const page = await browser.newPage();
  await page.setViewport({
    width: BOARD_W,
    height: BOARD_H,
    deviceScaleFactor: DPR,
  });
  await page.goto(url, { waitUntil: "networkidle2", timeout: 30000 });
  await page.waitForSelector(".board-grid .count", { timeout: 15000 });
  await new Promise((r) => setTimeout(r, waitMs));
  const size = await page.$eval(".app", (el) => ({
    width: el.offsetWidth,
    height: el.offsetHeight,
  }));
  if (size.width !== BOARD_W || size.height !== BOARD_H) {
    console.warn(
      `unexpected .app size ${size.width}×${size.height} (expected ${BOARD_W}×${BOARD_H})`
    );
  }
  const file = path.join(outDir, name);
  await page.screenshot({
    path: file,
    type: "png",
    clip: { x: 0, y: 0, width: BOARD_W, height: BOARD_H },
  });
  console.log("wrote", file, `(app ${size.width}×${size.height}, dpr ${DPR})`);
  await page.close();
  return file;
}

try {
  await shot("signboard-256-initial.png", base, 1500);
  await shot("signboard-256-live-mqtt.png", base, 4000);
  await shot(
    "signboard-256-offline.png",
    "http://127.0.0.1:8080/kiosk/signboard/?cursor=1&config=../../config/display-signboard-256-offline-demo.json",
    3000
  );
} finally {
  await browser.close();
}
