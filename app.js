// UI: get audio (file or mic), resample to 48 kHz, clean it in a worker, compare, download.
const TARGET_RATE = 48000;
const MAX_MINUTES = 30;

const $ = (id) => document.getElementById(id);
const fileInput = $("file"), drop = $("drop"), recBtn = $("recBtn"), recTime = $("recTime");
const inputInfo = $("inputInfo"), processBtn = $("processBtn"), statusEl = $("status");
const engine = $("engine"), strength = $("strength"), strengthVal = $("strengthVal"), normalizeBox = $("normalize");
const progressWrap = $("progressWrap"), progressBar = $("progressBar");
const results = $("results"), beforeEl = $("before"), afterEl = $("after"), downloadEl = $("download");

let sourceBlob = null, sourceName = "audio";
let beforeUrl = null, afterUrl = null;
let busy = false;

function setStatus(msg, isErr = false) {
  statusEl.textContent = msg;
  statusEl.classList.toggle("err", isErr);
}
function fmtTime(s) {
  const m = Math.floor(s / 60), r = Math.floor(s % 60);
  return `${m}:${String(r).padStart(2, "0")}`;
}

strength.addEventListener("input", () => { strengthVal.textContent = strength.value + "%"; });

function setSource(blob, name) {
  sourceBlob = blob;
  sourceName = (name || "audio").replace(/\.[^.]+$/, "");
  if (beforeUrl) URL.revokeObjectURL(beforeUrl);
  beforeUrl = URL.createObjectURL(blob);
  beforeEl.src = beforeUrl;
  results.hidden = true;
  const mb = (blob.size / 1048576).toFixed(1);
  inputInfo.textContent = `তৈরি: ${name || "রেকর্ডিং"} (${mb} MB) · Ready`;
  inputInfo.classList.remove("err");
  processBtn.disabled = busy;
  setStatus("");
}

fileInput.addEventListener("change", () => {
  const f = fileInput.files && fileInput.files[0];
  if (f) setSource(f, f.name);
});
["dragenter", "dragover"].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add("over"); }));
["dragleave", "drop"].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove("over"); }));
drop.addEventListener("drop", (e) => {
  const f = e.dataTransfer && e.dataTransfer.files[0];
  if (f) setSource(f, f.name);
});

// ---------- Recording ----------
let recorder = null, recStream = null, recChunks = [], recStart = 0, recTimer = null;

function pickMime() {
  const types = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"];
  if (!window.MediaRecorder || !MediaRecorder.isTypeSupported) return "";
  return types.find((t) => MediaRecorder.isTypeSupported(t)) || "";
}

recBtn.addEventListener("click", async () => {
  if (recorder && recorder.state === "recording") { recorder.stop(); return; }
  if (!navigator.mediaDevices || !window.MediaRecorder) {
    inputInfo.textContent = "এই ব্রাউজারে রেকর্ড করা যায় না। Recording isn't supported in this browser.";
    inputInfo.classList.add("err");
    return;
  }
  try {
    // Turn off the browser's own processing so the tool gets the raw sound.
    recStream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    });
  } catch (err) {
    inputInfo.textContent = "মাইক চালু করা যায়নি। ব্রাউজারে মাইকের অনুমতি দিন। Microphone permission was denied.";
    inputInfo.classList.add("err");
    return;
  }
  const mime = pickMime();
  recorder = new MediaRecorder(recStream, mime ? { mimeType: mime } : undefined);
  recChunks = [];
  recorder.ondataavailable = (e) => { if (e.data && e.data.size) recChunks.push(e.data); };
  recorder.onstop = () => {
    clearInterval(recTimer);
    recStream.getTracks().forEach((t) => t.stop());
    recBtn.classList.remove("on");
    recBtn.innerHTML = '● রেকর্ড শুরু <span class="en">Record</span>';
    const blob = new Blob(recChunks, { type: recorder.mimeType || "audio/webm" });
    const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-");
    setSource(blob, `recording-${stamp}`);
  };
  recorder.start(1000);
  recStart = Date.now();
  recBtn.classList.add("on");
  recBtn.innerHTML = '■ থামাও <span class="en">Stop</span>';
  recTime.textContent = "0:00";
  recTimer = setInterval(() => { recTime.textContent = fmtTime((Date.now() - recStart) / 1000); }, 250);
});

// ---------- Processing ----------
async function decodeTo48k(blob) {
  const data = await blob.arrayBuffer();
  const Ctx = window.AudioContext || window.webkitAudioContext;
  const ctx = new Ctx();
  let decoded;
  try {
    decoded = await new Promise((res, rej) => {
      const p = ctx.decodeAudioData(data, res, rej);
      if (p && p.then) p.then(res, rej);
    });
  } finally {
    if (ctx.close) ctx.close();
  }
  if (decoded.duration > MAX_MINUTES * 60) {
    throw new Error(`ফাইলটা ${MAX_MINUTES} মিনিটের বেশি লম্বা। ছোট অংশে ভাগ করে দিন। File is longer than ${MAX_MINUTES} minutes.`);
  }
  const nCh = Math.min(2, decoded.numberOfChannels);
  const length = Math.ceil(decoded.duration * TARGET_RATE);
  const off = new OfflineAudioContext(nCh, length, TARGET_RATE);
  const src = off.createBufferSource();
  src.buffer = decoded;
  src.connect(off.destination);
  src.start();
  const rendered = await off.startRendering();
  const channels = [];
  for (let c = 0; c < nCh; c++) channels.push(new Float32Array(rendered.getChannelData(c)));
  return { channels, duration: decoded.duration };
}

let worker = null;
function getWorker() {
  if (!worker) worker = new Worker(new URL("./worker.js", import.meta.url), { type: "module" });
  return worker;
}

processBtn.addEventListener("click", async () => {
  if (!sourceBlob || busy) return;
  busy = true;
  processBtn.disabled = true;
  results.hidden = true;
  progressWrap.hidden = false;
  progressBar.style.width = "0%";
  setStatus("অডিও পড়া হচ্ছে… Reading audio…");
  const t0 = performance.now();
  try {
    const { channels, duration } = await decodeTo48k(sourceBlob);
    setStatus(`নয়েস কমানো হচ্ছে (${fmtTime(duration)})… Cleaning…`);
    const w = getWorker();
    const result = await new Promise((resolve, reject) => {
      w.onmessage = (e) => {
        const m = e.data;
        if (m.type === "progress") progressBar.style.width = Math.round(m.value * 100) + "%";
        else if (m.type === "warn") console.warn("RNNoise failed, using spectral gate:", m.message);
        else if (m.type === "done") resolve(m);
        else if (m.type === "error") reject(new Error(m.message));
      };
      w.onerror = (e) => reject(new Error(e.message || "worker error"));
      w.postMessage({
        channels, sampleRate: TARGET_RATE, mode: engine.value,
        strength: Number(strength.value) / 100, doNormalize: normalizeBox.checked,
      }, channels.map((c) => c.buffer));
    });
    const blob = new Blob([result.wav], { type: "audio/wav" });
    if (afterUrl) URL.revokeObjectURL(afterUrl);
    afterUrl = URL.createObjectURL(blob);
    afterEl.src = afterUrl;
    downloadEl.href = afterUrl;
    downloadEl.download = `${sourceName}-clean.wav`;
    results.hidden = false;
    progressBar.style.width = "100%";
    const secs = ((performance.now() - t0) / 1000).toFixed(1);
    const note = result.used !== engine.value ? " (AI চালু হয়নি, স্পেকট্রাল গেট দিয়ে করা হয়েছে)" : "";
    setStatus(`হয়ে গেছে, ${secs} সেকেন্ডে${note}। Done.`);
    results.scrollIntoView({ behavior: "smooth", block: "start" });
  } catch (err) {
    console.error(err);
    const msg = err && err.name === "EncodingError"
      ? "এই ফাইলটা ব্রাউজার পড়তে পারছে না। MP3 বা WAV দিয়ে চেষ্টা করুন। This file format can't be read."
      : (err && err.message) || String(err);
    setStatus(msg, true);
    if (worker) { worker.terminate(); worker = null; }
  } finally {
    busy = false;
    processBtn.disabled = !sourceBlob;
    setTimeout(() => { progressWrap.hidden = true; }, 600);
  }
});
