export const CAPTURE_MAX_LENGTH = 1_200;
export const MAX_CAPTURES = 100;

// Strip NUL, C0/DEL control chars (except \n and \t), and BiDi spoofing overrides.
const UNSAFE_TEXT_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u200E\u200F\u202A-\u202E\u2066-\u2069]/g;

export interface TransferLike {
  types: ArrayLike<string>;
  getData: (format: string) => string;
}

export function sanitizeCaptureText(raw: string): string {
  return raw
    .replace(/\r\n?/g, "\n")
    .replace(UNSAFE_TEXT_CHARS, "")
    .trim();
}

export function clipCaptureText(raw: string): { text: string; clipped: boolean } {
  const cleaned = sanitizeCaptureText(raw);
  const clipped = cleaned.length > CAPTURE_MAX_LENGTH;
  return {
    text: clipped ? cleaned.slice(0, CAPTURE_MAX_LENGTH) : cleaned,
    clipped,
  };
}

export function hasSafeDroppableText(dataTransfer: TransferLike | null): boolean {
  if (!dataTransfer) return false;
  const types = Array.from(dataTransfer.types);
  if (types.includes("Files") && !types.includes("text/plain") && !types.includes("text/uri-list")) {
    return false;
  }
  return types.some((t) => t === "text/plain" || t === "text/uri-list" || t === "Text");
}

export function extractSafeDroppedText(dataTransfer: TransferLike | null): string {
  if (!dataTransfer) return "";
  const plain = sanitizeCaptureText(dataTransfer.getData("text/plain") || dataTransfer.getData("Text"));
  if (plain) return plain;
  const uriList = dataTransfer.getData("text/uri-list");
  if (!uriList) return "";
  const cleaned = uriList
    .split(/\r?\n/)
    .map((line) => sanitizeCaptureText(line))
    .filter((line) => line && !line.startsWith("#"))
    .join("\n");
  return cleaned;
}
