'use strict';
/**
 * audio.js —— WebAudio 极简音效（无外部资源）。
 *
 *   AD.Audio.enabled        由 config.sound 控制
 *   AD.Audio.play('hit' | 'miss' | 'tick' | 'go')
 * 音量刻意做得很小（增益 0.04–0.08），短促、不刺耳。
 * AudioContext 懒创建：第一次 play 时才 new，避免待机态占资源。
 */
(function (AD) {
  const Audio = {
    ctx: null,
    enabled: true,

    ensure() {
      if (!this.ctx) {
        try {
          const AC = window.AudioContext || window.webkitAudioContext;
          if (AC) this.ctx = new AC();
        } catch (_) {
          this.ctx = null;
        }
      }
      if (this.ctx && this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
      return this.ctx;
    },

    /** 单个音：freq → slideTo（可选），dur 秒，gain 峰值增益 */
    tone(freq, dur, type, gain, slideTo) {
      const ac = this.ensure();
      if (!ac || ac.state === 'closed') return;
      try {
        const t0 = ac.currentTime;
        const osc = ac.createOscillator();
        const g = ac.createGain();
        osc.type = type;
        osc.frequency.setValueAtTime(freq, t0);
        if (slideTo) osc.frequency.exponentialRampToValueAtTime(slideTo, t0 + dur * 0.8);
        g.gain.setValueAtTime(0.0001, t0);
        g.gain.exponentialRampToValueAtTime(gain, t0 + 0.006);
        g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
        osc.connect(g).connect(ac.destination);
        osc.start(t0);
        osc.stop(t0 + dur + 0.02);
      } catch (_) {
        /* 音效失败不影响训练 */
      }
    },

    play(name) {
      if (!this.enabled) return;
      switch (name) {
        case 'hit':
          this.tone(980, 0.09, 'sine', 0.08, 1500); // 短促高音
          break;
        case 'miss':
          this.tone(220, 0.14, 'triangle', 0.06, 150); // 低音
          break;
        case 'tick':
          this.tone(640, 0.05, 'sine', 0.04);
          break;
        case 'go':
          this.tone(1040, 0.12, 'sine', 0.06, 1240);
          break;
        default:
          break;
      }
    },
  };

  AD.Audio = Audio;
})(window.AimDesk = window.AimDesk || {});
