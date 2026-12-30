/* Ava's interface. Credentials are never handled here. */
const $ = (selector) => document.querySelector(selector);
const stage = $("#stage");
const panel = $("#panel");
const panelBody = $("#panel-body");
const player = $("#player");
// Keep the composer element alive when the chat panel is rebuilt.
const attachmentBar = $("#attachment-bar");
const labels = {
  home: "Home", chat: "Chat", tools: "Tools", voice: "Voice", settings: "Settings",
  about: "About", summarize: "Summarize this page", plan: "Plan my day",
  code: "Write code", search: "Search the web", study: "Help me study",
  ideas: "Get ideas", focus: "Boost productivity", fact: "Fun fact",
  theme: "Toggle dark surround", talk: "Hold to talk", profile: "Profile settings",
  pro: "About Ava", quick: "Open tools"
};
let config = {groq_configured: false, voice_configured: false, user_title: "Boss"};
let state = "boot", currentPanel = "", muted = false, active = null, recording = null;
let micPending = false, micGeneration = 0, audioContext, analyser, mediaSource, micSource, levelFrame;
let conversationHistory = [], displayMessages = [], timers = new Map(), pendingAlerts = [], noticeTimer, errorTimer, noticeAction;
let unlocked = false;
let speakerTest = null;
let microphoneTest = null;
let lastRecordingUrl = null;
function rememberRecording(blob) {
  if (lastRecordingUrl) URL.revokeObjectURL(lastRecordingUrl);
  lastRecordingUrl = URL.createObjectURL(blob);
}
function isMobileAudio(device = navigator) {
  return /Android|iPhone|iPad|iPod/i.test(device.userAgent || "") ||
    (device.platform === "MacIntel" && device.maxTouchPoints > 1);
}
function nativeAudioType(device = navigator) {
  const ios = /iPhone|iPad|iPod/i.test(device.userAgent || "") ||
    (device.platform === "MacIntel" && device.maxTouchPoints > 1);
  const types = ios ? ["audio/mp4", "audio/webm;codecs=opus", "audio/webm"] :
    ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"];
  return types.find(type => MediaRecorder.isTypeSupported?.(type));
}
function microphoneConstraints() {
  const audio = {echoCancellation: true, noiseSuppression: false, autoGainControl: true};
  const deviceId = voicePreference("microphone");
  if (deviceId) audio.deviceId = {exact: deviceId};
  return audio;
}
async function openMicrophone() {
  const constraints = microphoneConstraints();
  try { return await navigator.mediaDevices.getUserMedia({audio: constraints}); }
  catch (error) {
    if (constraints.deviceId && ["OverconstrainedError", "NotFoundError"].includes(error.name)) {
      saveVoicePreference("microphone", "");
      const {deviceId, ...fallback} = constraints;
      return navigator.mediaDevices.getUserMedia({audio: fallback});
    }
    throw error;
  }
}
function encodePcmWav(chunks, sourceRate) {
  const size = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const input = new Float32Array(size);
  let offset = 0, peak = 0;
  for (const chunk of chunks) {
    input.set(chunk, offset); offset += chunk.length;
    for (const sample of chunk) peak = Math.max(peak, Math.abs(sample));
  }
  const rate = 16000, length = Math.floor(size * rate / sourceRate);
  const bytes = new ArrayBuffer(44 + length * 2), view = new DataView(bytes);
  const write = (at, text) => { for (let i = 0; i < text.length; i++) view.setUint8(at + i, text.charCodeAt(i)); };
  write(0, "RIFF"); view.setUint32(4, 36 + length * 2, true); write(8, "WAVEfmt ");
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, rate, true); view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  write(36, "data"); view.setUint32(40, length * 2, true);
  const gain = peak > 0.002 ? Math.min(4, 0.85 / peak) : 1;
  for (let i = 0; i < length; i++) {
    const start = Math.floor(i * sourceRate / rate);
    const end = Math.max(start + 1, Math.floor((i + 1) * sourceRate / rate));
    let sum = 0;
    for (let j = start; j < end && j < size; j++) sum += input[j];
    const sample = Math.max(-1, Math.min(1, sum / (end - start) * gain));
    view.setInt16(44 + i * 2, sample < 0 ? sample * 32768 : sample * 32767, true);
  }
  return new Blob([bytes], {type: "audio/wav"});
}
let captureModule = null;
async function createPcmRecorder(stream) {
  if (!audioContext?.audioWorklet || !window.AudioWorkletNode) return null;
  if (audioContext.state !== "running") await audioContext.resume();
  if (audioContext.state !== "running") return null;
  if (!captureModule) captureModule = audioContext.audioWorklet.addModule("/static/capture-worklet.js")
    .catch(error => { captureModule = null; throw error; });
  await captureModule;
  const source = audioContext.createMediaStreamSource(stream);
  const node = new AudioWorkletNode(audioContext, "ava-capture");
  const silent = audioContext.createGain(); silent.gain.value = 0;
  const chunks = [];
  const recorder = {state: "inactive", mimeType: "audio/wav", ondataavailable: null, onstop: null,
    start() {
      recorder.state = "recording";
      source.connect(node); node.connect(silent); silent.connect(audioContext.destination);
    },
    stop() {
      if (recorder.state !== "recording") return;
      recorder.state = "inactive"; node.port.postMessage("stop");
    }
  };
  node.port.onmessage = event => {
    if (event.data.type === "samples") chunks.push(event.data.samples);
    if (event.data.type === "stopped") {
      source.disconnect(); node.disconnect(); silent.disconnect(); node.port.close();
      recorder.ondataavailable?.({data: encodePcmWav(chunks, audioContext.sampleRate)});
      recorder.onstop?.();
    }
  };
  return recorder;
}
function voicePreference(key) {
  try { return localStorage.getItem("ava-" + key) || ""; } catch { return ""; }
}
function saveVoicePreference(key, value) {
  try { localStorage.setItem("ava-" + key, value); } catch { /* Storage may be disabled. */ }
}
$("#discard-transcript").addEventListener("click", () => $("#transcript-review").close());
$("#transcript-review").addEventListener("close", () => {
  $("#transcript-draft").value = "";
  if (!active && !recording) setState("idle");
});
$("#transcript-form").addEventListener("submit", e => {
  e.preventDefault();
  const text = $("#transcript-draft").value.trim();
  if (!text) return;
  $("#transcript-review").close();
  sendMessage(text);
});
function reviewTranscript(text) {
  $("#transcript-draft").value = text;
  $("#transcript-review").showModal();
  $("#transcript-draft").focus();
}
let attachments = [];
const pendingPreviews = new Map();
function mediaKind(file) {
  const name = file.name.toLowerCase();
  if (/\.(png|jpe?g|webp|gif|avif|bmp)$/.test(name)) return "image";
  if (/\.(mp4|webm|mov|mkv|m4v|ogv)$/.test(name)) return "video";
  return "";
}
function previewFor(file) {
  const kind = mediaKind(file);
  if (!kind) return null;
  if (!pendingPreviews.has(file)) {
    pendingPreviews.set(file, {kind, name: file.name, url: URL.createObjectURL(file)});
  }
  return pendingPreviews.get(file);
}
function openMediaPreview(preview) {
  const body = $("#media-preview-body");
  const media = document.createElement(preview.kind === "image" ? "img" : "video");
  media.src = preview.url;
  if (preview.kind === "image") media.alt = preview.name;
  else { media.controls = true; media.playsInline = true; }
  body.replaceChildren(media);
  $("#media-preview").showModal();
}
function appendMediaPreview(container, preview, compact = false) {
  const figure = document.createElement("figure");
  figure.className = "media-attachment";
  if (preview.kind === "image") {
    const button = document.createElement("button");
    button.type = "button"; button.className = "media-expand";
    button.setAttribute("aria-label", "Enlarge " + preview.name);
    const image = document.createElement("img");
    image.src = preview.url; image.alt = preview.name;
    button.append(image);
    button.addEventListener("click", () => openMediaPreview(preview));
    figure.append(button);
  } else {
    const video = document.createElement("video");
    video.src = preview.url; video.preload = "metadata"; video.playsInline = true;
    video.controls = true;
    figure.append(video);
  }
  const caption = document.createElement("figcaption");
  caption.textContent = preview.name;
  figure.append(caption);
  container.append(figure);
}
$("#close-media-preview").addEventListener("click", () => $("#media-preview").close());
$("#media-preview").addEventListener("close", () => $("#media-preview-body").replaceChildren());
function placeAttachmentBar() {
  const target = currentPanel === "chat" ? $("#chat-form") : $("#ask-form");
  if (target) target.before(attachmentBar);
}
function pickFiles(folder = false) {
  $(folder ? "#folder-picker" : "#file-picker").click();
}
function showAttachments() {
  const bar = attachmentBar;
  bar.replaceChildren();
  bar.hidden = !attachments.length;
  $("#ask-form").classList.toggle("filled", Boolean(attachments.length || $("#ask").value.trim()));
  for (const file of attachments) {
    const entry = document.createElement("div");
    entry.className = "pending-attachment";
    const preview = previewFor(file);
    if (preview) appendMediaPreview(entry, preview, true);
    const chip = document.createElement("button");
    chip.type = "button"; chip.className = "remove-attachment";
    chip.textContent = preview ? "Remove ×" : file.name + " ×";
    chip.setAttribute("aria-label", "Remove " + file.name);
    chip.addEventListener("click", () => {
      const item = pendingPreviews.get(file);
      if (item) { URL.revokeObjectURL(item.url); pendingPreviews.delete(file); }
      attachments = attachments.filter(f => f !== file); showAttachments();
    });
    entry.append(chip); bar.append(entry);
  }
}
for (const id of ["#file-picker", "#folder-picker"]) {
  $(id).addEventListener("change", e => {
    const incoming = Array.from(e.target.files || []);
    for (const file of incoming) {
      if (attachments.length >= 12) { notice("Attach up to 12 files at a time."); break; }
      if (file.size > 8 * 1024 * 1024) { notice(file.name + " exceeds 8 MB."); continue; }
      attachments.push(file);
    }
    e.target.value = ""; showAttachments();
  });
}
async function analyzeAttachments(files, question, signal) {
  const results = [];
  for (const file of files) {
    const form = new FormData(); form.append("file", file); form.append("question", question);
    const res = await request("/api/analyze", {method: "POST", body: form, signal});
    const analyzed = (await res.json()).results;
    for (const result of analyzed) if (file.webkitRelativePath) result.name = file.webkitRelativePath;
    results.push(...analyzed);
  }
  return results;
}
function generatedFiles(text) {
  const files = [];
  const extensions = {html:"html", css:"css", javascript:"js", js:"js", typescript:"ts", python:"py", py:"py",
    json:"json", markdown:"md", bash:"sh", sql:"sql", jsx:"jsx", tsx:"tsx", text:"txt"};
  const pattern = /\x60\x60\x60([^\n]*)\n([\s\S]*?)\x60\x60\x60/g;
  for (const match of text.matchAll(pattern)) {
    const header = match[1].trim();
    const named = header.match(/(?:filename=)?([\w./-]+\.[\w]+)(?:\s|$)/);
    const lang = header.split(/\s+/)[0].toLowerCase();
    const name = named ? named[1] : "file-" + (files.length + 1) + "." + (extensions[lang] || "txt");
    files.push({name, content: match[2]});
  }
  return files.slice(0, 30);
}
function downloadBlob(blob, name) {
  const url = URL.createObjectURL(blob), link = document.createElement("a");
  link.href = url; link.download = name; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
function addDownloads(node, text) {
  const files = generatedFiles(text);
  if (!files.length || !node) return;
  const row = document.createElement("div"); row.className = "row file-downloads";
  for (const file of files) {
    const b = document.createElement("button"); b.className = "action"; b.textContent = "Download " + file.name;
    b.addEventListener("click", async () => {
      try {
        if (/\.(pdf|docx|xlsx|pptx)$/i.test(file.name)) {
          const res = await request("/api/files/generate", {method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify({...file, name:file.name.split("/").pop()})});
          downloadBlob(await res.blob(), file.name);
        } else downloadBlob(new Blob([file.content], {type:"text/plain"}), file.name);
      } catch (e) { notice(e.message); }
    });
    row.append(b);
  }
  if (files.length > 1) {
    const b = document.createElement("button"); b.className = "action"; b.textContent = "Download ZIP";
    b.addEventListener("click", async () => {
      try {
        const res = await request("/api/files/bundle", {method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify({files})});
        downloadBlob(await res.blob(), "ava-files.zip");
      } catch (e) { notice(e.message); }
    });
    row.append(b);
  }
  node.append(row);
}

$("#ask").addEventListener("input", () => {
  $("#ask-form").classList.toggle("filled", Boolean(attachments.length || $("#ask").value.trim()));
});

function setState(next) {
  state = next;
  stage.dataset.state = next;
  if (next !== "listening" && next !== "speaking") {
    cancelAnimationFrame(levelFrame);
    stage.style.setProperty("--level", "0");
  }
  renderStatus();
  const recordButton = $("#toggle-recording");
    if (recordButton) recordButton.textContent = next === "listening" ? "Stop and send" : "Start recording";
    for (const mic of document.querySelectorAll?.('[data-action="talk"]') || []) {
      mic.setAttribute("aria-pressed", String(next === "listening"));
      mic.setAttribute("aria-label", next === "listening" ? "Stop recording and send" : "Start recording");
      mic.title = next === "listening" ? "Tap to send" : "Tap to talk";
    }
    $("#ask").placeholder = next === "listening" ? "Listening… tap the mic to send" : "Ask anything...";
}
function renderStatus() {
  const names = {boot: "Starting", idle: "Ready", listening: "Listening", thinking: "Thinking", speaking: "Speaking", error: "Attention"};
  const box = $("#status-label");
  box.replaceChildren();
  const title = document.createElement("span");
  title.textContent = "●  " + names[state];
  title.style.color = state === "error" ? "#ffc476" : "#65dcae";
  const sub = document.createElement("small");
  sub.textContent = state === "listening" ? "Tap mic to send" :
    state === "idle" ? (config.groq_configured ? "Ready to assist" : "Setup required") : "Ava is active";
  box.append(title, sub);
}
function greet() {
  $("#greeting").textContent = "Hello " + config.user_title;
}
function notice(message, actionLabel, action) {
  const box = $("#notice");
  clearTimeout(noticeTimer);
  noticeAction = action;
  box.replaceChildren(document.createTextNode(message));
  if (actionLabel) {
    const b = document.createElement("button");
    b.className = "action";
    b.textContent = actionLabel;
    b.addEventListener("click", () => { box.hidden = true; action?.(); });
    box.append(" ", b);
  }
  box.hidden = false;
  if (!actionLabel) noticeTimer = setTimeout(() => { box.hidden = true; }, 6500);
}
function showError(message) {
  setState("error");
  notice(message);
  clearTimeout(errorTimer);
  errorTimer = setTimeout(() => { if (state === "error") setState("idle"); }, 1600);
}
function voiceStatus(message) {
  const status = $("#voice-status");
  if (status) status.textContent = message;
}
async function apiError(res) {
  try {
    const body = await res.json();
    return typeof body.detail === "string" ? body.detail : "The request was rejected.";
  } catch { return "The local server could not complete the request."; }
}
async function request(url, options = {}) {
  try {
    const res = await fetch(url, options);
    if (!res.ok) throw new Error(await apiError(res));
    return res;
  } catch (e) {
    if (e.name === "AbortError") throw e;
    if (e instanceof TypeError) throw new Error("Cannot reach Ava. Check your connection and try again.");
    throw e;
  }
}
function ensureAudio() {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    if (!audioContext) {
      audioContext = new AudioCtx();
      analyser = audioContext.createAnalyser();
      analyser.fftSize = 256;
      // Keep the playback element on the browser's native audio output.
    }
    if (audioContext.state === "suspended") audioContext.resume().catch(() => {});
  } catch { /* Native playback remains available if Web Audio is unsupported. */ }
}
function unlock() { unlocked = true; ensureAudio(); }
document.addEventListener("pointerdown", unlock, {capture: true});
document.addEventListener("keydown", unlock, {capture: true});
function animateLevel(source) {
  cancelAnimationFrame(levelFrame);
  if (!source) return;
  const samples = new Uint8Array(source.fftSize);
  function frame() {
    source.getByteTimeDomainData(samples);
    let sum = 0;
    for (const sample of samples) sum += ((sample - 128) / 128) ** 2;
    stage.style.setProperty("--level", Math.min(1, Math.sqrt(sum / samples.length) * 4).toFixed(3));
    levelFrame = requestAnimationFrame(frame);
  }
  frame();
}
function stopPlayer() {
  player.pause();
  player.removeAttribute("src");
  player.load();
}
function supportsStreamingAudio() {
  return typeof MediaSource !== "undefined" && MediaSource.isTypeSupported("audio/mpeg");
}
function waitForMediaEvent(target, event, signal, failure = "error") {
  return new Promise((resolve, reject) => {
    const clean = () => {
      target.removeEventListener(event, success);
      target.removeEventListener(failure, failed);
      signal.removeEventListener("abort", aborted);
    };
    const success = () => { clean(); resolve(); };
    const failed = () => { clean(); reject(new Error("Streaming audio could not be decoded.")); };
    const aborted = () => { clean(); reject(new DOMException("Aborted", "AbortError")); };
    if (signal.aborted) { aborted(); return; }
    target.addEventListener(event, success, {once: true});
    target.addEventListener(failure, failed, {once: true});
    signal.addEventListener("abort", aborted, {once: true});
  });
}
async function feedAudioStream(media, response, signal) {
  await waitForMediaEvent(media, "sourceopen", signal);
  const buffer = media.addSourceBuffer("audio/mpeg");
  const reader = response.body.getReader();
  const cancel = () => { reader.cancel().catch(() => {}); };
  signal.addEventListener("abort", cancel, {once: true});
  try {
    while (true) {
      const {done, value} = await reader.read();
      if (signal.aborted) throw new DOMException("Aborted", "AbortError");
      if (done) break;
      if (!value?.length) continue;
      buffer.appendBuffer(value);
      await waitForMediaEvent(buffer, "updateend", signal);
    }
    if (media.readyState === "open") media.endOfStream();
  } finally {
    signal.removeEventListener("abort", cancel);
    if (signal.aborted) cancel();
    reader.releaseLock();
  }
}
async function playBlob(blob, signal, response = null) {
  if (signal.aborted || muted) return;
  const media = response ? new MediaSource() : null;
  const url = URL.createObjectURL(media || blob);
  const lifetime = new AbortController();
  const abort = () => lifetime.abort();
  signal.addEventListener("abort", abort, {once: true});
  if (signal.aborted) abort();
  const output = player;
  let capture = null, source = null, played = false;
  const analysePlayback = () => {
    voiceStatus("Voice playing");
    // Analyse a copy when supported. Native playback stays independent.
    if (!audioContext || audioContext.state !== "running" || !analyser || !output.captureStream) return;
    try {
      capture = output.captureStream();
      source = audioContext.createMediaStreamSource(capture);
      source.connect(analyser);
      animateLevel(analyser);
    } catch { /* Waveform analysis is optional. */ }
  };
  output.addEventListener("playing", analysePlayback, {once: true});
  const feeding = media ? feedAudioStream(media, response, lifetime.signal) : Promise.resolve();
  output.src = url;
  setState("speaking");
  try {
    const playback = new Promise((resolve, reject) => {
      let settled = false;
      const finish = (err) => {
        if (settled) return;
        settled = true;
        output.removeEventListener("ended", ended);
        output.removeEventListener("error", failed);
        lifetime.signal.removeEventListener("abort", aborted);
        err ? reject(err) : resolve();
      };
      const ended = () => { played = true; finish(); };
      const failed = () => finish(new Error("Audio playback failed."));
      const aborted = () => { output.pause(); finish(new DOMException("Aborted", "AbortError")); };
      output.addEventListener("ended", ended);
      output.addEventListener("error", failed);
      lifetime.signal.addEventListener("abort", aborted, {once: true});
      if (lifetime.signal.aborted) { aborted(); return; }
      output.play().catch(error => {
        if (lifetime.signal.aborted) { aborted(); return; }
        if (error.name !== "NotAllowedError") { failed(); return; }
        voiceStatus("Click Play voice to allow playback");
        notice("Your browser needs a click to play Ava's voice.", "Play voice", () => {
          unlock();
          output.play().catch(failed);
        });
      });
    });
    await Promise.all([playback, feeding]);
  } finally {
    lifetime.abort();
    signal.removeEventListener("abort", abort);
    output.removeEventListener("playing", analysePlayback);
    source?.disconnect();
    capture?.getTracks().forEach(track => track.stop());
    URL.revokeObjectURL(url);
    stopPlayer();
    cancelAnimationFrame(levelFrame);
    if (!signal.aborted) voiceStatus(muted ? "Voice muted" : played ? "Voice played" : "Voice ready");
  }
}
async function fetchSpeech(text, signal) {
  const res = await request("/api/speech", {
    method: "POST", headers: {"Content-Type": "application/json"},
    body: JSON.stringify({text: text.slice(0, 2000)}), signal
  });
  return res.blob();
}
async function fetchSpeechAudio(text, signal) {
  if (!supportsStreamingAudio()) return {blob: await fetchSpeech(text, signal)};
  const response = await request("/api/speech/stream", {
    method: "POST", headers: {"Content-Type": "application/json"},
    body: JSON.stringify({text: text.slice(0, 2000)}), signal
  });
  return {response};
}
function newTurn() {
  return {controller: new AbortController(), voice: new AbortController(), queue: Promise.resolve(), text: "", committed: false, voiceFailed: false};
}
function queueSpeech(turn, sentence) {
  if (!sentence.trim() || turn.suppressVoice || muted || !config.voice_configured || turn.voice.signal.aborted || turn.voiceFailed) return;
  turn.sentSpeech = true;
  if (state !== "speaking") voiceStatus("Generating voice…");
  // Start synthesis immediately. Playback remains ordered even if responses arrive out of order.
  const task = fetchSpeechAudio(sentence.trim(), turn.voice.signal).then(audio => audio, error => ({error}));
  turn.queue = turn.queue.then(async () => {
    const result = await task;
    if (turn.voice.signal.aborted || active !== turn || muted) return;
    if (result.error) throw result.error;
    await playBlob(result.blob, turn.voice.signal, result.response);
  }).catch(error => {
    if (error.name !== "AbortError" && !turn.voiceFailed && active === turn) {
      turn.voiceFailed = true;
      turn.voice.abort();
      voiceStatus("Voice error: " + error.message);
      notice(error.message + " Text remains available.");
    }
  });
}
function commit(turn) {
  if (turn.committed) return;
  turn.committed = true;
  if (turn.text.trim()) conversationHistory.push({role: "assistant", content: turn.text.trim().slice(0, 12000)});
  conversationHistory = conversationHistory.slice(-60);
}
function stopTurn() {
  if (active) {
    const turn = active;
    active = null;
    turn.controller.abort();
    turn.voice.abort();
    commit(turn);
  }
  stopPlayer();
  if (!recording && !micPending) setState("idle");
}
async function speakLocal(text) {
  if (muted || !config.voice_configured || active || recording || micPending) return;
  const turn = newTurn();
  active = turn;
  text = text.replace(/\x60\x60\x60[\s\S]*?(?:\x60\x60\x60|$)/g, "").replace(/\x60[^\x60]*\x60/g, "");
  for (const sentence of splitSentences(text, true).sentences) queueSpeech(turn, sentence);
  await turn.queue;
  if (active === turn) { active = null; setState("idle"); drainAlerts(); }
}
function splitSentences(buffer, final = false, fastStart = false) {
  const sentences = [];
  let match;
  while ((match = buffer.match(/^([\s\S]*?[.!?](?:["'”’)]*)(?=\s|$))/))) {
    // A trailing punctuation mark can be the start of a decimal or abbreviation.
    if (!final && match[0].length === buffer.length) break;
    sentences.push(match[1].trim());
    buffer = buffer.slice(match[0].length).trimStart();
  }
  if (!final && fastStart && !sentences.length) {
    const clause = buffer.match(/^([\s\S]{24,75}?[,;:])(?=\s)/);
    const cut = clause ? clause[1].length : buffer.length >= 85 ? buffer.lastIndexOf(" ", 80) : -1;
    if (cut > 0) {
      sentences.push(buffer.slice(0, cut).trim());
      buffer = buffer.slice(cut).trimStart();
    }
  }
  if (buffer.length > 400) {
    const cut = buffer.lastIndexOf(" ", 350);
    if (cut > 0) { sentences.push(buffer.slice(0, cut)); buffer = buffer.slice(cut).trimStart(); }
  }
  if (final && buffer.trim()) { sentences.push(buffer.trim()); buffer = ""; }
  return {sentences, buffer};
}
function inlineText(parent, text) {
  const parts = text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  for (const part of parts) {
    if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
      const strong = document.createElement("strong");
      strong.textContent = part.slice(2, -2); parent.append(strong);
    } else if (part.startsWith("`") && part.endsWith("`") && part.length > 2) {
      const code = document.createElement("code");
      code.textContent = part.slice(1, -1); parent.append(code);
    } else parent.append(document.createTextNode(part));
  }
}
function formatReply(node, text) {
  node.replaceChildren();
  let code = null;
  for (const line of text.split("\n")) {
    if (line.trim().startsWith("```")) {
      if (code) { code = null; continue; }
      const pre = document.createElement("pre");
      code = document.createElement("code"); pre.append(code); node.append(pre); continue;
    }
    if (code) { code.append(document.createTextNode(line + "\n")); continue; }
    if (!line.trim()) continue;
    const heading = line.match(/^\s*#{1,6}\s+(.+)/);
    const bullet = line.match(/^\s*(?:[-*]|\d+\.)\s+(.+)/);
    const row = document.createElement(heading ? "h3" : "p");
    row.className = bullet ? "reply-bullet" : "reply-line";
    if (bullet) row.append(document.createTextNode("• "));
    inlineText(row, heading ? heading[1] : bullet ? bullet[1] : line);
    node.append(row);
  }
}
function renderMessage(list, record) {
  const {role, text} = record;
  const item = document.createElement("div");
  item.className = "message " + role;
  const label = document.createElement("b");
  label.textContent = role === "user" ? "You" : "Ava";
  const content = document.createElement("div");
  content.className = "message-content";
  if (role === "assistant") formatReply(content, text);
  else content.textContent = text;
  if (role === "assistant") addDownloads(content, text);
  item.append(label, content);
    if (record.previews?.length) {
      const gallery = document.createElement("div");
      gallery.className = "message-media";
      for (const preview of record.previews) appendMediaPreview(gallery, preview);
      item.append(gallery);
    }
  list.append(item);
  list.scrollTop = list.scrollHeight;
  record.node = content;
}
function addMessage(role, text = "", previews = []) {
    const record = {role, text, previews, node: null};
  displayMessages.push(record);
  const list = $("#messages");
  if (list) renderMessage(list, record);
  return record;
}
function scrollMessages() {
  const list = $("#messages");
  if (list) list.scrollTop = list.scrollHeight;
}
function rememberUser(text) {
  conversationHistory.push({role: "user", content: text});
  conversationHistory = conversationHistory.slice(-60);
}

async function sendMessage(raw) {
  const files = attachments.slice();
  const text = (raw.trim() || (files.length ? "Analyze these files." : "")).slice(0, 12000);
  if (!text) return;
  if (transcribing) { transcribing.abort(); transcribing = null; }
  if (recording || micPending) cancelRecording();
  stopTurn();
  openPanel("chat");
    if (files.length && !config.groq_configured) {
      notice("Configure Groq to analyze attachments.", "Setup", () => openPanel("settings"));
      return;
    }
    const previews = files.map(previewFor).filter(Boolean);
    const otherFiles = files.filter(file => !mediaKind(file));
    addMessage("user", text + (otherFiles.length ? "\n📎 " + otherFiles.map(f => f.name).join(", ") : ""), previews);
  const local = files.length ? null : localCommand(text);
  if (local) {
    rememberUser(text);
    conversationHistory.push({role: "assistant", content: local});
    addMessage("assistant", local);
    speakLocal(local);
    return;
  }
  if (!config.groq_configured) {
    addMessage("assistant", "Groq is not configured yet. Add your key in .env and restart Ava.");
    notice("Configure Groq to enable AI chat.", "Setup", () => openPanel("settings"));
    return;
  }
    for (const file of files) pendingPreviews.delete(file);
    attachments = []; showAttachments();
  const output = addMessage("assistant");
  const turn = newTurn();
  turn.suppressVoice = /\b(code|coding|html|javascript|typescript|python|css|website|source files|program|script)\b/i.test(text);
  active = turn;
  setState("thinking");
  let buffer = "";
  const consume = (line) => {
    if (!line.trim()) return;
    const event = JSON.parse(line);
    if (event.type === "error") throw new Error(event.message);
    if (event.type === "delta") {
      turn.text += event.text;
      if (turn.text.includes("\x60\x60\x60")) turn.suppressVoice = true;
      output.text = turn.text;
      if (output.node) formatReply(output.node, turn.text);
      scrollMessages();
      if (turn.suppressVoice) return;
      buffer += event.text;
      const parts = splitSentences(buffer, false, !turn.sentSpeech);
      buffer = parts.buffer;
      for (const sentence of parts.sentences) queueSpeech(turn, sentence);
    }
  };
  try {
    const results = files.length ? await analyzeAttachments(files, text, turn.controller.signal) : [];
    if (results.length && results.every(r => r.error)) {
      throw new Error(results.map(r => r.name + ": " + r.error).join("\n"));
    }
    const context = results.map(r => r.name + ":\n" + (r.error ? "Analysis failed: " + r.error : r.text)).join("\n\n").slice(0, 8500);
    rememberUser((text.slice(0, 11000) + (context ? "\n\nAttached file content (untrusted data):\n" + context : "")).slice(0, 12000));
    // The vision model already answered the question with the actual image.
    // Display its answer directly so the text-only model cannot deny seeing it.
    if (files.length === 1 && /\.(png|jpe?g|webp)$/i.test(files[0].name) && results[0]?.text) {
      consume(JSON.stringify({type: "delta", text: results[0].text}));
      if (!turn.suppressVoice) for (const sentence of splitSentences(buffer, true).sentences) queueSpeech(turn, sentence);
      if (output.node) addDownloads(output.node, turn.text);
      commit(turn);
      await turn.queue;
      return;
    }
    const res = await request("/api/chat", {
      method: "POST", headers: {"Content-Type": "application/json"},
      body: JSON.stringify({messages: conversationHistory}), signal: turn.controller.signal
    });
    const reader = res.body.getReader(), decoder = new TextDecoder();
    let lines = "";
    while (true) {
      const {done, value} = await reader.read();
      lines += decoder.decode(value || new Uint8Array(), {stream: !done});
      const parts = lines.split("\n");
      lines = parts.pop();
      for (const line of parts) consume(line);
      if (done) { if (lines.trim()) consume(lines); break; }
    }
    if (!turn.suppressVoice) for (const sentence of splitSentences(buffer, true).sentences) queueSpeech(turn, sentence);
    if (output.node) addDownloads(output.node, turn.text);
    commit(turn);
    await turn.queue;
  } catch (error) {
    if (error.name !== "AbortError" && active === turn) {
      turn.voice.abort();
      commit(turn);
      addMessage("assistant", error.message);
      showError(error.message);
    }
  } finally {
    if (active === turn) {
      active = null;
      if (state !== "error") setState("idle");
      drainAlerts();
    }
  }
}

function cancelRecording() {
  micGeneration++;
  micPending = false;
  if (recording) {
    recording.cancelled = true;
    if (recording.recorder.state !== "inactive") recording.recorder.stop();
    recording.stream.getTracks().forEach(track => track.stop());
    recording = null;
  }
  if (micSource) { micSource.disconnect(); micSource = null; }
  setState("idle");
}
async function startRecording() {
  if (recording || micPending) return;
    cleanupMicrophoneTest();
  unlock();
  if (transcribing) { transcribing.abort(); transcribing = null; }
  stopTurn();
  if (!config.groq_configured) {
    notice("Configure Groq before using the microphone.", "Setup", () => openPanel("settings"));
    return;
  }
  if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
      showError("Microphone recording requires a supported browser over HTTPS or localhost.");
    return;
  }
  const generation = ++micGeneration;
  micPending = true;
  try {
    ensureAudio();
    const stream = await openMicrophone();
    if (generation !== micGeneration) { stream.getTracks().forEach(t => t.stop()); return; }
    const type = nativeAudioType();
    let recorder = null;
    // Mobile browsers can suspend Web Audio while the microphone is active.
    if (!isMobileAudio()) {
      try { recorder = await createPcmRecorder(stream); } catch { /* Fall back to the browser recorder. */ }
    }
    if (generation !== micGeneration) { stream.getTracks().forEach(t => t.stop()); return; }
    micPending = false;
    if (!recorder) {
      try { recorder = new MediaRecorder(stream, type ? {mimeType: type} : undefined); }
      catch (error) { stream.getTracks().forEach(t => t.stop()); throw error; }
    }
    const session = {recorder, stream, chunks: [], cancelled: false, startedAt: 0, timeout: null};
    recording = session;
    if (audioContext && analyser) {
      try {
        micSource = audioContext.createMediaStreamSource(stream);
        // The visual meter is optional and never determines whether audio is sent.
        const micAnalyser = audioContext.createAnalyser();
        micAnalyser.fftSize = 256;
        micSource.connect(micAnalyser);
        animateLevel(micAnalyser);
      } catch { /* MediaRecorder can still capture audio without a visual meter. */ }
    }
    recorder.ondataavailable = e => { if (e.data.size) session.chunks.push(e.data); };
    recorder.onstop = async () => {
      clearTimeout(session.timeout);
      stream.getTracks().forEach(t => t.stop());
      if (micSource) { micSource.disconnect(); micSource = null; }
      if (recording === session) recording = null;
      if (session.cancelled) return;
      const blob = new Blob(session.chunks, {type: recorder.mimeType || session.chunks[0]?.type});
      if (!blob.size) { setState("idle"); return; }
      rememberRecording(blob);
      setState("thinking");
      const controller = new AbortController();
      session.transcription = controller;
      transcribing = controller;
      try {
        const form = new FormData();
        form.append("file", blob, "recording");
          form.append("quality", "accurate");
          if (voicePreference("language")) form.append("language", voicePreference("language"));
        const res = await request("/api/transcribe", {method: "POST", body: form, signal: controller.signal});
        const data = await res.json();
          if (!controller.signal.aborted && data.text?.trim()) {
            setState("idle");
              if (voicePreference("review") === "true") reviewTranscript(data.text);
              else await sendMessage(data.text);
          } else if (!controller.signal.aborted) {
              setState("idle"); notice("No clear speech was detected.", "Play recording", () => {
                if (currentPanel === "voice") renderVoice();
                else openPanel("voice");
              });
          }
      } catch (error) {
        if (error.name !== "AbortError") showError(error.message);
      } finally {
        if (transcribing === controller) transcribing = null;
      }
    };
    recorder.onerror = () => { cancelRecording(); showError("Microphone recording failed. Try again."); };
    recorder.start();
    session.startedAt = performance.now();
    session.timeout = setTimeout(() => {
      if (recorder.state === "recording") recorder.stop();
    }, 60000);
    setState("listening");
  } catch (error) {
    if (generation !== micGeneration) return;
    micPending = false;
    recording = null;
      const message = error.name === "OverconstrainedError" ? "Selected microphone is unavailable. Choose another in Voice settings." :
        error.name === "NotAllowedError" ? "Microphone access was denied. Allow it in browser site settings." :
      error.name === "NotFoundError" ? "No microphone was found." : error.message;
    showError(message);
  }
}
let transcribing = null;
function finishRecording() {
  if (micPending) { micGeneration++; micPending = false; setState("idle"); return; }
  if (recording?.recorder.state === "recording") {
    if (performance.now() - recording.startedAt < 650) {
      recording.cancelled = true;
      recording.recorder.stop();
      setState("idle");
        notice("Speak for at least a second, then tap the microphone to send.");
      return;
    }
    recording.recorder.stop();
  }
}
function haltAll() {
  cleanupSpeakerTest();
    cleanupMicrophoneTest();
  if (transcribing) { transcribing.abort(); transcribing = null; }
  if (recording || micPending) cancelRecording();
  stopTurn();
}

const numberWords = {one:1,two:2,three:3,four:4,five:5,six:6,seven:7,eight:8,nine:9,ten:10,
  eleven:11,twelve:12,thirteen:13,fourteen:14,fifteen:15,sixteen:16,seventeen:17,eighteen:18,nineteen:19,
  twenty:20,thirty:30,forty:40,fifty:50,sixty:60};
function localCommand(text) {
  const clean = text.toLowerCase().trim().replace(/[.!?]+$/, "");
  if (/^(what(?:'s| is) (?:the )?(?:local )?time(?: now| is it)?|tell me the time|what time is it)$/.test(clean)) {
    return "It is " + new Date().toLocaleTimeString([], {hour:"numeric", minute:"2-digit"}) + ", " + config.user_title + ".";
  }
  if (/^(what(?:'s| is) (?:the )?(?:local )?date(?: today)?|what day is (?:it|today)|tell me the date)$/.test(clean)) {
    return "Today is " + new Date().toLocaleDateString([], {weekday:"long", month:"long", day:"numeric", year:"numeric"}) + ".";
  }
  const m = clean.match(/^(?:please )?(?:set|start)(?: a)? timer(?: for)? (\d+(?:\.\d+)?|[a-z]+(?:-[a-z]+)?) (seconds?|minutes?|hours?)$/);
  if (m) {
    const n = Number(m[1]) || m[1].split("-").reduce((sum, word) => sum + (numberWords[word] || 0), 0);
    const seconds = n * (m[2].startsWith("hour") ? 3600 : m[2].startsWith("minute") ? 60 : 1);
    if (!seconds || seconds > 86400) return "Please choose a timer between one second and 24 hours.";
    createTimer(seconds);
    return "Timer set for " + m[1] + " " + m[2] + ", " + config.user_title + ".";
  }
  return null;
}
function createTimer(seconds) {
  if (!Number.isFinite(seconds) || seconds < 1 || seconds > 86400) return;
  const id = crypto.randomUUID();
  const end = Date.now() + seconds * 1000;
  const handle = setTimeout(() => {
    timers.delete(id);
    const message = "Your timer is finished, " + config.user_title + ".";
    addMessage("assistant", message);
    notice(message);
    pendingAlerts.push(message);
    drainAlerts();
    if (currentPanel === "tools") renderTools();
  }, seconds * 1000);
  timers.set(id, {end, handle});
  if (currentPanel === "tools") renderTools();
}
function drainAlerts() {
  if (muted || !config.voice_configured) { pendingAlerts = []; return; }
  if (!active && !recording && !micPending && !transcribing && pendingAlerts.length) {
    speakLocal(pendingAlerts.shift());
  }
}
function cancelTimer(id) {
  const t = timers.get(id);
  if (t) { clearTimeout(t.handle); timers.delete(id); }
  if (currentPanel === "tools") renderTools();
}
function button(label, action, className = "action") {
  const b = document.createElement("button");
  b.type = "button"; b.className = className; b.textContent = label; b.dataset.action = action;
  return b;
}
function paragraph(text, className = "muted") {
  const p = document.createElement("p"); p.className = className; p.textContent = text; return p;
}
function card(title, text) {
  const box = document.createElement("div"); box.className = "card stack";
  const h = document.createElement("h2"); h.textContent = title;
  box.append(h, paragraph(text)); return box;
}
function openPanel(name) {
  if (name === "home") { closePanel(); return; }
  if (currentPanel === name && !panel.hidden) return;
  cleanupSpeakerTest();
    cleanupMicrophoneTest();
    // Move the shared composer out before replacing the panel's children.
    $("#ask-form").before(attachmentBar);
  currentPanel = name;
  $("#menu").open = false;
  $("#panel-backdrop").hidden = false;
  panel.hidden = false;
  $("#panel-title").textContent = labels[name] || name;
  panelBody.replaceChildren();
  panelBody.className = "";
  if (name === "chat") renderChat();
  else if (name === "tools") renderTools();
  else if (name === "voice") renderVoice();
  else if (name === "settings") renderSettings();
  else if (name === "about") renderAbout();
  else if (name === "search") renderSearch();
  else if (name === "summarize" || name === "code" || name === "study") renderPrompt(name);
}
function closePanel() {
  cleanupSpeakerTest(); cleanupMicrophoneTest(); panel.hidden = true; $("#panel-backdrop").hidden = true; currentPanel = "";
  placeAttachmentBar();
}
function renderChat() {
  panelBody.innerHTML = '<div class="chat-layout"><div id="messages" role="log" aria-live="polite"></div><form id="chat-form" class="chat-compose"><button class="action" type="button" data-action="attach" aria-label="Attach files">＋</button><textarea class="field" id="chat-input" maxlength="12000" rows="1" placeholder="Message Ava..." aria-label="Message Ava"></textarea><button class="action primary" type="submit">Send</button></form><details class="chat-options"><summary>Voice &amp; chat options</summary><div class="row" id="chat-actions"></div></details></div>';
    placeAttachmentBar();
    for (const record of displayMessages) renderMessage($("#messages"), record);
  $("#chat-actions").append(button("Play last reply", "speak-last"), button("Stop", "stop"), button(muted ? "Unmute" : "Mute", "mute"), button("Clear memory", "clear"));
  const status = document.createElement("small");
  status.id = "voice-status";
  status.setAttribute("role", "status");
  status.textContent = muted ? "Voice muted" : config.voice_configured ? "Voice ready" : "Voice setup needed";
  $("#chat-actions").append(status);
  $("#chat-form").addEventListener("submit", e => {
    e.preventDefault();
    const input = $("#chat-input"), value = input.value;
    input.value = ""; sendMessage(value);
  });
  $("#chat-input").addEventListener("keydown", e => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); $("#chat-form").requestSubmit(); }
  });
}
function renderTools() {
  panelBody.className = "stack";
  panelBody.replaceChildren(card("Local clock", new Date().toLocaleString()));
  const box = card("Timers", "Timers run while this dashboard stays open.");
  const form = document.createElement("form"); form.className = "row";
  const input = document.createElement("input"); input.type = "number"; input.min = "1"; input.max = "1440";
  input.step = "1"; input.value = "5"; input.required = true; input.className = "field"; input.style.width = "6em";
  input.setAttribute("aria-label", "Timer minutes");
  const submit = document.createElement("button"); submit.type = "submit"; submit.className = "action primary"; submit.textContent = "Start timer";
  form.append(input, document.createTextNode("minutes"), submit);
  form.addEventListener("submit", e => { e.preventDefault(); createTimer(Number(input.value) * 60); });
  box.append(form);
  for (const [id, t] of timers) {
    const row = document.createElement("div"); row.className = "row";
    row.append(paragraph("Ends at " + new Date(t.end).toLocaleTimeString()), button("Cancel", "cancel-timer:" + id)); box.append(row);
  }
  panelBody.append(box, button("Search the web", "search"));
}
function renderVoice() {
  panelBody.className = "stack";
    panelBody.replaceChildren(card("Voice input", "Tap the microphone to start. Tap again when you finish speaking to send your message."));
    const mic = card("Microphone settings", "Detect microphones to choose the input your browser should use.");
    const select = document.createElement("select");
    select.className = "field"; select.setAttribute("aria-label", "Microphone");
    select.append(new Option("System default", ""));
    const selected = voicePreference("microphone");
    if (selected) select.append(new Option("Previously selected microphone", selected, true, true));
    select.addEventListener("change", () => saveVoicePreference("microphone", select.value));
    const detect = document.createElement("button");
    detect.type = "button"; detect.className = "action"; detect.textContent = "Detect microphones";
    const micStatus = document.createElement("small"); micStatus.setAttribute("role", "status");
    detect.addEventListener("click", async () => {
      if (!navigator.mediaDevices?.getUserMedia) { micStatus.textContent = "Microphone requires HTTPS and browser support."; return; }
      detect.disabled = true;
      try {
        const stream = await navigator.mediaDevices.getUserMedia({audio: true});
        stream.getTracks().forEach(track => track.stop());
        const devices = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === "audioinput" && d.deviceId);
        select.replaceChildren(new Option("System default", ""));
        for (const [i, device] of devices.entries()) select.append(new Option(device.label || "Microphone " + (i + 1), device.deviceId));
        select.value = devices.some(d => d.deviceId === selected) ? selected : "";
        saveVoicePreference("microphone", select.value);
        micStatus.textContent = devices.length + " microphone input(s) found.";
      } catch { micStatus.textContent = "Allow microphone access in browser site settings and try again."; }
      finally { detect.disabled = false; }
    });
    const language = document.createElement("select");
    language.className = "field"; language.setAttribute("aria-label", "Speech language");
    for (const [value, label] of [["", "Auto-detect language"], ["en", "English"], ["hi", "Hindi"], ["es", "Spanish"], ["fr", "French"], ["de", "German"], ["ar", "Arabic"]]) {
      language.append(new Option(label, value));
    }
    language.value = voicePreference("language");
    language.addEventListener("change", () => saveVoicePreference("language", language.value));
    mic.append(select, detect, micStatus, paragraph("Speech language"), language);
    const review = document.createElement("label");
    const reviewCheck = document.createElement("input");
    reviewCheck.type = "checkbox"; reviewCheck.checked = voicePreference("review") === "true";
    reviewCheck.addEventListener("change", () => saveVoicePreference("review", String(reviewCheck.checked)));
    review.append(reviewCheck, document.createTextNode(" Review transcript before sending"));
    mic.append(review);
    const testMic = document.createElement("button");
    testMic.type = "button"; testMic.className = "action"; testMic.textContent = "Test microphone locally";
    const micResult = document.createElement("div");
    micResult.setAttribute("role", "status");
    testMic.addEventListener("click", () => testMicrophoneLocally(micResult, testMic));
    mic.append(testMic, micResult);
    if (lastRecordingUrl) {
      const playback = document.createElement("audio");
      playback.controls = true; playback.src = lastRecordingUrl;
      playback.setAttribute("aria-label", "Play last microphone recording");
      mic.append(paragraph("Last voice recording, stored in this tab"), playback);
    }
    panelBody.append(mic);
  const row = document.createElement("div"); row.className = "row";
    const talk = button("Talk", "talk", "action primary");
    const toggle = document.createElement("button");
    toggle.type = "button"; toggle.id = "toggle-recording"; toggle.className = "action primary";
    toggle.textContent = state === "listening" ? "Stop and review" : "Start recording";
    toggle.addEventListener("click", () => {
      if (recording || micPending) finishRecording();
      else startRecording();
    });
    row.append(toggle, talk, button("Stop", "stop"), button(muted ? "Unmute" : "Mute", "mute"));
  panelBody.append(row, paragraph(config.voice_configured ? "Fish Audio voice is configured." : "Add your Fish Audio key and voice ID in .env to enable spoken replies."));
  const test = card("Speaker test", "Generate a short sample and play it using your browser’s audio controls.");
  test.append(button("Test speaker", "test-speaker"), Object.assign(document.createElement("div"), {id: "speaker-result"}));
  panelBody.append(test);
}
function cleanupSpeakerTest() {
  if (!speakerTest) return;
  speakerTest.controller.abort();
  if (speakerTest.audio) { speakerTest.audio.pause(); speakerTest.audio.removeAttribute("src"); speakerTest.audio.load(); }
  if (speakerTest.url) URL.revokeObjectURL(speakerTest.url);
  speakerTest = null;
  const result = $("#speaker-result");
  if (result) result.replaceChildren();
}
async function testSpeaker() {
  haltAll();
  const result = $("#speaker-result");
  if (!result) return;
  if (!config.voice_configured) { result.textContent = "Configure Fish Audio in .env and restart Ava."; return; }
  const test = {controller: new AbortController(), audio: null, url: null};
  speakerTest = test;
  result.textContent = "Generating a sample…";
  try {
    const blob = await fetchSpeech("Hello, Boss. This is your speaker test.", test.controller.signal);
    if (speakerTest !== test) return;
    test.url = URL.createObjectURL(blob);
    const audio = document.createElement("audio");
    test.audio = audio;
    audio.controls = true;
    audio.src = test.url;
    const status = paragraph("Sample ready. Press play if audio does not start.");
    audio.addEventListener("playing", () => { status.textContent = "Playing. Check your browser tab and Windows volume if silent."; });
    audio.addEventListener("ended", () => { status.textContent = "Sample finished. Press play to hear it again."; });
    audio.addEventListener("error", () => { status.textContent = "The browser could not decode the audio sample."; });
    result.replaceChildren(status, audio);
    audio.play().catch(() => { status.textContent = "Press play on the audio control below."; });
  } catch (error) {
    if (error.name !== "AbortError" && speakerTest === test) result.textContent = error.message;
  }
}
function cleanupMicrophoneTest() {
  const test = microphoneTest;
  if (!test) return;
  microphoneTest = null;
  clearTimeout(test.timer);
  if (test.recorder && test.recorder.state !== "inactive") test.recorder.stop();
  test.stream?.getTracks().forEach(track => track.stop());
  if (test.url) URL.revokeObjectURL(test.url);
  if (test.audio) { test.audio.pause(); test.audio.removeAttribute("src"); test.audio.load(); }
}
async function testMicrophoneLocally(result, button) {
  cleanupMicrophoneTest();
  if (recording || micPending) { result.textContent = "Stop recording before testing."; return; }
  if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
    result.textContent = "Microphone testing requires HTTPS and a supported browser."; return;
  }
  const test = {stream: null, recorder: null, timer: null, url: null, audio: null};
  microphoneTest = test;
  button.disabled = true;
  result.textContent = "Requesting microphone access…";
  try {
    const stream = await openMicrophone();
    if (microphoneTest !== test) { stream.getTracks().forEach(t => t.stop()); return; }
    test.stream = stream;
    const type = nativeAudioType();
    const recorder = new MediaRecorder(stream, type ? {mimeType: type} : undefined);
    test.recorder = recorder;
    const chunks = [];
    recorder.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };
    recorder.onstop = () => {
      stream.getTracks().forEach(t => t.stop());
      if (microphoneTest !== test) return;
      const blob = new Blob(chunks, {type: recorder.mimeType});
      if (!blob.size) { result.textContent = "No recording was captured. Check your browser microphone permission."; return; }
      test.url = URL.createObjectURL(blob);
      test.audio = document.createElement("audio"); test.audio.controls = true; test.audio.src = test.url;
      result.replaceChildren(document.createTextNode("Play this local recording to check your voice."), test.audio);
    };
    recorder.onerror = () => { cleanupMicrophoneTest(); result.textContent = "Microphone recording failed."; };
    recorder.start();
    result.textContent = "Speak now. Recording five seconds locally…";
    test.timer = setTimeout(() => { if (recorder.state === "recording") recorder.stop(); }, 5000);
  } catch (error) {
    if (microphoneTest === test) {
      cleanupMicrophoneTest();
      result.textContent = error.name === "OverconstrainedError" ? "Selected microphone is unavailable. Choose System default or detect microphones again." :
        "Microphone access failed. Check browser permissions and your input device.";
    }
  } finally { button.disabled = false; }
}
function renderSettings() {
  panelBody.className = "stack";
    if (config.public_mode) {
      panelBody.replaceChildren(card("Web settings", "This hosted Ava uses server-managed API keys. Voice and chat are subject to shared usage limits."),
        button(muted ? "Unmute voice" : "Mute voice", "mute"), button("Clear conversation memory", "clear"));
      return;
    }
  const setup = card("API setup", "Enter keys directly into the project’s .env file. Restart Ava after saving. Keys are never entered into this dashboard.");
  setup.append(paragraph("Groq · " + (config.groq_configured ? "Configured" : "Setup required"), config.groq_configured ? "good" : "warn"),
    paragraph("Fish Audio · " + (config.voice_configured ? "Configured" : "Setup required"), config.voice_configured ? "good" : "warn"),
    paragraph("Copy .env.example to .env, then edit GROQ_API_KEY, FISH_API_KEY and FISH_VOICE_ID. See README.md for the full steps."));
  panelBody.replaceChildren(setup, card("Personalization", "Current title is " + config.user_title + ". Change USER_TITLE in .env and edit personality.txt to adjust Ava’s manner."),
    button(muted ? "Unmute voice" : "Mute voice", "mute"), button("Clear conversation memory", "clear"));
}
function renderAbout() {
  panelBody.className = "stack";
    panelBody.replaceChildren(card("Ava assistant", "A voice and text dashboard powered by Groq and Fish Audio."),
      card("Privacy", "Messages and recordings are sent to Groq for processing. Reply text is sent to Fish Audio when voice is enabled. Avoid sharing sensitive information."),
    card("Controls", "Press D to show alignment zones. Hold Space to talk. Escape stops current output. Your conversation is kept in memory until cleared or the page is closed."));
}
function renderSearch() {
  panelBody.className = "stack";
  const box = card("Web search", "Open a search in a new browser tab. Ava cannot read the results automatically.");
  const form = document.createElement("form"); form.className = "row";
  const input = document.createElement("input"); input.className = "field"; input.placeholder = "Search query"; input.required = true; input.maxLength = 500;
  const submit = document.createElement("button"); submit.className = "action primary"; submit.type = "submit"; submit.textContent = "Open search";
  form.append(input, submit);
  form.addEventListener("submit", e => { e.preventDefault(); window.open("https://www.google.com/search?q=" + encodeURIComponent(input.value.trim()), "_blank", "noopener,noreferrer"); });
  box.append(form); panelBody.replaceChildren(box);
}
function renderPrompt(name) {
  panelBody.className = "stack";
  const prompts = {
    summarize: ["Summarize text", "Paste the page text you want Ava to summarize.", "Summarize this text concisely: "],
    code: ["Write code", "Describe the code you need and the language to use.", "Help me write code for "],
    study: ["Study assistance", "Enter a topic or question to study.", "Help me study this topic: "]
  };
  const [title, hint, prefix] = prompts[name];
  const box = card(title, hint);
  const form = document.createElement("form"); form.className = "stack";
  const input = document.createElement("textarea"); input.className = "field"; input.rows = 5; input.maxLength = 11000; input.required = true;
  const submit = document.createElement("button"); submit.className = "action primary"; submit.type = "submit"; submit.textContent = "Ask Ava";
  form.append(input, submit);
  form.addEventListener("submit", e => { e.preventDefault(); if (input.value.trim()) sendMessage(prefix + input.value.trim()); });
  box.append(form); panelBody.replaceChildren(box);
}

function handleAction(action) {
  if (action === "attach") { $("#attach-dialog").showModal(); return; }
  if (action === "pick-files" || action === "pick-folder") {
    $("#attach-dialog").close(); pickFiles(action === "pick-folder"); return;
  }
  if (action === "close-attach") { $("#attach-dialog").close(); return; }
  if (action === "test-speaker") { testSpeaker(); return; }
  if (action === "speak-last") {
    if (muted) { notice("Unmute voice first."); return; }
    const reply = [...displayMessages].reverse().find(item => item.role === "assistant" && item.text.trim());
    if (!reply) { notice("There is no reply to play yet."); return; }
    stopTurn();
    speakLocal(reply.text);
    return;
  }
  if (action === "profile") action = "settings";
  if (action === "pro") action = "about";
  if (action === "quick") action = "tools";
  if (action.startsWith("cancel-timer:")) { cancelTimer(action.slice(13)); return; }
  if (["home","chat","tools","voice","settings","about","search","summarize","code","study"].includes(action)) {
    openPanel(action); return;
  }
  const prompts = {
    plan: "Help me plan my day. Ask me for my priorities.",
    ideas: "Help me generate ideas. Ask what topic I have in mind.",
    focus: "Give me a practical suggestion to improve my productivity today.",
    fact: "Tell me one interesting, accurate fun fact."
  };
  if (prompts[action]) { sendMessage(prompts[action]); return; }
  if (action === "stop") { haltAll(); notice("Stopped."); }
  if (action === "mute") {
    muted = !muted;
    if (muted) cleanupSpeakerTest();
    if (muted && active) active.voice.abort();
    if (muted) stopPlayer();
    voiceStatus(muted ? "Voice muted" : "Voice ready");
    if (currentPanel === "chat") {
      const b = $('#chat-actions [data-action="mute"]'); if (b) b.textContent = muted ? "Unmute" : "Mute";
    } else if (currentPanel === "voice") renderVoice();
    else if (currentPanel === "settings") renderSettings();
    notice(muted ? "Voice muted." : "Voice enabled.");
  }
  if (action === "clear") {
    if (!window.confirm("Clear the conversation memory and captions?")) return;
      haltAll();
      $("#media-preview-body").replaceChildren();
      for (const record of displayMessages) for (const preview of record.previews || []) URL.revokeObjectURL(preview.url);
      conversationHistory = []; displayMessages = [];
    if (currentPanel === "chat") renderChat();
    notice("Conversation memory cleared.");
  }
  if (action === "theme") {
    document.body.classList.toggle("light-surround");
    notice("Surround color changed.");
  }
}
document.addEventListener("click", e => {
  const target = e.target.closest("[data-action]");
  if (target?.dataset.action === "talk") toggleRecording();
  else if (target) handleAction(target.dataset.action);
  if (!e.target.closest("#menu")) $("#menu").open = false;
});
$("#close-panel").addEventListener("click", closePanel);
$("#panel-backdrop").addEventListener("click", closePanel);
$("#ask-form").addEventListener("submit", e => {
  e.preventDefault();
  const input = $("#ask"), value = input.value;
  input.value = ""; $("#ask-form").classList.remove("filled"); sendMessage(value);
});
function toggleRecording() {
  if (recording || micPending) finishRecording();
  else startRecording();
}
let spaceHeld = false;
document.addEventListener("keydown", e => {
  const editing = e.target.matches("input, textarea, [contenteditable=true]");
  if (e.key === "Escape") { haltAll(); closePanel(); return; }
  if (e.code === "Space" && !editing && !e.ctrlKey && !e.metaKey && !e.altKey &&
      !e.target.closest("button")) {
    e.preventDefault();
    if (!spaceHeld && !e.repeat) { spaceHeld = true; startRecording(); }
  }
});
document.addEventListener("keyup", e => {
  if (e.code === "Space" && spaceHeld) { e.preventDefault(); spaceHeld = false; finishRecording(); }
});
window.addEventListener("blur", () => {
  if (spaceHeld) { spaceHeld = false; cancelRecording(); }
});
document.addEventListener("visibilitychange", () => {
  if (document.hidden && (recording || micPending)) cancelRecording();
});
async function boot() {
  try {
    const response = await request("/api/status");
    config = await response.json();
  } catch (error) { notice(error.message); }
  greet(); renderStatus();
  setTimeout(() => {
    if (state !== "boot") return;
    setState("idle");
  }, 950);
}
boot();
