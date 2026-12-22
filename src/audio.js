/**
 * SIGHTLINE · 视准 — Web Audio 实时合成音效（零外部素材）
 * 所有声音均在浏览器本地合成；首次用户手势后创建 AudioContext。
 */
export class RangeAudio {
  constructor() {
    this.ctx = null;
    this.master = null;
    this.enabled = true;
    this.volume = 0.72;
    this.noise = null;
    this.ready = false;
  }

  setEnabled(enabled) {
    this.enabled = !!enabled;
    if (this.master && this.ctx) {
      const t = this.ctx.currentTime;
      const target = this.enabled ? this.volume : 0;
      this.master.gain.cancelScheduledValues(t);
      this.master.gain.setTargetAtTime(target, t, 0.03);
    }
  }

  /** 在用户手势中调用，解锁浏览器音频策略 */
  ensure() {
    if (this.ctx) {
      if (this.ctx.state === "suspended") this.ctx.resume().catch(() => {});
      return true;
    }
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return false;
      const ctx = new AC();
      const master = ctx.createGain();
      master.gain.value = this.enabled ? this.volume : 0;
      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -16;
      comp.knee.value = 18;
      comp.ratio.value = 4;
      comp.attack.value = 0.004;
      comp.release.value = 0.18;
      master.connect(comp);
      comp.connect(ctx.destination);
      this.ctx = ctx;
      this.master = master;
      this.noise = this._makeNoise(ctx, 1.2);
      this.ready = true;
      if (ctx.state === "suspended") ctx.resume().catch(() => {});
      return true;
    } catch {
      this.ctx = null;
      this.ready = false;
      return false;
    }
  }

  _makeNoise(ctx, seconds) {
    const length = Math.floor(ctx.sampleRate * seconds);
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) data[i] = Math.random() * 2 - 1;
    return buffer;
  }

  _ok() {
    return this.enabled && this.ctx && this.ctx.state === "running";
  }

  _env(gainNode, t0, attack, dur, peak) {
    const g = gainNode.gain;
    g.setValueAtTime(0.0001, t0);
    g.linearRampToValueAtTime(Math.max(0.0002, peak), t0 + attack);
    g.exponentialRampToValueAtTime(0.0001, t0 + dur);
  }

  _tone({ freq, endFreq = null, type = "sine", dur = 0.1, gain = 0.1, attack = 0.004, delay = 0, pan = 0 }) {
    if (!this._ok()) return;
    try {
      const ctx = this.ctx;
      const t0 = ctx.currentTime + delay;
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, t0);
      if (endFreq !== null) osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), t0 + dur);
      this._env(g, t0, attack, dur, gain);
      let tail = g;
      if (pan && ctx.createStereoPanner) {
        const p = ctx.createStereoPanner();
        p.pan.value = pan;
        g.connect(p);
        tail = p;
      }
      osc.connect(g);
      tail.connect(this.master);
      osc.start(t0);
      osc.stop(t0 + dur + 0.04);
    } catch { /* 忽略单次合成失败 */ }
  }

  _noise({ dur = 0.1, gain = 0.2, attack = 0.002, filterType = "bandpass", freq = 1000, endFreq = null, q = 0.8, delay = 0, pan = 0 }) {
    if (!this._ok() || !this.noise) return;
    try {
      const ctx = this.ctx;
      const t0 = ctx.currentTime + delay;
      const src = ctx.createBufferSource();
      src.buffer = this.noise;
      const flt = ctx.createBiquadFilter();
      flt.type = filterType;
      flt.frequency.setValueAtTime(freq, t0);
      flt.Q.value = q;
      if (endFreq !== null) flt.frequency.exponentialRampToValueAtTime(Math.max(40, endFreq), t0 + dur);
      const g = ctx.createGain();
      this._env(g, t0, attack, dur, gain);
      let tail = g;
      if (pan && ctx.createStereoPanner) {
        const p = ctx.createStereoPanner();
        p.pan.value = pan;
        g.connect(p);
        tail = p;
      }
      src.connect(flt);
      flt.connect(g);
      tail.connect(this.master);
      src.start(t0, Math.random() * 0.4, dur + 0.06);
    } catch { /* 忽略 */ }
  }

  /* ───────────── 游戏事件 ───────────── */

  shot() {
    if (!this._ok()) return;
    // 枪口爆裂：中频噪声 + 低频冲击 + 机械击锤
    this._noise({ dur: 0.12, gain: 0.52, attack: 0.001, filterType: "bandpass", freq: 1500, endFreq: 520, q: 0.65 });
    this._tone({ freq: 150, endFreq: 46, type: "sine", dur: 0.17, gain: 0.46, attack: 0.002 });
    this._tone({ freq: 310, endFreq: 92, type: "triangle", dur: 0.07, gain: 0.16, attack: 0.002 });
    this._noise({ dur: 0.025, gain: 0.16, attack: 0.001, filterType: "highpass", freq: 3200, q: 0.7, delay: 0.012 });
  }

  dry() {
    if (!this._ok()) return;
    this._tone({ freq: 240, endFreq: 160, type: "square", dur: 0.03, gain: 0.07, attack: 0.001 });
    this._noise({ dur: 0.025, gain: 0.1, attack: 0.001, filterType: "highpass", freq: 2600, q: 1 });
  }

  hit(firstShot = false) {
    if (!this._ok()) return;
    const base = firstShot ? 1174.66 : 880;
    this._tone({ freq: base, endFreq: base * 0.985, type: "sine", dur: 0.2, gain: 0.18, attack: 0.002 });
    this._tone({ freq: base * 1.5, type: "sine", dur: 0.13, gain: firstShot ? 0.12 : 0.06, attack: 0.002, delay: 0.008 });
    this._tone({ freq: base * 2, type: "triangle", dur: 0.085, gain: firstShot ? 0.06 : 0.035, attack: 0.002, delay: 0.012 });
    if (firstShot) {
      this._noise({ dur: 0.14, gain: 0.075, attack: 0.001, filterType: "highpass", freq: 5200, q: 0.7, delay: 0.01 });
      this._tone({ freq: 2637, type: "sine", dur: 0.11, gain: 0.035, attack: 0.003, delay: 0.035 });
    }
  }

  miss() {
    if (!this._ok()) return;
    this._tone({ freq: 135, endFreq: 72, type: "sine", dur: 0.085, gain: 0.17, attack: 0.003 });
    this._noise({ dur: 0.055, gain: 0.11, attack: 0.002, filterType: "lowpass", freq: 520, q: 0.6 });
  }

  spawn() {
    if (!this._ok()) return;
    this._tone({ freq: 587.33, endFreq: 880, type: "sine", dur: 0.075, gain: 0.045, attack: 0.004 });
    this._tone({ freq: 1174.66, type: "sine", dur: 0.05, gain: 0.018, attack: 0.003, delay: 0.045 });
  }

  expire() {
    if (!this._ok()) return;
    this._tone({ freq: 196, endFreq: 82, type: "sawtooth", dur: 0.24, gain: 0.085, attack: 0.008 });
    this._noise({ dur: 0.08, gain: 0.08, attack: 0.004, filterType: "lowpass", freq: 360, q: 0.5 });
  }

  tick(final = false) {
    if (!this._ok()) return;
    const f = final ? 1046.5 : 698.46;
    this._tone({ freq: f, endFreq: f, type: "triangle", dur: final ? 0.24 : 0.07, gain: final ? 0.15 : 0.1, attack: 0.002 });
    if (final) this._tone({ freq: f * 1.5, type: "sine", dur: 0.3, gain: 0.07, attack: 0.003, delay: 0.015 });
    else this._noise({ dur: 0.018, gain: 0.05, attack: 0.001, filterType: "highpass", freq: 3000 });
  }

  finish() {
    if (!this._ok()) return;
    const notes = [392.0, 523.25, 659.25, 783.99, 1046.5];
    notes.forEach((f, i) => {
      this._tone({ freq: f, type: "triangle", dur: 0.42, gain: i === notes.length - 1 ? 0.1 : 0.075, attack: 0.012, delay: 0.03 + i * 0.085 });
      this._tone({ freq: f * 2, type: "sine", dur: 0.28, gain: 0.025, attack: 0.01, delay: 0.035 + i * 0.085 });
    });
  }

  ui() {
    if (!this._ok()) return;
    this._tone({ freq: 640, endFreq: 520, type: "triangle", dur: 0.035, gain: 0.035, attack: 0.001 });
  }
}