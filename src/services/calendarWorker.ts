import { importMeetings } from "./calendarImport";

self.onmessage = (message: MessageEvent<string>) => {
  try {
    self.postMessage(importMeetings(message.data, Date.now()));
  } catch {
    self.postMessage(null);
  }
};
