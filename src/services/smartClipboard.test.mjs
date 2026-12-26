import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { clipboardImageBlob } from "./smartClipboard.ts";

const png = readFileSync(new URL("../../src-tauri/icons/32x32.png", import.meta.url));

test("clipboard previews preserve PNG bytes over binary and fallback IPC", async () => {
  for (const payload of [Uint8Array.from(png).buffer, Array.from(png)]) {
    const blob = clipboardImageBlob(payload);
    assert.equal(blob.type, "image/png");
    assert.deepEqual(Buffer.from(await blob.arrayBuffer()), png);
  }
});

test("packaged WebView2 can request binary clipboard images and display blob URLs", () => {
  const config = JSON.parse(readFileSync(new URL("../../src-tauri/tauri.conf.json", import.meta.url), "utf8"));
  const directives = config.app.security.csp.split(";").map(rule => rule.trim().split(/\s+/));
  const allows = (name, source) => directives.some(([key, ...sources]) => key === name && sources.includes(source));
  assert.ok(allows("connect-src", "http://ipc.localhost"));
  assert.ok(allows("img-src", "blob:"));
});
