import React from "react";
import ReactDOM from "react-dom/client";
import { AppTooltip } from "./components/AppTooltip";
import { initializeStorage, notchStorage } from "./services/notchStorage";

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

async function start() {
  try {
    await initializeStorage();
    const { default: App } = await import("./App");
    root.render(<React.StrictMode><App /><StorageNotice /><AppTooltip /></React.StrictMode>);
  } catch (error) {
    root.render(<><button data-tooltip={String(error)} onClick={() => void start()}>Could not load notch data · Retry</button><AppTooltip /></>);
  }
}
void start();
