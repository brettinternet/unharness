// Same-origin static AudioWorkletProcessor module for USP Live Voice (`transport: "websocket"`).
// Never inlined as `data:` or `blob:` so `script-src 'self'` holds strictly.

class LiveVoiceProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const requestedRate = options?.processorOptions?.targetSampleRate;
    this.targetSampleRate =
      typeof requestedRate === "number" && requestedRate > 0 ? requestedRate : 24000;
    this.muted = false;

    // Capture resampling state (AudioContext sampleRate -> targetSampleRate)
    this.frameSamples = Math.max(160, Math.round(this.targetSampleRate / 50));
    this.captureBuf = new Int16Array(this.frameSamples);
    this.captureOffset = 0;
    this.capturePhase = 0;
    this.lastCaptureSample = 0;

    // Playback ring buffer (Float32 at AudioContext sampleRate, ~10s capacity)
    const capacity = Math.max(48000, Math.round(sampleRate * 10));
    this.ring = new Float32Array(capacity);
    this.ringCapacity = capacity;
    this.ringRead = 0;
    this.ringWrite = 0;
    this.ringCount = 0;
    this.lastPlaybackSample = 0;

    this.levelFrames = 0;
    this.levelSumSq = 0;
    this.levelSamples = 0;

    this.port.onmessage = (event) => {
      const msg = event.data;
      if (!msg || typeof msg !== "object") return;
      if (msg.type === "config") {
        if (typeof msg.targetSampleRate === "number" && msg.targetSampleRate > 0) {
          this.targetSampleRate = msg.targetSampleRate;
          this.frameSamples = Math.max(160, Math.round(this.targetSampleRate / 50));
          this.captureBuf = new Int16Array(this.frameSamples);
          this.captureOffset = 0;
          this.capturePhase = 0;
        }
        return;
      }
      if (msg.type === "mute") {
        this.muted = Boolean(msg.muted);
        if (this.muted) {
          this.captureOffset = 0;
        }
        return;
      }
      if (msg.type === "flush") {
        this.flushPlayback();
        return;
      }
      if (msg.type === "playback" && msg.pcm16 instanceof ArrayBuffer) {
        this.enqueuePcm16(msg.pcm16);
      }
    };
  }

  flushPlayback() {
    this.ringRead = 0;
    this.ringWrite = 0;
    this.ringCount = 0;
    this.lastPlaybackSample = 0;
  }

  enqueuePcm16(arrayBuffer) {
    const byteLength = arrayBuffer.byteLength - (arrayBuffer.byteLength % 2);
    if (byteLength <= 0) return;
    const view = new DataView(arrayBuffer, 0, byteLength);
    const inCount = byteLength / 2;
    const ratio = sampleRate / this.targetSampleRate;
    const outCount = Math.max(1, Math.round(inCount * ratio));

    for (let i = 0; i < outCount; i += 1) {
      const srcPos = i / ratio;
      const idx0 = Math.floor(srcPos);
      const frac = srcPos - idx0;
      const s0 = idx0 < inCount ? view.getInt16(idx0 * 2, true) / 32768 : this.lastPlaybackSample;
      const s1 = idx0 + 1 < inCount ? view.getInt16((idx0 + 1) * 2, true) / 32768 : s0;
      const sample = s0 + (s1 - s0) * frac;

      if (this.ringCount >= this.ringCapacity) {
        // Drop oldest sample on overflow to keep latency bounded.
        this.ringRead = (this.ringRead + 1) % this.ringCapacity;
        this.ringCount -= 1;
      }
      this.ring[this.ringWrite] = sample;
      this.ringWrite = (this.ringWrite + 1) % this.ringCapacity;
      this.ringCount += 1;
    }

    this.lastPlaybackSample = view.getInt16((inCount - 1) * 2, true) / 32768;
  }

  process(inputs, outputs) {
    // 1. Capture & downsample input mic -> PCM16 frames
    const inputChannel = inputs[0]?.[0];
    if (inputChannel && inputChannel.length > 0 && !this.muted) {
      const step = sampleRate / this.targetSampleRate;
      let pos = this.capturePhase;
      const len = inputChannel.length;

      while (pos < len) {
        const idx0 = Math.floor(pos);
        const frac = pos - idx0;
        const s0 = idx0 >= 0 ? inputChannel[idx0] : this.lastCaptureSample;
        const s1 = idx0 + 1 < len ? inputChannel[idx0 + 1] : s0;
        const sample = Math.max(-1, Math.min(1, s0 + (s1 - s0) * frac));
        this.captureBuf[this.captureOffset] =
          sample < 0 ? Math.round(sample * 32768) : Math.round(sample * 32767);
        this.captureOffset += 1;
        this.levelSumSq += sample * sample;
        this.levelSamples += 1;

        if (this.captureOffset >= this.frameSamples) {
          const out = this.captureBuf.buffer;
          const rms = this.levelSamples > 0 ? Math.sqrt(this.levelSumSq / this.levelSamples) : 0;
          const level = Math.min(1, Math.max(0, rms * 3.2));
          this.port.postMessage({ type: "capture", pcm16: out, level }, [out]);
          this.captureBuf = new Int16Array(this.frameSamples);
          this.captureOffset = 0;
          this.levelSumSq = 0;
          this.levelSamples = 0;
        }
        pos += step;
      }

      this.capturePhase = pos - len;
      this.lastCaptureSample = inputChannel[len - 1];
    }

    // 2. Playback from ring buffer -> output speakers
    const output = outputs[0];
    if (output && output.length > 0) {
      const firstChannel = output[0];
      const frames = firstChannel.length;
      let outSumSq = 0;

      for (let i = 0; i < frames; i += 1) {
        let sample = 0;
        if (this.ringCount > 0) {
          sample = this.ring[this.ringRead];
          this.ringRead = (this.ringRead + 1) % this.ringCapacity;
          this.ringCount -= 1;
          outSumSq += sample * sample;
        }
        firstChannel[i] = sample;
        for (let ch = 1; ch < output.length; ch += 1) {
          output[ch][i] = sample;
        }
      }

      this.levelFrames += 1;
      if (outSumSq > 0 && this.levelFrames >= 4) {
        this.levelFrames = 0;
        const level = Math.min(1, Math.max(0, Math.sqrt(outSumSq / frames) * 3.2));
        this.port.postMessage({ type: "level", level });
      }
    }

    return true;
  }
}

registerProcessor("live-voice-processor", LiveVoiceProcessor);
