// Zero-dependency Web Audio API 8-bit chiptune music & SFX synthesizer.
// Works offline and under strict CSP (no external audio files required).

class ChiptuneAudio {
  constructor() {
    this.ctx = null;
    this.muted = false;
    this.playing = false;
    this.timer = null;
    this.stepIdx = 0;

    // 140 BPM 16th-note chiptune loop (frequencies in Hz, 0 = rest)
    this.melody = [
      523.25, 0, 659.25, 0, 783.99, 0, 659.25, 0,
      880.00, 0, 783.99, 659.25, 587.33, 0, 659.25, 0,
      523.25, 0, 659.25, 0, 783.99, 0, 1046.50, 0,
      987.77, 0, 880.00, 783.99, 659.25, 0, 587.33, 0,
    ];
    this.bass = [
      130.81, 130.81, 196.00, 130.81, 146.83, 146.83, 220.00, 146.83,
      164.81, 164.81, 246.94, 164.81, 146.83, 146.83, 196.00, 146.83,
      130.81, 130.81, 196.00, 130.81, 174.61, 174.61, 261.63, 174.61,
      196.00, 196.00, 293.66, 196.00, 164.81, 146.83, 130.81, 0,
    ];
  }

  ensureCtx() {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (AudioCtx) this.ctx = new AudioCtx();
    }
    if (this.ctx && this.ctx.state === "suspended") {
      this.ctx.resume().catch(() => {});
    }
  }

  tone(freq, duration, type = "square", gainVal = 0.06, slideTo = null) {
    if (this.muted || !this.ctx || freq <= 0) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    if (slideTo) {
      osc.frequency.exponentialRampToValueAtTime(slideTo, now + duration);
    }
    gain.gain.setValueAtTime(gainVal, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + duration);
    osc.connect(gain);
    gain.connect(this.ctx.destination);
    osc.start(now);
    osc.stop(now + duration);
  }

  startMusic() {
    this.ensureCtx();
    if (this.playing || !this.ctx) return;
    this.playing = true;
    const stepMs = 115; // ~130 BPM 16th-ish groove
    this.timer = setInterval(() => {
      if (this.muted || !this.playing) return;
      const i = this.stepIdx % this.melody.length;
      const m = this.melody[i];
      const b = this.bass[i];
      if (m > 0) this.tone(m, 0.09, "square", 0.032);
      if (b > 0) this.tone(b, 0.1, "triangle", 0.055);
      this.stepIdx += 1;
    }, stepMs);
  }

  toggleMute() {
    this.muted = !this.muted;
    if (!this.muted) this.ensureCtx();
    return this.muted;
  }

  stopMusic() {
    this.playing = false;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  playPaddleHit() {
    this.ensureCtx();
    this.tone(440, 0.07, "square", 0.08, 720);
  }

  playAiHit() {
    this.ensureCtx();
    this.tone(300, 0.06, "square", 0.05, 220);
  }

  playScoreWin() {
    this.ensureCtx();
    this.tone(523.25, 0.08, "square", 0.07);
    setTimeout(() => this.tone(659.25, 0.08, "square", 0.07), 70);
    setTimeout(() => this.tone(783.99, 0.14, "square", 0.08), 140);
  }

  playScoreLose() {
    this.ensureCtx();
    this.tone(330, 0.1, "sawtooth", 0.06, 165);
    setTimeout(() => this.tone(220, 0.16, "sawtooth", 0.06, 110), 90);
  }
}

export const audio = new ChiptuneAudio();
