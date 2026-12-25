// The microphone, cut into sentences: a sentence begins when somebody speaks louder than the noise of the room and ends
// after a short silence. Nothing is recorded: each sentence goes to the program on this PC and is gone.
// After HKAI_AIKENSA (useMicrophone.ts there).
import { useCallback, useEffect, useRef } from "react";

const RATE = 16000; // what Whisper needs
const FRAME = 320; // samples: 20 ms
const BEFORE = 15; // frames kept from before the first loud one: 0.3 s, the start of a word is quiet
const SILENCE = 40; // frames: 0.8 s end a sentence
const LOUD = 8; // frames of voice a sentence needs at least
const LONGEST = 600; // frames: 12 s
const NOISE = { start: 0.004, over: 2.6, least: 0.006 }; // a voice is so much louder than the room

const WORKLET = `registerProcessor("hkai-mic", class extends AudioWorkletProcessor {
  constructor() { super(); this.buf = new Float32Array(${FRAME}); this.n = 0; }
  process(inputs) {
    const x = inputs[0][0];
    if (x) for (let i = 0; i < x.length; i++) {
      this.buf[this.n++] = x[i];
      if (this.n === ${FRAME}) { this.port.postMessage(this.buf.slice()); this.n = 0; }
    }
    return true;
  }
});`;

/** Cuts a stream of frames into sentences (16 bit sound). */
export function sentenceCutter(done: (sound: ArrayBuffer) => void) {
  let floor = NOISE.start;
  let before: Float32Array[] = [];
  let taken: Float32Array[] = [];
  let loud = 0;
  let quiet = 0;
  const reset = () => {
    before = [];
    taken = [];
    loud = quiet = 0;
  };
  const feed = (frame: Float32Array) => {
    let sum = 0;
    for (const v of frame) sum += v * v;
    const level = Math.sqrt(sum / frame.length);
    const voice = level > Math.max(NOISE.least, floor * NOISE.over);
    // The room: falls quickly, rises slowly, also during a sentence (a machine that starts up would else never end it).
    floor += (level - floor) * (level < floor ? 0.1 : voice ? 0.002 : 0.02);
    if (!taken.length) {
      before.push(frame);
      if (before.length > BEFORE) before.shift();
      if (!voice) return;
      taken = before;
      before = [];
    } else taken.push(frame);
    loud += voice ? 1 : 0;
    quiet = voice ? 0 : quiet + 1;
    if (quiet < SILENCE && taken.length < LONGEST) return;
    const frames = taken;
    const enough = loud >= LOUD;
    reset();
    if (!enough) return;
    const out = new Int16Array(frames.length * FRAME);
    frames.forEach((f, i) => f.forEach((v, k) => (out[i * FRAME + k] = Math.max(-1, Math.min(1, v)) * 32767)));
    done(out.buffer);
  };
  return { feed, reset, talking: () => loud >= LOUD };
}

type Used = { stream: MediaStream; ctx: AudioContext; cutter: ReturnType<typeof sentenceCutter> };
const stopTracks = (stream: MediaStream) => stream.getTracks().forEach((track) => track.stop());

/** `open` asks for the microphone: it throws when that is refused or there is none, and gives false when it was closed
 * meanwhile. `deaf`: she speaks now, hear nothing. `forget`: drop what is being said. `onLost`: it was pulled out. */
export function useMicrophone(onSentence: (sound: ArrayBuffer) => void, onLost: () => void) {
  const used = useRef<Used | null>(null);
  const run = useRef(0); // counts up with every opening and closing: a late answer of the browser opens nothing
  const deaf = useRef(false);
  const told = useRef({ onSentence, onLost });
  told.current = { onSentence, onLost };

  const close = useCallback(() => {
    run.current++;
    const now = used.current;
    used.current = null;
    if (!now) return;
    stopTracks(now.stream);
    void now.ctx.close().catch(() => undefined);
  }, []);
  const open = useCallback(async () => {
    close();
    const mine = run.current;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      if (mine !== run.current) {
        stopTracks(stream);
        return false;
      }
      const cutter = sentenceCutter((sound) => told.current.onSentence(sound));
      let ctx: AudioContext;
      try {
        ctx = new AudioContext({ sampleRate: RATE });
      } catch (err) {
        stopTracks(stream);
        throw err;
      }
      used.current = { stream, ctx, cutter };
      for (const track of stream.getTracks()) track.onended = () => { if (mine === run.current) told.current.onLost(); };
      const url = URL.createObjectURL(new Blob([WORKLET], { type: "text/javascript" }));
      await ctx.audioWorklet.addModule(url).finally(() => URL.revokeObjectURL(url));
      if (mine !== run.current) return false;
      const node = new AudioWorkletNode(ctx, "hkai-mic");
      node.port.onmessage = (event: MessageEvent<Float32Array>) => (deaf.current ? cutter.reset() : cutter.feed(event.data));
      ctx.createMediaStreamSource(stream).connect(node);
      await ctx.resume();
      return mine === run.current;
    } catch (err) {
      if (mine !== run.current) return false;
      close();
      throw err;
    }
  }, [close]);
  const talking = useCallback(() => used.current?.cutter.talking() ?? false, []);
  const forget = useCallback(() => used.current?.cutter.reset(), []);
  useEffect(() => close, [close]);
  return { open, close, deaf, talking, forget };
}
