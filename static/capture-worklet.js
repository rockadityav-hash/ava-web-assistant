class AvaCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buffer = new Float32Array(2048);
    this.offset = 0;
    this.capturing = true;
    this.port.onmessage = event => {
      if (event.data === "stop" && this.capturing) {
        this.capturing = false;
        this.flush();
        this.port.postMessage({type: "stopped"});
      }
    };
  }
  flush() {
    if (!this.offset) return;
    const samples = this.buffer.slice(0, this.offset);
    this.port.postMessage({type: "samples", samples}, [samples.buffer]);
    this.offset = 0;
  }
  process(inputs) {
    const channel = inputs[0]?.[0];
    if (!this.capturing || !channel) return true;
    for (const sample of channel) {
      this.buffer[this.offset++] = sample;
      if (this.offset === this.buffer.length) this.flush();
    }
    return true;
  }
}
registerProcessor("ava-capture", AvaCapture);
