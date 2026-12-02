import test from "node:test";
import assert from "node:assert/strict";
import {
  CAPTURE_MAX_LENGTH,
  clipCaptureText,
  extractSafeDroppedText,
  hasSafeDroppableText,
  sanitizeCaptureText,
} from "../src/services/captureSanitizer.ts";

test("sanitizeCaptureText strips NUL, control, and BiDi chars while keeping plain text and links", () => {
  assert.equal(
    sanitizeCaptureText("  https://example.com/path?a=1&b=2  \r\n"),
    "https://example.com/path?a=1&b=2",
  );
  assert.equal(
    sanitizeCaptureText("hello\x00\x07\x1b[31m\u202Eworld\u2066!"),
    "hello[31mworld!",
  );
  // HTML/JS payloads remain inert plain text without executing or stripping printable chars.
  assert.equal(
    sanitizeCaptureText("<script>alert(1)</script>"),
    "<script>alert(1)</script>",
  );
  assert.equal(
    sanitizeCaptureText("javascript:alert(1)"),
    "javascript:alert(1)",
  );
  // Preserves newlines and tabs while normalizing CRLF.
  assert.equal(sanitizeCaptureText("line1\r\n\tline2"), "line1\n\tline2");
});

test("clipCaptureText enforces max length cap", () => {
  const long = "a".repeat(CAPTURE_MAX_LENGTH + 50);
  const { text, clipped } = clipCaptureText(long);
  assert.equal(text.length, CAPTURE_MAX_LENGTH);
  assert.equal(clipped, true);
});

test("extractSafeDroppedText ignores text/html and reads plain text or uri-list safely", () => {
  const fakeTransfer = (map) => ({
    types: Object.keys(map),
    getData: (type) => map[type] ?? "",
  });

  // Never reads text/html even when present.
  const htmlOnly = fakeTransfer({ "text/html": "<script>alert(1)</script>" });
  assert.equal(hasSafeDroppableText(htmlOnly), false);
  assert.equal(extractSafeDroppedText(htmlOnly), "");

  // Reads text/uri-list skipping # comments.
  const linkDrop = fakeTransfer({
    "text/html": "<a href='https://evil.test'>Click</a>",
    "text/uri-list": "# comment\r\nhttps://example.com/docs\r\n",
  });
  assert.equal(hasSafeDroppableText(linkDrop), true);
  assert.equal(extractSafeDroppedText(linkDrop), "https://example.com/docs");

  // Strips control/BiDi chars from dropped text.
  const dirtyText = fakeTransfer({ "text/plain": "note\x00\u202E test" });
  assert.equal(extractSafeDroppedText(dirtyText), "note test");
});
