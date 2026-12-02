import { Component, useState, useEffect, lazy, Suspense, type ReactNode } from "react";
import "./styles/tokens.css";
const DynamicNotch = lazy(() => import("./components/DynamicNotch").then(m => ({ default: m.DynamicNotch })));
const SettingsWindow = lazy(() => import("./components/SettingsWindow").then(m => ({ default: m.SettingsWindow })));

class SettingsErrorBoundary extends Component<{ children: ReactNode }, { error: string | null }> {
  state: { error: string | null } = { error: null };

  static getDerivedStateFromError(error: unknown) {
    return { error: String(error) };
  }

  render() {
    if (this.state.error) {
      return (
        <div style={{
          width: "100%",
          height: "100%",
          display: "grid",
          placeItems: "center",
          padding: 24,
          background: "#0c0d11",
          color: "#f4f4f5",
          fontFamily: "system-ui, sans-serif",
        }}>
          <div style={{ display: "grid", gap: 10, maxWidth: 420, textAlign: "center" }}>
            <strong>Could not render Notch Settings</strong>
            <small style={{ color: "#9ca3af", overflowWrap: "anywhere" }}>{this.state.error}</small>
            <button
              type="button"
              onClick={() => window.location.reload()}
              style={{
                justifySelf: "center",
                padding: "6px 14px",
                borderRadius: 8,
                border: "1px solid rgba(255,255,255,0.16)",
                background: "#1b1d24",
                color: "#f4f4f5",
                cursor: "pointer",
              }}
            >
              Reload Settings
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

const settingsFallback = <div style={{ width: "100%", height: "100%", background: "#0c0d11" }} />;

export default function App() {
  const [isSettings, setIsSettings] = useState<boolean>(() => {
    return window.location.hash === "#settings" || window.location.search.includes("window=settings");
  });

  useEffect(() => {
    const handleHash = () => {
      setIsSettings(window.location.hash === "#settings" || window.location.search.includes("window=settings"));
    };
    window.addEventListener("hashchange", handleHash);
    return () => window.removeEventListener("hashchange", handleHash);
  }, []);

  if (isSettings) {
    return (
      <SettingsErrorBoundary>
        <Suspense fallback={settingsFallback}><SettingsWindow /></Suspense>
      </SettingsErrorBoundary>
    );
  }

  return (
    <div id="notch-app-root">
      <Suspense fallback={null}><DynamicNotch /></Suspense>
    </div>
  );
}
