import assert from "node:assert/strict";
import test from "node:test";
import { advanceFocus } from "../src/hooks/useFocusTimer.ts";
import { rememberClip } from "../src/hooks/useClipboardHistory.ts";
import { importMeetings } from "../src/services/calendarImport.ts";
import { mergeMeetings, reminderAt } from "../src/hooks/useAgenda.ts";

test("clipboard deduplication, bounds and pin retention", () => {
  let items = [{ id: "keep", text: "keep", pinned: true }];
  for (let i = 0; i < 50; i++) items = rememberClip(items, String(i), String(i));
  assert.equal(items.length, 40);
  assert.equal(items[0].id, "keep");
  assert.equal(items[1].id, "49");
  items = rememberClip(items, "48", "duplicate");
  assert.equal(items[1].id, "48");
  assert.equal(items.length, 40);
  assert.equal(rememberClip(items, "x".repeat(4097), "long"), items);
  assert.equal(rememberClip(items, "keep", "duplicate"), items);
});

test("focus transitions grant one session per deadline and never credit breaks", () => {
  const endAt = new Date(2026, 5, 3, 10).getTime();
  const focus = { phase: "running", endAt, minutes: 25, pomodoro: true };
  const short = advanceFocus(focus, endAt);
  assert.equal(short.breakMinutes, 5);
  assert.equal(short.stats.minutes, 25);
  const done = advanceFocus(short, short.endAt);
  assert.equal(done.phase, "complete");
  assert.equal(done.stats.sessions, 1);
  assert.equal(advanceFocus(done, short.endAt + 5001).phase, "idle");
  const fourth = advanceFocus({ ...focus, stats: { ...short.stats, rounds: 3 } }, endAt);
  assert.equal(fourth.breakMinutes, 15);
  const nextDay = endAt + 86400000;
  const reset = advanceFocus({ ...focus, endAt: nextDay, stats: fourth.stats }, nextDay + 3600000);
  assert.equal(reset.phase, "idle");
  assert.equal(reset.stats.rounds, 1);
  assert.equal(reset.stats.minutes, 25);
});

test("ordinary timer completion still expires and is counted once after a reload", () => {
  const finished = advanceFocus({ phase: "running", minutes: 5, endAt: 300000 }, 300100);
  assert.equal(finished.phase, "complete");
  assert.equal(advanceFocus(finished, 300300), finished);
  assert.equal(advanceFocus(finished, 310000).stats.sessions, 1);
  const late = { phase: "running", minutes: 5, endAt: 300000 };
  assert.equal(advanceFocus(late, 370000).phase, "idle");
  const preview = advanceFocus(late, 370000, true);
  assert.equal(preview.phase, "complete");
  assert.equal(advanceFocus(preview, 375000).phase, "idle");
});

test("calendar import expands recurring meetings, skips exclusions and respects time zones", () => {
  const ics = [
    "BEGIN:VCALENDAR","VERSION:2.0","BEGIN:VEVENT","UID:weekly",
    "DTSTART;TZID=Asia/Kolkata:20261214T143000","RRULE:FREQ=WEEKLY;COUNT=3",
    "EXDATE;TZID=Asia/Kolkata:20261221T143000","SUMMARY:Design review","END:VEVENT",
    "BEGIN:VEVENT","UID:cancelled","DTSTART:20261221T090000Z","STATUS:CANCELLED",
    "SUMMARY:Cancelled","END:VEVENT","END:VCALENDAR",
  ].join("\r\n");
  const {meetings, skipped} = importMeetings(ics, Date.UTC(2026, 11, 13));
  assert.equal(skipped, 0);
  assert.deepEqual(meetings.map(m => m.start), [Date.UTC(2026, 11, 14, 9), Date.UTC(2026, 11, 28, 9)]);
  assert.equal(reminderAt(meetings[0]), Date.UTC(2026, 11, 14, 8, 50));
  const existing = [{...meetings[0], lead: 30, reminded: true}];
  const merged = mergeMeetings(existing, meetings);
  assert.equal(merged.length, 2);
  assert.equal(merged[0].lead, 30);
  assert.equal(reminderAt(merged[0]), Infinity);
});
