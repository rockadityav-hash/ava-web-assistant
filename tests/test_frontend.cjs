// Optional Node smoke test for the plain JavaScript logic.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const {randomUUID} = require("node:crypto");

class Element {
  constructor() {
    this.style = {setProperty() {}};
    this.dataset = {};
    this.classList = {add() {}, toggle() {}, contains() { return false; }};
    this.hidden = true;
    this.value = "";
  }
  append() {}
  before(element) { this.insertedBefore = element; }
  replaceChildren() { this.wasReplaced = true; }
  setAttribute() {}
  addEventListener() {}
}
const elements = new Map();
const document = {
  querySelector(selector) {
    if (!elements.has(selector)) elements.set(selector, new Element());
    return elements.get(selector);
  },
  createElement() { return new Element(); },
  createTextNode(text) { return {text}; },
  addEventListener() {}
};
const context = vm.createContext({
  document, window: {addEventListener() {}}, crypto: {randomUUID}, Blob,
  Option: class Option { constructor(text, value) { this.text = text; this.value = value; } },
  setTimeout() { return 1; }, clearTimeout() {}, cancelAnimationFrame() {},
  fetch: async () => ({ok: true, json: async () => ({
    groq_configured: false, voice_configured: false, user_title: "Boss"
  })})
});
const root = path.join(__dirname, "..", "static");
vm.runInContext(fs.readFileSync(path.join(root, "app.js"), "utf8"), context);
const run = code => vm.runInContext(code, context);
assert.equal(run('generatedFiles("~~~").length'), 0);
assert.equal(run('generatedFiles(String.fromCharCode(96).repeat(3) + "html filename=index.html\\n<h1>Hello</h1>\\n" + String.fromCharCode(96).repeat(3))[0].name'), "index.html");
assert.equal(run('splitSentences("Hello. Next", false).sentences[0]'), "Hello.");
assert.equal(run('splitSentences("Hello. Next", true).sentences[1]'), "Next");
assert.equal(run('splitSentences("Here is a useful first clause, followed by more", false, true).sentences[0]'), "Here is a useful first clause,");
assert.match(run('localCommand("What time is it?")'), /^It is /);
assert.match(run('localCommand("What is the date?")'), /^Today is /);
assert.match(run('localCommand("Set a timer for five minutes")'), /Timer set for five minutes/);
assert.equal(run("timers.size"), 1);
assert.match(run('localCommand("Set a timer for 999 hours")'), /between one second and 24 hours/);
assert.equal(run('localCommand("Explain timers")'), null);
assert.equal(run('encodePcmWav([new Float32Array(48000)], 48000).size'), 32044);
assert.equal(run('encodePcmWav([new Float32Array(44100)], 44100).type'), "audio/wav");
assert.equal(run('isMobileAudio({userAgent:"Android"})'), true);
assert.equal(run('isMobileAudio({userAgent:"Macintosh", platform:"MacIntel", maxTouchPoints:5})'), true);
assert.equal(run('isMobileAudio({userAgent:"Windows", platform:"Win32", maxTouchPoints:0})'), false);
let Capture;
const messages = [];
vm.runInNewContext(fs.readFileSync(path.join(root, "capture-worklet.js"), "utf8"), {
  Float32Array,
  AudioWorkletProcessor: class { constructor() { this.port = {postMessage: message => messages.push(message)}; } },
  registerProcessor: (_, processor) => { Capture = processor; }
});
const capture = new Capture();
capture.process([[new Float32Array(128).fill(0.25)]]);
capture.port.onmessage({data: "stop"});
assert.equal(messages[0].samples.length, 128);
assert.equal(messages[1].type, "stopped");
assert.equal(run('typeof cleanupMicrophoneTest'), "function");
assert.equal(run('typeof testMicrophoneLocally'), "function");
run('openPanel("voice")');
assert.equal(run('currentPanel'), "voice");
assert.equal(elements.get("#panel").hidden, false);
run('closePanel()');
// A panel rebuild can temporarily detach the shared attachment bar.
const sharedBar = elements.get("#attachment-bar");
elements.delete("#attachment-bar");
run('placeAttachmentBar(); showAttachments()');
assert.equal(elements.get("#ask-form").insertedBefore, sharedBar);
assert.equal(sharedBar.wasReplaced, true);
console.log("Frontend logic checks passed.");
