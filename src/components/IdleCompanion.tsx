import { useEffect, useState } from "react";
import "../styles/idle-companion.css";

const MOODS = ["curious", "bored", "sleepy", "playful"] as const;

export function IdleCompanion({ hovered }: { hovered: boolean }) {
  const [mood, setMood] = useState(0);

  useEffect(() => {
    if (hovered) {
      setMood(0);
      return;
    }
    const timer = window.setInterval(() => {
      setMood((index) => (index + 1) % MOODS.length);
    }, 12000);
    return () => window.clearInterval(timer);
  }, [hovered]);

  const expression = MOODS[hovered ? 0 : mood];
  return (
    <span className={`idle-companion idle-companion--${expression}`} role="img" aria-label={`Pip, ${expression}`}>
      <span className="idle-companion-eye" />
      <span className="idle-companion-eye" />
    </span>
  );
}
