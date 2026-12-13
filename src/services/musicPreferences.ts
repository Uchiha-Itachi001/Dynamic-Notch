import { notchStorage } from "./notchStorage.ts";

export type Song = { title: string; artist: string };
export type MusicPreferences = { compact: boolean; favourites: Song[] };
export const MUSIC_PREFS = "notch_music_preferences_v1";

export function songId({ title, artist }: Song) {
  return JSON.stringify([title.trim().toLowerCase(), artist.trim().toLowerCase()]);
}

export function readMusicPreferences(): MusicPreferences {
  const result: MusicPreferences = { compact: false, favourites: [] };
  try {
    const raw = JSON.parse(notchStorage.getItem(MUSIC_PREFS) || "{}");
    result.compact = raw?.compact === true;
    if (Array.isArray(raw?.favourites)) {
      result.favourites = raw.favourites.filter((s: Song) =>
        typeof s?.title === "string" && typeof s.artist === "string");
    }
  } catch { /* Start with defaults if the saved settings are unreadable. */ }
  return result;
}

export function toggleSong(songs: Song[], song: Song) {
  const remaining = songs.filter(item => songId(item) !== songId(song));
  return remaining.length === songs.length ? [{ title: song.title, artist: song.artist }, ...songs] : remaining;
}

