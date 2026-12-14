// Game audio: synthesized with Web Audio (no sound files), always on.
// iOS: audio starts only after a tap. We ask Safari for the "playback" audio session
// (and play a silent <audio> loop on older iOS) so sounds play even on silent mode.

let ctx = null, master = null, reverb = null, noiseBuf = null, silentEl = null;

const SILENT_WAV = "data:audio/wav;base64,UklGRkQDAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YSADAACAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgA==";

function makeImpulse(seconds = 2.2, decay = 3) {
  const len = Math.floor(ctx.sampleRate * seconds);
  const buf = ctx.createBuffer(2, len, ctx.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const d = buf.getChannelData(ch);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, decay);
  }
  return buf;
}

/** Call from every tap handler; cheap after the first time. */
export function unlockAudio() {
  try { if (navigator.audioSession) navigator.audioSession.type = "playback"; } catch {}
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return;
  if (!ctx) {
    ctx = new AC();
    master = ctx.createDynamicsCompressor();
    master.threshold.value = -12;
    master.ratio.value = 4;
    master.connect(ctx.destination);
    reverb = ctx.createConvolver();
    reverb.buffer = makeImpulse();
    const wet = ctx.createGain();
    wet.gain.value = 0.35;
    reverb.connect(wet).connect(master);
    noiseBuf = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const nd = noiseBuf.getChannelData(0);
    for (let i = 0; i < nd.length; i++) nd[i] = Math.random() * 2 - 1;
  }
  if (ctx.state !== "running") ctx.resume().catch(() => {});
  if (!silentEl) {
    silentEl = new Audio(SILENT_WAV);
    silentEl.loop = true;
    silentEl.setAttribute("playsinline", "");
  }
  silentEl.play().catch(() => {});
  const src = ctx.createBufferSource();
  src.buffer = ctx.createBuffer(1, 1, 22050);
  src.connect(ctx.destination);
  src.start(0);
}

// ---------------------------------------------------------------- building blocks

function out(pan = 0, wet = 0.4) {
  const g = ctx.createGain();
  let node = g;
  if (pan && ctx.createStereoPanner) {
    const p = ctx.createStereoPanner();
    p.pan.value = Math.max(-1, Math.min(1, pan));
    g.connect(p);
    node = p;
  }
  node.connect(master);
  if (wet > 0) {
    const s = ctx.createGain();
    s.gain.value = wet;
    node.connect(s).connect(reverb);
  }
  return g;
}

function env(gain, t0, attack, hold, release, peak) {
  gain.gain.setValueAtTime(0.0001, t0);
  gain.gain.exponentialRampToValueAtTime(peak, t0 + attack);
  gain.gain.setValueAtTime(peak, t0 + attack + hold);
  gain.gain.exponentialRampToValueAtTime(0.0001, t0 + attack + hold + release);
}

function tone({ f = 440, f2 = f, type = "sine", at = 0, a = 0.005, h = 0, r = 0.2, vol = 0.2, pan = 0, wet = 0.3, glide = "exp" }) {
  const t0 = ctx.currentTime + at;
  const o = ctx.createOscillator();
  const g = ctx.createGain();
  o.type = type;
  o.frequency.setValueAtTime(f, t0);
  if (f2 !== f) {
    if (glide === "lin") o.frequency.linearRampToValueAtTime(f2, t0 + a + h + r);
    else o.frequency.exponentialRampToValueAtTime(Math.max(1, f2), t0 + a + h + r);
  }
  env(g, t0, a, h, r, vol);
  o.connect(g).connect(out(pan, wet));
  o.start(t0);
  o.stop(t0 + a + h + r + 0.05);
}

function noise({ at = 0, a = 0.003, h = 0, r = 0.2, vol = 0.3, type = "lowpass", f = 1000, f2 = f, q = 1, pan = 0, wet = 0.3 }) {
  const t0 = ctx.currentTime + at;
  const src = ctx.createBufferSource();
  src.buffer = noiseBuf;
  src.loop = true;
  const flt = ctx.createBiquadFilter();
  flt.type = type;
  flt.Q.value = q;
  flt.frequency.setValueAtTime(f, t0);
  if (f2 !== f) flt.frequency.exponentialRampToValueAtTime(Math.max(20, f2), t0 + a + h + r);
  const g = ctx.createGain();
  env(g, t0, a, h, r, vol);
  src.connect(flt).connect(g).connect(out(pan, wet));
  src.start(t0, Math.random());
  src.stop(t0 + a + h + r + 0.05);
}

// ---------------------------------------------------------------- sounds

const SOUNDS = {
  /** Registered player recognised: sonar ping with echo. */
  scanPlayer() {
    tone({ f: 1250, a: 0.005, r: 0.9, vol: 0.22, wet: 0.7 });
    tone({ f: 1250, at: 0.32, r: 0.7, vol: 0.09, wet: 0.8 });
    tone({ f: 1660, at: 0.12, r: 0.5, vol: 0.07, wet: 0.6 });
  },
  /** NPC recognised: soft double blip. */
  scanNpc() {
    tone({ f: 640, type: "triangle", r: 0.18, vol: 0.12 });
    tone({ f: 860, type: "triangle", at: 0.14, r: 0.25, vol: 0.1 });
  },
  /** Crosshair on a target: rising whine + beeps. */
  lock() {
    tone({ f: 300, f2: 1500, type: "sawtooth", a: 0.02, h: 0.25, r: 0.08, vol: 0.05, wet: 0.1 });
    [0.3, 0.38, 0.46].forEach(t => tone({ f: 1800, type: "square", at: t, r: 0.05, vol: 0.06, wet: 0.1 }));
  },
  /** Timing bar starts. */
  charge() {
    tone({ f: 180, f2: 900, type: "square", a: 0.02, h: 0.5, r: 0.2, vol: 0.04, wet: 0.1, glide: "lin" });
    noise({ type: "bandpass", f: 400, f2: 2500, q: 3, a: 0.05, h: 0.4, r: 0.2, vol: 0.05, wet: 0.1 });
  },
  shot() {
    noise({ type: "highpass", f: 1800, r: 0.09, vol: 0.6, wet: 0.5 });           // crack
    noise({ type: "lowpass", f: 900, f2: 200, r: 0.45, vol: 0.5, wet: 0.6 });   // body
    tone({ f: 130, f2: 38, type: "sine", r: 0.55, vol: 0.6, wet: 0.5 });        // boom
    tone({ f: 3600, at: 0.45, r: 0.12, vol: 0.05, wet: 0.4 });                  // shell casing
    tone({ f: 4300, at: 0.6, r: 0.1, vol: 0.04, wet: 0.4 });
    tone({ f: 3900, at: 0.7, r: 0.08, vol: 0.03, wet: 0.4 });
  },
  timingFail() {
    noise({ type: "bandpass", f: 3000, f2: 250, q: 2, r: 0.55, vol: 0.25 });
    tone({ f: 160, f2: 70, type: "square", at: 0.05, r: 0.25, vol: 0.08 });
  },
  miss() {
    noise({ type: "bandpass", f: 2600, f2: 380, q: 1.5, a: 0.02, r: 0.45, vol: 0.22 });
  },
  wound() {
    tone({ f: 160, f2: 50, r: 0.35, vol: 0.55 });
    noise({ type: "lowpass", f: 600, f2: 150, r: 0.3, vol: 0.4 });
    tone({ f: 660, type: "triangle", at: 0.08, r: 0.9, vol: 0.08, wet: 0.8 });
    tone({ f: 990, type: "triangle", at: 0.08, r: 0.7, vol: 0.05, wet: 0.8 });
  },
  kill() {
    tone({ f: 150, f2: 45, r: 0.45, vol: 0.6 });
    noise({ type: "lowpass", f: 700, f2: 120, r: 0.4, vol: 0.45 });
    [523, 659, 784, 1047].forEach((f, i) => tone({ f, type: "triangle", at: 0.25 + i * 0.12, h: 0.05, r: 0.4, vol: 0.14, wet: 0.6 }));
    [1568, 2093, 2637].forEach((f, i) => tone({ f, at: 0.8 + i * 0.06, r: 0.5, vol: 0.05, wet: 0.8 }));
  },
  coin() {
    tone({ f: 988, type: "square", r: 0.08, vol: 0.08, wet: 0.3 });
    tone({ f: 1319, type: "square", at: 0.08, h: 0.05, r: 0.35, vol: 0.08, wet: 0.5 });
    [2637, 3136].forEach((f, i) => tone({ f, at: 0.2 + i * 0.07, r: 0.3, vol: 0.03, wet: 0.8 }));
  },
  npcHit() {
    tone({ f: 140, f2: 55, r: 0.3, vol: 0.5 });
    noise({ type: "bandpass", f: 700, f2: 300, q: 4, r: 0.35, vol: 0.25 });
    tone({ f: 240, f2: 120, type: "sawtooth", at: 0.05, r: 0.35, vol: 0.06 });
  },
  monsterGrowl(pan = 0) {
    const t0 = ctx.currentTime;
    const o = ctx.createOscillator(), lfo = ctx.createOscillator(), lg = ctx.createGain();
    const flt = ctx.createBiquadFilter(), g = ctx.createGain();
    o.type = "sawtooth";
    o.frequency.setValueAtTime(75 + Math.random() * 30, t0);
    o.frequency.linearRampToValueAtTime(55, t0 + 1.1);
    lfo.frequency.value = 18 + Math.random() * 14;
    lg.gain.value = 0.5;
    flt.type = "lowpass";
    flt.frequency.setValueAtTime(500, t0);
    flt.frequency.linearRampToValueAtTime(900, t0 + 0.4);
    flt.frequency.linearRampToValueAtTime(300, t0 + 1.1);
    env(g, t0, 0.15, 0.6, 0.4, 0.22);
    lfo.connect(lg).connect(g.gain);
    o.connect(flt).connect(g).connect(out(pan, 0.5));
    o.start(t0); lfo.start(t0);
    o.stop(t0 + 1.3); lfo.stop(t0 + 1.3);
  },
  monsterHit(pan = 0) {
    noise({ type: "bandpass", f: 500, f2: 200, q: 5, r: 0.3, vol: 0.35, pan });
    tone({ f: 300, f2: 120, type: "sine", r: 0.3, vol: 0.2, pan });
  },
  monsterDie(pan = 0) {
    noise({ type: "bandpass", f: 1200, f2: 150, q: 6, r: 0.7, vol: 0.4, pan });
    tone({ f: 200, f2: 40, type: "sawtooth", r: 0.8, vol: 0.12, pan });
    for (let i = 0; i < 7; i++) tone({ f: 300 + Math.random() * 700, at: 0.15 + i * 0.09, r: 0.08, vol: 0.06, pan });
  },
  teleport() {
    tone({ f: 300, f2: 1400, type: "sine", a: 0.01, r: 0.25, vol: 0.1, wet: 0.6 });
    noise({ type: "bandpass", f: 3000, f2: 800, q: 3, r: 0.3, vol: 0.08, wet: 0.5 });
  },
  protected() {
    tone({ f: 220, type: "sine", a: 0.05, h: 0.3, r: 0.3, vol: 0.12, wet: 0.6 });
    tone({ f: 330, type: "sine", a: 0.05, h: 0.3, r: 0.3, vol: 0.08, wet: 0.6 });
  },
  cooldown() {
    tone({ f: 330, type: "square", r: 0.1, vol: 0.06 });
    tone({ f: 247, type: "square", at: 0.13, r: 0.15, vol: 0.06 });
  },
  /** Victim: first hit — alarm + heartbeat. */
  hurt() {
    for (let i = 0; i < 3; i++) {
      tone({ f: 950, type: "square", at: i * 0.4, r: 0.18, vol: 0.08 });
      tone({ f: 700, type: "square", at: i * 0.4 + 0.2, r: 0.18, vol: 0.08 });
    }
    [1.3, 1.55, 2.1, 2.35].forEach(t => tone({ f: 60, f2: 40, at: t, r: 0.18, vol: 0.5, wet: 0.1 }));
  },
  /** Victim: eliminated. */
  dead() {
    tone({ f: 700, f2: 70, type: "sawtooth", a: 0.02, h: 0.3, r: 1.3, vol: 0.14, wet: 0.6 });
    noise({ type: "lowpass", f: 1200, f2: 100, r: 1.4, vol: 0.25 });
  },
  /** A monster is about to shoot: rising warble. */
  monsterCharge(pan = 0) {
    tone({ f: 220, f2: 880, type: "sawtooth", a: 0.05, h: 0.6, r: 0.15, vol: 0.07, pan, wet: 0.3, glide: "lin" });
    tone({ f: 233, f2: 930, type: "square", a: 0.05, h: 0.6, r: 0.15, vol: 0.03, pan, glide: "lin" });
  },
  /** Monster shot: wet plasma spit. */
  monsterShot(pan = 0) {
    noise({ type: "bandpass", f: 1800, f2: 400, q: 2, r: 0.35, vol: 0.35, pan, wet: 0.4 });
    tone({ f: 600, f2: 90, type: "sine", r: 0.4, vol: 0.3, pan, wet: 0.4 });
  },
  /** A shot flies past you. */
  whoosh(pan = 0) {
    noise({ type: "bandpass", f: 400, f2: 2400, q: 1.5, a: 0.15, r: 0.35, vol: 0.3, pan: -pan, wet: 0.3 });
  },
  /** You were hit by a monster. */
  playerHurt(pan = 0) {
    tone({ f: 120, f2: 40, r: 0.35, vol: 0.6, pan });
    noise({ type: "lowpass", f: 1500, f2: 200, r: 0.3, vol: 0.45, pan });
    tone({ f: 1400, type: "sine", at: 0.05, r: 0.6, vol: 0.05 }); // ear ring
  },
  /** You shot down a monster's shot. */
  orbPop() {
    noise({ type: "highpass", f: 2500, r: 0.15, vol: 0.3, wet: 0.5 });
    [1200, 1800].forEach((f, i) => tone({ f, f2: f * 1.5, at: i * 0.05, r: 0.2, vol: 0.08, wet: 0.6 }));
  },
  /** Loot bag collected: coins. */
  loot() {
    for (let i = 0; i < 8; i++) tone({ f: 1800 + Math.random() * 1600, type: "square", at: i * 0.06, r: 0.12, vol: 0.05, wet: 0.6 });
    [523, 784, 1047].forEach((f, i) => tone({ f, type: "triangle", at: 0.5 + i * 0.1, r: 0.4, vol: 0.12, wet: 0.5 }));
  },
  tick() {
    tone({ f: 1000, r: 0.08, vol: 0.12 });
  },
  done() {
    [660, 880, 1320].forEach((f, i) => tone({ f, at: i * 0.11, r: 0.3, vol: 0.14, wet: 0.5 }));
  },
  /** Level up: rising fanfare with a shimmer. */
  levelUp() {
    [523, 659, 784, 1047].forEach((f, i) => tone({ f, type: "triangle", at: i * 0.1, r: 0.35, vol: 0.16, wet: 0.6 }));
    [1047, 1319, 1568].forEach(f => tone({ f, type: "triangle", at: 0.42, a: 0.02, h: 0.3, r: 0.8, vol: 0.09, wet: 0.8 }));
    noise({ type: "highpass", f: 6000, at: 0.42, a: 0.05, h: 0.2, r: 0.6, vol: 0.05, wet: 0.8 });
  },
  /** Shield goes up: low swell and a bright ring. */
  shieldUp() {
    tone({ f: 160, f2: 420, type: "sawtooth", a: 0.05, h: 0.2, r: 0.4, vol: 0.06, wet: 0.5 });
    tone({ f: 1400, at: 0.2, r: 1.0, vol: 0.1, wet: 0.9 });
    tone({ f: 2100, at: 0.24, r: 0.8, vol: 0.05, wet: 0.9 });
  },
  /** Something hit the shield. */
  shieldPing() {
    tone({ f: 2400, r: 0.35, vol: 0.12, wet: 0.8 });
    tone({ f: 3100, at: 0.02, r: 0.25, vol: 0.06, wet: 0.8 });
  },
  shieldDown() {
    tone({ f: 900, f2: 300, type: "triangle", r: 0.4, vol: 0.08, wet: 0.5 });
  }
};

export function play(name, arg) {
  if (!ctx || ctx.state !== "running") return;
  try { SOUNDS[name]?.(arg); } catch (e) { console.warn("sound", e); }
}

/** Spoken announcer line, e.g. say("25 points collected"). */
export function say(text) {
  try {
    if (!("speechSynthesis" in window)) return;
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = "en-US";
    u.rate = 1.0;
    u.pitch = 0.8;
    u.volume = 1;
    const v = speechSynthesis.getVoices().find(v => /en(-|_)US/i.test(v.lang));
    if (v) u.voice = v;
    speechSynthesis.speak(u);
  } catch (e) {
    console.warn("speech", e);
  }
}
