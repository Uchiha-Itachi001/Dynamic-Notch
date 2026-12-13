import { useEffect, useState, type ReactNode } from "react";
import { Airplay, AudioLines, Check, ChevronDown, Disc3, Heart, Maximize2, MessageSquareQuote,
  Minimize2, Music2, PanelTop, Pause, Play, RefreshCw,
  Speaker, X } from "lucide-react";
import { tauriBridge, type AudioOutput, type PlayerOption } from "../services/tauriBridge";
import { songId, type Song } from "../services/musicPreferences";

const menuLabels = { players: "Players", outputs: "Output", favourites: "Favourites" };
export type MusicMenuPage = keyof typeof menuLabels;

export function MusicActions({ saved, canSave, onSave, onPlayers, expanded, children }: {
  saved: boolean; canSave: boolean; onSave: () => void; onPlayers: () => void;
  expanded: boolean; children: ReactNode;
}) {
  const label = saved ? "Remove from Notch favourites" : "Save to Notch favourites";
  return (
    <div className="music-actions">
      {expanded && <button type="button" className="music-heart" aria-label={label} title={label} disabled={!canSave}
        aria-pressed={saved} onClick={onSave}><Heart size={17} fill={saved ? "currentColor" : "none"} /></button>}
      <div className="music-source">
        {children}
        {expanded && <button type="button" aria-label="Choose player" title="Choose player or view favourites"
          onClick={onPlayers}><ChevronDown size={13} /></button>}
      </div>
    </div>
  );
}

export function PlaybackControls({ playing, known, disabled, onPrevious, onToggle, onNext, onOutput, onLyrics, lyrics }: {
  playing: boolean; known: boolean; disabled: boolean; onPrevious: () => void; onToggle: () => void;
  onNext: () => void; onOutput: () => void; onLyrics: () => void; lyrics: boolean;
}) {
  const playLabel = playing ? "Pause" : known ? "Play" : "Play or pause";
  const lyricsLabel = lyrics ? "Hide lyrics" : "Show lyrics";
  return (
    <div className="notch-card-controls-row music-transport">
      <button type="button" aria-label="Choose audio output" title="Choose Windows audio output"
        onClick={onOutput}><Airplay size={18} /></button>
      <button type="button" aria-label="Previous" title="Previous" onClick={onPrevious}>
        <TrackSkip previous />
      </button>
      <button type="button" className="music-play" onClick={onToggle} disabled={disabled}
        aria-label={playLabel} title={playLabel}>
        {playing ? <Pause size={18} fill="currentColor" /> : <Play size={18} fill="currentColor" />}
      </button>
      <button type="button" aria-label="Next" title="Next" onClick={onNext}><TrackSkip /></button>
      <button type="button" aria-label={lyricsLabel} title={lyricsLabel} aria-pressed={lyrics} onClick={onLyrics}>
        <MessageSquareQuote size={18} />
      </button>
    </div>
  );
}

function TrackSkip({ previous = false }: { previous?: boolean }) {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <g transform={previous ? "translate(24 0) scale(-1 1)" : undefined}>
        <path d="M2 6a1.45 1.45 0 0 1 2.26-1.2l8 5.97a1.52 1.52 0 0 1 0 2.46l-8 5.97A1.45 1.45 0 0 1 2 18Z" />
        <path d="M12 6a1.45 1.45 0 0 1 2.26-1.2l8 5.97a1.52 1.52 0 0 1 0 2.46l-8 5.97A1.45 1.45 0 0 1 12 18Z" />
      </g>
    </svg>
  );
}

export function MusicMenu({ page, onPage, onClose, favourites, onRemove }: {
  page: MusicMenuPage; onPage: (page: MusicMenuPage) => void; onClose: () => void;
  favourites: Song[]; onRemove: (song: Song) => void;
}) {
  const [refresh, setRefresh] = useState(0);
  const [choices, setChoices] = useState<(PlayerOption | AudioOutput)[] | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (page === "favourites") return;
    let cancelled = false;
    setChoices(null);
    setError("");
    const request = page === "players" ? tauriBridge.listPlayers() : tauriBridge.listAudioOutputs();
    request.then(items => { if (!cancelled) setChoices(items); })
      .catch(() => { if (!cancelled) setError("Unable to load " + menuLabels[page].toLowerCase() + ". Refresh to retry."); });
    return () => { cancelled = true; };
  }, [page, refresh]);

  async function choose(id: string | number) {
    setBusy(true);
    setError("");
    try {
      if (typeof id === "number") await tauriBridge.selectPlayer(id);
      else await tauriBridge.selectAudioOutput(id);
      onClose();
    } catch {
      setError(page === "players" ? "Couldn’t select that player. Refresh to retry." : "Windows couldn’t switch outputs. Refresh to retry.");
      setBusy(false);
    }
  }

  return (
    <section className="music-menu" data-volume-gesture-ignore aria-label="Music options">
      <header>
        {(Object.keys(menuLabels) as MusicMenuPage[]).map(key => (
          <button key={key} type="button" disabled={busy} aria-pressed={page === key}
            onClick={() => onPage(key)}>{menuLabels[key]}</button>
        ))}
        <span />
        {page !== "favourites" && <button type="button" aria-label="Refresh list" title="Refresh list"
          disabled={busy} onClick={() => setRefresh(n => n + 1)}><RefreshCw size={14} /></button>}
        <button type="button" aria-label="Close music options" title="Close" onClick={onClose}><X size={17} /></button>
      </header>
      {(error || page !== "players") && <p role="status">{error || (page === "outputs"
        ? "Changes the default Windows playback device." : "Saved in Notch on this device.")}</p>}
      <div className="music-list">
        {page === "favourites" ? favourites.length ? favourites.map(song => (
          <div className="music-choice" key={songId(song)}>
            <Music2 size={17} />
            <div><strong>{song.title}</strong><small>{song.artist}</small></div>
            <button type="button" aria-label={"Remove " + song.title + " from favourites"} title="Remove from favourites"
              className="music-heart" onClick={() => onRemove(song)}><Heart size={15} fill="currentColor" /></button>
          </div>
        )) : <p>Tap the heart on a song to save it here.</p>
          : !choices ? !error && <p>Loading…</p> : !choices.length ? <p>No devices available.</p> :
            choices.map(item => (
              <button type="button" className="music-choice" key={item.id} disabled={busy}
                aria-pressed={item.selected} onClick={() => choose(item.id)}>
                {"title" in item ? item.id === 0 ? <RefreshCw size={16} /> :
                  item.playing ? <AudioLines size={18} /> : <Disc3 size={18} /> : <Speaker size={17} />}
                <div><strong>{item.name}</strong>
                  {"title" in item && <small>{item.id === 0 ? "Follow active playback" :
                    [item.playing ? "Playing" : "Paused", item.title].filter(Boolean).join(" · ")}</small>}
                </div>
                {item.selected && <Check size={16} />}
              </button>
            ))}
      </div>
    </section>
  );
}

export function LyricsTools({ compact, onCompact, fullscreen, onFullscreen }: {
  compact: boolean; onCompact: () => void; fullscreen: boolean; onFullscreen: () => void;
}) {
  const screenLabel = fullscreen ? "Exit full-screen lyrics" : "Full-screen lyrics";
  return (
    <div className="lyrics-tools" data-volume-gesture-ignore>
      {!fullscreen && <strong>Lyrics</strong>}
      <button type="button" aria-label="Compact lyrics" title="Show synced lyrics in the collapsed notch"
        aria-pressed={compact} onClick={onCompact}><PanelTop size={16} /></button>
      <button type="button" autoFocus={fullscreen} aria-label={screenLabel} title={screenLabel} onClick={onFullscreen}>
        {fullscreen ? <Minimize2 size={18} /> : <Maximize2 size={16} />}
      </button>
    </div>
  );
}

export function ImmersiveLyrics({ song, artwork, playing, onPrevious, onToggle, onNext, tools, children, scrubber, disabled }: {
  song: Song; artwork: string; playing: boolean; onPrevious: () => void; onToggle: () => void;
  onNext: () => void; tools: ReactNode; children: ReactNode; scrubber: ReactNode; disabled: boolean;
}) {
  return (
    <section className="immersive-player" data-notch-surface data-volume-gesture-ignore
      role="dialog" aria-modal="true" aria-label="Full-screen lyrics">
      <img className="immersive-background" src={artwork} alt="" />
      {tools}
      <div className="immersive-now-playing">
        <header>
          <img src={artwork} alt="" />
          <div className="immersive-song"><strong title={song.title}>{song.title}</strong><span>{song.artist}</span></div>
        </header>
        {scrubber}
        <footer>
          <button type="button" aria-label="Previous" onClick={onPrevious}><TrackSkip previous /></button>
          <button type="button" aria-label={playing ? "Pause" : "Play"} disabled={disabled} onClick={onToggle}>
            {playing ? <Pause size={22} fill="currentColor" /> : <Play size={22} fill="currentColor" />}
          </button>
          <button type="button" aria-label="Next" onClick={onNext}><TrackSkip /></button>
        </footer>
      </div>
      {children}
    </section>
  );
}
