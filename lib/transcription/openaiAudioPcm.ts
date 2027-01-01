/**
 * Capture mono 24 kHz 16-bit little-endian PCM chunks from a MediaStream using
 * an inline Blob AudioWorkletNode, emitting base64-encoded chunks (~150 ms).
 */

const TARGET_SAMPLE_RATE = 24_000;
// 150 ms at 24 kHz = 3600 samples = 7200 bytes.
const CHUNK_SAMPLES = 3_600;

const WORKLET_SOURCE = `
class Pcm16WorkletProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const opts = (options && options.processorOptions) || {};
    this.targetRate = opts.targetRate || ${TARGET_SAMPLE_RATE};
    this.chunkSamples = opts.chunkSamples || ${CHUNK_SAMPLES};
    this.buffer = new Int16Array(this.chunkSamples);
    this.offset = 0;
    this.phase = 0;
    this.port.onmessage = (ev) => {
      if (ev.data === "flush" && this.offset > 0) {
        const out = this.buffer.slice(0, this.offset);
        this.offset = 0;
        this.port.postMessage(out.buffer, [out.buffer]);
      }
    };
  }

  pushSample(sample) {
    const clamped = sample < -1 ? -1 : sample > 1 ? 1 : sample;
    this.buffer[this.offset++] = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff;
    if (this.offset >= this.chunkSamples) {
      const out = this.buffer;
      this.buffer = new Int16Array(this.chunkSamples);
      this.offset = 0;
      this.port.postMessage(out.buffer, [out.buffer]);
    }
  }

  process(inputs) {
    const input = inputs[0];
    if (!input || input.length === 0) return true;
    const channel = input[0];
    if (!channel || channel.length === 0) return true;

    if (sampleRate === this.targetRate) {
      for (let i = 0; i < channel.length; i++) {
        this.pushSample(channel[i]);
      }
    } else {
      const ratio = sampleRate / this.targetRate;
      let pos = this.phase;
      while (pos < channel.length) {
        const idx = Math.floor(pos);
        const frac = pos - idx;
        const s0 = channel[idx] ?? 0;
        const s1 = channel[Math.min(idx + 1, channel.length - 1)] ?? s0;
        this.pushSample(s0 + (s1 - s0) * frac);
        pos += ratio;
      }
      this.phase = pos - channel.length;
    }
    return true;
  }
}

registerProcessor("pcm16-worklet-processor", Pcm16WorkletProcessor);
`;

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x2000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

export interface OpenAiAudioPcmHandle {
  stop: () => void;
}

interface SharedPcmAudioGraph {
  ctx: AudioContext;
  moduleReady: Promise<void>;
  activeCount: number;
}

let sharedPcmGraph: SharedPcmAudioGraph | null = null;

async function loadPcmWorkletModule(ctx: AudioContext): Promise<void> {
  if (ctx.state === "suspended") {
    await ctx.resume();
  }
  const blob = new Blob([WORKLET_SOURCE], {
    type: "application/javascript",
  });
  const blobUrl = URL.createObjectURL(blob);
  try {
    await ctx.audioWorklet.addModule(blobUrl);
  } finally {
    URL.revokeObjectURL(blobUrl);
  }
}

function acquireSharedPcmGraph(
  AudioCtxCtor: typeof AudioContext,
): SharedPcmAudioGraph {
  if (sharedPcmGraph && sharedPcmGraph.ctx.state !== "closed") {
    sharedPcmGraph.activeCount += 1;
    return sharedPcmGraph;
  }
  const ctx = new AudioCtxCtor({ sampleRate: TARGET_SAMPLE_RATE });
  const graph: SharedPcmAudioGraph = {
    ctx,
    moduleReady: loadPcmWorkletModule(ctx),
    activeCount: 1,
  };
  sharedPcmGraph = graph;
  return graph;
}

function releaseSharedPcmGraph(graph: SharedPcmAudioGraph): void {
  graph.activeCount = Math.max(0, graph.activeCount - 1);
  if (graph.activeCount === 0) {
    if (sharedPcmGraph === graph) {
      sharedPcmGraph = null;
    }
    graph.ctx.close().catch(() => {
      /* already closed */
    });
  }
}

export async function startOpenAiAudioPcm(
  stream: MediaStream,
  onPcmBase64: (base64Chunk: string, rms: number) => void,
): Promise<OpenAiAudioPcmHandle> {
  const AudioCtxCtor =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext })
      .webkitAudioContext;
  if (!AudioCtxCtor) {
    throw new Error("AudioContext is not supported in this environment.");
  }

  const graph = acquireSharedPcmGraph(AudioCtxCtor);
  const { ctx } = graph;
  let sourceNode: MediaStreamAudioSourceNode | null = null;
  let workletNode: AudioWorkletNode | null = null;
  let silentGain: GainNode | null = null;
  let stopped = false;

  const cleanup = () => {
    if (stopped) return;
    try {
      workletNode?.port.postMessage("flush");
    } catch {
      /* ignore */
    }
    stopped = true;
    try {
      sourceNode?.disconnect();
    } catch {
      /* ignore */
    }
    try {
      workletNode?.disconnect();
    } catch {
      /* ignore */
    }
    try {
      silentGain?.disconnect();
    } catch {
      /* ignore */
    }
    releaseSharedPcmGraph(graph);
  };

  try {
    await graph.moduleReady;
    if (ctx.state === "suspended") {
      await ctx.resume();
    }

    sourceNode = ctx.createMediaStreamSource(stream);
    workletNode = new AudioWorkletNode(ctx, "pcm16-worklet-processor", {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      channelCount: 1,
      processorOptions: {
        targetRate: TARGET_SAMPLE_RATE,
        chunkSamples: CHUNK_SAMPLES,
      },
    });
    silentGain = ctx.createGain();
    silentGain.gain.value = 0;

    workletNode.port.onmessage = (ev: MessageEvent<ArrayBuffer>) => {
      if (
        stopped ||
        !(ev.data instanceof ArrayBuffer) ||
        ev.data.byteLength === 0
      ) {
        return;
      }
      const samples = new Int16Array(ev.data);
      let sumSq = 0;
      for (let i = 0; i < samples.length; i++) {
        const v = samples[i] / 32768;
        sumSq += v * v;
      }
      const rms = samples.length > 0 ? Math.sqrt(sumSq / samples.length) : 0;
      onPcmBase64(arrayBufferToBase64(ev.data), rms);
    };

    sourceNode.connect(workletNode);
    workletNode.connect(silentGain);
    silentGain.connect(ctx.destination);

    return { stop: cleanup };
  } catch (err) {
    cleanup();
    throw err;
  }
}
