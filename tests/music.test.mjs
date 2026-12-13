import test from "node:test";
import assert from "node:assert/strict";
import { readMusicPreferences, songId, toggleSong } from "../src/services/musicPreferences.ts";
import { notchStorage } from "../src/services/notchStorage.ts";

const song = { title: "Night Sky", artist: "North" };
const cover = { title: "Night Sky", artist: "South" };

test("favourites only retain song metadata and distinguish covers", () => {
  const saved = toggleSong([], { ...song, session_id: "temporary" });
  assert.deepEqual(saved, [song]);
  assert.deepEqual(toggleSong(toggleSong(saved, cover), { ...song, title: "  NIGHT SKY " }), [cover]);
});

test("existing favourites and compact mode survive removal of timing adjustments", t => {
  const preferences = { compact: true, favourites: [song] };
  t.mock.method(notchStorage, "getItem", () => JSON.stringify({
    ...preferences, delays: { [songId(song)]: 2500 },
  }));
  assert.deepEqual(readMusicPreferences(), preferences);
});

test("invalid music preferences reset to the default player", t => {
  t.mock.method(notchStorage, "getItem", () => "{");
  assert.deepEqual(readMusicPreferences(), { compact: false, favourites: [] });
});
