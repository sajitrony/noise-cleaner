// Runs the heavy work off the main thread so the page stays responsive.
import { loadRnnoise, denoiseRnnoise, denoiseSpectral, normalize, encodeWav } from "./dsp.js";

self.onmessage = async (e) => {
  const { channels, sampleRate, mode, strength, doNormalize } = e.data;
  const onProgress = (p) => self.postMessage({ type: "progress", value: p });
  try {
    let out;
    let used = mode;
    if (mode === "rnnoise") {
      try {
        const rn = await loadRnnoise();
        out = denoiseRnnoise(rn, channels, { strength, onProgress });
      } catch (err) {
        used = "spectral";
        self.postMessage({ type: "warn", message: String(err && err.message || err) });
      }
    }
    if (!out) out = denoiseSpectral(channels, sampleRate, { strength, onProgress });
    if (doNormalize) normalize(out);
    const wav = encodeWav(out, sampleRate);
    self.postMessage({ type: "done", wav, used }, [wav]);
  } catch (err) {
    self.postMessage({ type: "error", message: String(err && err.message || err) });
  }
};
