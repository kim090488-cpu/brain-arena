/**
 * WebAudio 효과음 (흑과 백 전용).
 * 사용자 제스처 이후 AudioContext를 resume한다.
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

function tone(freq: number, dur: number, type: OscillatorType, vol = 0.18) {
  const ctx = getCtx();
  if (!ctx) return;
  if (ctx.state === "suspended") void ctx.resume();
  const now = ctx.currentTime;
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

export function playSubmit() {
  tone(420, 0.12, "triangle", 0.14);
}
export function playWin() {
  tone(660, 0.1, "triangle", 0.2);
  setTimeout(() => tone(880, 0.18, "triangle", 0.2), 90);
}
export function playLose() {
  tone(220, 0.14, "sawtooth", 0.14);
  setTimeout(() => tone(140, 0.22, "sawtooth", 0.14), 110);
}
export function playDraw() {
  tone(520, 0.2, "sine", 0.12);
}
