// Noise reduction core. Works in a Web Worker (and in Node for tests).
// Two engines:
//  1. RNNoise (AI model, via @shiguredo/rnnoise-wasm, vendored in ./vendor)
//  2. Spectral gate (plain JavaScript fallback, no WASM needed)

export const RNNOISE_RATE = 48000;
const RNNOISE_FRAME = 480;
// RNNoise's output lags its input by this many samples (measured in tests).
export const RNNOISE_DELAY = 960;

let rnnoisePromise = null;
export function loadRnnoise() {
  if (!rnnoisePromise) {
    rnnoisePromise = import("./vendor/rnnoise.js").then((m) => m.Rnnoise.load());
  }
  return rnnoisePromise;
}

// channels: Float32Array[] at 48 kHz, values -1..1
// strength: 0..1 (1 = fully cleaned, 0 = original)
export function denoiseRnnoise(rnnoise, channels, { strength = 1, onProgress } = {}) {
  const out = [];
  const total = channels.reduce((s, c) => s + c.length, 0) || 1;
  let done = 0;
  for (const input of channels) {
    const state = rnnoise.createDenoiseState();
    const n = input.length;
    const padded = n + RNNOISE_DELAY + RNNOISE_FRAME;
    const wet = new Float32Array(Math.ceil(padded / RNNOISE_FRAME) * RNNOISE_FRAME);
    const frame = new Float32Array(RNNOISE_FRAME);
    for (let pos = 0; pos < wet.length; pos += RNNOISE_FRAME) {
      for (let i = 0; i < RNNOISE_FRAME; i++) {
        const idx = pos + i;
        frame[i] = idx < n ? input[idx] * 32768 : 0;
      }
      state.processFrame(frame);
      for (let i = 0; i < RNNOISE_FRAME; i++) wet[pos + i] = frame[i] / 32768;
      if (onProgress && (pos / RNNOISE_FRAME) % 200 === 0) {
        onProgress(Math.min(1, (done + Math.min(pos, n)) / total));
      }
    }
    state.destroy();
    const result = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const w = wet[i + RNNOISE_DELAY];
      result[i] = strength * w + (1 - strength) * input[i];
    }
    out.push(result);
    done += n;
  }
  if (onProgress) onProgress(1);
  return out;
}

// ---------- Spectral gate fallback ----------

function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k, b = a + len / 2;
        const tr = re[b] * cr - im[b] * ci;
        const ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr; im[b] = im[a] - ti;
        re[a] += tr; im[a] += ti;
        const ncr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr; cr = ncr;
      }
    }
  }
}

function ifft(re, im) {
  for (let i = 0; i < im.length; i++) im[i] = -im[i];
  fft(re, im);
  const n = re.length;
  for (let i = 0; i < n; i++) { re[i] /= n; im[i] = -im[i] / n; }
}

export function denoiseSpectral(channels, sampleRate, { strength = 1, onProgress } = {}) {
  const N = sampleRate > 32000 ? 2048 : 1024;
  const hop = N / 4;
  const bins = N / 2 + 1;
  const win = new Float32Array(N);
  for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N);
  // Hann^2 with hop N/4 sums to 1.5
  const olaNorm = 1 / 1.5;
  const out = [];
  const total = channels.length;
  channels.forEach((input, ci) => {
    const n = input.length;
    const frames = Math.max(1, Math.ceil((n + N) / hop));
    const mags = new Float32Array(frames * bins);
    const specRe = new Float32Array(frames * bins);
    const specIm = new Float32Array(frames * bins);
    const re = new Float64Array(N), im = new Float64Array(N);
    for (let f = 0; f < frames; f++) {
      const start = f * hop - N;
      for (let i = 0; i < N; i++) {
        const idx = start + i;
        re[i] = idx >= 0 && idx < n ? input[idx] * win[i] : 0;
        im[i] = 0;
      }
      fft(re, im);
      for (let k = 0; k < bins; k++) {
        specRe[f * bins + k] = re[k];
        specIm[f * bins + k] = im[k];
        mags[f * bins + k] = Math.hypot(re[k], im[k]);
      }
    }
    // Noise profile: per bin, the 15th percentile of magnitude over frames.
    const noise = new Float32Array(bins);
    const col = new Float32Array(frames);
    for (let k = 0; k < bins; k++) {
      for (let f = 0; f < frames; f++) col[f] = mags[f * bins + k];
      col.sort();
      noise[k] = col[Math.floor(frames * 0.15)];
    }
    const over = 1.5 + 1.5 * strength; // over-subtraction
    const floor = 1 - 0.92 * strength; // keep a little residual so it sounds natural
    const gainPrev = new Float32Array(bins).fill(1);
    const result = new Float32Array(n);
    for (let f = 0; f < frames; f++) {
      for (let k = 0; k < bins; k++) {
        const m = mags[f * bins + k] + 1e-12;
        let g = 1 - (over * noise[k]) / m;
        g = Math.max(floor, Math.min(1, g));
        // smooth over time: fast attack, slower release
        g = g > gainPrev[k] ? 0.6 * g + 0.4 * gainPrev[k] : 0.3 * g + 0.7 * gainPrev[k];
        gainPrev[k] = g;
        re[k] = specRe[f * bins + k] * g;
        im[k] = specIm[f * bins + k] * g;
      }
      for (let k = 1; k < N / 2; k++) { re[N - k] = re[k]; im[N - k] = -im[k]; }
      ifft(re, im);
      const start = f * hop - N;
      for (let i = 0; i < N; i++) {
        const idx = start + i;
        if (idx >= 0 && idx < n) result[idx] += re[i] * win[i] * olaNorm;
      }
    }
    out.push(result);
    if (onProgress) onProgress((ci + 1) / total);
  });
  return out;
}

// ---------- helpers ----------

export function normalize(channels, targetPeak = 0.89) {
  let peak = 0;
  for (const c of channels) for (let i = 0; i < c.length; i++) peak = Math.max(peak, Math.abs(c[i]));
  if (peak < 1e-6) return channels;
  const g = targetPeak / peak;
  for (const c of channels) for (let i = 0; i < c.length; i++) c[i] *= g;
  return channels;
}

export function encodeWav(channels, sampleRate) {
  const nCh = channels.length;
  const n = channels[0].length;
  const dataSize = n * nCh * 2;
  const buf = new ArrayBuffer(44 + dataSize);
  const v = new DataView(buf);
  const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  str(0, "RIFF"); v.setUint32(4, 36 + dataSize, true); str(8, "WAVE");
  str(12, "fmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true);
  v.setUint16(22, nCh, true); v.setUint32(24, sampleRate, true);
  v.setUint32(28, sampleRate * nCh * 2, true); v.setUint16(32, nCh * 2, true);
  v.setUint16(34, 16, true); str(36, "data"); v.setUint32(40, dataSize, true);
  let o = 44;
  for (let i = 0; i < n; i++) {
    for (let c = 0; c < nCh; c++) {
      const s = Math.max(-1, Math.min(1, channels[c][i]));
      v.setInt16(o, s < 0 ? s * 0x8000 : s * 0x7fff, true);
      o += 2;
    }
  }
  return buf;
}
