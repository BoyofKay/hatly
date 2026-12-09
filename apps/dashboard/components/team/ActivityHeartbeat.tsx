'use client';

import { useEffect } from 'react';
import { apiClient } from '../../lib/api/client';

/** Using the panel = a key, click, touch or scroll within this window. Reading a screen without touching it for longer is not counted. */
const RECENT_MS = 5 * 60_000;
const BEAT_MS = 60_000;

/**
 * PD-028 B: staff working hours come from real use of the admin panel. While the tab is visible and the person has used it in the last
 * few minutes, a tiny heartbeat goes to the server about once a minute; an open but untouched tab sends nothing. Renders nothing.
 */
export function ActivityHeartbeat() {
  useEffect(() => {
    let lastUse = Date.now();
    let lastBeat = 0;
    const beat = () => {
      if (document.visibilityState !== 'visible' || Date.now() - lastUse > RECENT_MS) return;
      lastBeat = Date.now();
      apiClient.post('/admin/team/heartbeat').catch(() => undefined);
    };
    const used = () => {
      lastUse = Date.now();
      if (Date.now() - lastBeat > BEAT_MS) beat(); // coming back after a pause is recorded at once
    };
    const events = ['keydown', 'pointerdown', 'wheel', 'touchstart'] as const;
    events.forEach((e) => window.addEventListener(e, used, { passive: true }));
    beat();
    const timer = window.setInterval(beat, BEAT_MS);
    return () => {
      window.clearInterval(timer);
      events.forEach((e) => window.removeEventListener(e, used));
    };
  }, []);
  return null;
}
