const GENERIC_ARTISTS = new Set([
  "",
  "local media",
  "chrome",
  "google chrome",
  "edge",
  "microsoft edge",
  "brave",
  "firefox",
  "opera",
  "vivaldi",
  "arc",
  "youtube",
  "youtube music",
  "spotify",
  "vlc",
  "vlc media player",
  "media player",
  "windows media player",
  "movies & tv",
]);

const ARTIST_STOPWORDS = new Set([
  "and",
  "feat",
  "ft",
  "featuring",
  "with",
  "x",
  "topic",
  "official",
  "vevo",
]);

export function normaliseQuotes(value: string): string {
  return value.replace(/[\u2018\u2019]/g, "'").replace(/[\u201C\u201D]/g, '"');
}

export function normaliseSearchText(value: string): string {
  return normaliseQuotes(value)
    .normalize("NFKC")
    .toLocaleLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "")
    .trim();
}

export function isGenericArtist(value: string): boolean {
  return GENERIC_ARTISTS.has(value.trim().toLocaleLowerCase());
}

export function cleanArtistName(artist: string): string {
  let cleaned = normaliseQuotes(artist).trim();
  cleaned = cleaned.replace(/\s*-\s*Topic$/i, "");
  cleaned = cleaned.replace(/\s+VEVO$/i, "");
  return cleaned.replace(/\s{2,}/g, " ").trim();
}

export function splitCollaborators(artist: string): string[] {
  const cleaned = cleanArtistName(artist);
  if (!cleaned || isGenericArtist(cleaned)) return [];
  const parts = cleaned
    .split(/\s*(?:,|&|\/|\u2022|\u00b7|\||\band\b|\bfeat\.?\b|\bft\.?\b|\bfeaturing\b|\bwith\b|\bx\b)\s*/i)
    .map((part) => part.trim())
    .filter((part) => part.length > 0 && !isGenericArtist(part));
  return Array.from(new Set(parts));
}

export function extractArtistTokens(artist: string): string[] {
  const cleaned = cleanArtistName(artist);
  if (!cleaned || isGenericArtist(cleaned)) return [];
  const tokens = normaliseQuotes(cleaned)
    .normalize("NFKC")
    .toLocaleLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((token) => token.length > 0 && !ARTIST_STOPWORDS.has(token));
  return Array.from(new Set(tokens));
}

export function cleanTrackTitleForSearch(title: string): string {
  let cleaned = normaliseQuotes(title).trim();
  cleaned = cleaned.replace(/\.(mp3|mp4|mkv|wav|flac|avi|mov|webm|m4a|aac|opus|ogg|wma)$/i, "");
  cleaned = cleaned.replace(
    /\s*[\(\[]\s*(?:official\s*(?:music\s*)?video|music\s*video|video\s*song|full\s*(?:video|song|audio)|lyrical(?:\s*video)?|video|mv|official\s*audio|audio|lyrics?|lyric\s*video|hd|4k|remastered|visualizer|live|acoustic|instrumental|sped\s*up|slowed(?:\s*[+&]\s*reverb)?)\s*[\)\]]/gi,
    "",
  );
  cleaned = cleaned.replace(/\s*\|\s*.*$/g, "");
  cleaned = cleaned.replace(/\s*-\s*YouTube$/gi, "");
  return cleaned.replace(/\s{2,}/g, " ").trim();
}

export function stripTrackTitleExtras(title: string): string {
  let cleaned = cleanTrackTitleForSearch(title);
  cleaned = cleaned.replace(/\s*[\(\[]\s*(?:from\s+["']?[^\)\]]+["']?|original\s+motion\s+picture\s+soundtrack|title\s+track)\s*[\)\]]/gi, "");
  cleaned = cleaned.replace(/\s*[\(\[]\s*(?:feat\.?|ft\.?|featuring)\s+[^\)\]]+[\)\]]/gi, "");
  cleaned = cleaned.replace(
    /\s*[\(\[]\s*(?:\d{4}\s+)?(?:remaster(?:ed)?|deluxe(?:\s+edition)?|explicit|clean|radio\s+edit|bonus\s+track|single\s+version|album\s+version|lofi(?:\s+mix)?|reprise|unplugged|(?:sad|male|female)\s+version)\s*[\)\]]/gi,
    "",
  );
  cleaned = cleaned.replace(/\s+-\s+(?:from\s+["']?.+["']?|(?:\d{4}\s+)?remaster(?:ed)?(?:\s+\d{4})?|single)$/i, "");
  cleaned = cleaned.replace(/\s+(?:feat\.?|ft\.?)\s+.+$/i, "");
  return cleaned.replace(/\s{2,}/g, " ").trim();
}

export function splitArtistAndTitle(rawTitle: string, rawArtist: string): { title: string; artist: string } {
  const cleanedTitle = cleanTrackTitleForSearch(rawTitle);
  const cleanedArtist = cleanArtistName(rawArtist);
  if (isGenericArtist(cleanedArtist)) {
    const match = cleanedTitle.match(/^(.+?)\s+-\s+(.+)$/);
    if (match && match[1].trim() && match[2].trim()) {
      return {
        artist: cleanArtistName(match[1]),
        title: match[2].trim(),
      };
    }
    return {
      artist: "",
      title: cleanedTitle,
    };
  }
  return {
    artist: cleanedArtist,
    title: cleanedTitle,
  };
}
