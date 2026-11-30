// Run with Vite on :1420 and Playwright installed (uses system Edge).
// NODE_PATH can point to the Codex bundled node_modules directory.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir } from "node:fs/promises";
const { chromium } = createRequire(import.meta.url)("playwright");
const browser = await chromium.launch({ channel: "msedge", headless: true });
const output = process.env.NOTCH_TEST_OUTPUT;
if (output) await mkdir(output, { recursive: true });

async function setup({ style = "island", media = false, mediaTitle = "A very long track title to check the compact player", bluetooth = false, hover = false, scale = 1, reducedMotion = "no-preference", settings = false } = {}) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: scale, reducedMotion });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(({ style, media, mediaTitle, bluetooth, hover }) => {
    localStorage.setItem("notch_display_style", style);
    localStorage.setItem("notch_expand_on_hover", JSON.stringify(hover));
    localStorage.setItem("notch_media_background", "plain");
    const callbacks = new Map();
    const events = new Map();
    let id = 0;
    let mediaPosition = 90;
    let mediaAnchor = performance.now();
    let mediaPlaying = true;
    let autoStart = false;
    const position = () => mediaPosition + (mediaPlaying ? (performance.now() - mediaAnchor) / 1000 : 0);
    window.isTauri = true;
    window.__regions = [];
    window.__settingsCommands = [];
    window.__pipAttention = { pointer: { x: 220, y: 170 }, caret: null, origin: { x: 0, y: 0 } };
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
        if (["broadcast_setting_change", "set_notch_hover_active", "set_auto_start", "exit_app", "open_windows_settings"].includes(command)) {
          window.__settingsCommands.push({ command, args });
        }
        if (command === "get_auto_start_status") return autoStart;
        if (command === "get_pip_attention") {
          const movedAt = window.__pipLastMouseMove;
          return structuredClone({
            ...window.__pipAttention,
            caret: args.includeCaret ? window.__pipAttention.caret : null,
            pointerIdleMs: typeof movedAt === "number" ? performance.now() - movedAt : undefined,
          });
        }
        if (command === "set_auto_start") autoStart = args.enabled;
        if (command === "media_toggle_play_pause") {
          mediaPosition = position();
          mediaAnchor = performance.now();
          mediaPlaying = !mediaPlaying;
        }
        if (command === "media_seek") {
          mediaPosition = args.positionSec;
          mediaAnchor = performance.now();
        }
        if (command === "get_bluetooth_devices") return bluetooth ? [{ id: "headphones", name: "Studio Headphones", connected: true, battery_percent: 86 }] : [];
        if (command === "get_media_session_info") return media ? {
          title: mediaTitle, artist: "Test Artist", is_playing: mediaPlaying, current_sec: Math.floor(position()), duration_sec: 240,
          album_art_base64: "data:image/svg+xml," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48"><rect width="48" height="48" fill="#24708b"/></svg>'),
        } : null;
        if (command === "get_system_metrics") return {
          cpu_percent: 12, ram_percent: 45, used_ram_mb: 7372, total_ram_mb: 16384, battery_percent: 100, has_battery: true, is_charging: true,
          net_recv_speed_bps: 2800000, net_sent_speed_bps: 9200, net_recv_formatted: "2.8 MB/s", net_sent_formatted: "9.2 KB/s", net_type: "wifi",
        };
        return null;
      },
    };
  }, { style, media, mediaTitle, bluetooth, hover });
  await page.goto(`http://localhost:1420${settings ? "/#settings" : ""}`);
  await page.waitForSelector(settings ? ".settings-window-container" : ".notch-surface");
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
  const preferences = await setup({ settings: true, hover: true });
  const settingsPage = preferences.page;
  const apply = async (name) => settingsPage.getByRole("button", { name, exact: true }).click();
  const selected = async (name) => assert.match(
    await settingsPage.getByRole("button", { name, exact: true }).getAttribute("class"), /--active/);
  await apply("The Notch");
  await selected("The Notch");
  await apply("Dynamic Island");
  await selected("Dynamic Island");
  const delay = settingsPage.getByRole("combobox", { name: /Idle companion/ });
  await delay.click();
  const menu = settingsPage.getByRole("listbox", { name: "Idle companion" });
  assert.equal(await menu.evaluate((list) => getComputedStyle(list).backgroundColor), "rgb(25, 30, 40)");
  assert.equal(await menu.getByRole("option").count(), 6);
  await menu.getByRole("option", { name: "15 seconds", exact: true }).click();
  assert.equal(await delay.textContent(), "15 seconds");
  await delay.press("ArrowDown");
  await delay.press("Escape");
  assert.equal(await delay.getAttribute("aria-expanded"), "false");
  await delay.press("Home");
  await delay.press("Enter");
  assert.equal(await delay.textContent(), "Off");
  const autoStart = settingsPage.getByRole("button", { name: "Toggle Auto-Start" });
  await autoStart.click();
  assert.match(await autoStart.getAttribute("class"), /--active/);
  await autoStart.click();
  assert.doesNotMatch(await autoStart.getAttribute("class"), /--active/);
  await apply("Hover & Peek");
  const hoverToggle = settingsPage.getByRole("button", { name: "Toggle Expand on Hover" });
  await hoverToggle.click();
  assert.doesNotMatch(await hoverToggle.getAttribute("class"), /--active/);
  await hoverToggle.click();
  await apply("Control");
  await selected("Control");
  await apply("Shift");
  await selected("Shift");
  await apply("Media & Island");
  for (const mode of ["Cover Blur", "Tint", "OLED Plain"]) {
    await apply(mode);
    await selected(mode);
  }
  await apply("Telemetry & Rings");
  await settingsPage.getByText("12% Load", { exact: true }).waitFor();
  await settingsPage.getByText("45% Utilized", { exact: true }).waitFor();
  await apply("About & Power");
  await apply("Quit Notch");
  await settingsPage.getByText("Windows Settings", { exact: true }).click();
  const calls = await settingsPage.evaluate(() => window.__settingsCommands);
  const sent = (command, fields) => assert(calls.some((call) =>
    call.command === command && Object.entries(fields).every(([key, value]) => call.args[key] === value)),
  `Missing ${command}: ${JSON.stringify(fields)}`);
  for (const [key, values] of Object.entries({
    displayStyle: ["notch", "island"], companionDelay: [15, 0], expandOnHover: [true, false],
    peekKey: ["Control", "Shift"], mediaBgMode: ["cover", "tint", "plain"],
  })) for (const value of values) sent("broadcast_setting_change", { key, value });
  for (const enabled of [true, false]) sent("set_auto_start", { enabled });
  for (const peekKey of ["Control", "Shift"]) sent("set_notch_hover_active", { hovered: false, peekKey });
  sent("exit_app", {});
  sent("open_windows_settings", {});
  const stored = await settingsPage.evaluate(() => Object.fromEntries(Object.entries(localStorage)));
  assert.equal(stored.notch_display_style, "island");
  assert.equal(stored.notch_companion_delay, "0");
  assert.equal(stored.notch_expand_on_hover, "true");
  assert.equal(stored.notch_peek_key, "Shift");
  assert.equal(stored.notch_media_background, "plain");
  assert.deepEqual(preferences.errors, []);
  await preferences.context.close();
  console.log("Settings: all five tabs, preferences, telemetry and native command wiring passed");

  for (const style of ["notch", "island"]) {
    const idle = await setup({ style });
    await idle.page.clock.install();
    await idle.page.evaluate(() => {
      let seed = 219;
      Math.random = () => {
        seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
        return seed / 2 ** 32;
      };
      window.__pipGestures = [];
      new MutationObserver((records) => {
        for (const record of records) for (const node of record.addedNodes) {
          if (!(node instanceof HTMLElement)) continue;
          const gesture = node.matches("[data-pip-action]") ? node : node.querySelector("[data-pip-action]");
          if (!gesture) continue;
          window.__pipGestures.push({
            action: gesture.dataset.pipAction,
            time: performance.now(),
            animation: getComputedStyle(gesture).animationName !== "none"
              || [...gesture.children].some((eye) => getComputedStyle(eye).animationName !== "none"),
          });
        }
      }).observe(document.body, { childList: true, subtree: true });
    });
    const setDelay = (value) => idle.page.evaluate((seconds) => {
      window.__emit("notch-settings-updated", { key: "companionDelay", value: seconds });
    }, value);
    await setDelay(15);
    await idle.page.clock.runFor(14000);
    assert.equal(await idle.page.locator(".idle-companion").count(), 0);
    await idle.page.clock.runFor(1800);
    const pip = idle.page.getByRole("img", { name: "Pip", exact: true });
    await pip.waitFor();
    assert.equal(await pip.getAttribute("data-gaze-source"), "mouse");
    const gazeX = () => pip.evaluate((face) => parseFloat(face.style.getPropertyValue("--pip-gaze-x")));
    assert(await gazeX() < -10, "Pip should look left toward the pointer");
    await idle.page.evaluate(() => { window.__pipAttention.caret = { x: 1040, y: 350 }; });
    await idle.page.clock.runFor(500);
    assert.equal(await pip.getAttribute("data-gaze-source"), "caret");
    assert(await gazeX() > 10, "Pip should look toward the caret when the mouse is still");
    await idle.page.evaluate(() => { window.__pipAttention.caret.x = 245; });
    await idle.page.clock.runFor(500);
    assert(await gazeX() < -10, "Pip should follow the caret as it moves");
    await idle.page.evaluate(() => {
      window.__pipAttention.pointer.x = 350;
      window.__pipAttention.caret = null;
    });
    await idle.page.clock.runFor(250);
    assert.equal(await pip.getAttribute("data-gaze-source"), "mouse");
    await idle.page.clock.runFor(35000);
    const gestures = await idle.page.evaluate(() => window.__pipGestures);
    assert(new Set(gestures.filter((gesture) => gesture.animation).map((gesture) => gesture.action)).size >= 3,
      "Pip must show several distinct animated gestures");
    assert(new Set(gestures.slice(1).map((gesture, i) => Math.round((gesture.time - gestures[i].time) / 50))).size >= 4,
      "Pip should leave varied pauses between gestures");
    await idle.page.clock.fastForward(23500);
    assert.equal(await idle.page.getByRole("img", { name: "Pip sleeping" }).count(), 0);
    await idle.page.clock.fastForward(2000);
    const asleep = idle.page.getByRole("img", { name: "Pip sleeping" });
    await asleep.waitFor();
    const eye = asleep.locator(".idle-companion-eye").first();
    const close = await eye.evaluate((element) => {
      const animation = element.getAnimations({ subtree: true }).find((item) => item.animationName === "pip-close-eye");
      if (!animation) return null;
      animation.pause();
      animation.currentTime = 0;
      const open = new DOMMatrix(getComputedStyle(element, "::before").transform).m22;
      animation.currentTime = 500;
      const narrowing = new DOMMatrix(getComputedStyle(element, "::before").transform).m22;
      animation.currentTime = 680;
      const closedOpacity = Number(getComputedStyle(element, "::before").opacity);
      animation.play();
      return { open, narrowing, closedOpacity, lid: getComputedStyle(element, "::after").animationName };
    });
    assert(close && close.open === 1 && close.narrowing > 0.1 && close.narrowing < 0.8
      && close.closedOpacity === 0 && close.lid === "pip-show-lid", "Pip must close its eyes gradually");
    const sleepZs = asleep.locator(".idle-companion-z");
    assert.deepEqual(await sleepZs.evaluateAll((letters) => letters.map((letter) => {
      const style = getComputedStyle(letter);
      return [style.animationName, style.animationDelay];
    })), [["pip-sleep-z", "0s"], ["pip-sleep-z", "-1s"], ["pip-sleep-z", "-2s"]]);
    await idle.page.emulateMedia({ reducedMotion: "reduce" });
    assert(await sleepZs.evaluateAll((letters) => letters.length === 3 && letters.every((letter) =>
      getComputedStyle(letter).animationName === "none" && Number(getComputedStyle(letter).opacity) > 0)));
    await idle.page.emulateMedia({ reducedMotion: "no-preference" });
    await idle.page.evaluate(() => { window.__pipAttention.pointer.x = 1000; });
    await idle.page.clock.runFor(250);
    await pip.waitFor();
    assert.equal(await idle.page.locator(".idle-companion-z").count(), 0);
    const wake = pip.locator('[data-waking="true"]');
    assert.equal(await wake.evaluate((face) => getComputedStyle(face).animationName), "pip-shake");
    assert(await gazeX() > 10);
    await idle.page.emulateMedia({ reducedMotion: "reduce" });
    assert(await pip.evaluate((face) => [...face.querySelectorAll("*")].every((el) => getComputedStyle(el).animationName === "none")));
    await setDelay(0);
    await idle.page.clock.runFor(16000);
    assert.equal(await idle.page.locator(".idle-companion").count(), 0);
    await idle.page.evaluate(() => { window.__pipLastMouseMove = performance.now(); });
    await setDelay(60);
    await idle.page.clock.runFor(59000);
    assert.equal(await idle.page.locator(".idle-companion").count(), 0);
    await idle.page.clock.runFor(1800);
    await asleep.waitFor();
    assert.equal(await pip.count(), 0, "the appearance delay must not add another minute to the native mouse clock");
    assert.deepEqual(idle.errors, []);
    await idle.context.close();
  }
  console.log("Idle companion: gaze, native one-minute sleep, smooth eyelids, animated Zs and wake passed in both styles");

  const morph = await setup({ style: "notch", media: true });
  const surface = morph.page.locator(".notch-surface");
  const phase = (name) => morph.page.locator(`[data-style-phase="${name}"]`).waitFor();
  for (const [style, y] of [["island", 9], ["notch", 0]]) {
    await morph.page.evaluate((value) => {
      window.__emit("notch-settings-updated", { key: "displayStyle", value });
    }, style);
    await phase("shrink");
    await phase("travel");
    const circle = await surface.boundingBox();
    assert(Math.abs(circle.width - 24) < 1 && Math.abs(circle.height - 24) < 1);
    await phase("expand");
    assert(Math.abs((await surface.boundingBox()).y - y) < 1);
    await phase("idle");
    assert((await surface.boundingBox()).width > 180);
    assert(await morph.page.locator(".notch-card-title").isVisible());
  }
  assert.deepEqual(morph.errors, []);
  await morph.context.close();
  console.log("Style switch: circle, travel and reveal passed in both directions");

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
    const gapCenter = await page.evaluate(() => {
      const art = document.querySelector(".notch-card-art").getBoundingClientRect();
      const wave = document.querySelector(".notch-equalizer-wave").getBoundingClientRect();
      const title = document.querySelector(".notch-card-title").getBoundingClientRect();
      return Math.abs((art.right + wave.left) / 2 - (title.left + title.right) / 2);
    });
    assert(gapCenter < 0.25, "compact title must be centered between cover and equalizer");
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
      bars.map((bar) => {
        const style = getComputedStyle(bar);
        return parseFloat(style.height) / parseFloat(style.getPropertyValue("--wave-max-height"));
      }));
    const emitLevel = async (level) => {
      await page.evaluate((peak) => {
        window.__audioTimer = setInterval(() => window.__emit("audio-output-bands", Array(5).fill(peak)), 33);
      }, level);
      await page.waitForFunction((peak) => {
        const bars = [...document.querySelectorAll(".notch-content-current .notch-wave-bar")];
        const paused = document.querySelector(".notch-equalizer-wave--paused");
        const expected = paused ? 0.18 : 0.18 + peak * 0.82;
        return bars.length === 5 && bars.every((bar) => {
          const style = getComputedStyle(bar);
          return Math.abs(parseFloat(style.height) / parseFloat(style.getPropertyValue("--wave-max-height")) - expected) < 0.01;
        });
      }, level);
      const heights = await waveHeights();
      await page.evaluate(() => clearInterval(window.__audioTimer));
      return heights;
    };
    const quiet = await emitLevel(0.04);
    const barColumns = () => page.locator(".notch-content-current .notch-wave-bar").evaluateAll(
      (bars) => bars.map((bar) => {
        const { x, y, width, height } = bar.getBoundingClientRect();
        return { x, width, centerY: y + height / 2, radius: getComputedStyle(bar).borderRadius };
      })
    );
    const quietColumns = await barColumns();
    const loud = await emitLevel(0.81);
    const loudColumns = await barColumns();
    assert(loudColumns.every((bar, i) => bar.x === quietColumns[i].x && bar.width === quietColumns[i].width
      && Math.abs(bar.centerY - quietColumns[i].centerY) < 0.05 && bar.radius === "999px"),
    "bars must stay centered with rounded ends as their heights change");
    assert(loud.every((height, i) => height > quiet[i] + 0.3), "bars must follow actual audio levels");
    await page.waitForFunction(() => {
      const bars = [...document.querySelectorAll(".notch-content-current .notch-wave-bar")];
      return bars.length === 5 && bars.every((bar) => {
        const style = getComputedStyle(bar);
        return Math.abs(parseFloat(style.height) / parseFloat(style.getPropertyValue("--wave-max-height")) - 0.18) < 0.01;
      });
    }, undefined, { timeout: 2000 });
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

  for (const reducedMotion of ["no-preference", "reduce"]) {
    const clock = await setup({ media: true, mediaTitle: "Darshana", reducedMotion });
    const p = clock.page;
    await p.locator(".notch-surface").click();
    await p.waitForTimeout(600);
    const sampleClock = (ms) => p.evaluate((duration) => new Promise(resolve => {
      const fill = document.querySelector(".notch-scrubber-fill");
      const thumb = document.querySelector(".notch-scrubber-thumb");
      const frames = [];
      const started = performance.now();
      const sample = () => {
        const trailEnd = fill.getBoundingClientRect().right;
        const marker = thumb.getBoundingClientRect();
        frames.push({ time: performance.now(), ratio: new DOMMatrix(getComputedStyle(fill).transform).a,
          gap: Math.abs(trailEnd - (marker.left + marker.right) / 2) });
        if (performance.now() - started < duration) requestAnimationFrame(sample);
        else resolve(frames);
      };
      requestAnimationFrame(sample);
    }), ms);
    const frames = await sampleClock(1500);
    assert(frames.every(frame => frame.gap < 0.1), "the trail must end at the thumb on every frame");
    const moving = frames.slice(1).filter((frame, i) => frame.ratio > frames[i].ratio);
    assert(moving.length > (frames.length - 1) * 0.9, "timeline must advance every frame, not in timer steps");
    const advance = frames.at(-1).ratio - frames[0].ratio;
    const expected = (frames.at(-1).time - frames[0].time) / 1000 / 240;
    assert(Math.abs(advance - expected) < 0.0002, "timeline must follow elapsed playback time");
    await p.getByRole("button", { name: "Pause", exact: true }).click();
    const paused = await sampleClock(400);
    assert(paused.every(frame => Math.abs(frame.ratio - paused[0].ratio) < 0.000001), "pause must freeze the timeline");
    const track = await p.locator(".notch-scrubber-track").boundingBox();
    await p.mouse.click(track.x + track.width * 0.7, track.y + track.height / 2);
    const sought = await sampleClock(100);
    assert(Math.abs(sought[0].ratio - 0.7) < 0.005, "paused seek must update immediately");
    await p.getByRole("button", { name: "Play", exact: true }).click();
    const resumed = await sampleClock(500);
    assert(resumed.at(-1).ratio > sought[0].ratio, "resume must advance from the seek position");
    assert.deepEqual(clock.errors, []);
    await clock.context.close();
    console.log(`media timeline (${reducedMotion}): continuous clock, pause, seek and resume passed`);
  }
} finally {
  await browser.close();
}
