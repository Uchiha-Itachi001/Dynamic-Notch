import { useEffect, useState } from "react";

export function useMinuteClock(): Date {
  const [time, setTime] = useState(() => new Date());

  useEffect(() => {
    let timer = 0;
    const schedule = () => {
      timer = window.setTimeout(() => {
        setTime(new Date());
        schedule();
      }, 60_000 - Date.now() % 60_000);
    };
    schedule();
    return () => window.clearTimeout(timer);
  }, []);

  return time;
}
