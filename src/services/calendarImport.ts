import ICAL from "ical.js";
import type { Meeting } from "../hooks/useAgenda.ts";

const DAY = 86_400_000;

// Some exports give an IANA zone name without embedding a VTIMEZONE.
function timestamp(time: InstanceType<typeof ICAL.Time>, zone?: string) {
  if (!zone || time.isDate || time.zone.tzid !== "floating") return time.toJSDate().getTime();
  const format = new Intl.DateTimeFormat("en-US", {
    timeZone: zone, year: "numeric", month: "numeric", day: "numeric",
    hour: "numeric", minute: "numeric", second: "numeric", hourCycle: "h23",
  });
  const wall = Date.UTC(time.year, time.month - 1, time.day, time.hour, time.minute, time.second);
  let instant = wall;
  for (let i = 0; i < 3; i++) {
    const p = Object.fromEntries(format.formatToParts(instant).map(part => [part.type, Number(part.value)]));
    const diff = wall - Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
    if (!diff) break;
    instant += diff;
  }
  return instant;
}

export function importMeetings(source: string, now: number) {
  const root = new ICAL.Component(ICAL.parse(source));
  if (root.name !== "vcalendar") throw new Error("Choose an iCalendar file.");
  const events = root.getAllSubcomponents("vevent");
  const exceptions = new Map<string, typeof events>();
  for (const component of events) {
    if (!component.hasProperty("recurrence-id")) continue;
    const uid = String(component.getFirstPropertyValue("uid"));
    const list = exceptions.get(uid) ?? [];
    list.push(component);
    exceptions.set(uid, list);
  }
  const meetings: Meeting[] = [];
  let skipped = 0;
  let budget = 30_000;
  for (const component of events) {
    if (component.hasProperty("recurrence-id")) continue;
    try {
      const uid = String(component.getFirstPropertyValue("uid") ?? "").slice(0, 300);
      const event = new ICAL.Event(component, { exceptions: exceptions.get(uid) ?? [] });
      if (event.component.getFirstPropertyValue("status") === "CANCELLED") continue;
      const recurring = event.isRecurring();
      const iter = event.iterator();
      while (--budget >= 0) {
        const next = iter.next();
        if (!next) break;
        const { item, startDate } = event.getOccurrenceDetails(next);
        if (item.component.getFirstPropertyValue("status") === "CANCELLED") continue;
        const zone = item.component.getFirstProperty("dtstart")?.getParameter("tzid");
        const start = timestamp(startDate, typeof zone === "string" ? zone : undefined);
        if (recurring && start > now + 90 * DAY) break;
        if (!Number.isFinite(start) || start < now && !(startDate.isDate && start + DAY > now)) continue;
        const title = (item.summary?.trim() || "Untitled event").slice(0, 160);
        const id = "ics:" + (uid || title + start) + (recurring ? ":" + next.toString() : "");
        meetings.push({ id, title, start, allDay: startDate.isDate, lead: startDate.isDate ? null : 10 });
        if (!recurring || meetings.length >= 1000) break;
      }
    } catch { skipped++; }
    if (budget <= 0 || meetings.length >= 1000) { skipped++; break; }
  }
  return { meetings, skipped };
}
