/** Riproduzione continua: θ avanza al regime del drive principale per la velocità scelta. */
import { useEffect } from "react";
import { degreesPerSecond, useTimeline } from "./store";

export function usePlayback(periodDeg: number, rpm: number | null) {
  const playing = useTimeline((s) => s.playing);
  const speed = useTimeline((s) => s.speed);

  useEffect(() => {
    if (!playing) return;
    const rate = degreesPerSecond(rpm) * speed;
    let last: number | null = null;
    let frame = requestAnimationFrame(function tick(now) {
      // Il primo frame fissa solo l'origine dei tempi; i salti (scheda in background) si limitano.
      const dt = last === null ? 0 : Math.min(0.1, (now - last) / 1000);
      last = now;
      if (dt > 0) useTimeline.getState().advance(rate * dt, periodDeg);
      frame = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(frame);
  }, [playing, speed, rpm, periodDeg]);
}
