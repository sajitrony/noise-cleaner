// UI: get audio or video (file or mic), clean the sound in a worker, compare, download.
// For video, the picture is copied as-is and only the sound is replaced (ffmpeg.wasm,
// loaded only when a video is chosen).
import { isVideoFile, extractAudio, muxCleanAudio } from "./video.js";

const TARGET_RATE = 48000;
const MAX_MINUTES = 30;
const MAX_VIDEO_BYTES = 2 * 1024 ** 3; // ffmpeg.wasm can't go past ~2 GB of memory
const BIG_VIDEO_BYTES = 1024 ** 3;

const $ = (id) => document.getElementById(id);
const fileInput = $("file"), drop = $("drop"), recBtn = $("recBtn"), recTime = $("recTime");
const inputInfo = $("inputInfo"), processBtn = $("processBtn"), statusEl = $("status");
const engine = $("engine"), strength = $("strength"), strengthVal = $("strengthVal"), normalizeBox = $("normalize");
const progressWrap = $("progressWrap"), progressBar = $("progressBar");
const results = $("results"), downloadEl = $("download"), downloadWavEl = $("downloadWav");
const beforeAudio = $("before"), afterAudio = $("after"), beforeVideo = $("beforeVideo"), afterVideo = $("afterVideo");

let sourceBlob = null, sourceName = "audio", sourceIsVideo = false;
let beforeUrl = null, afterUrl = null, afterWavUrl = null;
let busy = false;

function setStatus(msg, isErr = false) {
  statusEl.textContent = msg;
  statusEl.classList.toggle("err", isErr);
}
function setProgress(p) { progressBar.style.width = Math.round(Math.max(0, Math.min(1, p)) * 100) + "%"; }
function fmtTime(s) {
  const m = Math.floor(s / 60), r = Math.floor(s % 60);
  return `${m}:${String(r).padStart(2, "0")}`;
}
function fmtMB(bytes) { return (bytes / 1048576).toFixed(1) + " MB"; }

strength.addEventListener("input", () => { strengthVal.textContent = strength.value + "%"; });

function showPlayers(video) {
  beforeAudio.hidden = video; afterAudio.hidden = video;
  beforeVideo.hidden = !video; afterVideo.hidden = !video;
}

function setSource(blob, name) {
  sourceBlob = blob;
  sourceIsVideo = isVideoFile(blob instanceof File ? blob : { type: blob.type, name });
  sourceName = (name || "audio").replace(/\.[^.]+$/, "");
  if (beforeUrl) URL.revokeObjectURL(beforeUrl);
  beforeUrl = URL.createObjectURL(blob);
  showPlayers(sourceIsVideo);
  (sourceIsVideo ? beforeVideo : beforeAudio).src = beforeUrl;
  results.hidden = true;
  inputInfo.classList.remove("err");
  if (sourceIsVideo && blob.size > MAX_VIDEO_BYTES) {
    inputInfo.textContent = `ভিডিওটা ${fmtMB(blob.size)}, ব্রাউজারে ২ GB-এর বেশি চালানো যায় না। ছোট করে দিন। Video is larger than 2 GB.`;
    inputInfo.classList.add("err");
    sourceBlob = null;
    processBtn.disabled = true;
    return;
  }
  const kind = sourceIsVideo ? "ভিডিও" : "অডিও";
  let msg = `${kind} তৈরি: ${name || "রেকর্ডিং"} (${fmtMB(blob.size)}) · Ready`;
  if (sourceIsVideo && blob.size > BIG_VIDEO_BYTES) msg += " · বড় ফাইল, সময় লাগবে আর ফোনে আটকে যেতে পারে।";
  inputInfo.textContent = msg;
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
    const type = (recorder.mimeType || "audio/webm").replace(/^video\//, "audio/");
    const blob = new Blob(recChunks, { type });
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

// ---------- Audio decoding ----------
async function decodeTo48k(data) {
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
    throw new Error(`শব্দের অংশ ${MAX_MINUTES} মিনিটের বেশি লম্বা। ছোট অংশে ভাগ করে দিন। Longer than ${MAX_MINUTES} minutes.`);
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

// ---------- Cleaning worker ----------
let worker = null;
function getWorker() {
  if (!worker) worker = new Worker(new URL("./worker.js", import.meta.url), { type: "module" });
  return worker;
}
function cleanInWorker(channels, onProgress) {
  const w = getWorker();
  return new Promise((resolve, reject) => {
    w.onmessage = (e) => {
      const m = e.data;
      if (m.type === "progress") onProgress(m.value);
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
}

// ---------- ffmpeg (video only) ----------
let ffmpegPromise = null;
function getFFmpeg() {
  if (!ffmpegPromise) {
    ffmpegPromise = (async () => {
      const { FFmpeg } = await import("./vendor/ffmpeg/index.js");
      const ff = new FFmpeg();
      await ff.load(); // core (~35 MB) comes from jsDelivr once, then the browser caches it
      return ff;
    })();
    ffmpegPromise.catch(() => { ffmpegPromise = null; });
  }
  return ffmpegPromise;
}

async function processVideo(file) {
  setStatus("ভিডিও টুল লোড হচ্ছে (প্রথমবার ~৩৫ MB নামবে)… Loading video tools…");
  setProgress(0.02);
  const ff = await getFFmpeg();
  setProgress(0.1);
  const named = file instanceof File ? file : new File([file], sourceName + ".mp4", { type: file.type });
  const mountDir = "/input";
  try { await ff.createDir(mountDir); } catch {}
  await ff.mount("WORKERFS", { files: [named] }, mountDir);
  const inPath = `${mountDir}/${named.name}`;
  try {
    setStatus("ভিডিও থেকে শব্দ আলাদা করা হচ্ছে… Extracting audio…");
    const wav = await extractAudio(ff, inPath);
    setProgress(0.2);
    const { channels, duration } = await decodeTo48k(wav.buffer.slice(wav.byteOffset, wav.byteOffset + wav.byteLength));
    setStatus(`নয়েস কমানো হচ্ছে (${fmtTime(duration)})… Cleaning…`);
    const cleaned = await cleanInWorker(channels, (p) => setProgress(0.2 + 0.6 * p));
    setStatus("পরিষ্কার শব্দ ভিডিওতে বসানো হচ্ছে… Building video…");
    const cleanWav = new Uint8Array(cleaned.wav.slice(0));
    const { data, plan, reencoded } = await muxCleanAudio(ff, inPath, named.name, cleanWav, (p) => setProgress(0.8 + 0.2 * p));
    return { videoBlob: new Blob([data], { type: plan.mime }), ext: plan.ext, wav: cleaned.wav, used: cleaned.used, reencoded };
  } finally {
    try { await ff.unmount(mountDir); } catch {}
  }
}

async function processAudio(blob) {
  setStatus("অডিও পড়া হচ্ছে… Reading audio…");
  const { channels, duration } = await decodeTo48k(await blob.arrayBuffer());
  setStatus(`নয়েস কমানো হচ্ছে (${fmtTime(duration)})… Cleaning…`);
  const cleaned = await cleanInWorker(channels, setProgress);
  return { wav: cleaned.wav, used: cleaned.used };
}

processBtn.addEventListener("click", async () => {
  if (!sourceBlob || busy) return;
  busy = true;
  processBtn.disabled = true;
  results.hidden = true;
  progressWrap.hidden = false;
  setProgress(0);
  const t0 = performance.now();
  try {
    const res = sourceIsVideo ? await processVideo(sourceBlob) : await processAudio(sourceBlob);
    const wavBlob = new Blob([res.wav], { type: "audio/wav" });
    if (afterUrl) URL.revokeObjectURL(afterUrl);
    if (afterWavUrl) URL.revokeObjectURL(afterWavUrl);
    afterWavUrl = URL.createObjectURL(wavBlob);
    showPlayers(sourceIsVideo);
    if (sourceIsVideo) {
      afterUrl = URL.createObjectURL(res.videoBlob);
      afterVideo.src = afterUrl;
      downloadEl.href = afterUrl;
      downloadEl.download = `${sourceName}-clean.${res.ext}`;
      downloadEl.innerHTML = `⬇ ভিডিও ডাউনলোড (${res.ext.toUpperCase()}, ${fmtMB(res.videoBlob.size)}) <span class="en">Download video</span>`;
      downloadWavEl.href = afterWavUrl;
      downloadWavEl.download = `${sourceName}-clean.wav`;
      downloadWavEl.hidden = false;
    } else {
      afterUrl = null;
      afterAudio.src = afterWavUrl;
      downloadEl.href = afterWavUrl;
      downloadEl.download = `${sourceName}-clean.wav`;
      downloadEl.innerHTML = '⬇ WAV ডাউনলোড <span class="en">Download WAV</span>';
      downloadWavEl.hidden = true;
    }
    results.hidden = false;
    setProgress(1);
    const secs = ((performance.now() - t0) / 1000).toFixed(1);
    let note = res.used !== engine.value ? " (AI চালু হয়নি, স্পেকট্রাল গেট দিয়ে করা হয়েছে)" : "";
    if (res.reencoded) note += " (এই ভিডিওর ছবি নতুন করে বানাতে হয়েছে)";
    setStatus(`হয়ে গেছে, ${secs} সেকেন্ডে${note}। Done.`);
    results.scrollIntoView({ behavior: "smooth", block: "start" });
  } catch (err) {
    console.error(err);
    let msg = (err && err.message) || String(err);
    if (err && err.name === "EncodingError") msg = "এই ফাইলটা ব্রাউজার পড়তে পারছে না। MP3, WAV বা MP4 দিয়ে চেষ্টা করুন। This file format can't be read.";
    else if (/failed to import|fetch|NetworkError|Load failed/i.test(msg)) msg = "ভিডিও টুল নামানো যায়নি। ইন্টারনেট দেখে আবার চেষ্টা করুন। Couldn't download the video tools.";
    else if (/memory|out of bounds|OOM/i.test(msg)) msg = "ফাইলটা ব্রাউজারের জন্য খুব বড়। ছোট ফাইল দিন বা কম্পিউটারে চেষ্টা করুন। File too large for the browser.";
    setStatus(msg.split("\n")[0], true);
    if (worker) { worker.terminate(); worker = null; }
  } finally {
    busy = false;
    processBtn.disabled = !sourceBlob;
    setTimeout(() => { progressWrap.hidden = true; }, 600);
  }
});
