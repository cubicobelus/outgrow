// A few short sounds made in the browser (no files): your attack, someone attacking you, a building placed, a win and a loss.
// Each one is built from the instruments in soundKit, starting at time t.
const SOUNDS = {
  // Two deep drum hits.
  attack(k, t) { k.drum(t, 72, 0.8); k.drum(t + 0.13, 92, 0.5); k.noise(t, 0.2, 'bandpass', 500, 1600, 0.8, 0.1, 0.06, 0.3); },
  // A war horn, low then high.
  alarm(k, t) { k.horn(t, 0.34, 147, 0.2); k.horn(t + 0.3, 0.75, 220, 0.24); k.drum(t, 60, 0.5); },
  // Two wooden taps.
  build(k, t) { k.wood(t, 262, 0.45); k.wood(t + 0.1, 392, 0.5); k.noise(t, 0.04, 'lowpass', 900, 300, 0.7, 0.4, 0.001, 0.1); },
  // A whoosh into a low boom and a wide chord.
  win(k, t) {
    k.noise(t, 0.5, 'bandpass', 300, 3000, 1, 0.18, 0.4, 0.5); k.pad(t, 1, [196, 294, 392], 0.09, 1600);
    k.tone(t + 0.5, 0.9, 100, 45, 0.7, 0.006, 0.5, 'sine', 0.25); k.pad(t + 0.5, 2.2, [131, 262, 330, 392, 523], 0.09, 2600);
  },
  // Three falling notes.
  lose(k, t) { k.tone(t, 0.25, 392, 392, 0.35, 0.01, 0, 'triangle'); k.tone(t + 0.22, 0.25, 330, 330, 0.35, 0.01, 0, 'triangle'); k.tone(t + 0.44, 0.55, 262, 247, 0.35, 0.01, 0, 'triangle'); },
};
const SOUND_GAP = { attack: 0.08, alarm: 1.5 }; // seconds before the same sound may play again, so fast speeds and many attacks do not pile up

// The instruments for one audio context. Everything goes through a limiter (many sounds at once never clip) and, by its echo amount, a room.
function soundKit(c) {
  const out = c.createDynamicsCompressor(), vol = c.createGain(), room = c.createConvolver(), wet = c.createGain();
  out.threshold.value = -10; out.ratio.value = 8; vol.gain.value = 0.5; wet.gain.value = 0.5;
  out.connect(vol); vol.connect(c.destination); room.connect(wet); wet.connect(out);
  const n = Math.round(c.sampleRate * 1.6), echoes = c.createBuffer(2, n, c.sampleRate), hiss = c.createBuffer(1, c.sampleRate * 2, c.sampleRate);
  for (let ch = 0; ch < 2; ch++) { const d = echoes.getChannelData(ch); for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / n, 3.5); }
  const h = hiss.getChannelData(0); for (let i = 0; i < h.length; i++) h[i] = Math.random() * 2 - 1;
  room.buffer = echoes;
  const send = (g, echo) => { g.connect(out); if (echo) { const s = c.createGain(); s.gain.value = echo; g.connect(s); s.connect(room); } };
  // Loudness over a note: up to peak in rise seconds, faded out at len.
  const fade = (t, len, peak, rise) => { const g = c.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(peak, t + rise); g.gain.exponentialRampToValueAtTime(0.0001, t + len); return g; };
  // Three or two slightly out of tune saws per note through a lowpass, for the horn and the chords.
  const saws = (t, len, freqs, detunes, scoop, lp, g, echo) => {
    for (const f of freqs) for (const d of detunes) {
      const o = c.createOscillator(); o.type = 'sawtooth'; o.detune.value = d;
      o.frequency.setValueAtTime(f * scoop, t); o.frequency.linearRampToValueAtTime(f, t + 0.05);
      o.connect(lp); o.start(t); o.stop(t + len + 0.05);
    }
    lp.connect(g); send(g, echo);
  };
  const k = {
    noise(t, len, type, from, to, q, peak, rise, echo) {
      const s = c.createBufferSource(), f = c.createBiquadFilter(), g = fade(t, len, peak, rise);
      s.buffer = hiss; f.type = type; f.Q.value = q; f.frequency.setValueAtTime(from, t); f.frequency.exponentialRampToValueAtTime(to, t + len);
      s.connect(f); f.connect(g); send(g, echo); s.start(t, Math.random() * 0.3, len + 0.05);
    },
    // The pitch slides from one note to the other over slide seconds.
    tone(t, len, from, to, peak, rise, echo, shape = 'sine', slide = len) {
      const o = c.createOscillator(), g = fade(t, len, peak, rise);
      o.type = shape; o.frequency.setValueAtTime(from, t); o.frequency.exponentialRampToValueAtTime(to, t + slide);
      o.connect(g); send(g, echo); o.start(t); o.stop(t + len + 0.05);
    },
    // A little different each time, so many in a row do not sound like a machine.
    drum(t, hz, peak, echo = 0.4) {
      const f = hz * (0.96 + Math.random() * 0.08);
      k.tone(t, 0.45, f * 2.1, f, peak, 0.003, echo, 'sine', 0.07); k.tone(t, 0.22, f * 3.4, f * 1.6, peak * 0.35, 0.002, echo, 'triangle', 0.05);
      k.noise(t, 0.07, 'lowpass', 2200, 300, 0.7, peak * 0.5, 0.002, echo);
    },
    wood(t, hz, peak, echo = 0.25, len = 0.5) {
      k.tone(t, len, hz, hz, peak, 0.002, echo); k.tone(t, len * 0.25, hz * 3.93, hz * 3.93, peak * 0.3, 0.001, echo);
      k.noise(t, 0.02, 'bandpass', 2500, 1800, 1, peak * 0.35, 0.001, 0);
    },
    horn(t, len, hz, peak, echo = 0.5, bright = 5) {
      const lp = c.createBiquadFilter(), g = c.createGain();
      lp.type = 'lowpass'; lp.Q.value = 0.8;
      lp.frequency.setValueAtTime(hz * 1.2, t); lp.frequency.linearRampToValueAtTime(hz * bright, t + Math.min(0.12, len * 0.4)); lp.frequency.linearRampToValueAtTime(hz * 1.5, t + len);
      g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(peak, t + 0.05); g.gain.setValueAtTime(peak * 0.9, t + len * 0.65); g.gain.linearRampToValueAtTime(0.0001, t + len);
      saws(t, len, [hz], [-7, 0, 6], 0.97, lp, g, echo);
    },
    pad(t, len, chord, peak, bright, echo = 0.8) {
      const lp = c.createBiquadFilter(), g = c.createGain();
      lp.type = 'lowpass'; lp.frequency.setValueAtTime(bright * 0.4, t); lp.frequency.linearRampToValueAtTime(bright, t + len * 0.4); lp.frequency.linearRampToValueAtTime(bright * 0.3, t + len);
      g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(peak, t + len * 0.25); g.gain.linearRampToValueAtTime(0.0001, t + len);
      saws(t, len, chord, [-6, 6], 1, lp, g, echo);
    },
  };
  return k;
}

const sound = {
  muted: false,
  ctx: null,
  last: {},
  // Browsers allow sound only after a click or a key press, so this is called from those.
  unlock() {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (this.muted || !AC) return;
    try {
      if (!this.ctx) this.ctx = new AC();
      if (this.ctx.state !== 'running') this.ctx.resume().catch(() => {});
    } catch (e) { this.ctx = null; }
  },
  kits: new WeakMap(), // instruments per audio context, made once
  // Puts one sound on an audio context, from time t.
  notes(ctx, name, t) {
    if (!this.kits.has(ctx)) this.kits.set(ctx, soundKit(ctx));
    SOUNDS[name](this.kits.get(ctx), t);
  },
  // True when the sound was played.
  play(name) {
    const c = this.ctx;
    if (this.muted || !c || c.state !== 'running') return false;
    if (c.currentTime - (this.last[name] ?? -9) < (SOUND_GAP[name] || 0)) return false;
    this.last[name] = c.currentTime;
    this.notes(c, name, c.currentTime + 0.01);
    return true;
  },
  setMuted(on) {
    this.muted = on;
    if (on && this.ctx) this.ctx.suspend().catch(() => {}); // cuts off a sound that is playing
    else this.unlock();
  },
};
