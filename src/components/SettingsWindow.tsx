import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { notchStorage } from "../services/notchStorage.ts";
import { useState, useEffect, useRef } from "react";
import { version } from "../../package.json";
import {
  Sliders,
  Eye,
  Music,
  Cpu,
  Info,
  Power,
  Keyboard,
  Sparkles,
  Volume2,
  Disc,
  Activity,
  Zap,
  ExternalLink,
  Check,
  Shield,
  Layers,
  Shapes,
} from "lucide-react";
import { tauriBridge } from "../services/tauriBridge";
import { useSystemMetrics } from "../hooks/useSystemMetrics";
import { COMPANION_DELAY_KEY, COMPANION_DELAYS, parseCompanionDelay, readCompanionDelay } from "../services/companionSettings";
import { SettingsDropdown } from "./SettingsDropdown";
import "../styles/settings-window.css";

type SettingsCategory = "general" | "hover" | "media" | "hardware" | "about";

export function SettingsWindow() {
  const [activeTab, setActiveTab] = useState<SettingsCategory>("general");
  const [companionDelay, setCompanionDelay] = useState(readCompanionDelay);

  // State: Auto-start
  const [autoStart, setAutoStart] = useState<boolean | null>(null);
  const [autoStartLoading, setAutoStartLoading] = useState<boolean>(true);
  const [autoStartError, setAutoStartError] = useState("");
  const autoStartRevision = useRef(0);
  const changingAutoStart = useRef(false);

  // State: Expand on hover
  const [expandOnHover, setExpandOnHover] = useState<boolean>(() => {
    try {
      const saved = notchStorage.getItem("notch_expand_on_hover");
      return saved !== null ? JSON.parse(saved) : true;
    } catch {
      return true;
    }
  });

  // State: Peek Key
  const [peekKey, setPeekKey] = useState<"Shift" | "Control">(() => {
    try {
      const saved = notchStorage.getItem("notch_peek_key");
      return saved === "Control" ? "Control" : "Shift";
    } catch {
      return "Shift";
    }
  });

  // State: Media background mode
  const [mediaBgMode, setMediaBgMode] = useState<"cover" | "tint" | "plain">(() => {
    try {
      const saved = notchStorage.getItem("notch_media_background");
      return saved === "tint" || saved === "plain" || saved === "cover" ? saved : "cover";
    } catch {
      return "cover";
    }
  });

  // State: Display style (The Notch vs Dynamic Island)
  const [displayStyle, setDisplayStyle] = useState<"notch" | "island">(() => {
    try {
      const saved = notchStorage.getItem("notch_display_style");
      return saved === "notch" ? "notch" : "island";
    } catch {
      return "island";
    }
  });

  // State: Island Theme (iOS vs One UI)
  const [islandTheme, setIslandTheme] = useState<"ios" | "oneui">(() => {
    try {
      const saved = notchStorage.getItem("notch_island_theme");
      return saved === "oneui" ? "oneui" : "ios";
    } catch {
      return "ios";
    }
  });

  // Live telemetry for previewing hardware status
  const systemMetrics = useSystemMetrics(activeTab === "hardware");

  // Settings stays mounted when hidden. Windows may change the approval while it is closed.
  useEffect(() => {
    const refresh = async () => {
      if (changingAutoStart.current) return;
      const revision = ++autoStartRevision.current;
      setAutoStartLoading(true);
      try {
        const status = await tauriBridge.getAutoStartStatus();
        if (revision === autoStartRevision.current) {
          setAutoStart(status);
          setAutoStartError("");
        }
      } catch (error) {
        if (revision === autoStartRevision.current) {
          setAutoStart(null);
          setAutoStartError(`Could not read startup settings. ${String(error)}`);
        }
      } finally {
        if (revision === autoStartRevision.current) setAutoStartLoading(false);
      }
    };
    void refresh();
    window.addEventListener("focus", refresh);
    return () => {
      ++autoStartRevision.current;
      window.removeEventListener("focus", refresh);
    };
  }, []);

  useEffect(() => {
    if (!isTauri()) return;
    let disposed = false;
    let unlisten: (() => void) | null = null;
    void listen<{ key: string; value: unknown }>("notch-settings-updated", (event) => {
      if (disposed) return;
      const { key, value } = event.payload;
      if (key === "companionDelay") {
        const delay = parseCompanionDelay(value);
        if (delay !== undefined) setCompanionDelay(delay);
      }
      if (key === "expandOnHover" && typeof value === "boolean") setExpandOnHover(value);
      if (key === "peekKey" && (value === "Shift" || value === "Control")) setPeekKey(value);
      if (key === "mediaBgMode" && (value === "cover" || value === "tint" || value === "plain")) setMediaBgMode(value);
      if (key === "displayStyle" && (value === "notch" || value === "island")) setDisplayStyle(value);
      if (key === "islandTheme" && (value === "ios" || value === "oneui")) setIslandTheme(value);
    }).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    }).catch((error) => {
      if (!disposed) console.error("Could not listen for settings changes:", error);
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  const handleToggleAutoStart = async () => {
    if (autoStartLoading || autoStart === null || changingAutoStart.current) return;
    const nextVal = !autoStart;
    changingAutoStart.current = true;
    setAutoStartLoading(true);
    setAutoStartError("");
    try {
      await tauriBridge.setAutoStart(nextVal);
      setAutoStart(nextVal);
    } catch (error) {
      setAutoStartError(String(error));
      setAutoStart(await tauriBridge.getAutoStartStatus().catch(() => null));
    } finally {
      changingAutoStart.current = false;
      setAutoStartLoading(false);
    }
  };

  const handleToggleExpandOnHover = async () => {
    const nextVal = !expandOnHover;
    setExpandOnHover(nextVal);
    notchStorage.setItem("notch_expand_on_hover", JSON.stringify(nextVal));
    await tauriBridge.broadcastSettingChange("expandOnHover", nextVal);
  };

  const handleChangePeekKey = async (key: "Shift" | "Control") => {
    setPeekKey(key);
    notchStorage.setItem("notch_peek_key", key);
    await tauriBridge.setNotchHoverActive(false, key);
    await tauriBridge.broadcastSettingChange("peekKey", key);
  };

  const handleChangeMediaBgMode = async (mode: "cover" | "tint" | "plain") => {
    setMediaBgMode(mode);
    notchStorage.setItem("notch_media_background", mode);
    await tauriBridge.broadcastSettingChange("mediaBgMode", mode);
  };

  const handleChangeDisplayStyle = async (style: "notch" | "island") => {
    setDisplayStyle(style);
    notchStorage.setItem("notch_display_style", style);
    await tauriBridge.broadcastSettingChange("displayStyle", style);
  };

  const handleChangeIslandTheme = async (theme: "ios" | "oneui") => {
    setIslandTheme(theme);
    notchStorage.setItem("notch_island_theme", theme);
    await tauriBridge.broadcastSettingChange("islandTheme", theme);
  };

  return (
    <div className="settings-window-container">
      {/* ── Left Sidebar ────────────────────────────────────────── */}
      <aside className="settings-sidebar">
        <div className="settings-sidebar-header">
          <img className="settings-app-logo" src="/icon.png" alt="" />
          <div className="settings-app-meta">
            <span className="settings-app-title">Notch Settings</span>
            <span className="settings-app-version">Version {version}</span>
          </div>
        </div>

        <nav className="settings-nav-list">
          <button
            className={`settings-nav-item ${activeTab === "general" ? "settings-nav-item--active" : ""}`}
            onClick={() => setActiveTab("general")}
          >
            <div className="settings-icon-squircle gradient-blue">
              <Sliders size={16} strokeWidth={2.4} />
            </div>
            <span className="settings-nav-label">General</span>
          </button>

          <button
            className={`settings-nav-item ${activeTab === "hover" ? "settings-nav-item--active" : ""}`}
            onClick={() => setActiveTab("hover")}
          >
            <div className="settings-icon-squircle gradient-green">
              <Eye size={16} strokeWidth={2.4} />
            </div>
            <span className="settings-nav-label">Hover & Peek</span>
          </button>

          <button
            className={`settings-nav-item ${activeTab === "media" ? "settings-nav-item--active" : ""}`}
            onClick={() => setActiveTab("media")}
          >
            <div className="settings-icon-squircle gradient-pink">
              <Music size={16} strokeWidth={2.4} />
            </div>
            <span className="settings-nav-label">Media & Island</span>
          </button>

          <button
            className={`settings-nav-item ${activeTab === "hardware" ? "settings-nav-item--active" : ""}`}
            onClick={() => setActiveTab("hardware")}
          >
            <div className="settings-icon-squircle gradient-orange">
              <Cpu size={16} strokeWidth={2.4} />
            </div>
            <span className="settings-nav-label">Telemetry & Rings</span>
          </button>

          <button
            className={`settings-nav-item ${activeTab === "about" ? "settings-nav-item--active" : ""}`}
            onClick={() => setActiveTab("about")}
          >
            <div className="settings-icon-squircle gradient-purple">
              <Info size={16} strokeWidth={2.4} />
            </div>
            <span className="settings-nav-label">About & Power</span>
          </button>
        </nav>

        <div className="settings-sidebar-footer">
          <button
            type="button"
            className="settings-quick-pill"
            onClick={() => tauriBridge.openWindowsSettings()}
            data-tooltip="Open Windows 11 Settings App"
          >
            <span>Windows Settings</span>
            <ExternalLink size={12} strokeWidth={2} />
          </button>
        </div>
      </aside>

      {/* ── Right Content Area ──────────────────────────────────── */}
      <main className="settings-content">
        {/* ── SECTION: GENERAL ── */}
        {activeTab === "general" && (
          <>
            <div className="settings-header-section">
              <div className="settings-icon-squircle settings-icon-squircle--large gradient-blue">
                <Sliders size={20} strokeWidth={2.4} />
              </div>
              <div className="settings-header-text">
                <h1 className="settings-category-title">General Preferences</h1>
                <p className="settings-category-desc">Manage startup behavior and system integration.</p>
              </div>
            </div>

            <div className="settings-card-group">
              <div className="settings-card">
                <div className="settings-row">
                  <div className="settings-row-left">
                    <div className="settings-icon-squircle gradient-purple"><Sparkles size={16} /></div>
                    <div className="settings-row-info">
                      <label className="settings-row-title" id="companion-delay-label" htmlFor="companion-delay">Idle companion</label>
                      <span className="settings-row-desc">Choose when Pip appears in an idle notch or island.</span>
                    </div>
                  </div>
                  <div className="settings-row-right">
                    <SettingsDropdown id="companion-delay" labelId="companion-delay-label" value={companionDelay}
                      options={COMPANION_DELAYS.map((delay) => ({
                        value: delay, label: delay === 0 ? "Off" : delay < 60 ? `${delay} seconds` : `${delay / 60} min`,
                      }))}
                      onChange={(delay) => {
                        setCompanionDelay(delay);
                        notchStorage.setItem(COMPANION_DELAY_KEY, String(delay));
                        void tauriBridge.broadcastSettingChange("companionDelay", delay);
                      }} />
                  </div>
                </div>
              </div>

              <div className="settings-card">
                <div className="settings-row">
                  <div className="settings-row-left">
                    <div className="settings-icon-squircle gradient-purple">
                      <Layers size={16} strokeWidth={2.4} />
                    </div>
                    <div className="settings-row-info">
                      <span className="settings-row-title">Form Factor / Display Style</span>
                      <span className="settings-row-desc">Switch between attached MacBook-style top bezel and floating iPhone Pro Dynamic Island.</span>
                    </div>
                  </div>
                  <div className="settings-row-right">
                    <div className="settings-segmented">
                      <button
                        className={`settings-segmented-btn ${displayStyle === "notch" ? "settings-segmented-btn--active" : ""}`}
                        onClick={() => handleChangeDisplayStyle("notch")}
                        type="button"
                      >
                        The Notch
                      </button>
                      <button
                        className={`settings-segmented-btn ${displayStyle === "island" ? "settings-segmented-btn--active" : ""}`}
                        onClick={() => handleChangeDisplayStyle("island")}
                        type="button"
                      >
                        Dynamic Island
                      </button>
                    </div>
                  </div>
                </div>

                <div className="settings-row">
                  <div className="settings-row-left">
                    <div className="settings-icon-squircle gradient-cyan">
                      <Shapes size={16} strokeWidth={2.4} />
                    </div>
                    <div className="settings-row-info">
                      <span className="settings-row-title">Island Shape</span>
                      <span className="settings-row-desc">Switch between a rounded capsule pill and a wider squircle pill.</span>
                    </div>
                  </div>
                  <div className="settings-row-right">
                    <div className="settings-segmented">
                      <button
                        className={`settings-segmented-btn ${islandTheme === "ios" ? "settings-segmented-btn--active" : ""}`}
                        onClick={() => handleChangeIslandTheme("ios")}
                        type="button"
                      >
                        Capsule
                      </button>
                      <button
                        className={`settings-segmented-btn ${islandTheme === "oneui" ? "settings-segmented-btn--active" : ""}`}
                        onClick={() => handleChangeIslandTheme("oneui")}
                        type="button"
                      >
                        Squircle
                      </button>
                    </div>
                  </div>
                </div>
              </div>

              <div className="settings-card">
                <div className="settings-row">
                  <div className="settings-row-left">
                    <div className="settings-icon-squircle gradient-blue">
                      <Power size={16} strokeWidth={2.4} />
                    </div>
                    <div className="settings-row-info">
                      <span className="settings-row-title">Launch on Windows Startup</span>
                      <span className="settings-row-desc" aria-live="polite">{autoStartError || "Automatically launch Notch when you sign in to Windows."}</span>
                    </div>
                  </div>
                  <div className="settings-row-right">
                    <button
                      className={`settings-switch ${autoStart ? "settings-switch--active" : ""}`}
                      onClick={handleToggleAutoStart}
                      disabled={autoStartLoading || autoStart === null}
                      role="switch"
                      aria-checked={autoStart === true}
                      aria-label="Toggle Auto-Start"
                    >
                      <div className="settings-switch-thumb" />
                    </button>
                  </div>
                </div>

                <div className="settings-row">
                  <div className="settings-row-left">
                    <div className="settings-icon-squircle gradient-cyan">
                      <Sparkles size={16} strokeWidth={2.4} />
                    </div>
                    <div className="settings-row-info">
                      <span className="settings-row-title">Dynamic OSD Priority</span>
                      <span className="settings-row-desc">Volume, calls, and notifications temporarily take precedence over idle clock.</span>
                    </div>
                  </div>
                  <div className="settings-row-right">
                    <span className="settings-badge">Enabled</span>
                  </div>
                </div>
              </div>

              <div className="settings-card">
                <div className="settings-row">
                  <div className="settings-row-left">
                    <div className="settings-icon-squircle gradient-purple">
                      <Shield size={16} strokeWidth={2.4} />
                    </div>
                    <div className="settings-row-info">
                      <span className="settings-row-title">Single Instance Protection</span>
                      <span className="settings-row-desc">Guarantees zero duplicate instances or thread collisions via Win32 named mutex.</span>
                    </div>
                  </div>
                  <div className="settings-row-right">
                    <span className="settings-badge">Active</span>
                  </div>
                </div>
              </div>
            </div>
          </>
        )}

        {/* ── SECTION: HOVER & PEEK ── */}
        {activeTab === "hover" && (
          <>
            <div className="settings-header-section">
              <div className="settings-icon-squircle settings-icon-squircle--large gradient-green">
                <Eye size={20} strokeWidth={2.4} />
              </div>
              <div className="settings-header-text">
                <h1 className="settings-category-title">Hover & Peek Interactions</h1>
                <p className="settings-category-desc">Configure gesture expansion timing and modifier key peek triggers.</p>
              </div>
            </div>

            <div className="settings-card-group">
              <div className="settings-card">
                <div className="settings-row">
                  <div className="settings-row-left">
                    <div className="settings-icon-squircle gradient-green">
                      <Eye size={16} strokeWidth={2.4} />
                    </div>
                    <div className="settings-row-info">
                      <span className="settings-row-title">Expand on Mouse Hover</span>
                      <span className="settings-row-desc">Hovering over the compact notch smoothly expands it into full card view.</span>
                    </div>
                  </div>
                  <div className="settings-row-right">
                    <button
                      className={`settings-switch ${expandOnHover ? "settings-switch--active" : ""}`}
                      onClick={handleToggleExpandOnHover}
                      aria-label="Toggle Expand on Hover"
                    >
                      <div className="settings-switch-thumb" />
                    </button>
                  </div>
                </div>

                <div className="settings-row">
                  <div className="settings-row-left">
                    <div className="settings-icon-squircle gradient-cyan">
                      <Keyboard size={16} strokeWidth={2.4} />
                    </div>
                    <div className="settings-row-info">
                      <span className="settings-row-title">Notch Peek Trigger Key</span>
                      <span className="settings-row-desc">Hold this modifier while cursor is near notch to glance without stealing app focus.</span>
                    </div>
                  </div>
                  <div className="settings-row-right">
                    <div className="settings-segmented">
                      <button
                        className={`settings-segmented-btn ${peekKey === "Shift" ? "settings-segmented-btn--active" : ""}`}
                        onClick={() => handleChangePeekKey("Shift")}
                      >
                        Shift
                      </button>
                      <button
                        className={`settings-segmented-btn ${peekKey === "Control" ? "settings-segmented-btn--active" : ""}`}
                        onClick={() => handleChangePeekKey("Control")}
                      >
                        Control
                      </button>
                    </div>
                  </div>
                </div>

                <div className="settings-row">
                  <div className="settings-row-left">
                    <div className="settings-icon-squircle gradient-blue">
                      <Volume2 size={16} strokeWidth={2.4} />
                    </div>
                    <div className="settings-row-info">
                      <span className="settings-row-title">Hover-Scroll Master Volume</span>
                      <span className="settings-row-desc">Scroll mouse wheel anywhere over compact notch to adjust volume with inline feedback.</span>
                    </div>
                  </div>
                  <div className="settings-row-right">
                    <span className="settings-badge">Always Active</span>
                  </div>
                </div>
              </div>
            </div>
          </>
        )}

        {/* ── SECTION: MEDIA & ISLAND ── */}
        {activeTab === "media" && (
          <>
            <div className="settings-header-section">
              <div className="settings-icon-squircle settings-icon-squircle--large gradient-pink">
                <Music size={20} strokeWidth={2.4} />
              </div>
              <div className="settings-header-text">
                <h1 className="settings-category-title">Media & Dynamic Island</h1>
                <p className="settings-category-desc">Customize media player aesthetics, background blur, and track switching.</p>
              </div>
            </div>

            <div className="settings-card-group">
              <div className="settings-card">
                <div className="settings-row">
                  <div className="settings-row-left">
                    <div className="settings-icon-squircle gradient-pink">
                      <Music size={16} strokeWidth={2.4} />
                    </div>
                    <div className="settings-row-info">
                      <span className="settings-row-title">Media Background Rendering</span>
                      <span className="settings-row-desc">Select how the album artwork interacts with the notch surface.</span>
                    </div>
                  </div>
                  <div className="settings-row-right">
                    <div className="settings-segmented">
                      <button
                        className={`settings-segmented-btn ${mediaBgMode === "cover" ? "settings-segmented-btn--active" : ""}`}
                        onClick={() => handleChangeMediaBgMode("cover")}
                      >
                        Cover Blur
                      </button>
                      <button
                        className={`settings-segmented-btn ${mediaBgMode === "tint" ? "settings-segmented-btn--active" : ""}`}
                        onClick={() => handleChangeMediaBgMode("tint")}
                      >
                        Tint
                      </button>
                      <button
                        className={`settings-segmented-btn ${mediaBgMode === "plain" ? "settings-segmented-btn--active" : ""}`}
                        onClick={() => handleChangeMediaBgMode("plain")}
                      >
                        OLED Plain
                      </button>
                    </div>
                  </div>
                </div>

                <div className="settings-row">
                  <div className="settings-row-left">
                    <div className="settings-icon-squircle gradient-orange">
                      <Disc size={16} strokeWidth={2.4} />
                    </div>
                    <div className="settings-row-info">
                      <span className="settings-row-title">Smooth Song Crossfade Transitions</span>
                      <span className="settings-row-desc">3.2s retention buffer prevents dropout to clock/battery when changing tracks.</span>
                    </div>
                  </div>
                  <div className="settings-row-right">
                    <span className="settings-badge">Smooth Crossfade</span>
                  </div>
                </div>
              </div>

              <div className="settings-card">
                <div className="settings-row">
                  <div className="settings-row-left">
                    <div className="settings-icon-squircle gradient-purple">
                      <Keyboard size={16} strokeWidth={2.4} />
                    </div>
                    <div className="settings-row-info">
                      <span className="settings-row-title">Media Hotkeys Reference</span>
                      <span className="settings-row-desc">Space / K (Play/Pause), Left/Right Arrows (Tracks), Up/Down (Volume), M (Mute).</span>
                    </div>
                  </div>
                  <div className="settings-row-right">
                    <span className="settings-badge">Enabled</span>
                  </div>
                </div>
              </div>
            </div>
          </>
        )}

        {/* ── SECTION: HARDWARE & TELEMETRY ── */}
        {activeTab === "hardware" && (
          <>
            <div className="settings-header-section">
              <div className="settings-icon-squircle settings-icon-squircle--large gradient-orange">
                <Cpu size={20} strokeWidth={2.4} />
              </div>
              <div className="settings-header-text">
                <h1 className="settings-category-title">Hardware Telemetry & Rings</h1>
                <p className="settings-category-desc">Live performance sensors, memory optimizer, and concentric activity rings.</p>
              </div>
            </div>

            <div className="settings-card-group">
              <div className="settings-card">
                <div className="settings-row">
                  <div className="settings-row-left">
                    <div className="settings-icon-squircle gradient-orange">
                      <Cpu size={16} strokeWidth={2.4} />
                    </div>
                    <div className="settings-row-info">
                      <span className="settings-row-title">Processor Load</span>
                      <span className="settings-row-desc">Real-time CPU kernel load measurement.</span>
                    </div>
                  </div>
                  <div className="settings-row-right">
                    <span className="settings-badge">{systemMetrics?.cpu_percent ?? 0}% Load</span>
                  </div>
                </div>

                <div className="settings-row">
                  <div className="settings-row-left">
                    <div className="settings-icon-squircle gradient-purple">
                      <Activity size={16} strokeWidth={2.4} />
                    </div>
                    <div className="settings-row-info">
                      <span className="settings-row-title">Physical Memory (RAM)</span>
                      <span className="settings-row-desc">
                        {((systemMetrics?.used_ram_mb ?? 0) / 1024).toFixed(1)} GB used of {((systemMetrics?.total_ram_mb ?? 16384) / 1024).toFixed(0)} GB
                      </span>
                    </div>
                  </div>
                  <div className="settings-row-right">
                    <span className="settings-badge">{systemMetrics?.ram_percent ?? 0}% Utilized</span>
                  </div>
                </div>

                <div className="settings-row">
                  <div className="settings-row-left">
                    <div className="settings-icon-squircle gradient-green">
                      <Zap size={16} strokeWidth={2.4} />
                    </div>
                    <div className="settings-row-info">
                      <span className="settings-row-title">Memory Management</span>
                      <span className="settings-row-desc">Uses Windows memory management without forced working-set trims that can cause playback stutter.</span>
                    </div>
                  </div>
                  <div className="settings-row-right">
                    <span className="settings-badge">OS Managed</span>
                  </div>
                </div>
              </div>
            </div>
          </>
        )}

        {/* ── SECTION: ABOUT & POWER ── */}
        {activeTab === "about" && (
          <>
            <div className="settings-header-section">
              <div className="settings-icon-squircle settings-icon-squircle--large gradient-purple">
                <Info size={20} strokeWidth={2.4} />
              </div>
              <div className="settings-header-text">
                <h1 className="settings-category-title">About Notch</h1>
                <p className="settings-category-desc">System information, developer credits, and application management.</p>
              </div>
            </div>

            <div className="settings-card-group">
              <div className="settings-card">
                <div className="settings-row">
                  <div className="settings-row-left">
                    <div className="settings-icon-squircle gradient-blue">
                      <Info size={16} strokeWidth={2.4} />
                    </div>
                    <div className="settings-row-info">
                      <span className="settings-row-title">Architecture</span>
                      <span className="settings-row-desc">Tauri 2.0 (Rust) + React 19 + TypeScript + Vite. Standalone zero-fluff notch.</span>
                    </div>
                  </div>
                  <div className="settings-row-right">
                    <span className="settings-badge">v{version}</span>
                  </div>
                </div>

                <div className="settings-row">
                  <div className="settings-row-left">
                    <div className="settings-icon-squircle gradient-green">
                      <Check size={16} strokeWidth={2.4} />
                    </div>
                    <div className="settings-row-info">
                      <span className="settings-row-title">System Tray Notification Icon</span>
                      <span className="settings-row-desc">Persistent hidden icon in taskbar notification overflow area.</span>
                    </div>
                  </div>
                  <div className="settings-row-right">
                    <span className="settings-badge">Connected</span>
                  </div>
                </div>
              </div>

              <div className="settings-card"><div className="settings-row">
                <div className="settings-row-info"><span className="settings-row-title">Saved notch data</span>
                  <span className="settings-row-desc">Captures, file shortcuts, timer, artwork cache, and preferences.</span></div>
                <button className="settings-btn settings-btn--danger" onClick={async () => {
                  if (!window.confirm("Clear saved notch data and restart Notch? Your original files stay on your PC.")) return;
                  try { await invoke("clear_notch_data"); } catch (error) { window.alert(String(error)); }
                }}>Clear data</button>
              </div></div>

              <div className="settings-card">
                <div className="settings-row">
                  <div className="settings-row-left">
                    <div className="settings-icon-squircle gradient-red">
                      <Power size={16} strokeWidth={2.4} />
                    </div>
                    <div className="settings-row-info">
                      <span className="settings-row-title">Exit Notch</span>
                      <span className="settings-row-desc">Completely terminate all background threads and release resources.</span>
                    </div>
                  </div>
                  <div className="settings-row-right">
                    <button
                      className="settings-btn settings-btn--danger"
                      onClick={() => tauriBridge.exitApp()}
                    >
                      Quit Notch
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </>
        )}
      </main>
    </div>
  );
}
