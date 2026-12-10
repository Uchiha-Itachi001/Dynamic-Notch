// Run after npm run build, with Playwright and system Edge available.
import assert from "node:assert/strict";
import { readdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, sep } from "node:path";
import { fileURLToPath } from "node:url";

const { chromium } = createRequire(import.meta.url)("playwright");
const dist = fileURLToPath(new URL("../dist/", import.meta.url));
const files = new Map((await readdir(dist, { recursive: true })).map((file) =>
  ["/" + file.split(sep).join("/"), join(dist, file)]));
const origin = "http://tauri.localhost";
const browser = await chromium.launch({ channel: "msedge", headless: true });
try {
  for (const failures of [0, 1, 2]) {
    const context = await browser.newContext({ offline: true, serviceWorkers: "block" });
    const page = await context.newPage();
    const errors = [];
    const external = [];
    page.on("pageerror", error => errors.push(error.message));
    // WebView2 serves this origin from embedded files, even on a cold offline launch.
    await context.route("**/*", async route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) {
        external.push(url.hostname);
        return route.abort("internetdisconnected");
      }
      const file = files.get(url.pathname === "/" ? "/index.html" : url.pathname);
      return file ? route.fulfill({ path: file }) : route.fulfill({ status: 404 });
    });
    await page.addInitScript((failures) => {
      let callback = 0;
      window.__reads = 0;
      window.__regions = [];
      window.__autoStart = true;
      window.isTauri = true;
      window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
      window.__TAURI_INTERNALS__ = {
        transformCallback() { return ++callback; },
        unregisterCallback() {},
        async invoke(command, args) {
          switch (command) {
            case "load_notch_data":
              if (++window.__reads <= failures) throw new Error("Profile temporarily unavailable");
              return { notch_expand_on_hover: "false" };
            case "set_notch_region": window.__regions = args.regions; break;
            case "plugin:event|listen": return args.handler;
            case "get_bluetooth_devices": return [];
            case "get_auto_start_status": return window.__autoStart;
            case "set_auto_start": window.__autoStart = args.enabled; break;
            case "get_power_status": return { has_battery: true, battery_percent: 64, is_charging: false };
            case "get_system_metrics": return {
              cpu_percent: 10, gpu_percent: null, ram_percent: 20, used_ram_mb: 1024,
              net_type: navigator.onLine ? "wifi" : "disconnected",
              net_recv_formatted: "0 B/s", net_sent_formatted: "0 B/s",
            };
          }
          return null;
        },
      };
    }, failures);
    await page.goto(origin);
    assert.equal(await page.evaluate(() => navigator.onLine), false);
    if (failures === 2) {
      const retry = page.getByRole("button", { name: /Could not start Notch/ });
      await retry.waitFor();
      const bounds = await retry.boundingBox();
      const [region] = await page.evaluate(() => window.__regions);
      assert(region && Math.abs(region.x - bounds.x) < 1 && Math.abs(region.y - bounds.y) < 1
        && Math.abs(region.width - bounds.width) < 1 && Math.abs(region.height - bounds.height) < 1,
        "Retry must be visible and clickable inside the native window region");
      await retry.click();
    }
    await page.locator(".notch-surface").click();
    await page.getByRole("img", { name: "Offline", exact: true }).waitFor();
    await page.getByRole("img", { name: "64% battery", exact: true }).waitFor();
    assert.equal(await page.evaluate(() => window.__reads), failures + 1);
    await context.setOffline(false);
    await page.getByRole("img", { name: "Wi-Fi", exact: true }).waitFor();
    await context.setOffline(true);
    await page.goto(origin + "/#settings");
    await page.getByRole("heading", { name: "General Preferences" }).waitFor();
    const startup = page.getByRole("switch", { name: "Toggle Auto-Start" });
    await page.waitForFunction(() => document.querySelector('[aria-label="Toggle Auto-Start"]')?.classList.contains("settings-switch--active"));
    await startup.click();
    assert.equal(await page.evaluate(() => window.__autoStart), false);
    await startup.click();
    assert.equal(await page.evaluate(() => window.__autoStart), true);
    assert.deepEqual(external, []);
    assert.deepEqual(errors, []);
    await context.close();
    console.log(`Offline startup, reconnect and settings passed (${failures} initial storage failures)`);
  }
} finally {
  await browser.close();
}
