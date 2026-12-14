import test from "node:test";
import assert from "node:assert/strict";
import { fromSnapshot, parseColor, linkInfo, filterClips, clipType, sameClip } from "../src/services/smartClipboard.ts";
import { rememberClip } from "../src/hooks/useClipboardHistory.ts";

test("clipboard rich capture defaults on unless explicitly disabled", async () => {
  const mod = await import("../src/hooks/useClipboardHistory.ts");
  assert.equal(typeof mod.resolveRichEnabled, "function");
  assert.equal(mod.resolveRichEnabled(null), true);
  assert.equal(mod.resolveRichEnabled(undefined), true);
  assert.equal(mod.resolveRichEnabled("true"), true);
  assert.equal(mod.resolveRichEnabled("false"), false);
});

test("records images and copied paths only with separate permission", () => {
  const files = { sequence: 8, paths: ["C:/pics/a.png","C:/pics/b.png"] };
  const image = { sequence: 9, imageKey: "1234567890abcdef", screenshot: true, text: "500 × 500" };
  for (const sample of [files, image]) assert.equal(fromSnapshot(sample, false, "id", 1), null);
  const clip = fromSnapshot(files, true, "a", 50);
  assert.equal(clip.text, "a.png\nb.png");
  assert.equal(clipType(clip), "Files");
  assert.equal(filterClips([clip], "Files", "PICS").length, 1);
  const capture = fromSnapshot(image, true, "b", 90);
  assert.equal(clipType(capture), "Screenshots");
  assert.equal(clipType({...capture, screenshot: false}), "Images");
  assert.equal(sameClip(capture, {...capture, imageKey: "2222222222222222"}), false);
  assert.equal(sameClip(clip, {id: "other", text: clip.text}), false);
});

test("color conversion, category filters and safe local URL previews", () => {
  assert.equal(parseColor("#3af").rgb, "rgb(51, 170, 255)");
  assert.equal(parseColor("rgb(51, 170, 255)").hex, "#33AAFF");
  assert.equal(parseColor("rgb(999,0,0)"), null);
  assert.equal(parseColor("face"), null);
  assert.equal(linkInfo("javascript:alert(1)"), null);
  assert.equal(linkInfo("https://example.com/design-guides/figma-intro").title, "figma intro");
  const items = ["hello", "#3af", "const x = 3;", "https://example.org"].map((text,i) => ({ text, id: String(i) }));
  assert.deepEqual(items.map(clipType), ["Text","Colors","Code","Links"]);
  assert.equal(filterClips(items, "Colors", "170").length, 1);
  assert.equal(filterClips(items, "Code", "hello").length, 0);
});

test("pins, duplicates and old notes survive category migration", () => {
  const old = { id:"1", text:"saved", pinned:true };
  const items = rememberClip([old], "new", "2");
  assert.equal(items[0], old);
  assert.equal(rememberClip(items, "saved", "3"), items);
  assert.equal(rememberClip(items, "new", "4").length, 2);
  assert.equal(filterClips(items, "Pinned", "")[0], old);
});
