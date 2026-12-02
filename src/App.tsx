import { useState, useEffect, lazy, Suspense } from "react";
import "./styles/tokens.css";
import "./styles/island.css";
const DynamicNotch = lazy(() => import("./components/DynamicNotch").then(m => ({ default: m.DynamicNotch })));
const SettingsWindow = lazy(() => import("./components/SettingsWindow").then(m => ({ default: m.SettingsWindow })));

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
    return <Suspense fallback={null}><SettingsWindow /></Suspense>;
  }

  return (
    <div id="notch-app-root">
      <Suspense fallback={null}><DynamicNotch /></Suspense>
    </div>
  );
}
