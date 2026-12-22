'use client';
/**
 * The overspeed siren (IMS guide 3: "an over speeding alert triggers an
 * audible siren"). A two-tone wail made with Web Audio, so there is no
 * sound file to ship. Browsers only allow audio after the user has
 * interacted with the page, so the context is unlocked on the first click
 * or key press; `blocked` says whether that has happened yet.
 */
import { useCallback, useEffect, useRef, useState } from 'react';

const MUTE_KEY = 'incidents.monitor.sirenMuted';

type AudioCtx = AudioContext;

export function useSiren() {
  const ctx = useRef<AudioCtx | null>(null);
  const [muted, setMuted] = useState(false);
  const [blocked, setBlocked] = useState(true);

  useEffect(() => {
    setMuted(window.localStorage.getItem(MUTE_KEY) === '1');
    const unlock = () => {
      try {
        const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!Ctor) return;
        ctx.current ??= new Ctor();
        void ctx.current.resume().then(() => setBlocked(ctx.current?.state !== 'running'));
      } catch { /* no audio on this device */ }
    };
    window.addEventListener('pointerdown', unlock);
    window.addEventListener('keydown', unlock);
    return () => {
      window.removeEventListener('pointerdown', unlock);
      window.removeEventListener('keydown', unlock);
    };
  }, []);

  const toggleMute = useCallback(() => {
    setMuted((m) => {
      window.localStorage.setItem(MUTE_KEY, m ? '0' : '1');
      return !m;
    });
  }, []);

  const mutedRef = useRef(muted);
  mutedRef.current = muted;

  /** About three seconds of siren; does nothing while muted or before audio is unlocked. */
  const play = useCallback(() => {
    const c = ctx.current;
    if (mutedRef.current || !c || c.state !== 'running') return;
    const t0 = c.currentTime;
    const osc = c.createOscillator();
    const gain = c.createGain();
    osc.type = 'sawtooth';
    for (let i = 0; i < 6; i++) {
      osc.frequency.setValueAtTime(i % 2 ? 660 : 880, t0 + i * 0.5);
      osc.frequency.linearRampToValueAtTime(i % 2 ? 880 : 660, t0 + i * 0.5 + 0.45);
    }
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.exponentialRampToValueAtTime(0.18, t0 + 0.05);
    gain.gain.setValueAtTime(0.18, t0 + 2.8);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + 3);
    osc.connect(gain).connect(c.destination);
    osc.start(t0);
    osc.stop(t0 + 3.05);
  }, []);

  return { play, muted, toggleMute, blocked };
}
