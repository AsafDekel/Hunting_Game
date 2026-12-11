// Synthesized game sounds (Web Audio, no sound files).
// iOS rules: audio only starts after a tap on the page, and Web Audio is
// silent when the phone's ring/silent switch is on silent.

let ctx = null;
let muted = localStorage.getItem("facetag:muted") === "1";

export function isMuted() { return muted; }
export function setMuted(value) {
  muted = value;
  localStorage.setItem("facetag:muted", value ? "1" : "0");
}

/** Call from a tap handler. Safe to call many times. */
export function unlockAudio() {
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return;
  if (!ctx) ctx = new AC();
  if (ctx.state !== "running") ctx.resume().catch(() => {});
  // Playing a silent buffer inside the tap is what really unlocks iOS.
  const src = ctx.createBufferSource();
  src.buffer = ctx.createBuffer(1, 1, 22050);
  src.connect(ctx.destination);
  src.start(0);
}

function ready() {
  return !muted && ctx && ctx.state === "running";
}

function tone({ freq, freqEnd = freq, type = "sine", dur = 0.15, vol = 0.25, delay = 0 }) {
  const t0 = ctx.currentTime + delay;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t0);
  if (freqEnd !== freq) osc.frequency.exponentialRampToValueAtTime(Math.max(freqEnd, 1), t0 + dur);
  gain.gain.setValueAtTime(0.0001, t0);
  gain.gain.exponentialRampToValueAtTime(vol, t0 + 0.008);
  gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  osc.connect(gain).connect(ctx.destination);
  osc.start(t0);
  osc.stop(t0 + dur + 0.02);
}

function noise({ dur = 0.15, vol = 0.3, filter = 1200, type = "lowpass", delay = 0 }) {
  const t0 = ctx.currentTime + delay;
  const len = Math.max(1, Math.floor(ctx.sampleRate * dur));
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / len);
  const src = ctx.createBufferSource();
  src.buffer = buf;
  const f = ctx.createBiquadFilter();
  f.type = type;
  f.frequency.value = filter;
  const gain = ctx.createGain();
  gain.gain.value = vol;
  src.connect(f).connect(gain).connect(ctx.destination);
  src.start(t0);
}

const sounds = {
  /** A player was recognised in the camera. */
  detect() {
    tone({ freq: 700, freqEnd: 1400, dur: 0.12, vol: 0.18 });
    tone({ freq: 1400, dur: 0.08, vol: 0.12, delay: 0.13 });
  },
  /** Crosshair moved onto a recognised player. */
  lock() {
    tone({ freq: 1600, type: "square", dur: 0.05, vol: 0.08 });
    tone({ freq: 1600, type: "square", dur: 0.05, vol: 0.08, delay: 0.08 });
  },
  shot() {
    noise({ dur: 0.18, vol: 0.55, filter: 2500 });
    tone({ freq: 160, freqEnd: 45, type: "triangle", dur: 0.2, vol: 0.5 });
  },
  hit() {
    tone({ freq: 880, type: "square", dur: 0.09, vol: 0.15, delay: 0.08 });
    tone({ freq: 1320, type: "square", dur: 0.16, vol: 0.15, delay: 0.17 });
  },
  miss() {
    tone({ freq: 220, freqEnd: 140, type: "sawtooth", dur: 0.18, vol: 0.08, delay: 0.08 });
  },
  protected() {
    tone({ freq: 420, freqEnd: 300, type: "triangle", dur: 0.25, vol: 0.2, delay: 0.08 });
  },
  /** You were hit (victim's phone). */
  hurt() {
    noise({ dur: 0.25, vol: 0.35, filter: 900 });
    tone({ freq: 620, freqEnd: 140, type: "sawtooth", dur: 0.55, vol: 0.22 });
    tone({ freq: 300, freqEnd: 90, type: "square", dur: 0.5, vol: 0.1, delay: 0.1 });
  },
  tick() {
    tone({ freq: 1000, dur: 0.06, vol: 0.12 });
  },
  done() {
    [660, 880, 1320].forEach((f, i) => tone({ freq: f, dur: 0.14, vol: 0.15, delay: i * 0.1 }));
  }
};

/** play("hit") etc. Silently does nothing if audio isn't unlocked or is muted. */
export function play(name) {
  if (!ready()) return;
  try { sounds[name]?.(); } catch (e) { console.warn("sound", e); }
}
