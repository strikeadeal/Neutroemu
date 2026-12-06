// Audio output: a ring buffer fed by the emulator worker (stereo i16 at 32768 Hz), resampled
// to the device rate. Dynamic rate control nudges the playback rate by up to ±0.5% to keep the
// buffer near its target, absorbing drift between the worker's timer and the audio clock
// without audible pitch change. When the buffer runs dry it waits to refill to the target
// before playing again (one clean gap instead of crackle) and counts an underrun.

const IN_RATE = 32768;
const N = 1 << 15; // ring size in stereo frames (~1 s)

class Out extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buf = new Float32Array(N * 2);
    this.r = 0; // read position, fractional frames (monotonic)
    this.w = 0; // write position, frames (monotonic)
    this.target = IN_RATE * 0.07; // 70 ms
    this.starved = true;
    this.counting = false;
    this.underruns = 0;
    this.lastReport = 0;
    this.port.onmessage = (e) => {
      const m = e.data;
      if (m.port) m.port.onmessage = (ev) => this.push(ev.data);
      if (m.cmd === 'reset') { this.r = this.w; this.starved = true; this.counting = false; }
    };
  }

  push(s) {
    const n = s.length >> 1;
    if (this.w + n - this.r > N - 1) this.r = this.w + n - this.target; // overflow: drop oldest
    for (let i = 0; i < n; i++) {
      const k = ((this.w + i) & (N - 1)) * 2;
      this.buf[k] = s[2 * i] / 32768;
      this.buf[k + 1] = s[2 * i + 1] / 32768;
    }
    this.w += n;
  }

  process(_inputs, outputs) {
    const [L, R] = outputs[0];
    const fill = this.w - this.r;
    if (this.starved) {
      if (fill < this.target) return true; // outputs are pre-zeroed
      this.starved = false;
      this.counting = true;
    }
    const err = Math.max(-1, Math.min(1, (fill - this.target) / this.target));
    const step = (IN_RATE / sampleRate) * (1 + 0.005 * err);
    const buf = this.buf;
    for (let i = 0; i < L.length; i++) {
      if (this.w - this.r < 2) {
        if (this.counting) this.underruns++;
        this.starved = true;
        break;
      }
      const p = Math.floor(this.r), f = this.r - p;
      const a = (p & (N - 1)) * 2, b = ((p + 1) & (N - 1)) * 2;
      L[i] = buf[a] + (buf[b] - buf[a]) * f;
      if (R) R[i] = buf[a + 1] + (buf[b + 1] - buf[a + 1]) * f;
      this.r += step;
    }
    if (currentTime - this.lastReport > 1) {
      this.lastReport = currentTime;
      this.port.postMessage({ underruns: this.underruns, bufferedMs: ((this.w - this.r) / IN_RATE) * 1000 });
    }
    return true;
  }
}

registerProcessor('neutro-out', Out);
