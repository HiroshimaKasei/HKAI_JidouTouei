// The speaker of the PC for AI-chan: one sound at a time. While it plays, her mouth follows the loudness of the voice
// (every .aichan-mouth on the screen). After HKAI_AIKENSA (voicePlayer.ts there); here SAM does not stop the voice.
import { useSyncExternalStore } from "react";

const LOUD = 0.09; // loudness (RMS) of an open vowel: the mouth is wide open
const SHUT = 0.14; // part of its height a closed mouth keeps

let out: { ctx: AudioContext; meter: AnalyserNode } | null = null;
let stopNow: (() => void) | null = null;
let sounding = false;
let over: ReturnType<typeof setTimeout> | undefined;
const watchers = new Set<() => void>();

function getOut() {
  if (out) return out;
  const ctx = new AudioContext();
  const meter = ctx.createAnalyser();
  meter.fftSize = 1024;
  meter.connect(ctx.destination);
  return (out = { ctx, meter });
}

function tell(on: boolean) {
  sounding = on;
  watchers.forEach((watcher) => watcher());
}

function setSounding(on: boolean) {
  clearTimeout(over);
  if (on === sounding) return;
  if (on) {
    tell(true);
    moveMouth();
    return;
  }
  over = setTimeout(() => { // between two sentences her mouth is only shut
    tell(false);
    for (const mouth of document.querySelectorAll<SVGElement>(".aichan-mouth")) mouth.removeAttribute("style");
  }, 300);
}

function moveMouth() {
  if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
  const { meter } = getOut();
  const wave = new Float32Array(meter.fftSize);
  let open = 0;
  const frame = () => {
    if (!sounding) return;
    meter.getFloatTimeDomainData(wave);
    const level = Math.min(1, Math.sqrt(wave.reduce((sum, v) => sum + v * v, 0) / wave.length) / LOUD);
    open += (level - open) * (level > open ? 0.6 : 0.3); // opens quickly, closes a little slower
    const shape = `scale(${(0.8 + open * 0.2).toFixed(2)}, ${(SHUT + open * (1 - SHUT)).toFixed(2)})`;
    for (const mouth of document.querySelectorAll<SVGElement>(".aichan-mouth")) {
      mouth.style.animation = "none";
      mouth.style.transform = shape;
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

/** Needs a click or a key press on the page before the first sound (a rule of browsers). */
export async function wakeSpeaker(): Promise<void> {
  await getOut().ctx.resume();
}

/** Plays a WAV; resolves when it is over or was stopped. `cut`: not needed any more, also while it is still being read. */
export async function playVoice(wav: ArrayBuffer, cut?: AbortSignal): Promise<void> {
  const { ctx, meter } = getOut();
  const sound = await ctx.decodeAudioData(wav);
  if (cut?.aborted) return;
  stopVoice();
  void wakeSpeaker().catch(() => undefined);
  await new Promise<void>((resolve) => {
    const source = ctx.createBufferSource();
    const end = () => {
      if (stopNow !== end) return;
      stopNow = null;
      clearTimeout(timer);
      source.onended = null;
      source.stop();
      source.disconnect();
      setSounding(false);
      resolve();
    };
    const timer = setTimeout(end, sound.duration * 1000 + 3000); // a PC without a speaker may never tell that the sound is over
    stopNow = end;
    source.buffer = sound;
    source.connect(meter);
    source.onended = end;
    source.start();
    setSounding(true);
  });
}

export const stopVoice = () => stopNow?.();

const watch = (watcher: () => void) => {
  watchers.add(watcher);
  return () => { watchers.delete(watcher); };
};
/** A sound of hers is heard now. */
export const useSounding = () => useSyncExternalStore(watch, () => sounding);
