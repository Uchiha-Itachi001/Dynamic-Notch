// Run with Vite on :1420 and Playwright installed (uses system Edge).
// NODE_PATH can point to the Codex bundled node_modules directory.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir } from "node:fs/promises";
const { chromium } = createRequire(import.meta.url)("playwright");
const browser = await chromium.launch({ channel: "msedge", headless: true });
const output = process.env.NOTCH_TEST_OUTPUT;
if (output) await mkdir(output, { recursive: true });

async function setup({ style = "island", media = false, bluetooth = false, hover = false, scale = 1, reducedMotion = "no-preference" } = {}) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: scale, reducedMotion });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(({ style, media, bluetooth, hover }) => {
    localStorage.setItem("notch_display_style", style);
    localStorage.setItem("notch_expand_on_hover", JSON.stringify(hover));
    localStorage.setItem("notch_media_background", "plain");
    const callbacks = new Map();
    const events = new Map();
    let id = 0;
    window.isTauri = true;
    window.__regions = [];
    window.__emit = (event, payload) => (events.get(event) ?? []).forEach((handler) => callbacks.get(handler)?.({ event, payload }));
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
    window.__TAURI_INTERNALS__ = {
      transformCallback(callback) { callbacks.set(++id, callback); return id; },
      unregisterCallback(callbackId) { callbacks.delete(callbackId); },
      async invoke(command, args = {}) {
        if (command === "plugin:event|listen") {
          events.set(args.event, [...(events.get(args.event) ?? []), args.handler]);
          return args.handler;
        }
        if (command === "plugin:event|unlisten") {
          events.set(args.event, (events.get(args.event) ?? []).filter((handler) => handler !== args.eventId));
        }
        if (command === "set_notch_region") window.__regions.push(args);
        if (command === "get_bluetooth_devices") return bluetooth ? [{ id: "headphones", name: "Studio Headphones", connected: true, battery_percent: 86 }] : [];
        if (command === "get_media_session_info") return media ? {
          title: "A very long track title to check the compact player", artist: "Test Artist", is_playing: true, current_sec: 90, duration_sec: 240,
          album_art_base64: "data:image/svg+xml," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48"><rect width="48" height="48" fill="#24708b"/></svg>'),
        } : null;
        if (command === "get_system_metrics") return {
          cpu_percent: 12, ram_percent: 45, used_ram_mb: 7372, total_ram_mb: 16384, battery_percent: 100, has_battery: true, is_charging: true,
          net_recv_speed_bps: 2800000, net_sent_speed_bps: 9200, net_recv_formatted: "2.8 MB/s", net_sent_formatted: "9.2 KB/s", net_type: "wifi",
        };
        return null;
      },
    };
  }, { style, media, bluetooth, hover });
  await page.goto("http://localhost:1420");
  await page.waitForSelector(".notch-surface");
  await page.waitForTimeout(600);
  return { context, page, errors };
}

async function bounds(page) {
  return page.locator(".notch-surface").boundingBox();
}

async function sampleTransition(page, action) {
  await page.evaluate(() => {
    const surface = document.querySelector(".notch-surface");
    window.__originalSurface = surface;
    window.__samples = [];
    window.__sampling = true;
    const art = surface.querySelector(".notch-card-art");
    const title = surface.querySelector(".notch-card-title");
    const wave = surface.querySelector(".notch-equalizer-wave");
    const sample = () => {
      const r = surface.getBoundingClientRect();
      window.__samples.push({ time: performance.now(), width: r.width, height: r.height, connected: surface.isConnected,
        mediaConnected: !art || (art.isConnected && title.isConnected && wave.isConnected),
        artWidth: art?.getBoundingClientRect().width,
        titleSize: title ? parseFloat(getComputedStyle(title).fontSize) : null,
        waveX: wave?.getBoundingClientRect().x,
      });
      if (window.__sampling) requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  });
  await action();
  await page.waitForTimeout(600);
  const samples = await page.evaluate(() => { window.__sampling = false; return window.__samples; });
  assert(samples.every((sample) => sample.connected), "surface was replaced during expansion");
  assert(new Set(samples.map((sample) => Math.round(sample.width))).size >= 4, JSON.stringify({ samples, css: await page.locator(".notch-surface").evaluate(el => ({ transition: getComputedStyle(el).transition, cls: el.className })) }));
  for (let i = 1; i < samples.length; i++) {
    // A busy desktop can skip several frames; only compare adjacent rendered frames.
    if (samples[i].time - samples[i - 1].time < 40) {
      assert(Math.abs(samples[i].width - samples[i - 1].width) < 100, "surface snapped between widths");
    }
  }
  return samples;
}

try {
  for (const style of ["notch", "island"]) {
    const { context, page, errors } = await setup({ style, scale: 1.5 });
    const compact = await bounds(page);
    assert(compact.width <= 136 && compact.height <= 30);
    if (output) await page.screenshot({ path: `${output}/${style}-idle.png`, clip: { x: 400, y: 0, width: 480, height: 200 } });
    const expansion = await sampleTransition(page, () => page.locator(".notch-surface").click());
    const expanded = await bounds(page);
    assert.equal(expanded.width, 348);
    assert.equal(expanded.height, 156);
    const peakWidth = Math.max(...expansion.map((frame) => frame.width));
    assert(peakWidth > expanded.width + 1 && peakWidth < expanded.width + 16, "expansion should overshoot gently and settle");
    assert.equal(await page.locator(".island-backdrop").count(), 0);
    assert.equal(await page.getByRole("button", { name: "Calendar", exact: true }).count(), 1);
    const regions = await page.evaluate(() => window.__regions.at(-1));
    assert.equal(regions.scaleFactor, 1.5);
    assert.equal(regions.regions.length, 1);
    assert.equal(regions.regions[0].width, expanded.width);
    assert.equal(regions.regions[0].height, expanded.height);
    assert.equal(regions.regions[0].bottomRadius, 30);
    assert.equal(regions.regions[0].earSize, style === "notch" ? 18 : 0);
    assert(await page.evaluate(() => window.__regions.some(({ regions }) => regions[0]?.width > 349)), "native interaction region must follow the bounce");
    if (output) await page.screenshot({ path: `${output}/${style}-dashboard.png`, clip: { x: 400, y: 0, width: 480, height: 200 } });
    await page.getByRole("button", { name: "Calendar", exact: true }).click();
    await page.waitForTimeout(600);
    assert.equal((await bounds(page)).width, 304);
    assert.equal(await page.locator(".calendar-day").count(), 42);
    if (output) await page.screenshot({ path: `${output}/${style}-calendar.png`, clip: { x: 400, y: 0, width: 480, height: 200 } });
    const collapse = await sampleTransition(page, () => page.keyboard.press("Escape"));
    assert(Math.min(...collapse.map((frame) => frame.width)) < 135, "collapse should also settle with a spring");
    assert.equal((await bounds(page)).width, 136);
    assert.deepEqual(errors, []);
    await context.close();
    console.log(`${style}: compact, continuous expand/collapse, dashboard, calendar and DPI payload passed`);
  }

  for (const style of ["notch", "island"]) for (const bluetooth of [false, true]) {
    const { context, page, errors } = await setup({ style, media: true, bluetooth });
    assert((await bounds(page)).width <= 196);
    if (bluetooth) assert.equal(await page.locator("[data-notch-surface]").count(), 2);
    const mediaFrames = await sampleTransition(page, () => page.locator(".notch-surface").click());
    assert(mediaFrames.every((frame) => frame.mediaConnected), "media elements must stay mounted during expansion");
    assert(mediaFrames.some((frame) => frame.artWidth > 25 && frame.artWidth < 46), "cover must grow with the surface");
    assert(mediaFrames.some((frame) => frame.titleSize > 11.2 && frame.titleSize < 13.4), "title must resize with the surface");
    assert(new Set(mediaFrames.map((frame) => Math.round(frame.waveX))).size >= 4, "equalizer must translate with the surface");
    assert.equal((await bounds(page)).height, 152);
    assert(await page.getByRole("button", { name: "Pause", exact: true }).isVisible());
    assert(await page.getByRole("button", { name: "Next", exact: true }).isVisible());
    const waveHeights = () => page.locator(".notch-content-current .notch-wave-bar").evaluateAll((bars) =>
      bars.map((bar) => new DOMMatrix(getComputedStyle(bar).transform).m22));
    const emitLevel = async (level) => {
      await page.evaluate((peak) => {
        window.__audioTimer = setInterval(() => window.__emit("audio-output-level", peak), 33);
      }, level);
      await page.waitForFunction((peak) => {
        const bars = [...document.querySelectorAll(".notch-content-current .notch-wave-bar")];
        const paused = document.querySelector(".notch-equalizer-wave--paused");
        const expected = paused || peak < 0.002 ? 0.18 : 0.18 + Math.sqrt(peak) * 0.82;
        return bars.length === 5 && bars.every(bar => Math.abs(new DOMMatrix(getComputedStyle(bar).transform).m22 - expected) < 0.01);
      }, level);
      const heights = await waveHeights();
      await page.evaluate(() => clearInterval(window.__audioTimer));
      return heights;
    };
    const quiet = await emitLevel(0.04);
    const loud = await emitLevel(0.81);
    assert(loud.every((height, i) => height > quiet[i] + 0.3), "bars must follow actual audio levels");
    await page.waitForTimeout(320);
    assert((await waveHeights()).every((height) => Math.abs(height - 0.18) < 0.01), "stale audio must settle");
    await page.getByRole("button", { name: "Pause", exact: true }).click();
    assert((await emitLevel(1)).every((height) => Math.abs(height - 0.18) < 0.01), "paused media must stay still");
    await page.getByRole("button", { name: "Play", exact: true }).click();
    assert((await emitLevel(0)).every((height) => Math.abs(height - 0.18) < 0.01), "silence must stay still");
    if (output) await page.screenshot({ path: `${output}/island-media.png`, clip: { x: 400, y: 0, width: 480, height: 200 } });
    await page.evaluate(() => window.__emit("notch-peek-changed", true));
    assert(await page.locator(".dynamic-notch-wrapper--peek-through").count());
    await page.evaluate(() => window.__emit("notch-peek-changed", false));
    const collapseFrames = await sampleTransition(page, () => page.evaluate(() => window.__emit("notch-outside-pointer-down", null)));
    assert(collapseFrames.every((frame) => frame.mediaConnected), "media elements must stay mounted during collapse");
    assert(collapseFrames.some((frame) => frame.artWidth > 25 && frame.artWidth < 46), "cover must shrink with the surface");
    assert.equal(await page.getByRole("button", { name: "Pause", exact: true }).count(), 0, "collapsed controls must be inaccessible");
    assert((await bounds(page)).width <= 196, JSON.stringify({ bounds: await bounds(page), className: await page.locator(".notch-surface").getAttribute("class"), errors }));
    if (output) await page.screenshot({ path: `${output}/${style}-media-compact-${bluetooth}.png`, clip: { x: 400, y: 0, width: 480, height: 200 } });
    await page.evaluate(() => { window.__mediaArt = document.querySelector(".notch-card-art"); document.querySelector(".notch-surface").click(); });
    await page.waitForTimeout(80);
    await page.keyboard.press("Escape");
    await page.waitForTimeout(80);
    await page.evaluate(() => document.querySelector(".notch-surface").click());
    await page.waitForTimeout(600);
    assert(await page.evaluate(() => window.__mediaArt === document.querySelector(".notch-card-art")), "rapid reversal must preserve the cover");
    assert.equal((await bounds(page)).width, 348);
    assert.equal(await page.locator(".notch-content-outgoing").count(), 0, "media reversals must not leave duplicate content");
    assert.deepEqual(errors, []);
    await context.close();
    console.log(`${style} media (bluetooth=${bluetooth}): shared header, audio levels, controls, Peek and dismissal passed`);
  }

  const dual = await setup({ bluetooth: true });
  assert.equal(await dual.page.locator("[data-notch-surface]").count(), 2);
  const clock = await dual.page.locator(".notch-compact-clock-widget").boundingBox();
  const battery = await dual.page.locator(".notch-compact-battery-widget").boundingBox();
  assert(clock.x + clock.width + 4 <= battery.x, "clock and battery must not crowd each other");
  const pair = await dual.page.evaluate(() => window.__regions.at(-1).regions);
  assert(pair[1].x > pair[0].x + pair[0].width, "split gap must stay outside both native regions");
  await dual.page.locator(".notch-split-secondary").click();
  await dual.page.waitForTimeout(600);
  assert.equal((await bounds(dual.page)).width, 300);
  assert.equal((await bounds(dual.page)).height, 72);
  assert(await dual.page.getByText("Studio Headphones", { exact: true }).isVisible());
  assert.deepEqual(dual.errors, []);
  await dual.context.close();
  console.log("Bluetooth only: clock/battery spacing, split gap and device card passed");

  const { context, page, errors } = await setup({ hover: true });
  await page.locator(".notch-surface").hover();
  await page.waitForTimeout(150);
  await page.mouse.move(100, 300);
  await page.waitForTimeout(100);
  await page.mouse.move(640, 25);
  await page.waitForTimeout(550);
  assert.equal((await bounds(page)).width, 348, "rapid re-entry should cancel pending collapse");
  await page.mouse.move(100, 300);
  await page.waitForTimeout(850);
  assert.equal((await bounds(page)).width, 136);
  await page.evaluate(() => window.__emit("download-updated", { active: true, filename: "long-file-name.zip", downloaded_bytes: 1000, total_bytes: 5000, speed_bps: 100 }));
  await page.waitForTimeout(600);
  assert.equal((await bounds(page)).width, 310);
  assert.equal((await bounds(page)).height, 56);
  assert.deepEqual(errors, []);
  await context.close();
  console.log("hover: rapid re-entry, collapse and content-sized download OSD passed");

  const reduced = await setup({ reducedMotion: "reduce" });
  await reduced.page.locator(".notch-surface").click();
  await reduced.page.waitForTimeout(60);
  assert.equal((await bounds(reduced.page)).width, 348);
  assert.deepEqual(reduced.errors, []);
  await reduced.context.close();
  console.log("reduced motion: immediate final layout passed");

  const reducedMedia = await setup({ media: true, reducedMotion: "reduce" });
  await reducedMedia.page.locator(".notch-surface").click();
  await reducedMedia.page.waitForTimeout(60);
  assert.equal((await reducedMedia.page.locator(".notch-card-art").boundingBox()).width, 48);
  assert(await reducedMedia.page.getByRole("button", { name: "Pause", exact: true }).isVisible());
  await reducedMedia.page.keyboard.press("Escape");
  await reducedMedia.page.waitForTimeout(60);
  assert.equal((await reducedMedia.page.locator(".notch-card-art").boundingBox()).width, 23);
  assert.deepEqual(reducedMedia.errors, []);
  await reducedMedia.context.close();
  console.log("reduced motion media: immediate cover and controls passed");
} finally {
  await browser.close();
}
