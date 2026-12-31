// Video support: pull the sound out of a video, and put the cleaned sound back
// in while copying the picture as-is (no re-encode, so quality stays the same).
// Uses ffmpeg.wasm. The ffmpeg instance is passed in, so this file works in
// the browser and in Node tests.

export const VIDEO_EXTS = ["mp4", "m4v", "mov", "mkv", "webm", "avi", "3gp", "mts", "m2ts", "ts", "wmv", "flv"];

export function extOf(name) {
  const m = /\.([a-z0-9]+)$/i.exec(name || "");
  return m ? m[1].toLowerCase() : "";
}

export function isVideoFile(file) {
  const type = (file && file.type) || "";
  if (type.startsWith("video/")) return true;
  if (type.startsWith("audio/")) return false;
  return VIDEO_EXTS.includes(extOf(file && file.name));
}

// Which container and audio codec to write, by input type.
export function outputPlan(inputName) {
  const ext = extOf(inputName);
  if (ext === "webm") return { ext: "webm", mime: "video/webm", audio: ["-c:a", "libopus", "-b:a", "128k"] };
  if (ext === "mkv") return { ext: "mkv", mime: "video/x-matroska", audio: ["-c:a", "aac", "-b:a", "192k"] };
  if (ext === "mov") return { ext: "mov", mime: "video/quicktime", audio: ["-c:a", "aac", "-b:a", "192k"] };
  return { ext: "mp4", mime: "video/mp4", audio: ["-c:a", "aac", "-b:a", "192k"] };
}

function collectLogs(ff) {
  const lines = [];
  const onLog = ({ message }) => { lines.push(message); if (lines.length > 200) lines.shift(); };
  ff.on("log", onLog);
  return { lines, stop: () => ff.off("log", onLog) };
}

export class VideoError extends Error {}

// Returns a 48 kHz 16-bit WAV (Uint8Array) of the video's first audio track.
export async function extractAudio(ff, inPath) {
  const log = collectLogs(ff);
  try {
    const code = await ff.exec([
      "-hide_banner", "-y", "-i", inPath, "-vn", "-map", "0:a:0",
      "-af", "aformat=channel_layouts=mono|stereo", "-ar", "48000", "-c:a", "pcm_s16le", "audio.wav",
    ]);
    if (code !== 0) {
      const text = log.lines.join("\n");
      if (/matches no streams|does not contain any stream|Output file .* does not contain/i.test(text)) {
        throw new VideoError("এই ভিডিওতে কোনো শব্দ নেই। This video has no audio track.");
      }
      throw new VideoError("ভিডিও থেকে শব্দ বের করা যায়নি। Could not read the audio from this video.\n" + text.slice(-400));
    }
    const data = await ff.readFile("audio.wav");
    await ff.deleteFile("audio.wav");
    return data;
  } finally {
    log.stop();
  }
}

// Replaces the audio in the video with cleanWav. Picture is copied as-is.
// Returns { data: Uint8Array, plan, reencoded }.
export async function muxCleanAudio(ff, inPath, inputName, cleanWav, onProgress) {
  const plan = outputPlan(inputName);
  await ff.writeFile("clean.wav", cleanWav);
  const out = "out." + plan.ext;
  const progress = ({ progress }) => { if (onProgress && progress >= 0 && progress <= 1) onProgress(progress); };
  ff.on("progress", progress);
  const log = collectLogs(ff);
  try {
    const base = ["-hide_banner", "-y", "-i", inPath, "-i", "clean.wav", "-map", "0:v", "-map", "1:a:0", "-map_metadata", "0"];
    const tail = [...plan.audio, ...(plan.ext === "mp4" || plan.ext === "mov" ? ["-movflags", "+faststart"] : []), out];
    let code = await ff.exec([...base, "-c:v", "copy", ...tail]);
    let reencoded = false;
    if (code !== 0) {
      // The picture codec doesn't fit the output box (e.g. old AVI/WMV): re-encode it to H.264.
      reencoded = true;
      code = await ff.exec([...base, "-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-pix_fmt", "yuv420p", ...tail]);
    }
    if (code !== 0) {
      throw new VideoError("ভিডিও বানানো যায়নি। Could not build the video.\n" + log.lines.join("\n").slice(-400));
    }
    const data = await ff.readFile(out);
    await ff.deleteFile(out);
    return { data, plan, reencoded };
  } finally {
    log.stop();
    ff.off("progress", progress);
    try { await ff.deleteFile("clean.wav"); } catch {}
  }
}
