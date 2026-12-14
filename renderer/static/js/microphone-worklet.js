class RemoteMicrophone extends AudioWorkletProcessor {
  constructor({ processorOptions: { channels, frames } }) {
    super();
    this.channels = channels;
    this.frames = frames;
    this.index = 0;
    this.reset();
  }

  reset() { this.block = new DataView(new ArrayBuffer(this.frames * this.channels * 2)); }

  process([input]) {
    if (!input?.[0]) return true;
    for (let i = 0; i < input[0].length; i++) {
      for (let channel = 0; channel < this.channels; channel++) {
        const sample = (input[channel] ?? input[0])[i];
        const pcm = Math.max(-32768, Math.min(32767, Math.round(sample * 32768)));
        this.block.setInt16((this.index * this.channels + channel) * 2, pcm, true);
      }
      if (++this.index === this.frames) {
        this.port.postMessage(this.block.buffer, [this.block.buffer]);
        this.index = 0;
        this.reset();
      }
    }
    return true;
  }
}

registerProcessor('remote-microphone', RemoteMicrophone);
