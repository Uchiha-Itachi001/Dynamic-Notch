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
  getLyricLineDepth,
  parseLrc,
  parsePlainLyrics,
  resolveLineWordTimings,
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

test("parseLrc extracts Enhanced LRC inline word timestamps cleanly", () => {
  const enhanced = "[00:12.00] <00:12.00> I'll <00:12.40> leave <00:12.80> my <00:13.20> heart";
  const lines = parseLrc(enhanced);
  assert.equal(lines.length, 1);
  assert.equal(lines[0].text, "I'll leave my heart");
  assert.deepEqual(lines[0].words, [
    { timeSec: 12, endSec: 12.4, text: "I'll" },
    { timeSec: 12.4, endSec: 12.8, text: "leave" },
    { timeSec: 12.8, endSec: 13.2, text: "my" },
    { timeSec: 13.2, endSec: 13.8, text: "heart" },
  ]);
});

test("resolveLineWordTimings distributes words smoothly and caps instrumental gaps", () => {
  const lines = [
    { timeSec: 10, text: "So let me fly" },
    { timeSec: 14, text: "Away" },
    { timeSec: 44, text: "Next verse" },
  ];

  const firstWords = resolveLineWordTimings(lines, 0, 120);
  assert.equal(firstWords.length, 4);
  assert.equal(firstWords[0].text, "So");
  assert.equal(firstWords[0].timeSec, 10);
  assert(firstWords[3].endSec <= 14 && firstWords[3].endSec >= 12.5);
  for (let i = 1; i < firstWords.length; i += 1) {
    assert(firstWords[i].timeSec >= firstWords[i - 1].endSec - 0.001);
  }

  // Long 30s gap after a 1-word line must finish quickly instead of stretching 30 seconds.
  const singleWordBeforeSolo = resolveLineWordTimings(lines, 1, 120);
  assert.equal(singleWordBeforeSolo.length, 1);
  assert(singleWordBeforeSolo[0].endSec < 18, `expected natural vocal duration cap, got ${singleWordBeforeSolo[0].endSec}`);

  // Short vs long words must maintain steady pace without >2.5x duration spikes.
  const mixedWords = resolveLineWordTimings(
    [{ timeSec: 0, text: "I remember everything" }, { timeSec: 2.4, text: "Next" }],
    0,
    60,
  );
  const durs = mixedWords.map((w) => w.endSec - w.timeSec);
  const ratio = Math.max(...durs) / Math.min(...durs);
  assert(ratio <= 2.2, `expected balanced word durations, got ratio ${ratio.toFixed(2)}`);
});

test("inline cues keep their prefix, rests, short syllables and trailing end marker", () => {
  const [line] = parseLrc("[00:10.00]Hello <00:10.25><00:10.50>my <00:10.54>friend<00:11.75>\n[offset:100]");
  assert.deepEqual(line.words, [
    { text: "Hello", timeSec: 9.9, endSec: 10.15 },
    { text: "my", timeSec: 10.4, endSec: 10.44 },
    { text: "friend", timeSec: 10.44, endSec: 11.65 },
  ]);
});

test("phrase cues and partially timed lines use whole-line highlighting", () => {
  const lines = parseLrc("[00:02]<00:02.5>go go now<00:03.3>\n[00:12]go go <00:13>now");
  assert.deepEqual(lines, [{ timeSec: 2, text: "go go now" }, { timeSec: 12, text: "go go now" }]);
});

test("repeated word-timed lines retain their word cues", () => {
  const lines = parseLrc("[00:02][00:12]<00:02.5>go <00:02.75>go <00:03>now<00:03.3>");
  for (const [i, line] of lines.entries()) {
    const offset = i * 10;
    assert.deepEqual(line.words.map(({ timeSec, endSec }) => [timeSec, endSec]), [
      [2.5 + offset, 2.75 + offset], [2.75 + offset, 3 + offset], [3 + offset, 3.3 + offset],
    ]);
  }
});

test("estimated words finish at a supplied line end before an instrumental break", () => {
  const words = resolveLineWordTimings([
    { timeSec: 10, endSec: 11.4, text: "Hello again" }, { timeSec: 20, text: "Next line" },
  ], 0);
  assert.equal(words[1].endSec, 11.4);
});

test("getLyricLineDepth computes distance-clamped blur tiers and intro framing", () => {
  assert.deepEqual(getLyricLineDepth(0, -1), { role: "upcoming", distance: 0 });
  assert.deepEqual(getLyricLineDepth(1, -1), { role: "upcoming", distance: 1 });
  assert.deepEqual(getLyricLineDepth(6, -1), { role: "upcoming", distance: 4 });

  assert.deepEqual(getLyricLineDepth(0, 2), { role: "past", distance: 2 });
  assert.deepEqual(getLyricLineDepth(1, 2), { role: "past", distance: 1 });
  assert.deepEqual(getLyricLineDepth(2, 2), { role: "active", distance: 0 });
  assert.deepEqual(getLyricLineDepth(3, 2), { role: "upcoming", distance: 1 });
  assert.deepEqual(getLyricLineDepth(4, 2), { role: "upcoming", distance: 2 });
  assert.deepEqual(getLyricLineDepth(5, 2), { role: "upcoming", distance: 3 });
  assert.deepEqual(getLyricLineDepth(9, 2), { role: "upcoming", distance: 4 });
});
