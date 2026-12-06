import test from "node:test";
import assert from "node:assert/strict";
import {
  cleanArtistName,
  cleanTrackTitleForSearch,
  isGenericArtist,
  splitArtistAndTitle,
  splitCollaborators,
  stripTrackTitleExtras,
} from "../src/services/mediaMetadata.ts";
import {
  findActiveLyricIndex,
  parseLrc,
  parsePlainLyrics,
  selectBestLyricsMatch,
} from "../src/services/lyricsParser.ts";

test("splitArtistAndTitle extracts artist and song from YouTube/browser titles", () => {
  assert.equal(isGenericArtist("YouTube"), true);
  assert.equal(isGenericArtist("Spotify"), true);
  assert.equal(isGenericArtist("Fleetwood Mac"), false);

  assert.equal(
    cleanTrackTitleForSearch("Coldplay - Yellow (Official Video) | Warner"),
    "Coldplay - Yellow",
  );

  assert.deepEqual(
    splitArtistAndTitle("Coldplay - Yellow (Official Video) | Warner", "YouTube"),
    { artist: "Coldplay", title: "Yellow" },
  );

  assert.deepEqual(
    splitArtistAndTitle("The Chain (2004 Remaster)", "Fleetwood Mac"),
    { artist: "Fleetwood Mac", title: "The Chain (2004 Remaster)" },
  );

  assert.equal(cleanArtistName("Rito Riba - Topic"), "Rito Riba");
  assert.deepEqual(splitCollaborators("Rito Riba and Siddhant kaushal"), ["Rito Riba", "Siddhant kaushal"]);
  assert.deepEqual(splitCollaborators("Pritam, Arijit Singh, and Amitabh Bhattacharya"), ["Pritam", "Arijit Singh", "Amitabh Bhattacharya"]);
  assert.equal(stripTrackTitleExtras('Kesariya (From "Brahmastra")'), "Kesariya");
  assert.equal(stripTrackTitleExtras("Apna Bana Le (Full Video)"), "Apna Bana Le");
});

test("parseLrc parses multi-timestamp chorus tags, fractional precision, and sorts lines", () => {
  const raw = [
    "[ar:Fleetwood Mac]",
    "[ti:The Chain]",
    "[00:12.34] Listen to the wind blow",
    "[00:45.10][01:32.5] Running in the shadows",
    "[00:18.050] Watch the sun rise",
    "[00:25.00]   ",
    "[01:02] Never break the chain",
  ].join("\n");

  const lines = parseLrc(raw);
  assert.deepEqual(lines, [
    { timeSec: 12.34, text: "Listen to the wind blow" },
    { timeSec: 18.05, text: "Watch the sun rise" },
    { timeSec: 45.1, text: "Running in the shadows" },
    { timeSec: 62, text: "Never break the chain" },
    { timeSec: 92.5, text: "Running in the shadows" },
  ]);
});

test("findActiveLyricIndex binary-searches active lyric line for playback time", () => {
  const lines = [
    { timeSec: 10, text: "Line 1" },
    { timeSec: 20, text: "Line 2" },
    { timeSec: 30, text: "Line 3" },
  ];

  assert.equal(findActiveLyricIndex([], 12), -1);
  assert.equal(findActiveLyricIndex(lines, 5), -1);
  assert.equal(findActiveLyricIndex(lines, 10), 0);
  assert.equal(findActiveLyricIndex(lines, 19.99), 0);
  assert.equal(findActiveLyricIndex(lines, 20), 1);
  assert.equal(findActiveLyricIndex(lines, 99), 2);
});

test("parsePlainLyrics trims noise and preserves single blank verse gaps", () => {
  const raw = "\n\n  Verse line one \r\n\r\n\r\nVerse line two \n  \n";
  assert.deepEqual(parsePlainLyrics(raw), [
    "Verse line one",
    "",
    "Verse line two",
  ]);
});

test("selectBestLyricsMatch prefers synced lyrics and matching duration/artist", () => {
  const candidates = [
    {
      id: 1,
      trackName: "Yellow",
      artistName: "Cover Band",
      albumName: "Covers",
      duration: 180,
      instrumental: false,
      plainLyrics: "Look at the stars",
      syncedLyrics: null,
    },
    {
      id: 2,
      trackName: "Yellow",
      artistName: "Coldplay",
      albumName: "Parachutes",
      duration: 267,
      instrumental: false,
      plainLyrics: "Look at the stars",
      syncedLyrics: "[00:34.10] Look at the stars",
    },
  ];

  const best = selectBestLyricsMatch(candidates, "Yellow", "Coldplay", 268);
  assert.ok(best);
  assert.equal(best.artistName, "Coldplay");
  assert.equal(best.syncedLines.length, 1);
  assert.equal(best.syncedLines[0].text, "Look at the stars");

  const unrelated = selectBestLyricsMatch(candidates, "Completely Different Song", "Nobody", 200);
  assert.equal(unrelated, null);

  const hindiMultiArtist = selectBestLyricsMatch(
    [
      {
        id: 41439602,
        trackName: "Dilruba Dilnasheen",
        artistName: "Rito Riba & Siddhant Kaushal",
        albumName: "Dilfek - EP",
        duration: 173,
        instrumental: false,
        plainLyrics: "Qaabil-e-taareef tu",
        syncedLyrics: "[00:10.00] Qaabil-e-taareef tu",
      },
    ],
    "Dilruba Dilnasheen",
    "Rito Riba and Siddhant kaushal",
    173,
  );
  assert.ok(hindiMultiArtist);
  assert.equal(hindiMultiArtist.trackName, "Dilruba Dilnasheen");

  const partialCollab = selectBestLyricsMatch(
    [
      {
        id: 99,
        trackName: "Finding Her",
        artistName: "Kushagra, Saaheal",
        duration: 207,
        instrumental: false,
        syncedLyrics: "[00:05.00] Finding her",
      },
    ],
    "Finding Her",
    "Kushagra, Bharath, Saaheal",
    207,
  );
  assert.ok(partialCollab);

  const wrongArtist = selectBestLyricsMatch(
    [
      {
        id: 100,
        trackName: "Tauba Tauba",
        artistName: "Salim-Sulaiman, Sonu Nigam",
        duration: 305,
        instrumental: false,
        syncedLyrics: "[00:10.00] Wrong song",
      },
    ],
    "Tauba Tauba",
    "Karan Aujla",
    207,
  );
  assert.equal(wrongArtist, null);
});
