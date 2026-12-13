import { useEffect, useRef, useState } from "react";
import { notchStorage } from "../services/notchStorage.ts";
import type { NotificationData } from "./useOSDEvents.ts";

export interface Meeting {
  id: string;
  title: string;
  start: number;
  lead: number | null;
  allDay?: boolean;
  reminded?: boolean;
}

const KEY = "notch_agenda_v1";
export const leads = [0, 5, 10, 15, 30, 60];
export const meetingTime = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });

function readAgenda(): Meeting[] {
  try {
    const list = JSON.parse(notchStorage.getItem(KEY) ?? "[]");
    if (Array.isArray(list)) return list.filter(item => typeof item?.id === "string" && typeof item.title === "string"
      && Number.isFinite(item.start) && (item.lead === null || leads.includes(item.lead)));
  } catch { /* Ignore invalid data. */ }
  return [];
}

export function mergeMeetings(previous: Meeting[], incoming: Meeting[]) {
  const byId = new Map(previous.map(item => [item.id, item]));
  for (const item of incoming) {
    const old = byId.get(item.id);
    byId.set(item.id, old ? { ...item, lead: old.lead, reminded: item.start === old.start && old.reminded } : item);
  }
  return [...byId.values()].sort((a, b) => a.start - b.start);
}

export function reminderAt(item: Meeting) {
  return item.lead === null || item.reminded ? Infinity : item.start - item.lead * 60_000;
}

export function useAgenda(showNotification: (data: NotificationData, durationMs: number) => void) {
  const [meetings, setMeetings] = useState(readAgenda);
  const [now, setNow] = useState(Date.now);
  const [alert, setAlert] = useState<NotificationData | null>(null);
  const lastReminder = useRef("");
  useEffect(() => {
    if (meetings.length) notchStorage.setItem(KEY, JSON.stringify(meetings));
    else notchStorage.removeItem(KEY);
  }, [meetings]);

  useEffect(() => {
    if (!alert) return;
    const timer = window.setTimeout(() => setAlert(null), 10_000);
    return () => window.clearTimeout(timer);
  }, [alert]);

  useEffect(() => {
    if (!meetings.length) return;
    let timer = 0;
    function check() {
      const time = Date.now();
      setNow(time);
      const due = meetings.filter(item => time < item.start + 60_000 && reminderAt(item) <= time);
      if (due.length) {
        const first = due[0];
        const id = first.id + "/" + reminderAt(first);
        if (id !== lastReminder.current) {
          const body = meetingTime.format(first.start) + (due.length > 1 ? " · +" + (due.length - 1) + " more" : "");
          const data = { id, app: "Calendar", title: first.title, body };
          lastReminder.current = id;
          setAlert(data);
          showNotification(data, 10_000);
        }
        setMeetings(list => list.map(item => due.includes(item) ? { ...item, reminded: true } : item));
        return;
      }
      let wait = 60_000 - time % 60_000;
      for (const item of meetings) {
        const left = reminderAt(item) - time;
        if (left > 0) wait = Math.min(wait, left);
      }
      timer = window.setTimeout(check, wait);
    }
    check();
    return () => window.clearTimeout(timer);
  }, [meetings, showNotification]);

  return {
    meetings, now, alert,
    dismiss() { setAlert(null); },
    add(items: Meeting[]) { setMeetings(current => mergeMeetings(current, items)); },
    remove(id: string) { setMeetings(current => current.filter(item => item.id !== id)); },
    remind(id: string, lead: number | null) {
      setMeetings(list => list.map(item => item.id === id ? { ...item, lead, reminded: false } : item));
    },
  };
}

export type Agenda = ReturnType<typeof useAgenda>;
