import React from "react";
import ReactDOM from "react-dom/client";
import { AppTooltip } from "./components/AppTooltip";
import { useNotchRegion } from "./hooks/useNotchRegion";
import { initializeStorage, notchStorage } from "./services/notchStorage";

const isSettingsWindow = window.location.hash === "#settings" || window.location.search.includes("window=settings");
if (isSettingsWindow) {
  document.documentElement.style.background = "#0c0d11";
  document.body.style.background = "#0c0d11";
}

const root = ReactDOM.createRoot(document.getElementById("root")!);

function StorageNotice() {
  const [error, setError] = React.useState("");
  React.useEffect(() => {
    const failed = (event: Event) => setError((event as CustomEvent<string>).detail);
    const saved = () => setError("");
    window.addEventListener("notch-storage-error", failed);
    window.addEventListener("notch-storage-saved", saved);
    return () => {
      window.removeEventListener("notch-storage-error", failed);
      window.removeEventListener("notch-storage-saved", saved);
    };
  }, []);
  return error ? <button role="alert" data-tooltip={error} style={{ position: "fixed", top: 0, left: "45%", zIndex: 99999 }}
    onClick={() => void notchStorage.retry()}>Save failed · Retry</button> : null;
}

function StartupError({ error }: { error: unknown }) {
  const wrapper = React.useRef<HTMLDivElement>(null);
  const settings = window.location.hash === "#settings" || window.location.search.includes("window=settings");
  // The overlay starts with an empty native clip. Give Retry its own hit region.
  useNotchRegion(wrapper, "startup-error");
  if (settings) {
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
        <button type="button" data-notch-surface title={String(error)} onClick={() => void start()}
          style={{ padding: "8px 16px", border: "1px solid rgba(255,255,255,0.16)", borderRadius: 10, background: "#1b1d24", color: "#fff", cursor: "pointer" }}>
          Could not start Notch · Retry
        </button>
      </div>
    );
  }
  return <div ref={wrapper} style={{ display: "flex", justifyContent: "center" }}>
    <button type="button" data-notch-surface title={String(error)} onClick={() => void start()}
      style={{ padding: "6px 14px", border: 0, borderRadius: "0 0 12px 12px", background: "#1b1d24", color: "#fff" }}>
      Could not start Notch · Retry
    </button>
  </div>;
}

let starting = false;
async function start() {
  if (starting) return;
  starting = true;
  try {
    try {
      await initializeStorage();
    } catch {
      // The user profile can be temporarily busy during Windows sign-in.
      await new Promise((resolve) => window.setTimeout(resolve, 1000));
      await initializeStorage();
    }
    const { default: App } = await import("./App");
    root.render(<React.StrictMode><App /><StorageNotice /><AppTooltip /></React.StrictMode>);
  } catch (error) {
    root.render(<StartupError error={error} />);
  } finally {
    starting = false;
  }
}
void start();
