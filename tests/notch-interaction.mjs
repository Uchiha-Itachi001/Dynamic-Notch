// Run with Vite on :1420 and Playwright installed (uses system Edge).
// NODE_PATH can point to the Codex bundled node_modules directory.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
const { chromium } = createRequire(import.meta.url)("playwright");
const browser = await chromium.launch({ channel: "msedge", headless: true });
const output = process.env.NOTCH_TEST_OUTPUT;
const baseUrl = process.env.NOTCH_TEST_URL || "http://localhost:1420";
if (output) await mkdir(output, { recursive: true });

async function setup({ style = "island", islandTheme = "ios", media = false, mediaBg = "plain", mediaTitle = "A very long track title to check the compact player", bluetooth = false, hover = false, scale = 1, reducedMotion = "no-preference", settings = false, mockClock = false, beforeNavigate } = {}) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: scale, reducedMotion });
  const page = await context.newPage();
  if (mockClock) await page.clock.install();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(({ style, islandTheme, media, mediaBg, mediaTitle, bluetooth, hover }) => {
    if (!localStorage.getItem("mock-native-data")) {
      localStorage.setItem("notch_display_style", style);
      localStorage.setItem("notch_island_theme", islandTheme);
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
    let micMuted = false;
    let speakerMuted = false;
    const position = () => mediaPosition + (mediaPlaying ? (performance.now() - mediaAnchor) / 1000 : 0);
    const sampleCover = mediaTitle === "Northern Lights" ? `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
      <defs>
        <linearGradient id="sky" x2="0.2" y2="1">
          <stop stop-color="#140e3d"/><stop offset=".42" stop-color="#6546a0"/>
          <stop offset=".63" stop-color="#f48691"/><stop offset=".74" stop-color="#ffbb82"/><stop offset="1" stop-color="#311544"/>
        </linearGradient>
        <radialGradient id="haze"><stop stop-color="#ffae84" stop-opacity=".8"/><stop offset="1" stop-color="#fb6888" stop-opacity="0"/></radialGradient>
        <filter id="grain"><feTurbulence baseFrequency=".75" numOctaves="3" stitchTiles="stitch"/></filter>
      </defs>
      <path fill="url(#sky)" d="M0 0H512V512H0Z"/><circle cx="315" cy="295" r="200" fill="url(#haze)"/>
      <circle cx="315" cy="262" r="60" fill="#fff1c7"/>
      <path fill="#6a427e" d="M0 255 47 294 126 304 218 280 314 338 408 281 450 285 512 249V512H0Z"/>
      <path fill="#463068" d="M0 225 96 262 175 320 288 365 358 323 452 302 512 278V512H0Z"/>
      <path fill="#261c51" d="M0 290 67 306 190 361 245 379 302 374 407 330 512 290V512H0Z"/>
      <path fill="#171634" d="M0 340 128 388 312 444 512 346V512H0Z"/>
      <path filter="url(#grain)" opacity=".13" d="M0 0H512V512H0Z"/>
    </svg>` : '<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48"><rect width="48" height="48" fill="#24708b"/></svg>';
    const mediaSample = (seconds = position()) => ({
      session_id: "test-player", title: mediaTitle, artist: "Test Artist", is_playing: mediaPlaying,
      can_seek: true, can_toggle_play_pause: true, current_sec: Math.floor(seconds), duration_sec: 240,
      album_art_base64: "data:image/svg+xml," + encodeURIComponent(sampleCover),
    });
    window.__sampleArt = mediaSample().album_art_base64;
    window.isTauri = true;
    window.__regions = [];
    window.__settingsCommands = [];
    window.__volumeSteps = [];
    window.__seeks = [];
    window.__seekDelayMs = 0;
    window.__toggleAckDelayMs = 0;
    window.__settledSeeks = 0;
    window.__bluetoothReads = 0;
    window.__mediaReads = 0;
    window.__powerStatus = { battery_percent: 100, has_battery: true, is_charging: true };
    window.__powerReads = 0;
    window.__equalizerChanges = [];
    window.__pipAttention = { pointer: { x: 220, y: 170 }, caret: null, origin: { x: 0, y: 0 } };
    window.__emit = (event, payload) => (events.get(event) ?? []).forEach((handler) => callbacks.get(handler)?.({ event, payload }));
    window.__reportMediaPosition = (seconds) => window.__emit("media-session-updated", mediaSample(seconds));
    window.__reportMediaPlayback = (playing, known = true) => window.__emit("media-session-updated", {
      ...mediaSample(), is_playing: playing, playback_state_known: known, playback_rate: playing ? 1 : 0,
    });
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
        if (command === "is_microphone_muted") return micMuted;
        if (command === "set_microphone_muted") {
          micMuted = args.muted;
          window.__emit("mic-status-changed", { muted: micMuted });
        }
        if (command === "is_speaker_muted") return speakerMuted;
        if (command === "media_volume_mute") {
          speakerMuted = !speakerMuted;
          window.__emit("volume-changed", { volume_pct: 65, muted: speakerMuted });
        }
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
          if (window.__toggleAckDelayMs) await new Promise((resolve) => setTimeout(resolve, window.__toggleAckDelayMs));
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
        if (command === "get_media_session_info") {
          window.__mediaReads++;
          return media ? window.__mediaSessionOverride ?? mediaSample() : null;
        }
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
  }, { style, islandTheme, media, mediaBg, mediaTitle, bluetooth, hover });
  if (beforeNavigate) await beforeNavigate(context, page);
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
      const lyrics = surface.querySelector(".notch-media-layout .notch-lyrics-panel");
      const bounds = selector => surface.querySelector(selector).getBoundingClientRect();
      const columnGap = lyrics && Math.min(lyrics.getBoundingClientRect().left, bounds(".lyrics-tools").left)
        - Math.max(bounds(".notch-card-top-row").right, bounds(".notch-media-details").right);
      window.__samples.push({ time: performance.now(), width: r.width, height: r.height, connected: surface.isConnected,
        columnGap,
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
  assert(samples.every(({ columnGap }) => columnGap === null || columnGap > 0),
    "lyrics and their toolbar must stay clear of the player throughout the transition");
  assert(new Set(samples.map((sample) => Math.round(sample.width))).size >= 4, JSON.stringify({ samples, css: await page.locator(".notch-surface").evaluate(el => ({ transition: getComputedStyle(el).transition, cls: el.className })) }));
  for (let i = 1; i < samples.length; i++) {
    // A busy desktop can skip several frames; only compare adjacent rendered frames.
    if (samples[i].time - samples[i - 1].time < 40) {
      assert(Math.abs(samples[i].width - samples[i - 1].width) < 100,
        "surface snapped between widths " + JSON.stringify(samples.map(s => [Math.round(s.time - samples[0].time), Math.round(s.width)])));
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
  const nextPage = () => page.locator(".notch-surface").dispatchEvent("wheel", { deltaX: 75, bubbles: true });
  const mediaControls = page.locator(".notch-content-current .notch-card-controls-row");
  if (await mediaControls.isVisible()) {
    assert.deepEqual(await mediaControls.getByRole("button").evaluateAll(
      (buttons) => buttons.map((button) => button.getAttribute("aria-label")),
    ), ["Choose audio output", "Previous", "Pause", "Next", "Save to Notch favourites"]);
    assert(await page.getByRole("button", { name: "Open Playing App" }).isVisible());
    await verifyPageSlide(page, ".notch-expanded-settings-card", nextPage);
  }
  await verifyPageSlide(page, ".calendar-panel", nextPage);
  await verifyPageSlide(page, ".notch-focus-card", nextPage);
}

async function testAppearance() {
  const prefs = await setup({ settings: true });
  const settings = prefs.page;
  await settings.setViewportSize({ width: 840, height: 580 });
  const click = name => settings.getByRole("button", { name, exact: true }).click();
  await click("Appearance");
  await click("Squircle");
  await click("Right");
  await click("Show clock");
  await settings.getByText("9:41 AM").waitFor();
  await settings.getByRole("slider", { name: "Size" }).press("End");
  await settings.getByRole("slider", { name: "Background opacity" }).press("Home");
  await settings.getByRole("slider", { name: "Corner roundness" }).press("Home");
  const custom = { position: "right", size: 125, opacity: 65, corners: 35 };
  const preview = settings.locator(".appearance-sample");
  await settings.waitForFunction(() => document.querySelector(".appearance-sample").getBoundingClientRect().width === 170);
  assert.equal(await preview.evaluate(el => getComputedStyle(el).backgroundColor), "rgba(0, 0, 0, 0.65)");
  const event = await settings.evaluate(() => window.__settingsCommands.filter(c => c.args.key === "appearance").at(-1).args);
  assert.deepEqual(event.value, custom);
  await click("General");
  await settings.reload();
  await click("Appearance");
  assert.equal(await settings.getByRole("slider", { name: "Size" }).inputValue(), "125");
  assert.equal(await settings.getByRole("button", { name: "Squircle" }).getAttribute("aria-pressed"), "true");
  await click("Reset appearance");
  await click("General");
  const saved = await settings.evaluate(() => JSON.parse(localStorage.getItem("mock-native-data")));
  assert.equal(saved.notch_island_theme, "ios");
  assert.deepEqual(JSON.parse(saved.notch_appearance_v1), { size: 100, opacity: 100, corners: 100, position: "center" });
  assert.deepEqual(prefs.errors, []);
  await prefs.context.close();

  for (const style of ["notch", "island"]) {
    const { page, context, errors } = await setup({ style, media: true, mediaTitle: "Afterglow", scale: 1.5 });
    const shell = page.locator(".notch-surface");
    const dots = page.locator(".notch-page-dots");
    const small = style === "notch" ? 136 : 148;
    assert.equal((await bounds(page)).width, small);
    await shell.hover();
    assert.equal(await dots.count(), 0, "hover must leave the compact pill free of page dots");
    await page.evaluate(() => window.__emit("media-session-updated", {
      session_id: "test-player", title: "A much longer song title with a different length",
      artist: "Test Artist", is_playing: true, current_sec: 90, duration_sec: 240,
      album_art_base64: document.querySelector(".notch-card-art img").src,
    }));
    await page.waitForFunction(width => document.querySelector(".notch-surface").getBoundingClientRect().width === width,
      style === "notch" ? 184 : 196);
    await page.evaluate(update => window.__emit("notch-settings-updated", update), event);
    await page.waitForFunction(() => window.__regions.at(-1).regions[0].x > 710);
    await page.waitForTimeout(360);
    const rect = await bounds(page);
    const region = await page.evaluate(() => window.__regions.at(-1).regions[0]);
    assert.equal(rect.width, (style === "notch" ? 184 : 196) * 1.25);
    assert.equal(region.width, rect.width);
    assert.equal(region.x, rect.x);
    assert.equal(region.bottomRadius, style === "notch" ? 7 : 7.44);
    assert.equal(region.earSize, style === "notch" ? 10 : 0);
    assert.equal(await shell.evaluate(el => getComputedStyle(el).backgroundColor), "rgba(0, 0, 0, 0.65)");
    await shell.dispatchEvent("wheel", { deltaX: 75, bubbles: true });
    await page.locator(".notch-surface.dynamic-notch--compact").waitFor();
    assert.equal(await dots.count(), 0, "swiping should change pages without showing dots");
    await shell.click();
    await page.locator(".notch-dashboard").waitFor();
    await page.waitForTimeout(550);
    assert.equal(await dots.count(), 0, "the expanded card must also stay free of dots");
    const dashboard = await bounds(page);
    assert.equal(dashboard.width, 505);
    assert.equal(dashboard.x + dashboard.width / 2, rect.x + rect.width / 2);
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => document.querySelector(".notch-surface").getBoundingClientRect().width === 170);
    assert.deepEqual(errors, []);
    await context.close();
  }
  console.log("Appearance preview, persistence, reset, adaptive width, unobstructed swipes and scaled hit regions passed");
}

async function testNotchInteractions() {
  await testAppearance();
  for (const style of ["notch", "island"]) {
    const toolsPage = await setup({ style, media: style === "island", mediaBg: "tint" });
    const p = toolsPage.page;
    const overlay = p.locator(".notch-surface");
    await p.clock.install();
    const compactSwipe = async () => {
      await overlay.dispatchEvent("wheel", { deltaX: 75, deltaY: 3, bubbles: true });
      await p.clock.fastForward(120);
    };
    if (style === "island") await compactSwipe(); // Skip the media-free compact page.
    await compactSwipe();
    await p.getByRole("button", { name: "Open calendar" }).waitFor();
    await compactSwipe();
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
    await readout.filter({ hasText: /^3:58$/ }).waitFor();
    await focus.getByRole("button", { name: "Pause", exact: true }).click();
    const pausedAt = await readout.textContent();
    await p.clock.fastForward(20_000);
    assert.equal(await readout.textContent(), pausedAt, "paused focus time must stay fixed");
    await focus.getByRole("button", { name: "Resume" }).click();
    await p.keyboard.press("Escape");
    await p.getByRole("button", { name: "Open focus timer" }).waitFor();
    await p.clock.fastForward(2_000);
    await overlay.locator(".notch-tool-preview-timer").filter({ hasText: /^3:56$/ }).waitFor();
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
    const newCapture = capture.getByRole("button", { name: "New capture" });
    const editor = capture.getByRole("textbox", { name: "Capture text" });
    const savedNote = capture.getByRole("button", { name: /Draft for tomorrow/ });
    const homeFromCapture = async () => {
      const nextPage = () => overlay.dispatchEvent("wheel", { deltaX: 75, bubbles: true });
      await verifyPageSlide(p, ".notch-files-card", nextPage);
      await verifyPageSlide(p, style === "island" ? ".notch-media-layout--expanded" : ".notch-expanded-settings-card", nextPage);
    };
    await newCapture.click();
    await editor.fill("Draft for tomorrow");
    await editor.press("Shift+End");
    assert.equal(await p.locator(".dynamic-notch-wrapper--peek-through").count(), 0);
    await homeFromCapture();
    await openToolsFromHome(p);
    await verifyPageSlide(p, ".notch-capture-card", () => focus.getByRole("button", { name: "Quick capture", exact: true }).click());
    await newCapture.click();
    assert.equal(await editor.inputValue(), "Draft for tomorrow");
    if (output) await p.screenshot({ path: `${output}/${style}-capture.png`, clip: { x: 260, y: 0, width: 760, height: 260 } });
    await editor.press("Control+Enter");
    await savedNote.waitFor();
    await newCapture.click();
    await editor.fill("Keep this unfinished");
    await p.waitForFunction(() => JSON.parse(localStorage.getItem("mock-native-data") ?? "{}").notch_capture_draft_v1 === "Keep this unfinished");
    await p.reload();
    await overlay.click();
    await openToolsFromHome(p);
    await focus.getByRole("button", { name: "Quick capture", exact: true }).click();
    await savedNote.waitFor();
    await newCapture.click();
    assert.equal(await editor.inputValue(), "Keep this unfinished");
    await capture.getByRole("button", { name: "Saved (1)" }).click();
    await savedNote.hover();
    await capture.getByRole("button", { name: "Delete capture" }).click();
    await capture.getByText("No saved captures yet.", { exact: true }).waitFor();
    await homeFromCapture();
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
    const files = current.getByRole("region", { name: "File Hub" });
    const step = async (target, deltaX) => {
      await page.waitForTimeout(100);
      await wheel(target, deltaX);
    };
    if (style === "island") {
      await wheel(current, 70);
      await current.locator(".notch-expanded-settings-card").waitFor();
    }
    await step(current, 70);
    await current.locator(".calendar-panel").waitFor();
    await step(current, 70);
    await focus.waitFor({ timeout: 1000 });
    // Momentum in the first gesture must not turn an extra page.
    await wheel(focus, 18);
    await wheel(focus, 6);
    assert.equal(await focus.count(), 1);
    await page.waitForTimeout(95);
    await wheel(focus.getByRole("button", { name: "Reset focus timer" }), 64);
    const saved = capture.getByRole("list", { name: "Saved captures" });
    await saved.waitFor({ timeout: 1000 });
    await wheel(saved, -68); // Reverse without waiting for the previous slide to finish.
    await focus.waitFor({ timeout: 1000 });
    await wheel(focus, 65);
    await capture.getByRole("button", { name: "New capture" }).click();
    const editor = capture.getByRole("textbox", { name: "Capture text" });
    await editor.fill("Swipe test note");
    await editor.press("Control+Enter");
    await saved.getByRole("button", { name: /Swipe test note/ }).waitFor();
    await wheel(saved, 0, 70);
    assert.deepEqual(await page.evaluate(() => window.__volumeSteps), []);
    await step(saved, 65);
    await files.waitFor({ timeout: 1000 });
    await step(files, 65);
    await current.locator(style === "island" ? ".notch-media-layout--expanded" : ".notch-expanded-settings-card")
      .waitFor({ timeout: 1000 }); // Next wraps from File Hub to the prior Home view.
    await wheel(current, -65);
    await files.waitFor({ timeout: 1000 });
    const homeButton = files.getByRole("button", { name: "Home", exact: true });
    await page.waitForTimeout(245);
    const box = await homeButton.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + 55, box.y + box.height / 2, { steps: 5 });
    await page.mouse.up();
    await capture.waitFor({ timeout: 1000 }); // A drag that starts on Home must swipe left without clicking Home.
    assert.deepEqual(errors, []);
    await context.close();
  }
  console.log("Live Bluetooth connect/disconnect and consecutive swipes passed in both layouts");

  const preferences = await setup({ settings: true, hover: true });
  const settingsPage = preferences.page;
  await settingsPage.setViewportSize({ width: 840, height: 580 });
  const apply = async (name) => settingsPage.getByRole("button", { name, exact: true }).click();
  const selected = async (name) => assert.match(
    await settingsPage.getByRole("button", { name, exact: true }).getAttribute("class"), /--active/);
  await apply("Appearance");
  await apply("The Notch");
  await selected("The Notch");
  await apply("Dynamic Island");
  await selected("Dynamic Island");
  await apply("General");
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
  const autoStart = settingsPage.getByRole("switch", { name: "Toggle Auto-Start" });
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
  const playbackStack = settingsPage.getByRole("switch", { name: "Playback stack" });
  assert.equal(await playbackStack.getAttribute("aria-checked"), "true");
  if (output) await settingsPage.screenshot({ path: output + "/playback-stack.png", animations: "disabled" });
  await playbackStack.click();
  assert.equal(await playbackStack.getAttribute("aria-checked"), "false");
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
  assert.equal(stored.notch_playback_stack, "false");
  await settingsPage.reload();
  await apply("Media & Island");
  assert.equal(await playbackStack.getAttribute("aria-checked"), "false");
  await playbackStack.press("Space");
  assert.equal(await playbackStack.getAttribute("aria-checked"), "true");
  assert.deepEqual(preferences.errors, []);
  await preferences.context.close();
  console.log("Settings: all six tabs, preferences, telemetry and native command wiring passed");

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
    await idle.page.clock.runFor(700);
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
    assert(expansion.some(frame => frame.width > expanded.width + 6), "dashboard should bounce before settling");
    assert(expansion.some((frame) => frame.width > compact.width + 12 && frame.width < expanded.width - 12),
      "the dashboard should expand continuously with its status readout");
    assert.equal(await page.locator(".island-backdrop").count(), 0);
    const regions = await page.evaluate(() => window.__regions.at(-1));
    assert.equal(regions.scaleFactor, 1.5);
    assert.equal(regions.regions.length, 1);
    assert.equal(regions.regions[0].width, expanded.width);
    assert.equal(regions.regions[0].height, expanded.height);
    assert.equal(regions.regions[0].bottomRadius, 30);
    assert.equal(regions.regions[0].earSize, style === "notch" ? 18 : 0);
    assert(await page.evaluate(() => window.__regions.some(({ regions }) => {
      const width = regions[0]?.width;
      return width > 148 && width < 392;
    })), "native interaction region must follow intermediate expansion widths");
    if (output) await page.screenshot({ path: `${output}/${style}-dashboard.png`, clip: { x: 400, y: 0, width: 480, height: 215 } });
    await page.locator(".notch-surface").dispatchEvent("wheel", { deltaX: 75, bubbles: true });
    await page.waitForTimeout(600);
    assert.equal((await bounds(page)).width, 536);
    assert.equal(await page.locator(".calendar-day").count(), 42);
    if (output) await page.screenshot({ path: `${output}/${style}-calendar.png`, clip: { x: 340, y: 0, width: 600, height: 260 } });
    const collapse = await sampleTransition(page, () => page.keyboard.press("Escape"));
    assert(collapse.some((frame) => frame.width > 148 && frame.width < 308), "collapse should pass through intermediate widths");
    await page.getByRole("button", { name: "Open calendar" }).waitFor();
    assert.equal((await bounds(page)).height, compact.height);
    assert.deepEqual(errors, []);
    await context.close();
    console.log(`${style}: compact, continuous expand/collapse, dashboard, calendar and DPI payload passed`);
  }

  await testMusicLayouts();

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
  assert.equal((await bounds(page)).width, 404, "rapid re-entry should cancel pending collapse");
  await page.mouse.move(100, 300);
  await page.waitForTimeout(850);
  assert.equal((await bounds(page)).width, 136);
  assert.deepEqual(errors, []);
  await context.close();
  console.log("hover: rapid re-entry and collapse passed");

  const reduced = await setup({ reducedMotion: "reduce" });
  const reducedSurface = reduced.page.locator(".notch-surface");
  await reducedSurface.click();
  assert.equal((await bounds(reduced.page)).width, 404);
  assert.equal(await reducedSurface.evaluate((surface) => surface.getAnimations().length), 0);
  await reduced.page.keyboard.press("Escape");
  assert.equal((await bounds(reduced.page)).width, 136);
  await reduced.page.evaluate(() => window.__emit("notch-settings-updated", { key: "displayStyle", value: "notch" }));
  const reducedWrapper = reduced.page.locator(".notch-continuous:not(.dynamic-notch-wrapper--island)[data-style-phase=\"idle\"]");
  await reducedWrapper.waitFor();
  assert(await reducedWrapper.evaluate((wrapper) =>
    getComputedStyle(wrapper).transitionDuration.split(",").every((duration) => parseFloat(duration) <= 0.00001)));
  await reduced.page.waitForFunction(() => document.querySelector(".notch-surface")?.getBoundingClientRect().y === 0);
  await reducedSurface.click();
  assert.equal((await bounds(reduced.page)).width, 404);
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
    await page.getByRole("button", { name: "Two-column list" }).hover();
    await tooltip.getByText("Two-column list", { exact: true }).waitFor({ timeout: 3000 });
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

  const { page, context, errors } = await setup({ media: true, mediaBg: "tint", mockClock: true });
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
  await page.keyboard.press("m");
  await page.waitForFunction(() => window.__equalizerChanges.at(-1) === false);
  assert.equal(await page.locator(".notch-scrubber-wave-back").evaluate((path) => path.getAnimations()[0].playState), "running");
  await page.keyboard.press("m");
  await page.waitForFunction(() => window.__equalizerChanges.at(-1) === true);
  const crest = page.locator(".notch-scrubber-wave-back");
  const clock = page.locator(".notch-scrubber-track");
  const readProgress = () => clock.evaluate((node) => node.style.getPropertyValue("--media-progress"));
  await page.clock.fastForward(2_100);
  const readsBefore = await page.evaluate(() => window.__mediaReads);
  await page.clock.fastForward(7_000);
  assert.equal(await page.evaluate(() => window.__mediaReads), readsBefore, "healthy media events must avoid frequent recovery reads");
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", { configurable: true, value: true });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await page.waitForFunction(() => window.__equalizerChanges.at(-1) === false);
  assert.equal(await crest.evaluate((path) => path.getAnimations()[0].playState), "paused");
  const hiddenProgress = await readProgress();
  await page.clock.fastForward(35_000);
  assert.equal(await readProgress(), hiddenProgress, "a hidden player must stop painting playback frames");
  assert.equal(await page.evaluate(() => window.__mediaReads), readsBefore, "a hidden player must skip recovery reads");
  await page.evaluate(() => {
    Reflect.deleteProperty(document, "hidden");
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await page.waitForFunction(() => window.__equalizerChanges.at(-1) === true);
  assert.equal(await crest.evaluate((path) => path.getAnimations()[0].playState), "running");
  assert.equal(await page.evaluate(() => window.__mediaReads), readsBefore + 1, "media must reconcile when it becomes visible");
  await page.locator(".notch-surface").dispatchEvent("wheel", { deltaX: 75, bubbles: true });
  await page.getByRole("region", { name: "Dashboard", exact: true }).waitFor();
  await cover.waitFor({ state: "detached" });
  await page.waitForFunction(() => window.__equalizerChanges.at(-1) === false);
  assert.deepEqual(errors, []);
  await context.close();
  console.log("Resource checks passed: hidden media suspended, visible media reconciled, scoped audio updates, and artwork released after fade");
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

async function testOfflineArtwork() {
  const track = { session_id: "offline-player", title: "Night Train", artist: "Test Artist",
    is_playing: true, current_sec: 0, duration_sec: 180 };
  const searchUrl = "https://itunes.apple.com/search";
  const coverUrl = "https://test.mzstatic.com/cover.png";
  const requests = [];
  let providerAvailable = false;
  const { context, page, errors } = await setup({ media: true, beforeNavigate: async (context, page) => {
    await context.setOffline(true);
    await page.addInitScript(({ track, coverUrl }) => {
      window.__mediaSessionOverride = track;
      localStorage.setItem("notch_album_art_cache_v1", JSON.stringify({
        nighttrain__testartist: { url: coverUrl, time: Date.now() },
      }));
    }, { track, coverUrl });
    await context.route("**/*", async (route) => {
      const url = route.request().url();
      // Serve the local bundle even when Edge reports that the network is offline.
      const asset = new URL(url);
      if (asset.origin === new URL(baseUrl).origin) {
        const path = asset.pathname === "/" ? "/index.html" : asset.pathname;
        assert.match(path, /^\/[a-zA-Z0-9_./-]+$/);
        return route.fulfill({ path: fileURLToPath(new URL("../dist" + path, import.meta.url)) });
      }
      requests.push(url);
      if (!providerAvailable) return route.abort();
      if (url.startsWith(searchUrl)) return route.fulfill({ json: { results: [{
        trackName: track.title, artistName: track.artist, artworkUrl100: coverUrl,
      }] } });
      if (url === coverUrl) return route.fulfill({ contentType: "image/png",
        body: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jQs8AAAAASUVORK5CYII=", "base64") });
      return route.abort();
    });
  } });
  try {
    const cover = page.locator(".notch-card-art img");
    await cover.waitFor();
    assert.equal(await cover.getAttribute("src"), "/albumcover-placeholder.png");
    assert.deepEqual(requests, [], "offline media must display without attempting remote artwork requests");

    const lastFailedSearch = page.waitForEvent("requestfailed", { predicate: (request) =>
      request.url().startsWith(searchUrl) && new URL(request.url()).searchParams.get("term") === track.title });
    await context.setOffline(false);
    await lastFailedSearch;
    assert(requests.includes(coverUrl), "a restored cover URL must be checked before displaying it");
    await context.setOffline(true);
    providerAvailable = true;
    await context.setOffline(false);
    await page.waitForFunction((url) => {
      const image = document.querySelector(".notch-card-art img");
      return image?.src === url && image.complete && image.naturalWidth > 0;
    }, coverUrl);
    assert.deepEqual(errors, []);
    console.log("Offline local playback, unavailable artwork provider and automatic cover recovery passed");
  } finally {
    await context.close();
  }
}

async function testPrivacyIndicators() {
  const layouts = [
    { style: "notch" },
    { style: "island" },
    { style: "island", islandTheme: "oneui" },
  ];
  for (const layout of layouts) {
    const { page, context, errors } = await setup({ ...layout, media: true, bluetooth: true, reducedMotion: "reduce", mockClock: true });
    try {
      const alert = page.locator(".notch-privacy-banner");
      const pill = page.locator(".notch-split-secondary--privacy");
      const privacy = {
        camera_active: true, camera_apps: ["Camera"],
        mic_active: true, mic_apps: ["Voice Recorder"],
        location_active: true, location_apps: ["Maps"],
      };
      const checkStack = async (surface) => {
        const badges = surface.locator(".notch-privacy-badge");
        await badges.nth(2).waitFor();
        const boxes = await badges.evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect().toJSON()));
        const parent = await surface.boundingBox();
        assert.equal(boxes.length, 3);
        assert(boxes.every(({ top, bottom }) => top >= parent.y && bottom <= parent.y + parent.height));
        assert(boxes.every(({ x, y, right }, index) => y === boxes[0].y && (index === 0 ||
          (x > boxes[index - 1].left && x < boxes[index - 1].right && right > boxes[index - 1].right))));
        assert.equal(await badges.first().evaluate((node) => getComputedStyle(node).zIndex), "2");
      };

      await page.evaluate((data) => window.__emit("privacy-access-changed", data), privacy);
      await checkStack(alert);
      await alert.getByRole("button", { name: "Mute microphone" }).click();
      await alert.getByRole("button", { name: "Unmute microphone" }).waitFor();
      await page.clock.fastForward(3600);
      await alert.waitFor({ state: "detached" });
      await checkStack(pill);

      await pill.press("Enter");
      const rows = page.locator(".notch-privacy-row");
      await rows.nth(2).waitFor();
      assert.deepEqual(await rows.locator("strong").allTextContents(), ["Camera", "Microphone", "Location"]);
      await page.getByRole("button", { name: "Unmute", exact: true }).click();
      await page.getByRole("button", { name: "Mute", exact: true }).waitFor();
      await page.keyboard.press("Escape");

      await pill.waitFor();
      await page.waitForFunction(() => window.__regions.at(-1)?.regions.length === 3);
      await page.evaluate((data) => window.__emit("privacy-access-changed", data), {
        ...privacy, camera_active: false, mic_active: false, location_active: false,
      });
      await pill.waitFor({ state: "detached" });
      assert.equal(await alert.count(), 0);
      await page.waitForFunction(() => window.__regions.at(-1)?.regions.length === 2);
      assert.deepEqual(errors, []);
    } finally {
      await context.close();
    }
  }
  console.log("Horizontal privacy badges and active sensor controls passed in all three layouts");
}

async function testMusicLayouts() {
  const idle = await setup({ style: "notch" });
  await idle.page.evaluate(() => {
    window.__mediaReveals = [];
    document.addEventListener("transitionrun", event => {
      if (event.target.matches(".notch-content-current--media")) window.__mediaReveals.push(event.propertyName);
    });
    window.__reportMediaPlayback(true);
  });
  await idle.page.locator(".notch-content-current--media").waitFor({ timeout: 3000 });
  await idle.page.waitForFunction(() => window.__mediaReveals.includes("opacity"), null, { timeout: 2000 });
  await idle.page.waitForFunction(() => getComputedStyle(document.querySelector(".notch-content-current--media")).opacity === "1");
  assert.deepEqual(idle.errors, []);
  await idle.context.close();
  for (const style of ["notch", "island"]) for (const bluetooth of [false, true]) {
    const { context, page, errors } = await setup({ style, media: true, bluetooth });
    const gapCenter = await page.evaluate(() => {
      const art = document.querySelector(".notch-card-art").getBoundingClientRect();
      const wave = document.querySelector(".notch-equalizer-wave").getBoundingClientRect();
      const title = document.querySelector(".notch-card-title").getBoundingClientRect();
      return Math.abs((art.right + wave.left) / 2 - (title.left + title.right) / 2);
    });
    assert(gapCenter < 2, "compact title must be centered between cover and equalizer");
    assert((await bounds(page)).width <= 196);
    if (bluetooth) assert.equal(await page.locator("[data-notch-surface]").count(), 2);
    const mediaFrames = await sampleTransition(page, () => page.locator(".notch-surface").click());
    assert(mediaFrames.some(frame => frame.width > 654), "the player should spring past its 650px resting width");
    assert(mediaFrames.every((frame) => frame.mediaConnected), "media elements must stay mounted during expansion");
    assert(mediaFrames.some((frame) => frame.artWidth > 25 && frame.artWidth < 46), "cover must grow with the surface");
    assert(mediaFrames.some((frame) => frame.titleSize > 11.2 && frame.titleSize < 13.4), "title must resize with the surface");
    assert(new Set(mediaFrames.map((frame) => Math.round(frame.waveX))).size >= 4, "equalizer must translate with the surface");
    assert.equal((await bounds(page)).height, 184);
    assert(await page.getByRole("button", { name: "Pause", exact: true }).isVisible());
    assert(await page.getByRole("button", { name: "Next", exact: true }).isVisible());
    const waveHeights = () => page.locator(".notch-content-current .notch-wave-bar").evaluateAll((bars) =>
      bars.map((bar) => {
        const style = getComputedStyle(bar);
        return parseFloat(style.height) / parseFloat(style.getPropertyValue("--wave-max-height"));
      }));
    const emitLevel = async (level) => {
      await page.evaluate((peak) => {
        window.__audioTimer = setInterval(() => window.__emit("audio-output-bands", Array(6).fill(peak)), 33);
      }, level);
      await page.waitForFunction((peak) => {
        const bars = [...document.querySelectorAll(".notch-content-current .notch-wave-bar")];
        const paused = document.querySelector(".notch-equalizer-wave--paused");
        const expected = paused ? 0.2 : 0.2 + peak * 0.8;
        return bars.length === 6 && bars.every((bar) => {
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
      return bars.length === 6 && bars.every((bar) => {
        const style = getComputedStyle(bar);
        return Math.abs(parseFloat(style.height) / parseFloat(style.getPropertyValue("--wave-max-height")) - 0.2) < 0.01;
      });
    }, undefined, { timeout: 2000 });
    await page.getByRole("button", { name: "Pause", exact: true }).click();
    assert((await emitLevel(1)).every((height) => Math.abs(height - 0.2) < 0.01), "paused media must stay still");
    await page.getByRole("button", { name: "Play", exact: true }).click();
    assert((await emitLevel(0)).every((height) => Math.abs(height - 0.2) < 0.01), "silence must stay still");
    const mediaInset = await page.locator(".notch-content-current .notch-card-art").evaluate((art) =>
      art.getBoundingClientRect().left - art.closest(".notch-surface").getBoundingClientRect().left);
    assert(Math.abs(mediaInset - 16) < 1, "focusing media controls must keep the cover inset from the edge");
    if (output) await page.screenshot({ path: `${output}/island-media.png`, clip: { x: 280, y: 0, width: 720, height: 210 } });
    await page.evaluate(() => window.__emit("notch-peek-changed", true));
    assert(await page.locator(".dynamic-notch-wrapper--peek-through").count());
    await page.evaluate(() => window.__emit("notch-peek-changed", false));
    const collapseFrames = await sampleTransition(page, () => page.evaluate(() => window.__emit("notch-outside-pointer-down", null)));
    assert(collapseFrames.some(frame => frame.width < collapseFrames.at(-1).width - 2),
      "the player should rebound to its compact width on close");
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
    assert.equal((await bounds(page)).width, 650);
    assert.equal(await page.locator(".notch-content-outgoing").count(), 0, "media reversals must not leave duplicate content");
    assert.deepEqual(errors, []);
    await context.close();
    console.log(`${style} media (bluetooth=${bluetooth}): shared header, audio levels, controls, Peek and dismissal passed`);
  }
}

async function testMusicControls() {
  const { page, context, errors } = await setup({
    media: true, mediaTitle: "Northern Lights", mediaBg: "tint",
    beforeNavigate: async (_context, page) => {
      await page.route("https://lrclib.net/**", route => route.fulfill({ json: {
        id: 49, trackName: "Northern Lights", artistName: "Test Artist", duration: 240,
        syncedLyrics: "[00:30.00] Opening verse\n[01:29.00] Here we are again\n[02:35.00] Closing bridge",
      } }));
      await page.addInitScript(() => {
        const { invoke } = window.__TAURI_INTERNALS__;
        window.__choices = [];
        window.__TAURI_INTERNALS__.invoke = async (command, args) => {
          if (command === "media_focus_app") { window.__focusedPlayer = true; return; }
          if (command === "list_media_players") return [
            { id: 0, name: "Automatic", title: "", selected: true },
            { id: 10, name: "Spotify", playing: true, title: "Northern Lights" },
            { id: 12, name: "VLC", playing: false, title: "Local track" },
          ];
          if (command === "list_audio_outputs" && window.__singleOutput) return [
            { id: "default", name: "Speaker (Realtek(R) Audio)", selected: true },
          ];
          if (command === "list_audio_outputs") return [
            { id: "default", name: "Speakers", selected: true },
            { id: "other", name: "Studio headphones", selected: false },
          ];
          if (command === "select_audio_output" || command === "select_media_player") {
            if (window.__outputDisconnected && command === "select_audio_output") throw new Error("Device disconnected");
            window.__choices.push([command, args.id]);
            return;
          }
          return invoke(command, args);
        };
      });
    },
  });
  page.setDefaultTimeout(6000);
  const button = name => page.getByRole("button", { name, exact: true });
  const capture = async (name, full = false) => {
    if (output) {
      await page.mouse.move(0, 0);
      await page.waitForTimeout(520);
      await page.screenshot({ path: output + "/" + name + ".png",
        clip: full ? undefined : { x: 280, y: 0, width: 720, height: 250 } });
    }
  };
  const expanding = await sampleTransition(page, () => page.locator(".notch-surface").click());
  assert(expanding.some(frame => frame.width > expanding.at(-1).width + 5), "music player should bounce on open");
  await page.locator(".notch-card-art").getByRole("button", { name: "Open Playing App" }).click();
  await page.waitForFunction(() => window.__focusedPlayer);
  const checkPlayerPicker = async () => {
    const bars = await page.locator(".music-source .notch-equalizer-wave").boundingBox();
    const target = await button("Choose player").boundingBox();
    const arrow = await button("Choose player").locator("svg").boundingBox();
    assert(bars.x >= target.x && bars.x + bars.width < arrow.x && arrow.x + arrow.width <= target.x + target.width,
      "the equalizer and arrow should be separate and share the same click area");
  };
  await checkPlayerPicker();
  await page.mouse.move(0, 0);
  const checkTimeline = async () => {
    const dimensions = await page.locator(".notch-scrubber-track").evaluate(track => {
      const thumb = getComputedStyle(track.querySelector(".notch-scrubber-thumb"));
      return [
        getComputedStyle(track).height,
        getComputedStyle(track.querySelector(".notch-scrubber-wave")).height,
        thumb.width, thumb.height, thumb.borderWidth,
      ];
    });
    assert.deepEqual(dimensions, ["6px", "15px", "14px", "14px", "2px"]);
  };
  await checkTimeline();
  await page.locator(".notch-lyrics-line--active", { hasText: "Here we are again" }).waitFor();
  const media = page.locator(".notch-media-layout--lyrics");
  assert.equal(await media.locator(".music-heart").count(), 1);
  assert.equal(await media.locator(".music-transport > button:last-child.music-heart").count(), 1);
  assert.equal(await page.getByRole("button", { name: /^(Show|Hide) lyrics$/ }).count(), 0);
  const header = await media.locator(".notch-card-top-row").boundingBox();
  const details = await media.locator(".notch-media-details").boundingBox();
  const panel = await media.locator(".notch-lyrics-panel").boundingBox();
  assert.equal(header.width, 348 - 32, "player keeps its standalone width minus side padding");
  assert.equal(details.width, header.width);
  assert.equal(panel.width, 302 - 10, "lyrics keep their previous width minus side padding");
  assert.equal(panel.x - (details.x + details.width), 20);
  const menu = page.locator(".music-menu");
  const slider = page.getByRole("slider", { name: "Playback position" });
  const mediaDuration = () => page.locator(".notch-surface").evaluate(node =>
    parseFloat(getComputedStyle(node).getPropertyValue("--surface-duration")));
  assert(await mediaDuration() <= 300, "the media card should open in 300ms or less");
  const checkMenu = async (tab, narrow = false) => {
    await menu.waitFor();
    for (const name of ["Players", "Output", "Favourites"]) {
      assert.equal(await button(name).getAttribute("aria-pressed"), String(tab === name));
    }
    await page.locator(".notch-lyrics-panel").waitFor({ state: "hidden" });
    await page.locator(".notch-surface").evaluate(node => Promise.allSettled(
      node.getAnimations({ subtree: true }).filter(a => a.effect.getTiming().iterations !== Infinity).map(a => a.finished),
    ));
    const frame = await bounds(page);
    const pane = await menu.boundingBox();
    assert.equal(await menu.evaluate(node => getComputedStyle(node).backgroundColor), "rgba(0, 0, 0, 0)",
      "the menu must share the lyrics background");
    assert(pane.x >= frame.x - 1 && pane.y >= frame.y - 1 &&
      pane.x + pane.width <= frame.x + frame.width + 1 && pane.y + pane.height <= frame.y + frame.height + 1);
    assert(await menu.evaluate(node => node.scrollWidth <= node.clientWidth + 1), "picker must not overflow horizontally");
    if (narrow) {
      assert(frame.width <= 460 && pane.width >= frame.width * .85, "narrow picker takes the full surface");
      assert.equal(await button("Choose player").count(), 0);
      assert.equal(await slider.count(), 0);
      return;
    }
    assert.deepEqual([frame.width, frame.height], [650, 184]);
    assert(pane.x >= details.x + details.width && pane.width >= 260, "picker must stay in the lyrics pane");
    assert.deepEqual(await page.locator(".notch-card-top-row").boundingBox(), header);
    assert.deepEqual(await page.locator(".notch-media-details").boundingBox(), details);
    assert(await slider.isEnabled());
    assert(await button("Remove from Notch favourites").isVisible());
  };
  await capture("player-default");
  await button("Save to Notch favourites").click();
  assert.equal(await button("Remove from Notch favourites").getAttribute("aria-pressed"), "true");
  await capture("player");
  await button("Choose player").click();
  await checkMenu("Players");
  await capture("music-menu");
  // Interrupt a close before it finishes. The controls must be inert while
  // departing and reverse on the very same element, without a second picker.
  const reversal = await page.evaluate(async () => {
    const nextFrame = () => new Promise(resolve => requestAnimationFrame(resolve));
    const options = document.querySelector(".music-pane--options");
    const moving = node => node.getAnimations().some(a => a.transitionProperty === "opacity");
    options.querySelector(".music-close").click();
    await nextFrame();
    const lyrics = document.querySelector(".music-pane--lyrics");
    const exiting = options.inert && moving(options) && !lyrics.inert && moving(lyrics);
    await nextFrame();
    document.querySelector(".music-source button").click();
    await nextFrame();
    return {
      exiting,
      reversed: !options.inert && options === document.querySelector(".music-pane--options") && moving(options),
    };
  });
  assert.deepEqual(reversal, { exiting: true, reversed: true });
  await checkMenu("Players");
  assert.equal(await menu.count(), 1);
  await button("Pause").click();
  await button("Play").waitFor();
  await slider.press("ArrowRight");
  await page.waitForFunction(() => window.__seeks.length > 0);
  await button("Play").click();
  await button("Pause").waitFor();
  await page.evaluate(() => { window.__focusedPlayer = false; });
  await button("Open Playing App").click();
  await page.waitForFunction(() => window.__focusedPlayer);
  await page.locator(".music-choice", { hasText: "VLC" }).click();
  await page.locator(".notch-lyrics-panel").waitFor();
  await button("Choose audio output").click();
  await checkMenu("Output");
  await capture("outputs");
  await page.evaluate(() => { window.__singleOutput = true; });
  await button("Refresh list").click();
  await button("Speaker (Realtek(R) Audio)").waitFor();
  await capture("output-single");
  await page.evaluate(() => { window.__singleOutput = false; });
  await button("Refresh list").click();
  await page.evaluate(() => { window.__outputDisconnected = true; });
  await button("Studio headphones").click();
  await page.getByText("Windows couldn’t switch outputs.", { exact: false }).waitFor();
  await page.evaluate(() => { window.__outputDisconnected = false; });
  await button("Refresh list").click();
  await button("Studio headphones").click();
  assert.deepEqual(await page.evaluate(() => window.__choices), [["select_media_player", 12], ["select_audio_output", "other"]]);
  await page.locator(".notch-lyrics-panel").waitFor();
  const checkLyricsTools = async screenLabel => {
    const labels = await page.locator(".lyrics-tools button").evaluateAll(
      buttons => buttons.map(button => button.getAttribute("aria-label")));
    assert.deepEqual(labels, ["Compact lyrics", screenLabel]);
  };
  await checkLyricsTools("Full-screen lyrics");
  await button("Compact lyrics").click();
  await page.mouse.move(0, 0);
  await capture("synced");
  await checkPlayerPicker();
  await button("Full-screen lyrics").click();
  await page.locator(".immersive-player .notch-lyrics-line--active", { hasText: "Here we are again" }).waitFor();
  assert.equal(await page.locator(".notch-card-controls-row").isVisible(), false);
  await capture("immersive", true);
  await checkLyricsTools("Exit full-screen lyrics");
  await checkTimeline();
  assert.equal(await slider.count(), 1);
  await slider.press("Home");
  await page.waitForFunction(() => window.__seeks.at(-1)?.positionSec === 0);
  assert.deepEqual(await page.evaluate(() => {
    const { x, y, width, height } = window.__regions.at(-1).regions[0];
    return [x, y, width, height];
  }), [0, 0, 1280, 720]);
  await button("Opening verse").click();
  await page.waitForFunction(() => window.__seeks.at(-1)?.positionSec === 30);
  await page.keyboard.press("Escape");
  await button("Full-screen lyrics").waitFor();
  await page.waitForTimeout(520);
  const closing = await sampleTransition(page, () => page.keyboard.press("Escape"));
  assert(await mediaDuration() <= 300, "the media card should close in 300ms or less");
  assert(closing.some(frame => frame.width < closing.at(-1).width - 2), "compact lyrics should rebound on close");
  assert.equal(await page.locator(".notch-page-dots").count(), 0);
  await page.locator(".notch-card-title", { hasText: "Opening verse" }).waitFor();
  await capture("compact-lyric");
  await page.reload();
  await page.locator(".notch-card-title", { hasText: "Here we are again" }).waitFor();
  await page.locator(".notch-surface").click();
  await button("Choose player").click();
  await button("Favourites").click();
  await checkMenu("Favourites");
  await capture("favourites");
  await button("Remove Northern Lights from favourites").click();
  assert.equal(await menu.locator(".music-choice").count(), 0);
  await button("Save to Notch favourites").waitFor();
  await capture("favourites-empty");
  await button("Save to Notch favourites").click();
  await button("Remove Northern Lights from favourites").waitFor();
  await button("Remove from Notch favourites").click();
  await button("Players").click();
  await page.setViewportSize({ width: 460, height: 690 });
  await checkMenu("Players", true);
  await button("Close music options").click();
  await page.locator(".notch-lyrics-panel").waitFor();
  await page.setViewportSize({ width: 1280, height: 720 });
  await button("Save to Notch favourites").waitFor();
  await checkLyricsTools("Full-screen lyrics");
  assert.equal(await button("Compact lyrics").getAttribute("aria-pressed"), "true");
  await page.evaluate(() => {
    const data = JSON.parse(localStorage.getItem("mock-native-data"));
    data.notch_music_preferences_v1 = JSON.stringify({ compact: true, favourites: [
      { title: "Northern Lights", artist: "Test Artist" },
      { title: "The Pool", artist: "Stephen Sanchez" },
      { title: "The Fate of the One Not Chosen", artist: "mudi" },
      { title: "K.", artist: "Cigarettes After Sex" },
      { title: "A long song name that should truncate without covering the heart", artist: "Very long artist name" },
    ] });
    localStorage.setItem("mock-native-data", JSON.stringify(data));
  });
  await page.reload();
  await page.locator(".notch-surface.dynamic-notch--activity").click();
  await button("Choose player").click();
  await button("Favourites").click();
  await checkMenu("Favourites");
  await capture("favourites-list");
  const list = menu.locator(".music-list");
  await list.hover();
  await page.mouse.wheel(0, 250);
  await page.waitForFunction(() => document.querySelector(".music-list")?.scrollTop > 50);
  assert.equal(await page.evaluate(() => window.__volumeSteps.length), 0, "scrolling favourites must not change volume");
  assert(await list.evaluate(node => node.scrollWidth <= node.clientWidth + 1));
  await list.locator(".music-heart").last().click();
  assert.equal(await list.locator(".music-choice").count(), 4);
  await button("Close music options").click();
  await menu.waitFor({ state: "detached" });
  await page.evaluate(() => window.__emit("notch-settings-updated", { key: "displayStyle", value: "notch" }));
  await page.waitForFunction(() => document.querySelector('[data-style-phase="idle"] .notch-surface')
    ?.getBoundingClientRect().y === 0);
  await page.evaluate(() => window.__emit("notch-settings-updated", { key: "appearance",
    value: { position: "center", size: 125, opacity: 100, corners: 100 } }));
  await page.waitForFunction(() => Math.abs(document.querySelector(".notch-surface").getBoundingClientRect().width - 812.5) < 0.1);
  const controls = await media.locator(".notch-media-details").boundingBox();
  for (const selector of [".lyrics-tools", ".notch-lyrics-panel", ".notch-lyrics-line--active"]) {
    const lyrics = await media.locator(selector).boundingBox();
    assert(lyrics.x >= controls.x + controls.width + 20, selector + " overlaps the player at 125% size");
  }
  if (output) await page.screenshot({ path: output + "/lyrics-125.png", clip: { x: 200, y: 0, width: 880, height: 260 } });
  assert.deepEqual(errors, []);
  await context.close();

  const plain = await setup({
    style: "notch", media: true, mediaTitle: "Untimed song", reducedMotion: "reduce",
    beforeNavigate: async (_context, p) => {
      await p.route("https://lrclib.net/**", route => route.fulfill({ json: {
        id: 50, trackName: "Untimed song", artistName: "Test Artist", duration: 240,
        plainLyrics: "Opening verse\nClosing bridge",
      } }));
    },
  });
  const p = plain.page;
  p.setDefaultTimeout(7000);
  await p.locator(".notch-surface").click();
  await p.locator(".notch-lyrics-line--plain").first().waitFor();
  assert.equal(await p.locator(".lyrics-timing").count(), 0);
  await p.getByRole("button", { name: "Choose player", exact: true }).click();
  await p.locator(".music-pane--lyrics").waitFor({ state: "detached" });
  assert.equal(await p.locator(".music-pane--options").evaluate(node =>
    getComputedStyle(node).transitionProperty), "none", "respect reduced motion when opening options");
  await p.keyboard.press("Escape");
  await p.locator(".music-pane--options").waitFor({ state: "detached" });
  await p.locator(".notch-lyrics-line--plain").first().waitFor();
  await p.getByRole("button", { name: "Compact lyrics", exact: true }).click();
  await p.getByRole("button", { name: "Full-screen lyrics", exact: true }).click();
  await p.setViewportSize({ width: 460, height: 690 });
  const smallPanel = await p.locator(".immersive-player .notch-lyrics-panel").boundingBox();
  assert(smallPanel.height > 300 && smallPanel.x + smallPanel.width <= 460);
  await p.getByRole("button", { name: "Exit full-screen lyrics" }).click();
  await p.setViewportSize({ width: 1280, height: 720 });
  await p.keyboard.press("Escape");
  await p.locator(".notch-surface.dynamic-notch--activity").waitFor();
  assert.equal(await p.locator(".notch-card-title").textContent(), "Untimed song");
  assert.equal(await p.locator(".notch-page-dots").count(), 0);
  assert.deepEqual(plain.errors, []);
  await plain.context.close();
  console.log("Player, timeline, output picker, local favourites, compact and full-screen lyrics and persistence passed");
}

async function testCaptureLayout(style, islandTheme = "ios") {
  const { context, page, errors } = await setup({ style, islandTheme });
  page.setDefaultTimeout(4000);
  const surface = page.locator(".notch-surface");
  const button = name => page.getByRole("button", { name, exact: true });
  const shot = async (name) => {
    await page.mouse.move(120, 200);
    await page.waitForTimeout(500);
    if (output) await page.screenshot({ path: output + "/" + style + "-" + islandTheme + "-" + name + ".png",
      clip: { x:260, y:0, width:760, height:260 } });
  };
  try {
    for (let i=0; i<3; i++) {
      await surface.dispatchEvent("wheel", { deltaX:75, bubbles:true });
      await page.waitForTimeout(280);
    }
    await button("Open quick capture").click();
    await button("New capture").waitFor();
    await shot("empty");
    const editor = page.getByLabel("Capture text");
    const notes = ["#FFB16A", "https://example.org/design/notes", "Weekend plans\nCatch the early train to the coast.", "Studio session\nBring the headphones and a spare cable.\n\nCheck the new mix before Friday."];
    for (const note of notes) {
      await button("New capture").click();
      await editor.fill(note);
      if (note === notes.at(-1)) await shot("editor");
      await editor.press("Control+Enter");
    }
    const list = page.getByRole("list", {name:"Saved captures"});
    const studio = list.getByRole("button", { name:/Studio session/ });
    await studio.hover();
    await list.getByRole("listitem").filter({hasText:"Studio session"}).getByRole("button", {name:"Pin capture"}).click();
    await button("Unpin capture").waitFor();
    await shot("library");
    await studio.press("ArrowRight");
    await page.keyboard.press("Enter");
    await page.locator(".capture-body").getByText("Weekend plans").waitFor();
    await page.keyboard.press("Escape");
    await button("Pinned").click();
    assert.equal(await list.getByRole("listitem").count(),1);
    await button("All notes").click();
    await page.keyboard.press("Control+f");
    const search = page.getByLabel("Search captures");
    assert(await search.evaluate(el => el === document.activeElement));
    await search.fill("missing note");
    await page.getByText("No matching notes").waitFor();
    await search.press("Escape");
    await studio.waitFor();
    await button("New capture").click();
    await editor.fill("Keep this draft");
    await editor.press("Escape");
    await studio.click();
    await button("Edit capture").click();
    await editor.fill("W".repeat(1200));
    await button("Save changes").click();
    await list.getByRole("button", { name:/WWWWW/ }).click();
    assert(await page.locator(".capture-body").evaluate(el => el.scrollWidth <= el.clientWidth && el.scrollHeight > el.clientHeight));
    await button("Back").click();
    await button("New capture").click();
    assert.equal(await editor.inputValue(),"Keep this draft");
    await editor.press("Escape");
    const original = await bounds(page);
    await button("Clipboard history").click();
    await shot("clipboard-empty");
    const clipboard = await bounds(page);
    assert.equal(original.width,clipboard.width);
    assert.equal(original.height,clipboard.height);
    await button("Notes").click();
    assert.equal(await list.getByRole("listitem").count(),notes.length);
    if (style === "island" && islandTheme === "ios") {
      await page.setViewportSize({width: 540, height: 540});
      const checkFit = async () => {
        await page.waitForTimeout(650);
        const frame = await surface.boundingBox();
        assert(frame.x >= 0 && frame.x + frame.width <= 540);
        for (const rect of await page.locator(".shelf-toolbar button, .clip-cell:first-child, .workbench-modes button, .workbench-save button")
          .evaluateAll(nodes => nodes.map(n => n.getBoundingClientRect().toJSON()))) {
          assert(rect.left >= frame.x && rect.right <= frame.x + frame.width &&
            rect.top >= frame.y && rect.bottom <= frame.y + frame.height, "Shelf controls must stay inside the notch");
        }
      };
      await checkFit();
      await button("Next cards").click();
      await page.waitForFunction(() => document.querySelector(".clip-strip").scrollLeft > 20);
      await button("File Hub").click();
      await button("Convert").click();
      await checkFit();
      await button("Close tools").click();
    }
    await button("Pocket").click();
    await page.getByRole("region", { name:"File Hub" }).waitFor();
    await button("Clipboard history").click();
    await page.getByText("No clips yet.").waitFor();
    await button("Notes").click();
    assert.equal(await list.getByRole("listitem").count(),notes.length);
    assert.deepEqual(errors, []);
    console.log(style + " " + islandTheme + " capture layout and draft checks passed");
  } catch (error) {
    await shot("failed");
    console.log(errors, await page.locator("body").innerText());
    throw error;
  } finally { await context.close(); }
}

async function testSmartTools(style) {
  const { context, page, errors } = await setup({ style, mediaTitle: "Northern Lights", beforeNavigate: async (_, p) => {
    await p.addInitScript(() => {
      const original = window.__TAURI_INTERNALS__.invoke;
      const now = Date.now();
      const clips = [
        {text: "#70B3FF"}, {text: "const message = 'Hello';\nfunction greet() {\n  return message;\n}"},
        {text: "https://example.org/articles/design-tips"}, {text: "128 × 128", imageKey: "12345678abcdef12", screenshot: true},
        {text: "Report.txt", paths: ["C:/Sample/Report.txt"]}, {text:"#24B178"}, {text:"rgb(245, 104, 144)"},
        {text:"#AF5EE5"}, {text:"#FBB04F"},
      ].map((item,i) => ({ ...item, id: String(i), copiedAt: now - 120000 * i }));
      Object.defineProperty(navigator, "clipboard", {value:{
        async writeText(text) {window.__copied = text;},
        async write(items) {window.__imageCopied = (await items[0].getType("image/png")).size;},
      }});
      window.__TAURI_INTERNALS__.invoke = async (cmd,args) => {
        if (cmd === "load_notch_data") return { ...await original(cmd,args),
          notch_clipboard_history_v1: JSON.stringify(clips),
          notch_file_hub_folders: JSON.stringify(["C:/Sample/Projects"]),
          "notch.fileShortcuts.v1": JSON.stringify(["C:/Sample/Sketch.pdf","C:/Sample/Report.txt","C:/Sample/Sunset.png","C:/Sample/Projects"]) };
        if (cmd === "clipboard_snapshot") return { sequence: 2 };
        if (cmd === "clipboard_image") return (await fetch("/icon.png")).arrayBuffer();
        if (cmd === "clipboard_copy_files") { window.__files = args.paths; return; }
        if (cmd === "shortcut_file") return false;
        if (cmd === "shortcut_thumbnail") return args.path.endsWith(".png") ? window.__sampleArt : null;
        if (cmd === "shortcut_preview") return {kind:"image", src:window.__sampleArt, extension:"png", sizeBytes:101234};
        if (cmd === "hub_image") {
          window.__imageArgs = args;
          return { before: 101234, after: 54321, width: 128, height: 128,
            preview:window.__sampleArt,
            path: args.save ? "C:/Sample/Result." + (args.tolerance ? "png" : args.format) : null };
        }
        if (cmd === "hub_archive") return {before:1200, after:320, path:args.unpack ? "C:/Sample/Unzipped" : "C:/Sample/Example.zip",folder:args.unpack};
        if (cmd === "hub_share") {window.__shared = args.path; return;}
        return original(cmd,args);
      };
    });
  }});
  page.setDefaultTimeout(4500);
  const button = name => page.getByRole("button", { name, exact:true });
  const swipe = async () => {
    await page.locator(".notch-surface").dispatchEvent("wheel",{deltaX:75,bubbles:true});
    await page.waitForTimeout(490);
  };
  const shot = async name => {
    await page.mouse.move(100, 200);
    await page.waitForTimeout(530);
    if (output) await page.screenshot({path:output+"/"+style+"-"+name+".png",clip:{x:260,y:0,width:760,height:260}});
  };
  try {
    await swipe(); await swipe(); await swipe();
    await button("Open quick capture").click();
    await button("Clipboard history").click();
    await button("Images & files").click();
    await button("Enable history").click();
    await shot("gallery");
    await button("Next cards").click();
    await page.waitForFunction(() => document.querySelector(".clip-strip").scrollLeft > 20);
    await button("Previous cards").click();
    await button("Colors").click();
    await shot("swatches");
    await button("Colors #70B3FF").click();
    await button("RGB").click();
    assert.equal(await page.evaluate(() => window.__copied),"rgb(112, 179, 255)");
    await button("Back").click();
    await button("Screenshots").click();
    await page.locator(".clip-image img").waitFor();
    await page.locator(".clip-card").hover();
    await button("Copy clipboard item").click();
    await page.waitForFunction(() => window.__imageCopied > 0);
    await button("Files").click();
    await page.locator(".clip-card").hover();
    await button("Copy clipboard item").click();
    assert.deepEqual(await page.evaluate(() => window.__files),["C:/Sample/Report.txt"]);
    await button("Code").click();
    await page.locator(".clip-card").click();
    await page.locator(".clip-detail .clip-keyword").first().waitFor();
    await button("Back").click();
    await swipe();
    await shot("files");
    await button("Filter and sort files").click();
    await button("Images").click();
    assert.equal(await button("Open folder Projects").count(),0);
    await button("Preview Sunset.png").click();
    await page.getByRole("region", {name:"File preview"}).waitFor();
    await shot("file-preview");
    await button("Back").click();
    await button("Filter and sort files").click();
    await button("All").click();
    await button("Open folder Projects").waitFor();
    await button("Convert").click();
    await page.getByLabel("Quality").fill("60");
    await button("Save copy").waitFor();
    await shot("convert");
    await button("Save copy").click();
    await button("Open result").waitFor();
    assert.equal(await page.evaluate(() => window.__imageArgs.quality),60);
    await shot("conversion-done");
    await button("Remove BG").click();
    await page.getByLabel("Sensitivity").fill("48");
    await button("Save copy").click();
    await button("Open result").waitFor();
    assert.equal(await page.evaluate(() => window.__imageArgs.tolerance),48);
    await button("Share").click();
    await button("Windows Share").click();
    assert.equal(await page.evaluate(() => window.__shared),"C:/Sample/Sunset.png");
    await button("Archive").click();
    await button("Create ZIP").click();
    await button("Open result").waitFor();
    await page.getByLabel("Source file").selectOption("C:/Sample/Example.zip");
    await button("Extract ZIP").click();
    await button("Open result").waitFor();
    await button("Close tools").click();
    await button("Open folder Unzipped").waitFor();
    await button("Pocket").click();
    await page.waitForTimeout(300);
    await page.evaluate(() => window.__emit("shortcut-drop", ["C:/Sample/Temporary.txt"]));
    await button("Preview Temporary.txt").waitFor();
    await button("File Hub").click();
    assert.equal(await button("Preview Temporary.txt").count(),0);
    await button("Pocket").click();
    await button("Preview Temporary.txt").waitFor();
    await button("Clear Pocket").click();
    assert.equal(await button("Preview Temporary.txt").count(),0);
    await shot("pocket-empty");
    await button("Convert").evaluate(tile => {
      window.chrome.webview = { postMessageWithAdditionalObjects(name, files) {
        window.__emit(name, files.map(file => "C:/Sample/" + file.name));
      }};
      const dataTransfer = new DataTransfer();
      dataTransfer.items.add(new File(["sample"],"Mock.png",{type:"image/png"}));
      for (const type of ["dragenter","dragover","drop"]) {
        tile.dispatchEvent(new DragEvent(type, {bubbles:true, cancelable:true, dataTransfer}));
      }
    });
    await button("Save copy").waitFor();
    assert.equal(await page.getByLabel("Source file").inputValue(),"C:/Sample/Mock.png");
    assert.equal(await page.locator(".notch-rim--drop-target").count(),0);
    assert.deepEqual(errors,[]);
    console.log(style+" smart clipboard, file conversions, ZIP, sharing and Pocket interactions passed");
  } catch(error) {
    await shot("error");
    console.log(errors, await page.locator("body").innerText());
    throw error;
  } finally { await context.close(); }
}

async function testProductivity(style = "island") {
  const { context, page, errors } = await setup({ style, mockClock: true, beforeNavigate: async (_ctx, p) => {
    await p.addInitScript(() => {
      const original = window.__TAURI_INTERNALS__.invoke;
      Object.defineProperty(navigator, "clipboard", {
        value: { async writeText(text) { window.__copiedText = text; } },
      });
      window.__snapshots = 0;
      window.__TAURI_INTERNALS__.invoke = async (cmd, args) => {
        if (cmd === "clipboard_snapshot") {
          window.__snapshots++;
          return { sequence: 2, text: args.since === null ? null : "Sample clipboard item" };
        }
        if (cmd === "shortcut_file") return false;
        if (cmd === "shortcut_pick_folder") return "C:/Samples/Reports";
        if (cmd === "shortcut_drag") { window.__dragged = args.path; return; }
        if (cmd === "shortcut_thumbnail") return null;
        return original(cmd, args);
      };
    });
  }});
  page.setDefaultTimeout(4500);
  const surface = page.locator(".notch-surface");
  const button = name => page.getByRole("button", { name, exact: true });
  const swipe = async () => {
    await surface.dispatchEvent("wheel", { deltaX: 75, bubbles: true });
    await page.waitForTimeout(650);
  };
  const shot = async name => {
    await page.waitForTimeout(320);
    if (output) await page.screenshot({ path: output + "/" + style + "-" + name + ".png", clip: { x: 260, y: 0, width: 760, height: 260 } });
  };
  try {
    await swipe();
    await button("Open calendar").click();
    await button("Add meeting").click();
    await page.getByLabel("Meeting title").fill("Review meeting");
    const time = await page.evaluate(() => {
      const date = new Date(Date.now() + 12 * 60000);
      return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
    });
    await page.getByLabel("Meeting time").fill(time);
    await shot("meeting");
    await button("Save").click();
    await page.locator(".agenda-event").getByText("Review meeting").waitFor();
    const chooser = page.waitForEvent("filechooser");
    await button("Import calendar").click();
    const file = await chooser;
    await page.evaluate(() => window.__emit("notch-outside-pointer-down", null));
    await file.setFiles({
      name: "example.ics", mimeType: "text/calendar",
      buffer: Buffer.from("BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:mock\r\nSUMMARY:Demo sync\r\nDTSTART:20990504T121500Z\r\nEND:VEVENT\r\nEND:VCALENDAR"),
    });
    await page.getByText("Demo sync").waitFor();
    await shot("agenda");
    await page.keyboard.press("Escape");
    await page.waitForTimeout(500);
    await page.clock.fastForward(120000);
    await page.locator(".osd-notif-title", { hasText: "Review meeting" }).waitFor();
    await shot("reminder");
    await page.locator(".osd-notif-title").click();
    await page.locator(".agenda").waitFor();
    await page.waitForTimeout(500);
    await swipe();
    await button("Pomodoro").click();
    await button("5 minutes").click();
    await button("Start focus").click();
    await page.clock.fastForward(300100);
    await page.getByText("Short break").waitFor();
    await page.getByText("Today · 5 min · 1 session").waitFor();
    await shot("break");
    await button("Skip break").click();
    await swipe();
    await button("New capture").click();
    await page.getByLabel("Capture text").fill("Trip ideas");
    await button("Save").click();
    await page.locator(".clip-card").hover();
    await button("Pin capture").click();
    await button("Edit capture").click();
    await page.getByLabel("Capture text").fill("Trip ideas\nReserve train tickets");
    await button("Save changes").click();
    await page.getByLabel("Search captures").fill("train");
    await button("Unpin capture").waitFor();
    await page.locator(".clip-card").hover();
    await button("Copy capture").click();
    assert.equal(await page.evaluate(() => window.__copiedText), "Trip ideas\nReserve train tickets");
    await shot("notes");
    await button("Clipboard history").click();
    assert.equal(await page.evaluate(() => window.__snapshots), 0);
    await button("Enable history").click();
    await page.getByRole("button", {name: /Sample clipboard/}).hover();
    await button("Pin clipboard item").click();
    await page.getByLabel("Search clipboard").fill("sample");
    await button("Unpin clipboard item").waitFor();
    await page.locator(".clip-card").hover();
    await button("Copy clipboard item").click();
    assert.equal(await page.evaluate(() => window.__copiedText), "Sample clipboard item");
    await shot("clipboard");
    await button("Recording").click();
    await swipe();
    await button("Add folder").click();
    await button("Open folder Reports").waitFor();
    await page.evaluate(() => window.__emit("shortcut-drop", ["C:/Samples/April.txt"]));
    await button("Preview April.txt").waitFor();
    await shot("hub");
    await page.getByLabel("Search files and folders").fill("April");
    assert.equal(await button("Open folder Reports").count(), 0);
    const card = await button("Preview April.txt").boundingBox();
    await page.mouse.move(card.x + 12, card.y + 20);
    await page.mouse.down();
    await page.mouse.move(card.x + 100, card.y + 26, { steps: 6 });
    await page.mouse.up();
    await page.waitForFunction(() => window.__dragged === "C:/Samples/April.txt");
    await button("Two-column list").click();
    await page.getByLabel("Search files and folders").fill("Reports");
    await button("Open folder Reports").waitFor();
    await shot("folders");
    await page.reload();
    await page.locator(".notch-surface").waitFor();
    await page.waitForTimeout(550);
    await swipe();
    await button("Open calendar").click();
    await page.getByText("Demo sync").waitFor();
    await page.waitForTimeout(500);
    await swipe();
    await page.getByText("Today · 5 min · 1 session").waitFor();
    await swipe();
    await button("Unpin capture").waitFor();
    await button("Clipboard history").click();
    await button("Unpin clipboard item").waitFor();
    await button("Enable history").waitFor();
    await page.locator(".clip-card").hover();
    await button("Unpin clipboard item").click();
    await button("Clear unpinned").click();
    await page.getByText("No clips yet.").waitFor();
    await swipe();
    await button("Open folder Reports").waitFor();
    assert.deepEqual(errors, []);
    console.log(style + " productivity interactions passed");
  } catch (error) {
    await shot("failure");
    console.log(errors, await page.locator("body").innerText());
    throw error;
  } finally { await context.close(); }
}

try {
  const captureOnly = process.argv.includes("--capture");
  const smartOnly = process.argv.includes("--smart-tools") || captureOnly;
  const productivityOnly = process.argv.includes("--productivity") || smartOnly;
  const powerOnly = process.argv.includes("--pip-power");
  const dragOnly = process.argv.includes("--drag-rim");
  const dashboardOnly = process.argv.includes("--dashboard");
  const resourcesOnly = process.argv.includes("--resources");
  const stabilityOnly = process.argv.includes("--stability");
  const offlineOnly = process.argv.includes("--offline-artwork");
  const privacyOnly = process.argv.includes("--privacy");
  const musicOnly = process.argv.includes("--music-controls");
  if (captureOnly) {
    await testCaptureLayout("island");
    await testCaptureLayout("notch");
    await testCaptureLayout("island", "oneui");
  } else if (smartOnly) {
    await testSmartTools("island");
    await testSmartTools("notch");
  } else if (productivityOnly) {
    await testProductivity("island");
    await testProductivity("notch");
  }
  else if (musicOnly) await testMusicControls();
  else if (privacyOnly) await testPrivacyIndicators();
  else if (offlineOnly) await testOfflineArtwork();
  else if (stabilityOnly) await testNotchStability();
  else if (resourcesOnly) await testResourceUse();
  else if (dashboardOnly) await testDashboard();
  else if (dragOnly) await testDragRim();
  else if (powerOnly) await testPipPowerTransitions();
  else if (process.argv.includes("--media")) await testMusicLayouts();
  else {
    await testNotchInteractions();
    await testProductivity();
    await testSmartTools("island");
    await testPrivacyIndicators();
    await testMusicControls();
  }
  for (const reducedMotion of powerOnly || dragOnly || dashboardOnly || resourcesOnly || stabilityOnly || offlineOnly || privacyOnly || musicOnly || productivityOnly ? [] : ["no-preference", "reduce"]) {
    const clock = await setup({ media: true, mediaTitle: "Darshana", reducedMotion });
    const p = clock.page;
    await p.locator('.notch-media-layout[aria-label="Darshana"]').waitFor();
    await p.locator(".notch-surface").click();
    await p.waitForTimeout(600);
    const wave = p.locator(".notch-scrubber-wave");
    const readWave = () => wave.locator("path").evaluateAll((paths) => paths.map((path) => {
      const [animation] = path.getAnimations();
      return { shape: getComputedStyle(path).d, state: animation.playState, direction: animation.effect.getTiming().direction };
    }));
    if (reducedMotion === "reduce") {
      assert.equal(await wave.evaluate((node) => getComputedStyle(node).display), "none");
    } else {
      const before = await readWave();
      await p.evaluate(() => window.__emit("audio-output-bands", [0, 0, 0, 0, 0, 0]));
      const frames = [before];
      for (let i = 0; i < 5; i++) {
        await p.waitForTimeout(90);
        frames.push(await readWave());
      }
      assert.equal(before.length, 5);
      assert(before.every(({ direction }) => direction === "normal"));
      assert(frames.every((frame) => frame.every(({ state, shape }) => state === "running" && shape.startsWith('path("M 0 16'))));
      assert(before.every((_, index) => new Set(frames.map((frame) => frame[index].shape)).size > 4),
        "all five bands must change shape continuously through silence");
      const bands = await wave.locator("path").evaluateAll((paths) => paths.map((path) => {
        const [animation] = path.getAnimations();
        const { delay, duration } = animation.effect.getTiming();
        const previousTime = animation.currentTime;
        const seekCycle = (phase) => { animation.currentTime = delay + duration * (1 + phase); };
        const peaks = [0.22, 0.4, 0.58].map((phase) => {
          seekCycle(phase);
          const length = path.getTotalLength();
          let crest = path.getPointAtLength(0);
          for (let i = 1; i < 120; i++) {
            const point = path.getPointAtLength(length * i / 120);
            if (point.y < crest.y) crest = point;
          }
          return crest.x;
        });
        const coordinates = (phase) => {
          seekCycle((phase + 1) % 1);
          return getComputedStyle(path).d.match(/-?\d+(?:\.\d+)?/g).map(Number);
        };
        const changes = Array.from({ length: 8 }, (_, knot) => {
          const phase = knot / 8;
          const previous = coordinates(phase - 0.004);
          const center = coordinates(phase);
          const next = coordinates(phase + 0.004);
          return Math.max(...center.map((value, i) => Math.abs(next[i] - 2 * value + previous[i])));
        });
        animation.currentTime = previousTime;
        return { peaks, acceleration: Math.max(...changes) };
      }));
      assert(bands.every(({ peaks: [first, second, third] }) => second > first + 5 && third > second + 5),
        "the visible crest on every band must travel from left to right");
      assert(bands.every(({ acceleration }) => acceleration < 0.09),
        `the contour must keep a steady velocity through keyframes and the loop boundary: ${JSON.stringify(bands)}`);
      assert(await wave.evaluate((node) => {
        const wave = node.getBoundingClientRect();
        const fill = node.parentElement.querySelector(".notch-scrubber-fill").getBoundingClientRect();
        const crest = node.querySelector(".notch-scrubber-wave-back").getBoundingClientRect();
        return Math.abs(wave.left - fill.left) < 0.1 && Math.abs(wave.right - fill.right) < 0.1
          && wave.top < fill.top && crest.height > 2 && crest.height <= 15;
      }), "the moving wave must stay thin and span only the played portion");
      if (output) await p.screenshot({ path: `${output}/media-timeline-wave.png`, clip: { x: 430, y: 0, width: 420, height: 180 } });
    }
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
          gap: Math.abs(trailEnd - (marker.left + marker.right) / 2),
          playing: rail.querySelector(".notch-scrubber-wave").dataset.playing === "true" });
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
    const settling = reducedMotion === "reduce" ? null : p.evaluate(() => new Promise((resolve) => {
      const svg = document.querySelector(".notch-scrubber-wave");
      const group = svg.querySelector("g");
      const [animation] = svg.querySelector(".notch-scrubber-wave-back").getAnimations();
      const frames = [];
      const deadline = performance.now() + 1_000;
      const sample = () => {
        if (svg.dataset.playing === "false") {
          frames.push({ time: animation.currentTime, rate: animation.playbackRate,
            opacity: Number(getComputedStyle(group).opacity), state: animation.playState });
          if (animation.playState === "paused") { resolve(frames); return; }
        }
        if (performance.now() < deadline) requestAnimationFrame(sample);
        else resolve(frames);
      };
      requestAnimationFrame(sample);
    }));
    await p.getByRole("button", { name: "Pause", exact: true }).click();
    assert.equal(await wave.getAttribute("data-playing"), "false");
    if (reducedMotion !== "reduce") {
      const coast = await settling;
      assert(coast.some(({ state, rate, opacity }) => state === "running" && rate > 0 && rate < 0.95 && opacity > 0 && opacity < 1),
        "pausing should slow down the wave while it fades");
      assert(coast.at(-1).time > coast[0].time, "the crests should travel during the pause transition");
      const pausedWave = await readWave();
      assert(pausedWave.every(({ state }) => state === "paused"));
      await p.waitForTimeout(240);
      assert.deepEqual(await readWave(), pausedWave);
      assert((await wave.locator("g").boundingBox()).height < 0.1, "paused crests must settle onto the rail");
    }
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
    await p.evaluate(() => { window.__toggleAckDelayMs = 180; });
    await p.getByRole("button", { name: "Play", exact: true }).click();
    if (reducedMotion !== "reduce") assert((await readWave()).every(({ state }) => state === "running"));
    const resumeSamples = sampleClock(500);
    await p.evaluate(async () => {
      const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
      window.__reportMediaPlayback(true);
      await delay(40);
      window.__reportMediaPlayback(false);
      await delay(70);
      window.__reportMediaPlayback(false, false);
      await delay(120);
      window.__reportMediaPlayback(true);
      window.__toggleAckDelayMs = 0;
    });
    const resumed = await resumeSamples;
    assert(resumed.every((frame) => frame.playing), "brief paused and unknown reports must not interrupt a resume");
    assert(resumed.at(-1).ratio - resumed[0].ratio > 0.0015, "the playhead must keep moving through stale playback reports");
    assert(resumed.at(-1).ratio > sought[0].ratio, "resume must advance from the seek position");
    await p.evaluate(() => { window.__seekDelayMs = 240; });
    const railY = track.y + track.height / 2;
    const waveTime = () => wave.locator("path").first().evaluate((path) => path.getAnimations()[0].currentTime);
    const longWave = await wave.boundingBox();
    const beforeDrag = reducedMotion !== "reduce" ? await waveTime() : null;
    await p.mouse.move(track.x + track.width * 0.8, railY);
    await p.mouse.down();
    await p.mouse.move(track.x + track.width * 0.07, railY, { steps: 12 });
    if (reducedMotion !== "reduce") {
      const shortWave = await wave.boundingBox();
      assert(shortWave.width < longWave.width * 0.12 && shortWave.height > 0 && shortWave.height < longWave.height * 0.15,
        "a short played section must taper into a low ripple while dragging");
      assert(await waveTime() > beforeDrag, "shrinking the played section must not restart the animation");
    }
    await p.mouse.move(track.x + track.width * 0.45, railY, { steps: 8 });
    await p.mouse.up();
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

  // Opening media shows lyrics, syncs the active line and supports seeking.
  if (!privacyOnly && !musicOnly && !productivityOnly) {
    const lyricsSetup = await setup({
      media: true,
      mediaBg: "tint",
      beforeNavigate: async (_context, page) => {
        await page.route("https://lrclib.net/**", async (route) => {
          await route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({
              id: 42,
              trackName: "A very long track title to check the compact player",
              artistName: "Test Artist",
              albumName: "Test Album",
              duration: 240,
              instrumental: false,
              plainLyrics: "Opening verse\nHello I am here\nClosing bridge",
              syncedLyrics: "[00:30.00] Opening verse\n[01:29.00] Hello I am here\n[01:35.00] <01:35.2>Closing <01:35.5><01:35.7>bridge<01:36.4>",
            }),
          });
        });
      },
    });
    const { page, context, errors } = lyricsSetup;
    const baseBounds = await bounds(page);
    await page.locator(".notch-surface").click();
    await page.locator(".notch-lyrics-panel").waitFor();
    await page.waitForTimeout(600);
    const wideBounds = await bounds(page);
    assert(wideBounds.width > baseBounds.width + 150, `expected notch to widen for lyrics, got ${baseBounds.width} -> ${wideBounds.width}`);
    await page.locator(".notch-lyrics-line--active", { hasText: "Hello I am here" }).waitFor();
    const lyricSizes = await page.evaluate(() => {
      const active = document.querySelector(".notch-lyrics-line--active");
      const upcoming = document.querySelector(".notch-lyrics-line--upcoming");
      return {
        activeSize: active ? parseFloat(getComputedStyle(active).fontSize) : 0,
        activeTransitions: active ? getComputedStyle(active).transitionProperty : "",
        upcomingSize: upcoming ? parseFloat(getComputedStyle(upcoming).fontSize) : 0,
        text: active?.textContent,
      };
    });
    assert(lyricSizes.activeSize > lyricSizes.upcomingSize + 1.5,
      `expected active lyric line font size (${lyricSizes.activeSize}) to exceed upcoming (${lyricSizes.upcomingSize})`);
    assert(lyricSizes.activeTransitions.includes("font-size"),
      `expected active line transitionProperty to include font-size, got "${lyricSizes.activeTransitions}"`);
    assert.equal(lyricSizes.text, "Hello I am here");
    assert.equal(await page.locator(".notch-lyric-word").count(), 0, "a line timestamp highlights the entire line");
    await page.evaluate(() => {
      window.__emit("audio-output-bands", [0.2, 0.25, 0.45, 0.72, 0.62, 0.25]);
    });
    await page.waitForTimeout(160);
    assert.equal(await page.locator(".notch-lyric-word").count(), 0, "audio must not create word cues");
    await page.emulateMedia({ reducedMotion: "reduce" });
    assert.equal(await page.locator(".notch-lyric-word").count(), 0, "reduced motion preserves line highlighting");
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.getByRole("button", { name: "Closing bridge", exact: true }).click();
    await page.waitForFunction(() => window.__seeks.some((seek) => seek.positionSec === 95));
    const sampleWords = (positionMs, playing = false) => page.evaluate(({ positionMs, playing }) => {
      const session = {
        session_id: "test-player", title: "A very long track title to check the compact player", artist: "Test Artist",
        is_playing: playing, position_ms: positionMs, duration_sec: 240, current_sec: Math.floor(positionMs / 1000),
        sampled_at_ms: Date.now(), playback_rate: playing ? 2 : 0, can_seek: true,
      };
      window.__mediaSessionOverride = session;
      window.__emit("media-session-updated", session);
      return [...document.querySelectorAll(".notch-lyric-word")].map((node) => node.dataset.wordState);
    }, { positionMs, playing });
    const wordStates = () => page.locator(".notch-lyric-word").evaluateAll((nodes) => nodes.map((node) => node.dataset.wordState));
    await page.waitForFunction(() => window.__settledSeeks === 1);
    await sampleWords(95_000);
    await page.locator(".notch-lyrics-line--active", { hasText: "Closing bridge" }).waitFor();
    for (const reducedMotion of ["no-preference", "reduce"]) {
      await page.emulateMedia({ reducedMotion });
      for (const [position, expected] of [
        [95_199, ["upcoming", "upcoming"]], [95_200, ["active", "upcoming"]],
        [95_500, ["past", "upcoming"]], [95_700, ["past", "active"]],
        [95_680, ["past", "upcoming"]], [96_400, ["past", "past"]],
      ]) {
        await sampleWords(position);
        assert.deepEqual(await wordStates(), expected, `word states at ${position}ms (${reducedMotion})`);
      }
      await sampleWords(95_550, true);
      await page.locator('.notch-lyric-word[data-word-state="active"]', { hasText: "bridge" }).waitFor({ timeout: 1000 });
      await page.waitForFunction(() => document.querySelectorAll('.notch-lyric-word[data-word-state="past"]').length === 2,
        undefined, { timeout: 1500 });
      assert.deepEqual(await sampleWords(96_100, true), ["past", "active"], "a sub-second player correction reactivates a completed word");
    }
    await sampleWords(90_000);
    await page.locator(".notch-lyrics-line--active", { hasText: "Hello I am here" }).waitFor();
    assert.equal(await page.locator(".notch-lyric-word").count(), 0, "seeking back restores whole-line highlighting");
    await page.keyboard.press("Escape");
    await page.locator(".notch-lyrics-panel").waitFor({ state: "detached" });
    await page.waitForTimeout(600);
    const restoredBounds = await bounds(page);
    assert(Math.abs(restoredBounds.width - baseBounds.width) <= 2, `expected notch width to restore, got ${restoredBounds.width} vs ${baseBounds.width}`);

    // An offline cache from an earlier build can contain estimated word timings.
    await page.evaluate(() => {
      const saved = JSON.parse(localStorage.getItem("mock-native-data"));
      const cache = JSON.parse(saved.notch_lyrics_cache_v2);
      for (const entry of Object.values(cache)) delete entry.verifiedWordCues;
      saved.notch_lyrics_cache_v2 = JSON.stringify(cache);
      localStorage.setItem("mock-native-data", JSON.stringify(saved));
    });
    await page.addInitScript(() => Object.defineProperty(navigator, "onLine", { get: () => false }));
    await page.reload();
    await page.locator(".notch-surface").click();
    await page.getByRole("button", { name: "Closing bridge", exact: true }).click();
    await page.locator(".notch-lyrics-line--active", { hasText: "Closing bridge" }).waitFor();
    assert.equal(await page.locator(".notch-lyric-word").count(), 0, "legacy offline lyrics retain their line cues");
    assert.deepEqual(errors, []);
    await context.close();
    console.log("Lyrics panel, whole-line highlights, explicit word timing, and line seeks passed");
  }
} finally {
  await browser.close();
}
