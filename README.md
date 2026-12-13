# Dynamic Notch

A lightweight, standalone Windows Dynamic Island built with **Rust (Tauri 2.0)** and **React 19**. Extracted directly from Glace with zero extra baggage (no taskbar, no start menu, no flyouts).

## Features

- **Media Notch (When Media is Playing)**:
  - Compact pill showing live album artwork thumbnail, track title, and real-time equalizer soundwave bars with dynamic palette coloring extracted from current audio track.
  - Expand the notch to see the artist, seek on the waveform, or change tracks. Click the cover to open the playing app. Scroll over the player to adjust volume.
  - Click the equalizer to open **Players** and choose an active Windows media session, including Spotify, browser playback and supported local players such as VLC. YouTube can appear under its browser name. Choose **Automatic** to follow active playback again.
  - The **heart** saves a song on this device. Open **Players → Favourites** to see or remove saved songs. This list stays separate from your streaming accounts.
  - The lower-left **Output** button changes the default Windows playback device. Applications pinned to their own output may continue using that device.
  - Open **Lyrics** and select the expand icon for a full-screen view. Press **Esc** to return. Select the compact icon to show the current line in the collapsed notch when synced lyrics are available.
  - Timed lyrics follow playback automatically. Click a line to jump to its timestamp when the player supports seeking.

- **Performance View (When No Media is Playing)**:
  - Compact pill showing live CPU% and RAM% telemetry badges with digital clock.
  - Expands on click into a full Hardware Telemetry hub:
    - CPU Usage % arc gauge with Network download speed.
    - RAM Usage % arc gauge with active GiB memory in use.
    - GPU Usage % arc gauge with primary drive storage used.
    - Windows uptime & battery/power status.

- **Native Windows Polish**:
  - Symmetrical concave wing "ears" curling organically into the top screen bezel.
  - Moving light comet border beam around the notch perimeter.
  - Ambient background album artwork blur with vertical gradient mask.
  - 100% click-through outside the notch: Win32 `SetWindowRgn` ensures you can click all background windows, tabs, and buttons without interference.
  - **Shift-to-Peek**: Hold the configured Peek key over either the compact or expanded notch to click background windows.
  - One continuous surface expands and contracts, with a native interaction region that follows its rounded outline throughout the animation.
  - Clicking outside collapses the panel while the same click reaches the application underneath.

## Productivity tools

Swipe horizontally over the notch to reach Calendar, Focus, Quick Capture and File Hub. Click the compact tool to expand it.

- **Calendar** shows upcoming events beside the month. Select a day to see its agenda. Use **+** to add a meeting or **.ics** to import an export from Outlook, Google Calendar or another calendar app. Imports are local snapshots. Reimport for updates and remove obsolete entries in Notch. Recurring meetings are expanded for the next 90 days. Imports are limited to 5 MB and 1,000 occurrences per file. Timed events default to a 10-minute reminder. Choose another lead time or turn reminders off beside each meeting. Reminders appear in the notch while the app is running.
- **Focus** keeps the usual countdown. Enable **Pomodoro** for a five-minute break after each completed focus session and a 15-minute break every fourth round. Start the next focus session when ready. Today's totals count completed sessions on their local completion date and exclude breaks.
- **Quick Capture** can search, pin, edit, copy and delete saved notes. Use **Ctrl+Enter** to save. Editing a saved note leaves your draft intact.
- **Quick Capture → Clipboard** starts with history off. When enabled, it checks for new Windows clipboard text while Notch is running and keeps up to 40 entries of up to 4,096 UTF-16 units each. Pins stay at the top. Turning recording off keeps existing entries. **Clear unpinned** removes everything except pins. Data is stored in plain text in the app's local `notch-data.json`. Pause recording before copying sensitive text. Apps may mark clips as private, and rapid copies between checks can be missed.
- **File Hub** searches shortcut names and paths. Use **Add folder** to save an Explorer folder. Drag a file or folder from either layout to a compatible app or Explorer destination to copy it. Removing a shortcut leaves the original in place.

## Quick Start

### Development Mode
Run the provided development launcher:
```powershell
.\dev.bat
```
Or run directly:
```powershell
npm run tauri dev
```

### Production Build
```powershell
npm run tauri build
```
