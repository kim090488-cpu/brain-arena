/**
 * WebAudio 효과음 — 수식 양궁.
 */

let sharedCtx: AudioContext | null = null;

function getCtx(): AudioContext | null {
  if (typeof window === "undefined") return null;
  if (sharedCtx) return sharedCtx;
  const Ctor =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  sharedCtx = new Ctor();
  return sharedCtx;
}

function tone(freq: number, dur: number, type: OscillatorType, vol = 0.18, delay = 0) {
  const ctx = getCtx();
  if (!ctx) return;
  if (ctx.state === "suspended") void ctx.resume();
  const now = ctx.currentTime + delay;
  const o = ctx.createOscillator();
  const g = ctx.createGain();
  o.type = type;
  o.frequency.setValueAtTime(freq, now);
  g.gain.setValueAtTime(vol, now);
  g.gain.exponentialRampToValueAtTime(0.001, now + dur);
  o.connect(g).connect(ctx.destination);
  o.start(now);
  o.stop(now + dur);
}

export function playArrow() {
  tone(880, 0.08, "triangle", 0.14);
  tone(440, 0.12, "sine", 0.1, 0.05);
}
export function playWrong() {
  tone(220, 0.14, "sawtooth", 0.14);
  tone(140, 0.2, "sawtooth", 0.1, 0.1);
}
export function playBonus() {
  tone(660, 0.1, "triangle", 0.18);
  tone(880, 0.15, "triangle", 0.18, 0.1);
  tone(1320, 0.2, "triangle", 0.18, 0.2);
}
export function playReveal() {
  tone(520, 0.1, "sine", 0.1);
}
export function playWin() {
  tone(660, 0.1, "triangle", 0.2);
  tone(880, 0.18, "triangle", 0.2, 0.1);
  tone(1047, 0.22, "triangle", 0.2, 0.22);
}
export function playLose() {
  tone(300, 0.15, "sawtooth", 0.12);
  tone(180, 0.22, "sawtooth", 0.1, 0.12);
}
