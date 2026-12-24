'use client';

/**
 * Browser Web Audio Emergency Alarm & Desktop Notification Helper (P1 CAD)
 * ------------------------------------------------------------------------
 * Synthesizes distinct, crisp emergency dispatch tones directly via Web Audio API
 * (zero external MP3 dependencies, works offline) for P1/EMERGENCY incoming calls
 * and server-side SLA breach escalations.
 */

let sharedAudioCtx: AudioContext | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctor =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  if (!sharedAudioCtx) {
    sharedAudioCtx = new Ctor();
  }
  if (sharedAudioCtx.state === 'suspended') {
    void sharedAudioCtx.resume().catch(() => {});
  }
  return sharedAudioCtx;
}

/** Unlock AudioContext from a user click gesture (mute/unmute button). */
export function unlockEmergencyAudio(): void {
  getAudioContext();
}

/** Two-tone hi-lo European ambulance CAD dispatch alert (~700ms). */
export function playP1EmergencyAlarm(): void {
  const ctx = getAudioContext();
  if (!ctx) return;

  const now = ctx.currentTime;
  const pattern: Array<{ freq: number; start: number; dur: number }> = [
    { freq: 880, start: 0.00, dur: 0.16 },
    { freq: 660, start: 0.18, dur: 0.16 },
    { freq: 880, start: 0.36, dur: 0.16 },
    { freq: 660, start: 0.54, dur: 0.18 },
  ];

  for (const note of pattern) {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(note.freq, now + note.start);
    gain.gain.setValueAtTime(0.001, now + note.start);
    gain.gain.exponentialRampToValueAtTime(0.22, now + note.start + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.001, now + note.start + note.dur);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now + note.start);
    osc.stop(now + note.start + note.dur + 0.02);
  }
}

/** Triple urgent chime for SLA warning / breach escalation (~550ms). */
export function playSlaBreachChime(): void {
  const ctx = getAudioContext();
  if (!ctx) return;

  const now = ctx.currentTime;
  const freqs = [1046.5, 1318.5, 1568.0];
  freqs.forEach((freq, i) => {
    const start = i * 0.14;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(freq, now + start);
    gain.gain.setValueAtTime(0.001, now + start);
    gain.gain.exponentialRampToValueAtTime(0.18, now + start + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.001, now + start + 0.12);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now + start);
    osc.stop(now + start + 0.14);
  });
}

/** Optional browser desktop notification when permission has been granted. */
export function showEmergencyDesktopNotification(title: string, body: string): void {
  if (typeof window === 'undefined' || typeof Notification === 'undefined') return;
  if (Notification.permission === 'granted') {
    try {
      new Notification(title, { body, tag: `fleet360-emergency-${Date.now()}` });
    } catch {
      /* ignore */
    }
  }
}
