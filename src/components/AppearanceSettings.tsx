import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { BatteryCharging, Palette, RotateCcw } from "lucide-react";
import {
  APPEARANCE_KEY, APPEARANCE_RANGES, DEFAULT_APPEARANCE, POSITIONS, appearanceStyle,
  readAppearance, type Appearance,
} from "../services/appearance";
import { buildLiquidLensDataUrl } from "../services/liquidGlassLens";
import { notchStorage } from "../services/notchStorage";
import { tauriBridge } from "../services/tauriBridge";
import "../styles/appearance.css";

type Props = {
  displayStyle: "notch" | "island";
  islandTheme: "ios" | "oneui";
  onStyle: (style: Props["displayStyle"]) => void;
  onTheme: (theme: Props["islandTheme"]) => void;
};

function Choices<T extends string>({ label, options, selected, onSelect }: {
  label: string;
  options: ReadonlyArray<readonly [T, string]>;
  selected: T;
  onSelect: (value: T) => void;
}) {
  return (
    <div className="appearance-row" role="group" aria-label={label}>
      <span>{label}</span>
      <div className="settings-segmented">
        {options.map(([value, text]) => (
          <button key={value} type="button" aria-pressed={selected === value}
            className={`settings-segmented-btn ${selected === value ? "settings-segmented-btn--active" : ""}`}
            onClick={() => onSelect(value)}>{text}</button>
        ))}
      </div>
    </div>
  );
}

const sliders = Object.keys(APPEARANCE_RANGES) as Array<keyof typeof APPEARANCE_RANGES>;

export function AppearanceSettings({ displayStyle, islandTheme, onStyle, onTheme }: Props) {
  const [appearance, setAppearance] = useState(() => readAppearance());
  const [mediaPreview, setMediaPreview] = useState(true);
  const lensMap = useMemo(() => buildLiquidLensDataUrl(148, 34, 17, 12), []);
  const pending = useRef<Appearance | null>(null);
  const saveTimer = useRef<number>(undefined);
  const shape = displayStyle === "notch" ? "notch" : islandTheme;

  // Send live changes to the overlay, but coalesce disk writes during a drag.
  const flush = () => {
    window.clearTimeout(saveTimer.current);
    if (!pending.current) return;
    notchStorage.setItem(APPEARANCE_KEY, JSON.stringify(pending.current));
    pending.current = null;
  };
  useEffect(() => {
    window.addEventListener("pagehide", flush);
    return () => {
      window.removeEventListener("pagehide", flush);
      flush();
    };
  }, []);

  const apply = (next: Appearance) => {
    setAppearance(next);
    void tauriBridge.broadcastSettingChange("appearance", next);
    pending.current = next;
    window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(flush, 180);
  };

  return (
    <section className="appearance-settings" aria-label="Appearance">
      <div className="settings-header-section">
        <div className="settings-icon-squircle settings-icon-squircle--large gradient-cyan"><Palette size={20} /></div>
        <div className="settings-header-text">
          <h1 className="settings-category-title">Appearance</h1>
          <p className="settings-category-desc">Changes apply instantly and save automatically.</p>
        </div>
        <button type="button" className="settings-btn appearance-reset" onClick={() => {
          apply(DEFAULT_APPEARANCE);
          onStyle("island");
          onTheme("ios");
        }}><RotateCcw size={13} />Reset appearance</button>
      </div>

      <div className="appearance-preview" style={appearanceStyle(appearance)} data-shape={shape} data-surface={appearance.surface}>
        {appearance.surface === "liquid" && lensMap && (
          <svg width="0" height="0" style={{ position: "absolute" }} aria-hidden="true">
            <defs>
              <filter id="notch-liquid-lens" x="0%" y="0%" width="100%" height="100%" colorInterpolationFilters="sRGB">
                <feImage href={lensMap} x="0" y="0" width="100%" height="100%" preserveAspectRatio="none" result="map" />
                <feDisplacementMap in="SourceGraphic" in2="map" scale="18" xChannelSelector="R" yChannelSelector="G" result="dispR" />
                <feDisplacementMap in="SourceGraphic" in2="map" scale="20" xChannelSelector="R" yChannelSelector="G" result="dispG" />
                <feDisplacementMap in="SourceGraphic" in2="map" scale="22" xChannelSelector="R" yChannelSelector="G" result="dispB" />
                <feColorMatrix in="dispR" type="matrix" values="1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0" result="r" />
                <feColorMatrix in="dispG" type="matrix" values="0 0 0 0 0  0 1 0 0 0  0 0 0 0 0  0 0 0 1 0" result="g" />
                <feColorMatrix in="dispB" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 1 0 0  0 0 0 1 0" result="b" />
                <feBlend in="r" in2="g" mode="screen" result="rg" />
                <feBlend in="rg" in2="b" mode="screen" />
              </filter>
            </defs>
          </svg>
        )}
        <div className="appearance-sample" data-media={mediaPreview} aria-hidden="true">
          {mediaPreview ? (
            <><span className="appearance-art" />Afterglow
              <span className="appearance-wave">{[6, 11, 16, 8, 12, 5].map(h => <i key={h} style={{ height: h }} />)}</span>
            </>
          ) : (
            <>9:41 AM <span className="appearance-charge"><BatteryCharging size={16} />86%</span></>
          )}
        </div>
        <div className="appearance-preview-footer">
          <span>Live preview</span>
          <button type="button" onClick={() => setMediaPreview(!mediaPreview)}>
            {mediaPreview ? "Show clock" : "Show music"}
          </button>
        </div>
      </div>

      <div className="settings-card">
        <Choices label="Display style" selected={displayStyle} onSelect={onStyle}
          options={[["notch", "The Notch"], ["island", "Dynamic Island"]]} />
        {displayStyle === "island" && (
          <Choices label="Island shape" selected={islandTheme} onSelect={onTheme}
            options={[["ios", "Capsule"], ["oneui", "Squircle"]]} />
        )}
        <Choices label="Screen position" selected={appearance.position}
          options={POSITIONS.map(value => [value, value[0].toUpperCase() + value.slice(1)] as const)}
          onSelect={position => apply({ ...appearance, position })} />
        <Choices label="Notch surface" selected={appearance.surface}
          options={[["classic", "Classic"], ["glass", "Frosted"], ["liquid", "Liquid"]]}
          onSelect={surface => apply({ ...appearance, surface })} />
        <Choices label="Bottom dock" selected={appearance.dockSurface}
          options={[["classic", "Classic"], ["glass", "Frosted"], ["liquid", "Liquid"]]}
          onSelect={dockSurface => apply({ ...appearance, dockSurface })} />
      </div>
      <div className="settings-card">
        {sliders.map(key => {
          const { label, min, max } = APPEARANCE_RANGES[key];
          const value = appearance[key];
          return (
            <div key={key} className="appearance-row">
              <label htmlFor={`appearance-${key}`}>{label}</label>
              <input type="range" id={`appearance-${key}`} min={min} max={max} step={5} value={value}
                aria-valuetext={`${value}%`} style={{ "--fill": `${100 * (value - min) / (max - min)}%` } as CSSProperties}
                onPointerUp={flush} onBlur={flush}
                onChange={event => apply({ ...appearance, [key]: event.target.valueAsNumber })} />
              <output htmlFor={`appearance-${key}`}>{value}%</output>
            </div>
          );
        })}
      </div>
      <p className="settings-category-desc">Drag the notch sideways or swipe on a trackpad to switch pages.</p>
    </section>
  );
}
