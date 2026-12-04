// Run with Vite on :1420 and Playwright installed (uses system Edge).
// NODE_PATH can point to the Codex bundled node_modules directory.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir } from "node:fs/promises";
const { chromium } = createRequire(import.meta.url)("playwright");
const browser = await chromium.launch({ channel: "msedge", headless: true });
const output = process.env.NOTCH_TEST_OUTPUT;
const baseUrl = process.env.NOTCH_TEST_URL || "http://localhost:1420";
if (output) await mkdir(output, { recursive: true });

async function setup({ style = "island", media = false, mediaBg = "plain", mediaTitle = "A very long track title to check the compact player", bluetooth = false, hover = false, scale = 1, reducedMotion = "no-preference", settings = false } = {}) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: scale, reducedMotion });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(({ style, media, mediaBg, mediaTitle, bluetooth, hover }) => {
    if (!localStorage.getItem("mock-native-data")) {
      localStorage.setItem("notch_display_style", style);
      localStorage.setItem("notch_expand_on_hover", JSON.stringify(hover));
      localStorage.setItem("notch_media_background", mediaBg);
    }
    const callbacks = new Map();
    const events = new Map();
    let id = 0;
    let mediaPosition = 90;
    let mediaAnchor = performance.now();
    let mediaPlaying = true;
    let autoStart = false;
    const position = () => mediaPosition + (mediaPlaying ? (performance.now() - mediaAnchor) / 1000 : 0);
    const mediaSample = (seconds = position()) => ({
      session_id: "test-player", title: mediaTitle, artist: "Test Artist", is_playing: mediaPlaying,
      can_seek: true, can_toggle_play_pause: true, current_sec: Math.floor(seconds), duration_sec: 240,
      album_art_base64: "data:image/svg+xml," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48"><rect width="48" height="48" fill="#24708b"/></svg>'),
    });
    window.isTauri = true;
    window.__regions = [];
    window.__settingsCommands = [];
    window.__volumeSteps = [];
    window.__seeks = [];
    window.__seekDelayMs = 0;
    window.__settledSeeks = 0;
    window.__bluetoothReads = 0;
    window.__powerStatus = { battery_percent: 100, has_battery: true, is_charging: true };
    window.__powerReads = 0;
    window.__equalizerChanges = [];
    window.__pipAttention = { pointer: { x: 220, y: 170 }, caret: null, origin: { x: 0, y: 0 } };
    window.__emit = (event, payload) => (events.get(event) ?? []).forEach((handler) => callbacks.get(handler)?.({ event, payload }));
    window.__reportMediaPosition = (seconds) => window.__emit("media-session-updated", mediaSample(seconds));
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
    window.__TAURI_INTERNALS__ = {
      transformCallback(callback) { callbacks.set(++id, callback); return id; },
      unregisterCallback(callbackId) { callbacks.delete(callbackId); },
      async invoke(command, args = {}) {
        if (command === "load_notch_data") {
          const saved = { ...args.legacy, ...JSON.parse(localStorage.getItem("mock-native-data") || "{}") };
          localStorage.setItem("mock-native-data", JSON.stringify(saved));
          return saved;
        }
        if (command === "update_notch_data") {
          const saved = JSON.parse(localStorage.getItem("mock-native-data") || "{}");
          for (const [key, value] of Object.entries(args.changes)) {
            if (value === null) delete saved[key];
            else saved[key] = value;
          }
          localStorage.setItem("mock-native-data", JSON.stringify(saved));
          return;
        }
        if (command === "plugin:event|listen") {
          events.set(args.event, [...(events.get(args.event) ?? []), args.handler]);
          return args.handler;
        }
        if (command === "plugin:event|unlisten") {
          events.set(args.event, (events.get(args.event) ?? []).filter((handler) => handler !== args.eventId));
        }
        if (command === "set_notch_region") {
          window.__regions.push(args);
          const region = args.regions[0];
          if (window.__rejectCompactRegion && region?.height === 30 && region.width < 150) {
            window.__rejectCompactRegion = false;
            window.__rejectedRegionIndex = window.__regions.length - 1;
            throw new Error("Transient region update failure");
          }
        }
        if (["broadcast_setting_change", "set_notch_hover_active", "set_auto_start", "exit_app", "open_windows_settings"].includes(command)) {
          window.__settingsCommands.push({ command, args });
        }
        if (command === "get_auto_start_status") return autoStart;
        if (command === "media_volume_up" || command === "media_volume_down") window.__volumeSteps.push(command);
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
          window.__seeks.push(args);
          if (window.__seekDelayMs) await new Promise((resolve) => setTimeout(resolve, window.__seekDelayMs));
          mediaPosition = args.positionSec;
          mediaAnchor = performance.now();
          window.__settledSeeks++;
        }
        if (command === "get_bluetooth_devices") {
          window.__bluetoothReads++;
          return bluetooth ? [{ id: "headphones", name: "Studio Headphones", connected: true, battery_percent: 86 }] : [];
        }
        if (command === "get_media_session_info") return media ? window.__mediaSessionOverride ?? mediaSample() : null;
        if (command === "get_power_status") {
          window.__powerReads++;
          return window.__powerStatus;
        }
        if (command === "set_equalizer_active") window.__equalizerChanges.push(args.active);
        if (command === "get_system_metrics") {
          if (window.__holdMetrics) await new Promise((resolve) => { window.__releaseMetrics = resolve; });
          return {
            cpu_percent: 12, ram_percent: 45, used_ram_mb: 7372, total_ram_mb: 16384, battery_percent: 100, has_battery: true, is_charging: true,
            net_recv_speed_bps: 2800000, net_sent_speed_bps: 9200, net_recv_formatted: "2.8 MB/s", net_sent_formatted: "9.2 KB/s", net_type: "wifi",
            gpu_percent: 37, ...window.__metricsOverride,
          };
        }
        return null;
      },
    };
  }, { style, media, mediaBg, mediaTitle, bluetooth, hover });
  await page.goto(new URL(settings ? "/#settings" : "/", baseUrl).href);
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

async function verifyPageSlide(page, destination, action) {
  await page.evaluate((destination) => {
    const shell = document.querySelector(".notch-surface");
    const previous = shell.querySelector(".notch-content-current");
    window.__pageFrames = [];
    window.__measurePage = true;
    const sample = () => {
      const current = shell.querySelector(".notch-content-current");
      if (current?.querySelector(destination)) {
        const { animationName, opacity } = getComputedStyle(current);
        window.__pageFrames.push({
          animationName,
          opacity: Number(opacity),
          shellConnected: shell.isConnected,
          departing: shell.querySelector(".notch-content-outgoing") === previous,
        });
      }
      if (window.__measurePage) requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
  }, destination);
  await action();
  await page.waitForTimeout(440);
  const frames = await page.evaluate(() => { window.__measurePage = false; return window.__pageFrames; });
  assert(frames.length > 1 && frames.some((frame) => frame.departing), "outgoing panel must stay mounted during the slide");
  assert(frames.every((frame) => frame.shellConnected && frame.animationName === "notch-tool-slide-in"
    && frame.opacity >= 0.34), `page must stay visible throughout the slide: ${JSON.stringify(frames)}`);
  assert.equal(frames.at(-1).opacity, 1, "destination must settle at full opacity");
  assert.equal(frames.at(-1).departing, false, "departing panel must be removed after the slide");
}

async function openToolsFromHome(page) {
  const mediaControls = page.locator(".notch-content-current .notch-card-controls-row");
  if (await mediaControls.isVisible()) {
    assert.deepEqual(await mediaControls.getByRole("button").evaluateAll(
      (buttons) => buttons.map((button) => button.getAttribute("aria-label")),
    ), ["Open Playing App", "Previous", "Pause", "Next", "Dashboard"]);
    await mediaControls.getByRole("button", { name: "Dashboard" }).click();
  }
  const nextPage = () => page.locator(".notch-surface").dispatchEvent("wheel", { deltaX: 75, bubbles: true });
  await verifyPageSlide(page, ".calendar-panel", nextPage);
  await verifyPageSlide(page, ".notch-focus-card", nextPage);
}

async function testNotchInteractions() {
  for (const style of ["notch", "island"]) {
    const toolsPage = await setup({ style, media: style === "island", mediaBg: "tint" });
    const p = toolsPage.page;
    const overlay = p.locator(".notch-surface");
    await p.clock.install();
    await overlay.dispatchEvent("wheel", { deltaX: 75, deltaY: 3, bubbles: true });
    await p.getByRole("button", { name: "Open focus timer" }).click();
    const focus = p.getByRole("region", { name: "Focus timer" });
    if (output) {
      await p.waitForTimeout(600);
      await p.screenshot({ path: `${output}/${style}-focus.png`, clip: { x: 400, y: 0, width: 480, height: 200 } });
    }
    await focus.getByRole("button", { name: "5 minutes", exact: true }).click();
    await focus.getByRole("button", { name: "Start focus" }).click();
    await p.clock.fastForward(62_000);
    const readout = focus.getByRole("timer");
    await focus.getByText("3:58", { exact: true }).waitFor();
    await focus.getByRole("button", { name: "Pause", exact: true }).click();
    const pausedAt = await readout.textContent();
    await p.clock.fastForward(20_000);
    assert.equal(await readout.textContent(), pausedAt, "paused focus time must stay fixed");
    await focus.getByRole("button", { name: "Resume" }).click();
    await p.keyboard.press("Escape");
    await p.getByRole("button", { name: "Open focus timer" }).waitFor();
    await p.clock.fastForward(2_000);
    await overlay.getByText("3:56", { exact: true }).waitFor();
    await overlay.dispatchEvent("wheel", { deltaX: 3, deltaY: -80, bubbles: true });
    await overlay.getByText(/^Volume \d+%$/).waitFor();
    assert.deepEqual(await p.evaluate(() => window.__volumeSteps), ["media_volume_up"]);
    await p.clock.fastForward(1_600);
    await p.waitForFunction((height) => Math.abs(document.querySelector(".notch-surface").getBoundingClientRect().height - height) < 0.2,
      style === "island" ? 30 : 26);

    const box = await overlay.boundingBox();
    const y = box.y + box.height / 2;
    await p.mouse.move(box.x + box.width - 20, y);
    await p.mouse.down();
    await p.mouse.move(box.x + 20, y, { steps: 6 });
    await p.mouse.up();
    await p.getByRole("button", { name: "Open quick capture" }).click();
    const capture = p.getByRole("region", { name: "Quick capture" });
    const editor = capture.getByRole("textbox", { name: "Capture text" });
    await editor.fill("Draft for tomorrow");
    await editor.press("Shift+End");
    assert.equal(await p.locator(".dynamic-notch-wrapper--peek-through").count(), 0);
    await capture.getByRole("button", { name: "Home", exact: true }).click();
    await openToolsFromHome(p);
    await verifyPageSlide(p, ".notch-capture-card", () => focus.getByRole("button", { name: "Quick capture", exact: true }).click());
    assert.equal(await editor.inputValue(), "Draft for tomorrow");
    if (output) await p.screenshot({ path: `${output}/${style}-capture.png`, clip: { x: 400, y: 0, width: 480, height: 200 } });
    await editor.press("Control+Enter");
    await capture.getByText("Saved on this PC.", { exact: true }).waitFor();
    await capture.getByRole("button", { name: "Saved (1)" }).click();
    await capture.getByText("Draft for tomorrow", { exact: true }).waitFor();
    await capture.getByRole("button", { name: "Remove capture" }).click();
    await capture.getByRole("button", { name: "Undo", exact: true }).click();
    await capture.getByText("Draft for tomorrow", { exact: true }).waitFor();
    await capture.getByRole("button", { name: "Write", exact: true }).click();
    await editor.fill("Keep this unfinished");
    await p.reload();
    await overlay.click();
    await openToolsFromHome(p);
    await focus.getByRole("button", { name: "Quick capture", exact: true }).click();
    assert.equal(await editor.inputValue(), "Keep this unfinished");
    await capture.getByRole("button", { name: "Saved (1)" }).click();
    await capture.getByText("Draft for tomorrow", { exact: true }).waitFor();
    await capture.getByRole("button", { name: "Home", exact: true }).click();
    await p.keyboard.press("Escape");
    await p.clock.fastForward(5 * 60_000);
    await overlay.getByText("Focus complete", { exact: true }).waitFor();
    await p.getByRole("button", { name: "Open focus timer" }).click();
    await focus.getByText("Session complete", { exact: true }).waitFor();
    await focus.getByRole("button", { name: "Reset focus timer" }).click();
    await focus.getByRole("button", { name: "Start focus" }).waitFor();
    assert.deepEqual(toolsPage.errors, []);
    await toolsPage.context.close();
  }
  console.log("Notch tools: both swipes, volume, timer pause/reload/completion, and local captures passed");

  for (const style of ["notch", "island"]) {
    const { page, context, errors } = await setup({ style, media: style === "island" });
    const current = page.locator(".notch-content-current");
    const primary = page.locator(".notch-surface");
    const secondary = page.locator(".notch-split-secondary");
    const updateBluetooth = (devices) => page.evaluate((list) => window.__emit("bluetooth-devices-updated", list), devices);
    const device = { id: "headphones", name: "Live Headphones", connected: true, battery_percent: null };
    const startupReads = await page.evaluate(() => window.__bluetoothReads);
    assert(startupReads > 0);

    await updateBluetooth([device]);
    await secondary.waitFor({ timeout: 1000 });
    await page.waitForFunction(() => window.__regions.at(-1)?.regions.length === 2, undefined, { timeout: 1000 });
    if (style === "island") await secondary.click(); // Put Bluetooth in the primary pill when media is present.
    await (style === "island" ? primary : secondary).click();
    await current.getByText("Live Headphones", { exact: true }).waitFor({ timeout: 1000 });
    assert.equal(await current.locator(".notch-bt-ring-text").textContent(), "–");
    await updateBluetooth([{ ...device, battery_percent: 73 }]);
    await current.getByText("73%", { exact: true }).waitFor({ timeout: 1000 });
    await updateBluetooth([]);
    await page.locator(".dynamic-notch--bluetooth-expanded").waitFor({ state: "detached", timeout: 1000 });
    await page.waitForFunction(() => window.__regions.at(-1)?.regions.length === 1, undefined, { timeout: 1000 });
    await updateBluetooth([device]);
    await secondary.waitFor({ timeout: 1000 });
    await updateBluetooth([]);
    await secondary.waitFor({ state: "detached", timeout: 1000 });
    assert.equal(await page.evaluate(() => window.__bluetoothReads), startupReads, "connection changes must arrive without polling");

    await primary.click();
    const wheel = (target, deltaX, deltaY = 0) => target.dispatchEvent("wheel", { deltaX, deltaY, bubbles: true });
    const focus = current.getByRole("region", { name: "Focus timer" });
    const capture = current.getByRole("region", { name: "Quick capture" });
    await wheel(current, 70);
    await focus.waitFor({ timeout: 1000 });
    // Momentum in the first gesture must not turn an extra page.
    await wheel(focus, 18);
    await wheel(focus, 6);
    assert.equal(await focus.count(), 1);
    await page.waitForTimeout(95);
    await wheel(focus.getByRole("button", { name: "Reset focus timer" }), 64);
    const editor = capture.getByRole("textbox", { name: "Capture text" });
    await editor.waitFor({ timeout: 1000 });
    await wheel(editor, -68); // Reverse without waiting for the previous slide to finish.
    await focus.waitFor({ timeout: 1000 });
    await wheel(focus, 65);
    await editor.fill("Swipe test note");
    await editor.press("Control+Enter");
    await capture.getByRole("button", { name: "Saved (1)" }).click();
    const saved = capture.locator(".notch-capture-list");
    await wheel(saved, 0, 70);
    assert.deepEqual(await page.evaluate(() => window.__volumeSteps), []);
    await wheel(saved, 65);
    await current.locator(style === "island" ? ".notch-media-layout--expanded" : ".notch-expanded-settings-card")
      .waitFor({ timeout: 1000 }); // Next wraps from Capture to the prior Home view.
    await wheel(current, -65);
    await capture.waitFor({ timeout: 1000 });
    const homeButton = capture.getByRole("button", { name: "Home", exact: true });
    await page.waitForTimeout(245);
    const box = await homeButton.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + 55, box.y + box.height / 2, { steps: 5 });
    await page.mouse.up();
    await focus.waitFor({ timeout: 1000 }); // A drag that starts on Home must swipe left without clicking Home.
    assert.deepEqual(errors, []);
    await context.close();
  }
  console.log("Live Bluetooth connect/disconnect and consecutive swipes passed in both layouts");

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
  const stored = await settingsPage.evaluate(() => JSON.parse(localStorage.getItem("mock-native-data") || "{}"));
  assert.equal(stored.notch_display_style, "island");
  assert.equal(stored.notch_companion_delay, "0");
  assert.equal(stored.notch_expand_on_hover, undefined);
  assert.equal(stored.notch_peek_key, undefined);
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
    assert.equal(expanded.width, 404);
    assert.equal(expanded.height, 208);
    const peakWidth = Math.max(...expansion.map((frame) => frame.width));
    assert(peakWidth > expanded.width + 1 && peakWidth < expanded.width + 16, "expansion should overshoot gently and settle");
    assert.equal(await page.locator(".island-backdrop").count(), 0);
    const regions = await page.evaluate(() => window.__regions.at(-1));
    assert.equal(regions.scaleFactor, 1.5);
    assert.equal(regions.regions.length, 1);
    assert.equal(regions.regions[0].width, expanded.width);
    assert.equal(regions.regions[0].height, expanded.height);
    assert.equal(regions.regions[0].bottomRadius, 30);
    assert.equal(regions.regions[0].earSize, style === "notch" ? 18 : 0);
    assert(await page.evaluate(() => window.__regions.some(({ regions }) => regions[0]?.width > 405)), "native interaction region must follow the bounce");
    if (output) await page.screenshot({ path: `${output}/${style}-dashboard.png`, clip: { x: 400, y: 0, width: 480, height: 215 } });
    await page.locator(".notch-surface").dispatchEvent("wheel", { deltaX: 75, bubbles: true });
    await page.waitForTimeout(600);
    assert.equal((await bounds(page)).width, 320);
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
    const mediaInset = await page.locator(".notch-content-current .notch-card-art").evaluate((art) =>
      art.getBoundingClientRect().left - art.closest(".notch-surface").getBoundingClientRect().left);
    assert(Math.abs(mediaInset - 16) < 1, "focusing media controls must keep the cover inset from the edge");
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

}

function checkNotchCurves(rim, style) {
  return rim.evaluate((node, style) => {
    const surface = node.closest(".notch-surface");
    return ["left", "right"].every((side) => {
      const curve = node.querySelector(`.notch-rim-curve--${side}`);
      const bounds = curve.getBoundingClientRect();
      if (style === "island") return bounds.width === 0;
      const ear = surface.querySelector(`.notch-ear--${side}`).getBoundingClientRect();
      return Math.abs(bounds[side] - ear[side]) < .1
        && Math.abs(bounds.height - ear.height) < .1
        && bounds.width > ear.width
        && getComputedStyle(curve).backgroundImage.startsWith("radial-gradient");
    });
  }, style);
}

async function testDragRim() {
  for (const style of ["notch", "island"]) {
    const { page, context, errors } = await setup({ style });
    const surface = page.locator(".notch-surface");
    const rim = surface.locator(".notch-rim--drop-target");
    const drag = (type, kind) => surface.evaluate((node, { type, kind }) => {
      const dataTransfer = new DataTransfer();
      if (kind === "file") dataTransfer.items.add(new File(["Test"], "example.txt", { type: "text/plain" }));
      else dataTransfer.setData("text/plain", "Text for Quick Capture");
      return !node.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer }));
    }, { type, kind });

    for (const kind of ["file", "text"]) {
      assert(await drag("dragenter", kind), `${kind} should be an accepted drag`);
      await rim.waitFor({ timeout: 1000 });
      assert(await checkNotchCurves(rim, style), `${kind} highlight must follow the notch shape`);
      if (output && style === "notch") {
        await page.evaluate(() => { document.body.style.background = "#211d1a"; });
        const bounds = await surface.boundingBox();
        await page.screenshot({ path: `${output}/notch-drag-${kind}.png`,
          clip: { x: bounds.x - 15, y: bounds.y, width: bounds.width + 30, height: bounds.height + 14 } });
      }
      await drag("dragleave", kind);
      await rim.waitFor({ state: "detached", timeout: 1000 });
      await drag("dragover", kind);
      await rim.waitFor({ timeout: 1000 });
      assert(await drag("drop", kind));
      await rim.waitFor({ state: "detached", timeout: 1000 });
      if (kind === "file") {
        await page.getByRole("region", { name: "File Hub" }).waitFor({ timeout: 2000 });
        await page.keyboard.press("Escape");
      } else {
        await page.getByText("Saved to Quick Capture", { exact: true }).waitFor({ timeout: 2000 });
      }
    }
    assert.deepEqual(errors, []);
    await context.close();
  }
  console.log("File and text drop highlights and handlers passed in Notch and Island");
}

async function testPipPowerTransitions() {
  for (const style of ["notch", "island"]) {
    const { page, context, errors } = await setup({ style });
    await page.clock.install();
    await page.evaluate(() => window.__emit("notch-settings-updated", { key: "companionDelay", value: 15 }));
    await page.clock.runFor(15_200);
    const face = page.locator(".idle-companion");
    await page.getByRole("img", { name: "Pip", exact: true }).waitFor({ timeout: 1000 });
    assert.equal(await page.locator(".notch-pip-power-bg").count(), 0, "initial power status must not flash");

    const flash = page.locator(".notch-pip-power-bg");
    const publishPower = (charging) => page.evaluate((is_charging) => {
      window.__powerStatus = { ...window.__powerStatus, is_charging };
      window.__powerReadsBeforeEvent = window.__powerReads;
      window.__emit("power-status-changed", window.__powerStatus);
    }, charging);

    await publishPower(false);
    await page.locator('[data-power-change="unplugged"]').waitFor({ timeout: 600 });
    const jolt = face.locator('[data-pip-action="unplugged"]');
    await jolt.waitFor({ timeout: 600 });
    assert(await page.evaluate(() => window.__powerReads === window.__powerReadsBeforeEvent), "unplug must react to the event without a poll");
    const sweep = () => flash.evaluate((node) => ({
      animation: getComputedStyle(node.querySelector(".notch-pip-power-body"), "::after").animationName,
      color: getComputedStyle(node).getPropertyValue("--pip-power-highlight").trim(),
    }));
    const checkCurves = () => checkNotchCurves(flash.locator(".notch-rim"), style);
    const screenshotPower = async (state) => {
      if (!output || style !== "notch") return;
      await page.evaluate(() => { document.body.style.background = "#211d1a"; });
      await page.waitForTimeout(160);
      const bounds = await page.locator(".notch-surface").boundingBox();
      await page.screenshot({ path: `${output}/notch-power-${state}.png`,
        clip: { x: bounds.x - 15, y: bounds.y, width: bounds.width + 30, height: bounds.height + 12 } });
    };
    assert.deepEqual(await sweep(), { animation: "pip-power-sweep", color: "248 113 113" });
    assert(await checkCurves(), "the red rim must follow both notch curves");
    const samples = jolt.evaluate((node) => new Promise((resolve) => {
      const eyes = [...node.querySelectorAll(".idle-companion-eye")];
      const crosses = eyes.map((eye) => eye.querySelector(".idle-companion-unplug-cross"));
      const frames = [];
      const started = document.timeline.currentTime;
      const sample = () => {
        const time = document.timeline.currentTime - started;
        frames.push({ time, connected: node.isConnected,
          eyes: eyes.map((eye) => Number(getComputedStyle(eye, "::before").opacity)),
          crosses: crosses.map((cross) => Number(getComputedStyle(cross, "::before").opacity)),
        });
        if (time < 5450) requestAnimationFrame(sample);
        else resolve(frames);
      };
      requestAnimationFrame(sample);
    }));
    await screenshotPower("unplugged");
    await page.locator(".notch-surface").hover();
    const frames = await samples;
    const crossPhase = frames.filter(({ time }) => time >= 200 && time <= 2800);
    const blankPhase = frames.filter(({ time }) => time >= 3150 && time <= 4750);
    assert(crossPhase.length && crossPhase.every((frame) => frame.connected && frame.crosses.every((opacity) => opacity === 1)
      && frame.eyes.every((opacity) => opacity === 0)), "both X eyes must hold through the first three seconds");
    assert(blankPhase.length && blankPhase.every((frame) => frame.connected && [...frame.eyes, ...frame.crosses].every((opacity) => opacity === 0)),
      "the face must stay dark for the next two seconds");
    assert(frames.some((frame) => frame.time >= 4850 && frame.eyes.every((opacity) => opacity > 0 && opacity < 1))
      && frames.at(-1).eyes.every((opacity) => opacity > .95), "both eyes must animate open after the blackout");

    await publishPower(true);
    await page.locator('[data-power-change="plugged"]').waitFor({ timeout: 600 });
    await face.locator('[data-pip-action="happy"]').waitFor({ timeout: 600 });
    assert.deepEqual(await sweep(), { animation: "pip-power-sweep", color: "52 211 153" });
    assert(await checkCurves(), "the green rim must follow both notch curves");
    await screenshotPower("plugged");

    await publishPower(false);
    await jolt.waitFor({ timeout: 600 });
    await publishPower(true);
    await face.locator('[data-pip-action="happy"]').waitFor({ timeout: 600 });
    await page.locator('[data-power-change="plugged"]').waitFor({ timeout: 600 });
    assert.deepEqual(errors, []);
    await context.close();
  }
  console.log("Pip red and green sweeps, X eyes, blackout, recovery, and quick replug passed in Notch and Island");
}

async function testDashboard() {
  for (const style of ["notch", "island"]) {
    const { page, context, errors } = await setup({ style });
    if (style === "island") await page.setViewportSize({ width: 340, height: 480 });
    await page.clock.install({ time: new Date("2026-12-04T11:07:00") });
    const shell = page.locator(".notch-surface");
    const sampleStatusMotion = (opening) => page.evaluate((opening) => new Promise((resolve) => {
      const surface = document.querySelector(".notch-surface");
      const frames = [];
      const start = performance.now();
      const measure = (scope, part) => {
        const item = surface.querySelector(`${scope} [data-notch-status="${part}"]`);
        if (!item) return null;
        const { x, y, width, height } = item.getBoundingClientRect();
        return { x, y, width, height };
      };
      const status = (scope) => ({ time: measure(scope, "time"), battery: measure(scope, "battery") });
      const before = status(".notch-content-current");
      if (opening) surface.click();
      else window.__emit("notch-outside-pointer-down", null);
      const sample = () => {
        const flight = status(".notch-content-status-motion");
        if (flight.time && flight.battery) {
          const { left, right, top, bottom } = surface.getBoundingClientRect();
          frames.push({ ...flight, clip: { left, right, top, bottom } });
        }
        if (performance.now() - start < 550) requestAnimationFrame(sample);
        else resolve({ before, frames, after: status(".notch-content-current") });
      };
      requestAnimationFrame(sample);
    }), opening);
    const assertStatusMotion = ({ before, frames, after }, opening) => {
      assert(frames.length >= 4, "the clock and battery must move together across multiple frames");
      for (const part of ["time", "battery"]) {
        const first = frames[0][part];
        const last = frames.at(-1)[part];
        assert(Math.abs(first.y - before[part].y) < 35, `${part} must start near its original position`);
        assert(Math.abs(last.y - after[part].y) < 2 && Math.abs(last.x - after[part].x) < 2,
          `${part} must settle into its final position`);
        assert(opening ? last.y > first.y + 8 : first.y > last.y + 8, `${part} must translate with the notch`);
        assert(frames.every(({ [part]: item, clip }) => item.x >= clip.left - 1 && item.x + item.width <= clip.right + 1
          && item.y >= clip.top - 1 && item.y + item.height <= clip.bottom + 1), `${part} must stay inside the resizing notch`);
      }
      assert(opening ? frames.at(-1).time.width > frames[0].time.width * 2 : frames[0].time.width > frames.at(-1).time.width * 2,
        "the clock must scale between its compact and dashboard sizes");
    };
    assertStatusMotion(await sampleStatusMotion(true), true);
    assertStatusMotion(await sampleStatusMotion(false), false);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await shell.click();
    assert.equal(await shell.locator(".notch-content-status-motion [data-notch-status]").count(), 0);
    await page.emulateMedia({ reducedMotion: "no-preference" });
    const dashboard = page.getByRole("region", { name: "Dashboard", exact: true });
    const network = dashboard.getByRole("region", { name: "Network" });
    const dial = dashboard.locator(".notch-dashboard-dial");
    const connection = dial.locator(".notch-dashboard-connection");
    const gpu = dashboard.locator(".notch-dashboard-stat[data-metric='gpu']");
    const publishPower = (battery_percent, is_charging, has_battery = true) => page.evaluate((status) => {
      window.__powerStatus = status;
      window.__emit("power-status-changed", status);
    }, { battery_percent, is_charging, has_battery });
    await gpu.getByText("37%", { exact: true }).waitFor();
    assert.equal(await dashboard.locator('g[data-metric="gpu"] .notch-dashboard-ring-value').getAttribute("stroke-dashoffset"), "63");
    await dial.getByRole("img", { name: "Wi-Fi" }).waitFor();
    assert.equal(await connection.textContent(), "");
    await connection.locator("svg.lucide-wifi").waitFor();
    await page.waitForTimeout(600);
    assert(await connection.evaluate((badge) => {
      const { borderTopStyle, borderTopWidth, borderTopColor, backgroundColor } = getComputedStyle(badge);
      return borderTopStyle === "solid" && parseFloat(borderTopWidth) >= 1
        && borderTopColor !== "rgba(0, 0, 0, 0)" && backgroundColor !== "rgba(0, 0, 0, 0)";
    }), "the Wi-Fi badge must have a visible border and background");
    await network.getByText("2.8 MB/s", { exact: true }).waitFor();
    await network.getByText("9.2 KB/s", { exact: true }).waitFor();
    const clock = dashboard.locator("time");
    await clock.getByText("11:07", { exact: true }).waitFor();
    assert(await dashboard.locator(".notch-dashboard-clock").getByText(/Dec 4/).isVisible());
    await publishPower(76, true);
    await dashboard.getByRole("img", { name: "76% battery, charging" }).locator(".lucide-battery-charging").waitFor();
    const wifiArcs = connection.locator("svg path:not(:first-of-type)");
    const readArcs = () => wifiArcs.evaluateAll((paths) => paths.map((path) => {
      const style = getComputedStyle(path);
      return [style.animationName, style.animationDelay];
    }));
    await connection.hover();
    assert.deepEqual(await readArcs(), [["notch-dashboard-signal", "0.14s"], ["notch-dashboard-signal", "0.07s"], ["notch-dashboard-signal", "0s"]]);
    await page.emulateMedia({ reducedMotion: "reduce" });
    assert((await readArcs()).every(([name]) => name === "none"));
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await gpu.hover();
    assert.equal(await gpu.getAttribute("data-active"), "true");
    assert((await readArcs()).every(([name]) => name === "none"));
    const hardwareBounds = await gpu.boundingBox();
    const networkBounds = await network.boundingBox();
    assert(networkBounds.y >= hardwareBounds.y + hardwareBounds.height, "download and upload must sit below hardware");
    const ringBounds = await dial.locator(".notch-dashboard-rings").boundingBox();
    const iconBounds = await connection.boundingBox();
    assert(Math.abs(ringBounds.x + ringBounds.width / 2 - iconBounds.x - iconBounds.width / 2) < 1);
    assert(Math.abs(ringBounds.y + ringBounds.height / 2 - iconBounds.y - iconBounds.height / 2) < 1);
    assert(await dashboard.locator(".notch-dashboard-stat").evaluateAll((stats) => {
      const bounds = stats.map((item) => item.getBoundingClientRect());
      return Math.abs(bounds[1].width - bounds[0].width) < 1
        && Math.abs(bounds[2].width - bounds[1].width) < 1
        && bounds[1].left - bounds[0].right >= 4
        && Math.abs((bounds[1].left - bounds[0].right) - (bounds[2].left - bounds[1].right)) < 1
        && stats.every((item) => {
          const label = item.querySelector("dt").getBoundingClientRect();
          const tile = item.getBoundingClientRect();
          return Math.abs((label.left - tile.left) - (tile.right - label.right)) < 1;
        });
    }), "hardware highlights must have equal spacing and centered labels");
    assert(await dashboard.evaluate((node) => {
      const bounds = node.getBoundingClientRect();
      return [...node.querySelectorAll(".notch-dashboard-clock time, .notch-dashboard-stat dd, .notch-dashboard-speeds dd")]
        .every((item) => item.getBoundingClientRect().right <= bounds.right
          && item.scrollWidth <= item.clientWidth + 1);
    }), "clock and telemetry must fit without clipping");
    if (output) {
      const bounds = await shell.boundingBox();
      const viewport = page.viewportSize();
      await page.screenshot({ path: `${output}/dashboard-${style}.png`, clip: {
        x: Math.max(0, bounds.x - 18), y: 0,
        width: Math.min(viewport.width, bounds.width + 36), height: bounds.y + bounds.height + 10,
      } });
    }
    await page.evaluate(() => { window.__metricsOverride = { net_type: "ethernet" }; });
    await page.clock.fastForward(3_000);
    await dial.getByRole("img", { name: "Ethernet" }).waitFor();
    await connection.hover();
    assert.equal(await connection.locator("svg.lucide-ethernet-port").evaluate((icon) => getComputedStyle(icon).animationName), "notch-dashboard-link");
    await publishPower(19, false);
    await dashboard.getByRole("img", { name: "19% battery", exact: true }).waitFor();
    await publishPower(100, false, false);
    await dashboard.locator(".notch-dashboard-battery").waitFor({ state: "detached" });
    await page.evaluate(() => { window.__metricsOverride = { gpu_percent: null, net_type: "disconnected" }; });
    await page.clock.fastForward(60_000);
    await clock.getByText("11:08", { exact: true }).waitFor();
    await gpu.getByLabel("GPU usage unavailable").waitFor();
    await dial.getByRole("img", { name: "Offline" }).waitFor();
    await connection.locator("svg.lucide-wifi-off").waitFor();
    const hover = dashboard.getByRole("button", { name: "Hover Expand" });
    const power = dashboard.getByRole("button", { name: "Exit App" });
    const settings = dashboard.getByRole("button", { name: "Settings" });
    const tooltip = page.getByRole("tooltip");
    assert.equal(await dashboard.getByRole("button", { name: "Tools", exact: true }).count(), 0);
    assert.equal((await hover.textContent()).trim(), "Hover");
    assert(await dashboard.locator(".notch-tool-badge--dashboard").isVisible());
    const hoverStyle = (button) => button.evaluate((node) => {
      const css = getComputedStyle(node);
      return [css.color, css.backgroundColor, css.borderColor, css.transform, css.boxShadow];
    });
    await hover.hover();
    await tooltip.getByText("Expand on hover", { exact: true }).waitFor();
    const toggleEffect = await hoverStyle(hover);
    assert.deepEqual(toggleEffect.slice(0, 3), ["rgb(138, 243, 169)", "rgb(23, 52, 37)", "rgb(79, 146, 103)"]);
    await power.hover();
    await tooltip.getByText("Exit App", { exact: true }).waitFor();
    const powerEffect = await hoverStyle(power);
    assert.equal(powerEffect[0], "rgb(255, 158, 169)");
    assert.deepEqual(powerEffect.slice(3), toggleEffect.slice(3));
    await settings.hover();
    await tooltip.getByText("Settings", { exact: true }).waitFor();
    const buttonBox = await settings.boundingBox();
    const tooltipBox = await tooltip.boundingBox();
    assert(tooltipBox.y >= buttonBox.y + buttonBox.height - 1, "header tooltip must open below its button");
    assert(tooltipBox.x >= 0 && tooltipBox.x + tooltipBox.width <= page.viewportSize().width);
    assert.equal(await page.locator("[title]").count(), 0);
    if (output) {
      const bounds = await shell.boundingBox();
      await page.screenshot({ path: `${output}/dashboard-tooltip-${style}.png`, clip: {
        x: Math.max(0, bounds.x - 18), y: 0,
        width: Math.min(page.viewportSize().width, bounds.width + 36), height: bounds.y + bounds.height + 10,
      } });
    }
    await hover.click();
    assert.equal(await hover.getAttribute("aria-pressed"), "true");
    await tooltip.waitFor({ state: "hidden" });
    const nextPage = () => shell.dispatchEvent("wheel", { deltaX: 75, bubbles: true });
    await nextPage();
    await page.waitForTimeout(500);
    await page.getByRole("button", { name: "Previous month" }).hover();
    const calendarTip = tooltip.getByText("Previous month", { exact: true });
    await calendarTip.waitFor({ timeout: 3000 });
    await nextPage();
    const focus = page.getByRole("region", { name: "Focus timer" });
    await focus.waitFor();
    await calendarTip.waitFor({ state: "hidden" });
    await focus.getByRole("button", { name: "File Hub" }).click();
    await page.waitForTimeout(600);
    await page.getByRole("button", { name: "Masonry preview" }).hover();
    await tooltip.getByText("Masonry preview", { exact: true }).waitFor({ timeout: 3000 });
    assert.equal(await page.locator("[title]").count(), 0);
    assert.deepEqual(errors, []);
    await context.close();
  }
  const { page, context, errors } = await setup({ settings: true });
  const windowsSettings = page.getByRole("button", { name: "Windows Settings", exact: true });
  await page.keyboard.press("Tab");
  await windowsSettings.focus();
  const tooltip = page.getByRole("tooltip");
  await tooltip.getByText("Open Windows 11 Settings App", { exact: true }).waitFor();
  assert.equal(await windowsSettings.getAttribute("aria-describedby"), await tooltip.getAttribute("id"));
  await page.keyboard.press("Escape");
  await tooltip.waitFor({ state: "hidden" });
  assert.equal(await page.locator("[title]").count(), 0);
  assert.deepEqual(errors, []);
  await context.close();
  console.log("Dashboard controls, clock and battery motion, swipe navigation, and custom tooltips passed in Notch, Island, and Settings");
}

async function testResourceUse() {
  const idle = await setup({ style: "notch" });
  const rim = idle.page.locator(".notch-light-border");
  assert.equal(await rim.evaluate((node) => getComputedStyle(node).display), "none");
  assert.deepEqual(await idle.page.evaluate(() => window.__equalizerChanges), []);
  await idle.page.locator(".notch-surface").hover();
  assert.equal(await rim.evaluate((node) => getComputedStyle(node).display), "block");
  assert.deepEqual(idle.errors, []);
  await idle.context.close();

  const { page, context, errors } = await setup({ media: true, mediaBg: "tint" });
  const wave = page.locator(".notch-content-current .notch-equalizer-wave");
  const cover = page.locator(".notch-surface .notch-bg-cover--tint");
  await cover.waitFor();
  await page.evaluate(() => window.__emit("audio-output-bands", [0.9, 0.2, 0.65, 0.3, 0.7, 0.15]));
  assert(await wave.evaluate((node) => Number(node.style.getPropertyValue("--audio-bar-0")) > 0.9));
  assert.equal(await page.locator(".notch-continuous").evaluate((node) => node.style.getPropertyValue("--audio-bar-0")), "");
  await page.waitForFunction(() => !document.querySelector(".notch-equalizer-wave")?.style.getPropertyValue("--audio-bar-0"));

  await page.locator(".notch-surface").click();
  await page.getByRole("button", { name: "Pause", exact: true }).click();
  await page.waitForFunction(() => window.__equalizerChanges.at(-1) === false);
  await page.getByRole("button", { name: "Play", exact: true }).click();
  await page.waitForFunction(() => window.__equalizerChanges.at(-1) === true);
  await page.getByRole("button", { name: "Mute", exact: true }).click();
  await page.waitForFunction(() => window.__equalizerChanges.at(-1) === false);
  await page.getByRole("button", { name: "Unmute", exact: true }).click();
  await page.waitForFunction(() => window.__equalizerChanges.at(-1) === true);
  await page.locator(".notch-surface").dispatchEvent("wheel", { deltaX: 75, bubbles: true });
  await page.getByRole("region", { name: "Dashboard", exact: true }).waitFor();
  await cover.waitFor({ state: "detached" });
  await page.waitForFunction(() => window.__equalizerChanges.at(-1) === false);
  assert.deepEqual(errors, []);
  await context.close();
  console.log("Resource checks passed: no idle rim, scoped meter updates, stopped audio capture, and artwork released after fade");
}

async function testNotchStability() {
  const { page, context, errors } = await setup({ style: "notch", hover: true });
  const shell = page.locator(".notch-surface");
  const wrapper = page.locator(".notch-continuous");
  const dashboard = page.getByRole("region", { name: "Dashboard", exact: true });
  const phase = (name) => page.locator(`.notch-continuous[data-style-phase="${name}"]`).waitFor({ timeout: 2500 });
  const changeStyle = (value) => page.evaluate((value) => window.__emit("notch-settings-updated", { key: "displayStyle", value }), value);
  await page.evaluate(() => { window.__holdMetrics = true; });
  await shell.hover();
  await dashboard.waitFor();
  await page.waitForFunction(() => Boolean(window.__releaseMetrics));
  await changeStyle("island");
  await phase("shrink");
  await page.mouse.move(80, 320);
  await phase("travel");
  const circle = await shell.boundingBox();
  assert(Math.abs(circle.width - 24) < 1 && Math.abs(circle.height - 24) < 1);
  assert.equal(await page.locator(".notch-content-current .notch-dashboard").count(), 1,
    "a mouse leave must not collapse the dashboard during its style animation");
  await phase("expand");
  assert.equal(await wrapper.evaluate((node) => node.inert), true);
  await page.evaluate(() => { window.__rejectCompactRegion = true; });
  await phase("idle");
  assert.equal(await wrapper.evaluate((node) => node.inert), false);
  await dashboard.waitFor({ state: "hidden" });
  await page.waitForFunction(() => {
    const last = window.__regions.at(-1)?.regions[0];
    return window.__rejectedRegionIndex < window.__regions.length - 1 && last?.height === 30 && last.width < 150;
  });
  await page.evaluate(() => {
    window.__holdMetrics = false;
    window.__metricsOverride = { gpu_percent: 64 };
    window.__releaseMetrics();
  });
  await shell.click();
  await dashboard.getByText("64%", { exact: true }).waitFor();
  await page.mouse.move(80, 320);
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => document.querySelector(".notch-surface")?.getBoundingClientRect().height === 30);
  const reversed = await page.evaluate(() => new Promise((resolve) => {
    const surface = document.querySelector(".notch-surface");
    const start = performance.now();
    const frames = [];
    let interrupted = false;
    surface.click();
    const sample = () => {
      const bounds = surface.getBoundingClientRect();
      if (!interrupted && bounds.height >= 80 && bounds.height < 198) {
        interrupted = true;
        window.__emit("notch-outside-pointer-down", null);
      } else if (interrupted && surface.classList.contains("dynamic-notch--compact")) {
        const readout = surface.querySelector('.notch-content-status-motion [data-notch-status="battery"]');
        if (readout) frames.push(readout.getBoundingClientRect().bottom - bounds.bottom);
      }
      if (performance.now() - start < 550) requestAnimationFrame(sample);
      else resolve({ interrupted, frames, height: bounds.height });
    };
    requestAnimationFrame(sample);
  }));
  assert(reversed.interrupted && reversed.frames.length > 1 && reversed.height === 30);
  assert(reversed.frames.every((overflow) => overflow < 2), `the battery must stay inside a reversing shell: ${reversed.frames}`);
  assert.deepEqual(errors, []);
  await context.close();
  console.log("Stability checks passed: delayed telemetry, clip retry, hover exit during a style switch, and rapid reversal");
}

try {
  const powerOnly = process.argv.includes("--pip-power");
  const dragOnly = process.argv.includes("--drag-rim");
  const dashboardOnly = process.argv.includes("--dashboard");
  const resourcesOnly = process.argv.includes("--resources");
  const stabilityOnly = process.argv.includes("--stability");
  if (stabilityOnly) await testNotchStability();
  else if (resourcesOnly) await testResourceUse();
  else if (dashboardOnly) await testDashboard();
  else if (dragOnly) await testDragRim();
  else if (powerOnly) await testPipPowerTransitions();
  else if (!process.argv.includes("--media")) await testNotchInteractions();
  for (const reducedMotion of powerOnly || dragOnly || dashboardOnly || resourcesOnly || stabilityOnly ? [] : ["no-preference", "reduce"]) {
    const clock = await setup({ media: true, mediaTitle: "Darshana", reducedMotion });
    const p = clock.page;
    await p.locator(".notch-surface").click();
    await p.waitForTimeout(600);
    const sampleClock = (ms) => p.evaluate((duration) => new Promise(resolve => {
      const rail = document.querySelector(".notch-scrubber-track");
      const fill = document.querySelector(".notch-scrubber-fill");
      const thumb = document.querySelector(".notch-scrubber-thumb");
      const frames = [];
      const started = performance.now();
      const sample = () => {
        const trailEnd = fill.getBoundingClientRect().right;
        const marker = thumb.getBoundingClientRect();
        frames.push({ time: performance.now(), ratio: Number(rail.style.getPropertyValue("--media-progress")),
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
    await p.evaluate(() => { window.__seekDelayMs = 300; });
    await p.mouse.click(track.x + track.width * 0.7, track.y + track.height / 2);
    await p.evaluate(() => window.__reportMediaPosition(91));
    const sought = await sampleClock(420);
    assert(sought.every((frame) => Math.abs(frame.ratio - 0.7) < 0.005), "a seek must hold its target while the player still reports the old position");
    await p.waitForFunction(() => window.__settledSeeks === 1);
    await p.evaluate(() => { window.__seekDelayMs = 0; });
    const slider = p.getByRole("slider", { name: "Playback position" });
    await p.mouse.move(track.x + track.width * 0.7, track.y + track.height / 2);
    await p.mouse.down();
    await p.mouse.move(track.x + track.width * 0.8, track.y + track.height / 2, { steps: 8 });
    assert.equal(await p.evaluate(() => window.__seeks.length), 1, "drag previews must not send seeks");
    await p.mouse.up();
    const drag = await p.evaluate(() => window.__seeks.at(-1));
    assert.equal(drag.sessionId, "test-player");
    assert(Math.abs(drag.positionSec - 192) <= 2);
    await slider.press("ArrowRight");
    assert.equal(await p.evaluate(() => window.__seeks.at(-1).positionSec), drag.positionSec + 1);
    await p.getByRole("button", { name: "Play", exact: true }).click();
    const resumed = await sampleClock(500);
    assert(resumed.at(-1).ratio > sought[0].ratio, "resume must advance from the seek position");
    await p.evaluate(() => { window.__seekDelayMs = 240; });
    await p.mouse.click(track.x + track.width * 0.45, track.y + track.height / 2);
    await p.waitForFunction(() => window.__seeks.length === 4);
    await p.mouse.click(track.x + track.width * 0.58, track.y + track.height / 2);
    await p.evaluate(() => window.__reportMediaPosition(108));
    const latest = await sampleClock(540);
    assert(latest.every(({ ratio }, index) => ratio >= 0.575 && ratio < 0.59
      && (index === 0 || ratio >= latest[index - 1].ratio)), "rapid seeks must keep the latest target and continue forward while playing");
    await p.waitForFunction(() => window.__settledSeeks === 5);
    if (output) await p.screenshot({ path: `${output}/media-progress-${reducedMotion}.png`, clip: { x: 430, y: 0, width: 420, height: 180 } });

    await p.evaluate(() => window.__emit("media-session-updated", {
      session_id: "test-player", title: "Darshana", artist: "Test Artist", is_playing: true,
      duration_sec: 0, current_sec: 0, can_seek: false, can_toggle_play_pause: false,
      position_ms: null, duration_ms: null,
    }));
    const timeLabels = p.locator(".notch-card-scrubber-row .notch-time-label");
    await p.waitForFunction(() => document.querySelector(".notch-seek-input")?.disabled);
    assert.equal(await timeLabels.last().textContent(), "4:00", "an incomplete update must keep the track's last valid duration");
    assert((await sampleClock(80)).every(({ ratio }) => ratio >= 0.575), "an absent position must not clear existing progress");

    const reportTimeline = (extra) => p.evaluate((extra) => {
      const snapshot = {
        session_id: "stream", title: "Live stream", artist: "Test Artist", is_playing: true,
        duration_sec: 0, current_sec: 0, can_seek: false, can_toggle_play_pause: false,
        position_ms: null, duration_ms: null, ...extra,
      };
      window.__mediaSessionOverride = snapshot;
      window.__emit("media-session-updated", snapshot);
    }, extra);
    await reportTimeline({});
    await p.getByText("Playback timing unavailable", { exact: true }).waitFor();
    assert.equal(await p.locator(".notch-seek-input").count(), 0, "a stream without timing must not show a dead scrubber");
    assert(await p.getByRole("button", { name: "Pause", exact: true }).isDisabled());

    await reportTimeline({ position_ms: 80_000 });
    await p.getByText("Duration unavailable", { exact: true }).waitFor();
    assert.equal(await timeLabels.first().textContent(), "1:20");
    await p.getByText("1:21", { exact: true }).waitFor();
    await reportTimeline({ position_ms: 82_000, duration_ms: 2_203_000 });
    await p.getByText("36:43", { exact: true }).waitFor();
    assert(await p.locator(".notch-seek-input").isDisabled());
    assert(await p.locator(".notch-scrubber-thumb").isVisible(), "read-only timelines must still display progress");
    assert.deepEqual(clock.errors, []);
    await clock.context.close();
    console.log(`media timeline (${reducedMotion}): continuous clock, pause, seek and resume passed`);
  }
} finally {
  await browser.close();
}
