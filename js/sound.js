// A few short sounds made in the browser (no files): your attack, someone attacking you, a building placed, a win and a loss.
// Each note: [start s, length s, from Hz, to Hz, loudness, wave shape].
const SOUNDS = {
  attack: [[0, 0.16, 190, 70, 0.5, 'triangle'], [0.02, 0.08, 520, 260, 0.08, 'square']],
  alarm: [[0, 0.16, 660, 660, 0.16, 'square'], [0.2, 0.2, 494, 494, 0.16, 'square']],
  build: [[0, 0.07, 330, 330, 0.35, 'triangle'], [0.08, 0.14, 495, 495, 0.35, 'triangle']],
  win: [[0, 0.16, 523, 523, 0.35, 'triangle'], [0.14, 0.16, 659, 659, 0.35, 'triangle'], [0.28, 0.16, 784, 784, 0.35, 'triangle'], [0.42, 0.5, 1047, 1047, 0.35, 'triangle']],
  lose: [[0, 0.25, 392, 392, 0.35, 'triangle'], [0.22, 0.25, 330, 330, 0.35, 'triangle'], [0.44, 0.55, 262, 247, 0.35, 'triangle']],
};
const SOUND_GAP = { attack: 0.08, alarm: 1.5 }; // seconds before the same sound may play again, so fast speeds and many attacks do not pile up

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
  // Puts the notes of one sound on an audio context, from time t.
  notes(ctx, name, t) {
    for (const [at, len, from, to, loud, shape] of SOUNDS[name]) {
      const o = ctx.createOscillator(), g = ctx.createGain(), a = t + at;
      o.type = shape;
      o.frequency.setValueAtTime(from, a); o.frequency.exponentialRampToValueAtTime(to, a + len);
      g.gain.setValueAtTime(0.0001, a); g.gain.exponentialRampToValueAtTime(loud * 0.5, a + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, a + len);
      o.connect(g); g.connect(ctx.destination);
      o.start(a); o.stop(a + len + 0.02);
    }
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
