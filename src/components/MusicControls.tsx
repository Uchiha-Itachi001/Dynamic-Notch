import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Airplay, AudioLines, Check, ChevronDown, Disc3, Headphones, Heart, Maximize2,
  Minimize2, Monitor, Music2, PanelTop, Pause, Play, Radio, RefreshCw, Speaker, X } from "lucide-react";
import { albumArtService } from "../services/albumArtService";
import { tauriBridge, type AudioOutput, type PlayerOption } from "../services/tauriBridge";
import { songId, type Song } from "../services/musicPreferences";

const menuLabels = { players: "Players", outputs: "Output", favourites: "Favourites" };
export type MusicMenuPage = keyof typeof menuLabels;

// Retain the outgoing content only while it fades. A fast reversal can then
// continue from the same DOM node and the browser's current transition position.
export function MusicPane({ kind, children }: { kind: "lyrics" | "options"; children: ReactNode }) {
  const panel = useRef<HTMLDivElement>(null);
  const last = useRef<ReactNode>(null);
  const active = Boolean(children);
  const [mounted, setMounted] = useState(active);

  useLayoutEffect(() => {
    if (children) last.current = children;
  }, [children]);

  useLayoutEffect(() => {
    if (active) {
      setMounted(true);
      return;
    }
    if (!mounted) return;
    let cancelled = false;
    const finish = () => {
      if (cancelled) return;
      last.current = null;
      setMounted(false);
    };
    const transitions = panel.current?.getAnimations() ?? [];
    if (transitions.length) {
      void Promise.allSettled(transitions.map(t => t.finished)).then(finish);
    } else {
      finish();
    }
    return () => { cancelled = true; };
  }, [active, mounted]);

  if (!mounted && !active) return null;
  return (
    <div ref={panel} className={`music-pane music-pane--${kind}`} inert={!active} aria-hidden={!active}>
      {active ? children : last.current}
    </div>
  );
}

export function MusicSource({ onPlayers, expanded, open, children }: {
  onPlayers: () => void; expanded: boolean; open: boolean; children: ReactNode;
}) {
  return (
    <div className="music-source">
      {children}
      {expanded && <button type="button" aria-label="Choose player" title="Choose player or view favourites"
        aria-expanded={open} onClick={onPlayers}><ChevronDown size={13} /></button>}
    </div>
  );
}

export function PlaybackControls({ playing, known, disabled, onPrevious, onToggle, onNext, onOutput, outputOpen, saved, canSave, onSave }: {
  playing: boolean; known: boolean; disabled: boolean; onPrevious: () => void; onToggle: () => void;
  onNext: () => void; onOutput: () => void; outputOpen: boolean; saved: boolean; canSave: boolean; onSave: () => void;
}) {
  const playLabel = playing ? "Pause" : known ? "Play" : "Play or pause";
  const saveLabel = saved ? "Remove from Notch favourites" : "Save to Notch favourites";
  return (
    <div className="notch-card-controls-row music-transport">
      <button type="button" aria-label="Choose audio output" title="Choose Windows audio output"
        aria-expanded={outputOpen} onClick={onOutput}><Airplay size={18} /></button>
      <button type="button" aria-label="Previous" title="Previous" onClick={onPrevious}>
        <TrackSkip previous />
      </button>
      <button type="button" className="music-play" onClick={onToggle} disabled={disabled}
        aria-label={playLabel} title={playLabel}>
        {playing ? <Pause size={18} fill="currentColor" /> : <Play size={18} fill="currentColor" />}
      </button>
      <button type="button" aria-label="Next" title="Next" onClick={onNext}><TrackSkip /></button>
      <button type="button" className="music-heart" aria-label={saveLabel} title={saveLabel}
        aria-pressed={saved} disabled={!canSave} onClick={onSave}>
        <Heart size={18} fill={saved ? "currentColor" : "none"} />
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

function FavouriteCover({ song, artwork }: { song: Song; artwork?: string }) {
  const [cached] = useState(() => albumArtService.getCached(song.title, song.artist));
  const [broken, setBroken] = useState(false);
  const cover = artwork || cached;
  return (
    <span className="music-thumbnail" aria-hidden="true">
      {cover && !broken
        ? <img src={cover} alt="" loading="lazy" onError={() => setBroken(true)} />
        : <Music2 size={15} />}
    </span>
  );
}

function choiceIcon(item: PlayerOption | AudioOutput) {
  if ("title" in item) return item.id === 0 ? Radio : item.playing ? AudioLines : Disc3;
  if (/head(phone|set)|ear(phone|bud)|airpods/i.test(item.name)) return Headphones;
  if (/hdmi|monitor|display/i.test(item.name)) return Monitor;
  return Speaker;
}

export function MusicMenu({ page, onPage, onClose, favourites, onRemove, currentSong, artwork }: {
  page: MusicMenuPage; onPage: (page: MusicMenuPage) => void; onClose: () => void;
  favourites: Song[]; onRemove: (song: Song) => void;
  currentSong: Song; artwork?: string;
}) {
  const [refresh, setRefresh] = useState(0);
  const [choices, setChoices] = useState<(PlayerOption | AudioOutput)[] | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const selection = useRef(0);

  useLayoutEffect(() => {
    setBusy(false);
    setChoices(null);
    setError("");
    if (page === "favourites") return;
    let cancelled = false;
    const request = page === "players" ? tauriBridge.listPlayers() : tauriBridge.listAudioOutputs();
    request.then(items => { if (!cancelled) setChoices(items); })
      .catch(() => { if (!cancelled) setError("Unable to load " + menuLabels[page].toLowerCase() + ". Refresh to retry."); });
    return () => {
      cancelled = true;
      // The player stays interactive and can switch panes during a device change.
      selection.current++;
    };
  }, [page, refresh]);

  useEffect(() => {
    if (page !== "outputs") return;
    let cancelled = false;
    let unlisten: (() => void) | undefined;
    void tauriBridge.setAudioOutputsWatching(true).catch(() => undefined);
    void tauriBridge.onAudioOutputsUpdated(items => {
      if (cancelled) return;
      setChoices(items);
      setError("");
    }).then(stop => {
      if (cancelled) stop();
      else unlisten = stop;
    }).catch(() => undefined);
    return () => {
      cancelled = true;
      unlisten?.();
      void tauriBridge.setAudioOutputsWatching(false).catch(() => undefined);
    };
  }, [page]);

  async function choose(id: string | number) {
    const request = ++selection.current;
    setBusy(true);
    setError("");
    try {
      if (typeof id === "number") await tauriBridge.selectPlayer(id);
      else await tauriBridge.selectAudioOutput(id);
      if (selection.current === request) {
        setBusy(false);
        onClose();
      }
    } catch {
      if (selection.current !== request) return;
      setError(page === "players" ? "Couldn’t select that player. Refresh to retry." : "Windows couldn’t switch outputs. Refresh to retry.");
      setBusy(false);
    }
  }

  const singleOutput = page === "outputs" && choices?.length === 1;
  const currentId = songId(currentSong);
  return (
    <section className="music-menu" data-volume-gesture-ignore aria-label="Music options" data-page={page}>
      <header>
        <div className="music-tabs" role="group" aria-label="Music options">
          {(Object.keys(menuLabels) as MusicMenuPage[]).map(key => (
            <button key={key} type="button" disabled={busy} aria-pressed={page === key}
              onClick={() => onPage(key)}>{menuLabels[key]}</button>
          ))}
        </div>
        {page === "favourites"
          ? <span className="music-count" title="Saved on this device">{favourites.length}</span>
          : <button type="button" aria-label="Refresh list" title="Refresh list"
              disabled={busy || (!choices && !error)} onClick={() => setRefresh(n => n + 1)}><RefreshCw size={14} /></button>}
        <button type="button" className="music-close" aria-label="Close music options" title="Back to lyrics"
          onClick={onClose}><X size={16} /></button>
      </header>
      {error && <p role="alert" className="music-error">{error}</p>}
      <div key={page} className="music-list" aria-label={menuLabels[page]} aria-busy={busy}>
        {page === "favourites" ? favourites.length ? favourites.map(song => (
          <div className="music-choice" key={songId(song)}>
            <FavouriteCover song={song} artwork={songId(song) === currentId ? artwork : undefined} />
            <div><strong title={song.title}>{song.title}</strong><small title={song.artist}>{song.artist}</small></div>
            <button type="button" aria-label={"Remove " + song.title + " from favourites"} title="Remove from favourites"
              className="music-heart" onClick={() => onRemove(song)}><Heart size={15} fill="currentColor" /></button>
          </div>
        )) : <div className="music-empty" role="status">
          <Heart size={23} /><strong>No favourites yet</strong><small>Tap the heart to save a song on this device.</small>
        </div> : !choices ? !error && <div className="music-loading" role="status" aria-label="Loading">
          <span /><span /><span />
        </div> : !choices.length ? <div className="music-empty" role="status">
          {page === "outputs" ? <Speaker size={22} /> : <AudioLines size={22} />}
          <strong>{page === "outputs" ? "No audio outputs" : "No active players"}</strong>
          <small>{page === "outputs" ? "Connect a device and refresh." : "Start playback and refresh."}</small>
        </div> : choices.map(item => {
          const Icon = choiceIcon(item);
          const detail = "title" in item
            ? item.id === 0 ? "Follow active playback" :
              [item.playing ? "Playing" : "Paused", item.title].filter(Boolean).join(" · ")
            : item.selected ? "Default audio output" : "Set as default audio output";
          return (
            <button type="button" className={singleOutput && !error ? "music-choice music-choice--solo" : "music-choice"}
              key={item.id} disabled={busy} aria-pressed={item.selected} onClick={() => choose(item.id)}
              aria-label={item.name} aria-description={detail} title={"title" in item ? undefined : detail}>
              <span className="music-thumbnail" aria-hidden="true"><Icon size={16} /></span>
              <div>
                <strong title={item.name}>{item.name}</strong>
                {"title" in item && <small title={detail}>{detail}</small>}
              </div>
              {item.selected && <span className="music-check"><Check size={11} strokeWidth={3} /></span>}
            </button>
          );
        })}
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
