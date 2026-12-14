# Dynamic Notch

A lightweight, standalone Windows Dynamic Island built with **Rust (Tauri 2.0)** and **React 19**. Extracted directly from Glace with zero extra baggage (no taskbar, no start menu, no flyouts).

## Features

- **Media Notch (When Media is Playing)**:
  - Compact pill showing live album artwork thumbnail, track title, and real-time equalizer soundwave bars with dynamic palette coloring extracted from current audio track.
  - Expand the notch to see the artist, seek on the waveform, or change tracks. Click the cover to open the playing app. Scroll over the player to adjust volume.
  - Click the equalizer to open **Players** and choose an active Windows media session, including Spotify, browser playback and supported local players such as VLC. YouTube can appear under its browser name. Choose **Automatic** to follow active playback again.
  - **Players**, **Output** and **Favourites** share the lyrics pane so you can keep using playback controls. Close the pane or press **Esc** to return to lyrics. On narrow screens the picker uses the full width.
  - **Playback stack** is on by default under **Settings → Media & Island**. When a second player starts playing, Notch pauses the first. After the new player pauses, stops or closes, Notch waits half a second and resumes the most recent player it paused. More interruptions unwind in reverse order. Opening a silent window or selecting a player in the picker leaves playback alone.
  - If two players are already playing when Notch starts, it gives priority to the current Windows media session when available. It retries briefly if the controls are busy. Only a player that Notch successfully paused can resume automatically. Music you paused yourself stays paused.
  - The stack uses individual Windows media sessions (plus desktop VLC) and their transport controls. Tabs sharing a single session and unsupported local players may not switch automatically. Turning the feature off forgets pending resumptions and leaves the players as they are.
  - The **heart** beside **Next** saves a song on this device. Open **Players → Favourites** to see or remove saved songs. This list stays separate from your streaming accounts.
  - The lower-left **Output** button changes the default Windows playback device. Applications pinned to their own output may continue using that device.
  - Lyrics open automatically alongside the player. Select the expand icon for a full-screen view and press **Esc** to return. Select the compact icon to show the current line in the collapsed notch when synced lyrics are available.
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
- **Quick Capture** shows saved notes as cards. Hover or focus a card to pin, edit, copy or delete it. Click to read it in full. Press **Ctrl+F** to search or **Ctrl+Enter** to save in the editor. Editing a saved note leaves your draft intact.
- **Quick Capture → Clipboard** starts with history off. Enable history to keep up to 40 recent clips on this PC. Filter by category or search, then hover over a card to copy it. Click the card for a larger view and more options, including HEX and RGB copies for colors. Pins stay at the front. Code highlighting is automatic. Link cards use the URL to show the domain and title locally without contacting the website.
- **Images & files** is a separate opt-in for new Windows clipboard images and file selections. Files are saved as paths, so they must still exist when you copy them again. Screenshots are identified by the source app when possible. Look in Images if a screenshot is missing. Limits per copy are 4,096 UTF-16 units of text, 32 file paths or a 10 MB PNG up to 25 megapixels.
- **Clipboard privacy**. Text and file paths are saved in local `notch-data.json` and images in `clipboard-images-v1`. Both are unencrypted. Pause recording before copying sensitive content. Turning recording off keeps existing entries. **Clear unpinned** removes everything except pins. Some apps mark clips as private, and rapid copies between checks may be missed.
- **File Hub** searches shortcut names and paths. Use **Add folder** to save an Explorer folder. Drag a file or folder from either layout to a compatible app or Explorer destination to copy it. **Pocket** holds separate temporary shortcuts until you clear them or exit Notch. Removing a shortcut leaves the original in place.

### File tools

In **File Hub**, drop a file onto a tool or select a tool and choose a file. Saved results appear next to the original with a fresh name. Drag a result from its preview to copy it elsewhere.

- **Convert** exports a single image as PNG, JPEG, lossless WebP or a one-page PDF. Adjust scale or JPEG quality and check the expected size before saving. Exports strip metadata and use only the first frame of animated inputs. Input limits are 64 MB and 25 megapixels.
- **Remove BG** erases connected pixels that match the dominant border color. Adjust sensitivity and check the transparency preview before saving a PNG. This works best with a uniform background.
- **Archive** creates a ZIP from a file or folder. Select an existing ZIP to extract it into a new folder. Limits are 2,000 entries and 512 MB. Linked paths and unsafe archive entries are rejected.
- **Share** opens the Windows share panel for a file. Choose an app or Nearby Sharing if Windows offers it. Nothing is sent automatically.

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
