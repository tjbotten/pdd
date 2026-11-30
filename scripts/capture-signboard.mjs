#!/usr/bin/env node
/**
 * Capture 256×144 signboard screenshots for demo evidence.
 * Optional: npm install --save-dev puppeteer
 */
import puppeteer from "puppeteer";
import { mkdir } from "node:fs/promises";
import path from "node:path";

const outDir = process.argv[2] || "/cursor/stores/self/media";
const base =
  process.env.SIGNBOARD_URL ||
  "http://127.0.0.1:8080/kiosk/signboard/?cursor=1";

await mkdir(outDir, { recursive: true });

const browser = await puppeteer.launch({
  headless: true,
  executablePath: process.env.CHROME_PATH || "/usr/local/bin/google-chrome",
  args: ["--no-sandbox", "--disable-setuid-sandbox", "--disable-dev-shm-usage"],
});

async function shot(name, url, waitMs = 2000) {
  const page = await browser.newPage();
  await page.setViewport({ width: 256, height: 144, deviceScaleFactor: 2 });
  await page.goto(url, { waitUntil: "networkidle2", timeout: 30000 });
  await page.waitForSelector(".board-grid .count", { timeout: 15000 });
  await new Promise((r) => setTimeout(r, waitMs));
  const file = path.join(outDir, name);
  await page.screenshot({ path: file, type: "png", clip: { x: 0, y: 0, width: 256, height: 144 } });
  console.log("wrote", file);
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
