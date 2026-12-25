// AI-chan on the page: she floats in free places, sleeps, plays an animation now and then, and opens her window when she is
// pressed. After HKAI_AIKENSA (AssistantFloat.tsx there). Talking with her goes on when her window is closed.
// [data-keep-clear] = the camera picture and the drawing: she never covers them and never flies over them.
import { type CSSProperties, type PointerEvent as ReactPointerEvent, useCallback, useEffect, useRef, useState } from "react";

import type { AssistantTalk } from "../hooks/useAssistant";
import { useTalking } from "../hooks/useTalking";
import { talkingState } from "../assistantText";
import { translate, type Language } from "../i18n";
import { AssistantChat } from "./AssistantChat";
import { AiChan, type Mood } from "./aichan/AiChan";
import { type Action, ACTIONS } from "./aichan/actions";
import { pickAction } from "./aichan/calendar";
import { changeOutfit, getLook, outfitDue, setLook, useLook } from "./aichan/look";
import { MicrophoneIcon } from "./VoiceIcons";

type Point = { x: number; y: number };
type Box = Point & { w: number; h: number };
type Props = {
  language: Language;
  talk: AssistantTalk;
  // SAM is working: she stands still and her eye is closed.
  quiet: boolean;
  open: boolean;
  onOpen: (open: boolean) => void;
  onButton: (page: string) => void;
  // The microphone was opened or closed.
  onMicrophone: (open: boolean) => void;
};

const SIZE = 92;
const HEIGHT = SIZE * 1.2;
const NEAR = 220; // px: she does not fly away from a hand that comes to press her
const GAP = 8; // px to the edge of the window
const STEP = 18; // px between the points looked at: less than a line of text
const STAY_MS = { min: 9000, max: 18000 };
const NAP_MS = 6000; // at the start she sleeps this long
const DOZE_MS = 10 * 60 * 1000; // nobody touched the PC this long: she flies home and sleeps
const ALONE_MS = 3 * 60 * 1000; // nobody touched the PC this long: she eats, once each time she is alone
const ACT_MS = { min: 25000, max: 70000 }; // between two animations
const ROOM = 70; // px around her free of the pictures before she plays an animation
const WINDOW_MIN = { w: 320, h: 360 };
const KEY = { window: "hkai-aichan-window", place: "hkai-aichan-place" };
const byId = (id: string) => ACTIONS.find((action) => action.id === id) as Action;
const WAKE = byId("wake");
const CHANGE = byId("change");
const MEAL = byId("okonomiyaki");
const CAUGHT = byId("surprise");

function load<T>(key: string, fallback: T): T {
  try {
    return (JSON.parse(window.localStorage.getItem(key) ?? "null") as T | null) ?? fallback;
  } catch {
    return fallback;
  }
}
const save = (key: string, value: unknown) => window.localStorage.setItem(key, JSON.stringify(value));
const clamp = (value: number, max: number) => Math.round(Math.max(GAP, Math.min(value, max - GAP)));
const inside = (p: Point, w: number, h: number): Point => ({ x: clamp(p.x, window.innerWidth - w), y: clamp(p.y, window.innerHeight - h) });
// The lower right corner of the inspector is the emptiest place.
const home = () => inside({ x: window.innerWidth - SIZE - 28, y: window.innerHeight - HEIGHT - 48 }, SIZE, HEIGHT);

const BUSY = "button,a,input,textarea,select,label,table,img,canvas,svg,video,summary,progress,[role],[data-keep-clear],[data-aichan]";

/** Nothing to read or press at this point (she herself does not count, nor the grey layer behind a dialog). */
function freePoint(x: number, y: number): boolean {
  const el = document.elementsFromPoint(x, y).find((e) => !e.closest(".aichan-roam") && !e.matches(".dialog-backdrop"));
  if (!el || el.closest(BUSY)) return false;
  return ![...el.childNodes].some((node) => node.nodeType === Node.TEXT_NODE && node.textContent?.trim());
}

function freePlace(p: Point): boolean {
  for (let y = p.y - GAP + 1; y <= p.y + HEIGHT; y += STEP)
    for (let x = p.x - GAP + 1; x < p.x + SIZE + GAP; x += STEP) if (!freePoint(x, y)) return false;
  return true;
}

// Those of a page behind the open one do not count.
const pictures = () => [...document.querySelectorAll("[data-keep-clear]")].filter((e) => getComputedStyle(e).visibility !== "hidden").map((e) => e.getBoundingClientRect());

/** Does the way there cross the camera picture or the drawing? */
function freeWay(a: Point, b: Point): boolean {
  const boxes = pictures();
  for (let i = 0; i <= 20; i++) {
    const x = a.x + ((b.x - a.x) * i) / 20;
    const y = a.y + ((b.y - a.y) * i) / 20;
    if (boxes.some((r) => x < r.right && x + SIZE > r.left && y < r.bottom && y + HEIGHT > r.top)) return false;
  }
  return true;
}

/** What flies around her in an animation never comes over the pictures. */
const roomAround = (p: Point) =>
  !pictures().some((r) => p.x - ROOM < r.right && p.x + SIZE + ROOM > r.left && p.y - ROOM < r.bottom && p.y + HEIGHT + ROOM > r.top);

/** `fly`: the way there is free; else she leaves here and appears there. */
function newPlace(from: Point, far: boolean): { to: Point; fly: boolean } | null {
  let spare: Point | null = null;
  for (let i = 0; i < 160; i++) {
    // Near her, or anywhere; never a point outside moved to the edge, or she would always end in a corner.
    const p = far || i % 2
      ? { x: Math.random() * window.innerWidth, y: Math.random() * window.innerHeight }
      : { x: from.x + (Math.random() - 0.5) * 840, y: from.y + (Math.random() - 0.5) * 840 };
    const q = inside(p, SIZE, HEIGHT);
    if (Math.abs(q.x - p.x) > SIZE || Math.abs(q.y - p.y) > HEIGHT) continue;
    if (Math.hypot(q.x - from.x, q.y - from.y) < SIZE || !freePlace(q)) continue;
    if (freeWay(from, q)) return { to: q, fly: true };
    spare ??= q;
  }
  return far && spare ? { to: spare, fly: false } : null;
}

/** Drags something by the pointer; a press without a movement stays a click. */
function useDrag(start: () => Point, move: (p: Point) => void, end: (moved: boolean) => void) {
  return (event: ReactPointerEvent<HTMLElement>) => {
    if (event.button !== 0 || (event.target as HTMLElement).closest("[data-nodrag]")) return;
    const from = start();
    const { clientX, clientY } = event;
    let moved = false;
    const onMove = (ev: PointerEvent) => {
      const dx = ev.clientX - clientX;
      const dy = ev.clientY - clientY;
      if (!moved && Math.hypot(dx, dy) < 6) return;
      moved = true;
      move({ x: from.x + dx, y: from.y + dy });
    };
    const onEnd = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onEnd);
      window.removeEventListener("pointercancel", onEnd);
      end(moved);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onEnd);
    window.addEventListener("pointercancel", onEnd);
  };
}

/** Her eye follows the mouse. */
function useEye() {
  const eye = useRef<SVGGElement>(null);
  useEffect(() => {
    let frame = 0;
    const look = (event: PointerEvent) => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        const r = eye.current?.ownerSVGElement?.getBoundingClientRect();
        if (!r || !eye.current) return;
        const dx = event.clientX - (r.left + r.width / 2);
        const dy = event.clientY - (r.top + r.height * 0.44);
        const far = Math.hypot(dx, dy) || 1;
        const k = Math.min(1, far / 120) / far;
        eye.current.style.transform = `translate(${(dx * k * 6).toFixed(1)}px, ${(dy * k * 6).toFixed(1)}px)`;
      });
    };
    window.addEventListener("pointermove", look, { passive: true });
    return () => {
      window.removeEventListener("pointermove", look);
      cancelAnimationFrame(frame);
    };
  }, []);
  return eye;
}

export function AssistantFloat({ language, talk, quiet, open, onOpen, onButton, onMicrophone }: Props) {
  const [still] = useState(() => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false); // a setting of Windows
  const voice = useTalking(language, talk, () => onOpen(true));
  const last = talk.turns[talk.turns.length - 1];
  // While she reads aloud, her mouth opens only with the sound.
  const mood: Mood = quiet ? "wait" : talk.status?.state !== "ready" ? "sleep" : voice.sounding ? "talk"
    : voice.answerable ? "listen" : talk.asking ? (last?.text && !voice.reading ? "talk" : "think") : voice.phase === "question" ? "listen" : "idle";

  useEffect(() => onMicrophone(voice.on), [voice.on]);
  useEffect(() => () => onMicrophone(false), []);

  return open ? (
    <ChatWindow>
      {(onDrag) => (
        <AssistantChat language={language} talk={talk} voice={voice} mood={mood} onDrag={onDrag} onButton={onButton}
          onClose={() => { voice.forgetNotice(); onOpen(false); }} />
      )}
    </ChatWindow>
  ) : (
    <Roaming mood={mood} still={still || mood === "sleep"} label={translate(language, "aiOpen")} onClick={() => onOpen(true)}>
      {voice.on ? (
        <button type="button" className="aichan-microphone" data-waits={voice.phase === "name" || undefined} aria-label={translate(language, "aiMicrophoneClose")}
          title={`${translate(language, talkingState(voice))} / ${translate(language, "aiMicrophoneClose")}`} onClick={voice.pressMicrophone}><MicrophoneIcon size={18} /></button>
      ) : null}
    </Roaming>
  );
}

function Roaming({ mood, still, label, onClick, children }: { mood: Mood; still: boolean; label: string; onClick: () => void; children: React.ReactNode }) {
  const look = useLook();
  // Asleep (the start, or nobody at the PC): at home; else where she was.
  const [at, setAt] = useState<Point>(() => (getLook().phase === "awake" ? inside(load<Point>(KEY.place, home()), SIZE, HEIGHT) : home()));
  const [act, setAct] = useState<Action | null>(null);
  const acting = useRef<Action | null>(null);
  acting.current = act;
  const [flyMs, setFlyMs] = useState(0);
  const [gone, setGone] = useState(false); // for a moment: she changes her place without flying
  const [lean, setLean] = useState(0); // degrees: she bends into the direction she flies to
  const [away, setAway] = useState(false); // no free place now: only the button at the top is left
  const here = useRef(at);
  const dragged = useRef(false);
  const button = useRef<HTMLDivElement>(null);
  const mouse = useRef<Point>({ x: -9999, y: -9999 });
  const next = useRef(0);
  const nextAct = useRef(Date.now() + 15000);
  const lastSeen = useRef(Date.now()); // somebody moved the mouse or typed
  const ate = useRef(0); // the lastSeen of her last meal
  const timers = useRef(new Set<number>());
  const eye = useEye();
  const stop = mood === "wait";
  const flying = flyMs > 0;

  const later = useCallback((what: () => void, ms: number) => {
    const timer = window.setTimeout(() => {
      timers.current.delete(timer);
      what();
    }, ms);
    timers.current.add(timer);
  }, []);
  useEffect(() => () => timers.current.forEach((timer) => window.clearTimeout(timer)), []);

  const go = useCallback((to: Point, ms: number) => {
    setLean(ms ? Math.max(-16, Math.min(16, (to.x - here.current.x) / 14)) : 0);
    here.current = to;
    setFlyMs(ms);
    setAt(to);
    save(KEY.place, to);
  }, []);
  useEffect(() => {
    if (!flyMs) return;
    const upright = window.setTimeout(() => setLean(0), flyMs * 0.6); // before she arrives
    const arrived = window.setTimeout(() => setFlyMs(0), flyMs);
    return () => {
      window.clearTimeout(upright);
      window.clearTimeout(arrived);
    };
  }, [at, flyMs]);

  const play = useCallback((action: Action, then?: () => void) => {
    setAct(action);
    later(() => {
      setAct((now) => (now === action ? null : now));
      then?.();
    }, action.ms);
  }, [later]);

  // ---- asleep, waking up, an animation now and then, another outfit, asleep again ----
  const wake = useCallback((dressAgain: boolean) => {
    if (getLook().phase !== "nap") return;
    if (dressAgain) changeOutfit(); // after a long sleep another outfit
    setLook({ phase: "wake" });
    play(WAKE, () => {
      setLook({ phase: "awake", woke: true });
      next.current = 0; // and off she flies
      nextAct.current = Date.now() + 15000;
    });
  }, [play]);
  useEffect(() => {
    // Her window was opened while she woke up: that is over.
    if (getLook().phase === "wake") setLook({ phase: "awake", woke: true });
    const seen = (event: Event) => {
      lastSeen.current = Date.now();
      if (acting.current === MEAL) play(CAUGHT); // somebody came: the plate is gone at once
      if (event instanceof MouseEvent) mouse.current = { x: event.clientX, y: event.clientY };
    };
    const names = ["pointermove", "pointerdown", "keydown"] as const;
    for (const name of names) window.addEventListener(name, seen, { passive: true, capture: true });
    return () => names.forEach((name) => window.removeEventListener(name, seen, { capture: true }));
  }, [play]);
  useEffect(() => {
    if (look.phase !== "nap" || stop || mood === "sleep") return;
    const since = Date.now();
    if (mood !== "idle") return wake(false); // she is asked something
    const first = !getLook().woke; // the sleep since the window opened
    const timer = window.setInterval(() => {
      // At the start she sleeps a while whatever happens; later somebody coming wakes her.
      if (first ? Date.now() > since + NAP_MS : lastSeen.current > since + 1000) wake(!first);
    }, 500);
    return () => window.clearInterval(timer);
  }, [look.phase, stop, mood, wake]);
  useEffect(() => {
    if (mood !== "idle") setAct((action) => (action === WAKE ? action : null)); // SAM or a question: no animation
  }, [mood]);
  useEffect(() => {
    if (look.phase !== "awake" || stop) return;
    const timer = window.setInterval(() => {
      if (acting.current || flying || dragged.current || document.hidden || mood !== "idle") return;
      if (Date.now() - lastSeen.current > DOZE_MS) { // nobody here: home, to sleep
        const to = home();
        const from = here.current;
        const ms = !still && freeWay(from, to) ? Math.round(Math.min(6500, 1300 + Math.hypot(to.x - from.x, to.y - from.y) * 6)) : 0;
        if (!still) go(to, ms);
        later(() => setLook({ phase: "nap" }), ms + 400);
      } else if (outfitDue()) {
        play(CHANGE);
        later(() => changeOutfit(), CHANGE.ms * 0.45);
      } else if (!still && Date.now() - lastSeen.current > ALONE_MS && ate.current !== lastSeen.current && roomAround(here.current)) {
        ate.current = lastSeen.current;
        nextAct.current = Date.now() + MEAL.ms + ACT_MS.min;
        play(MEAL);
      } else if (!still && Date.now() >= nextAct.current && roomAround(here.current)) {
        nextAct.current = Date.now() + ACT_MS.min + Math.random() * (ACT_MS.max - ACT_MS.min);
        play(pickAction(ACTIONS, new Date()));
      }
    }, 2000);
    return () => window.clearInterval(timer);
  }, [look.phase, stop, flying, still, mood, play, go, later]);

  // ---- where she is ----
  useEffect(() => {
    const onResize = () => go(inside(here.current, SIZE, HEIGHT), 0);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [go]);
  useEffect(() => {
    if (stop) { // SAM works: not a single movement, also not the rest of a flight
      const r = button.current?.getBoundingClientRect();
      if (r && r.width) go({ x: r.x, y: r.y }, 0);
      return;
    }
    let last = 0;
    const roam = () => {
      if (dragged.current || document.hidden || Date.now() < last) return;
      const from = here.current;
      const inTheWay = !freePlace(from);
      if (!inTheWay) setAway(false);
      if (!inTheWay && (getLook().phase !== "awake" || acting.current)) return; // asleep, waking up, or in an animation
      const near = Math.hypot(mouse.current.x - from.x - SIZE / 2, mouse.current.y - from.y - HEIGHT / 2) < NEAR;
      if (!inTheWay && (still || near || Date.now() < next.current)) return;
      const found = newPlace(from, inTheWay);
      const to = found?.to ?? (inTheWay && freePlace(home()) ? home() : null);
      setAway(inTheWay && !to);
      next.current = Date.now() + STAY_MS.min + Math.random() * (STAY_MS.max - STAY_MS.min);
      if (!to || (to.x === from.x && to.y === from.y)) return;
      if (!found?.fly) {
        last = Date.now() + 500;
        setGone(true);
        later(() => {
          go(to, 0);
          setGone(false);
        }, 220);
        return;
      }
      const ms = Math.round(Math.min(6500, 1300 + Math.hypot(to.x - from.x, to.y - from.y) * (inTheWay ? 1.5 : 6)));
      last = Date.now() + ms;
      go(to, ms);
    };
    const first = window.setTimeout(roam, 250); // what was opened is drawn first
    const timer = window.setInterval(roam, 1500);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(timer);
    };
  }, [still, stop, go, later]);

  const onPointerDown = useDrag(
    () => here.current,
    (to) => {
      dragged.current = true;
      go(inside(to, SIZE, HEIGHT), 0);
    },
    () => {
      next.current = Date.now() + STAY_MS.max;
      window.setTimeout(() => (dragged.current = false)); // after the click event of this press
    },
  );
  return (
    <div ref={button} className="aichan-roam" data-fly={flying || undefined} data-gone={gone || undefined}
      style={{
        "--lean": `${lean.toFixed(1)}deg`, transform: `translate(${at.x}px, ${at.y}px)`, visibility: away ? "hidden" : undefined,
        transition: flyMs ? `transform ${flyMs}ms cubic-bezier(.45,.05,.35,1)` : undefined,
      } as CSSProperties}>
      <button type="button" className="aichan-press" title={label} aria-label={label} onPointerDown={onPointerDown}
        onClick={() => { if (!dragged.current) onClick(); }}>
        <AiChan size={SIZE} mood={mood} eye={eye} outfit={look.outfit} action={act} phase={look.phase === "nap" ? "nap" : null} />
      </button>
      {children}
    </div>
  );
}

function fit(box: Box): Box {
  const w = Math.max(WINDOW_MIN.w, Math.min(box.w, window.innerWidth - 2 * GAP));
  const h = Math.max(WINDOW_MIN.h, Math.min(box.h, window.innerHeight - 2 * GAP));
  return { ...inside(box.x < 0 ? { x: window.innerWidth - w - 20, y: window.innerHeight - h - 44 } : box, w, h), w, h };
}

/** Moved by its title, sized by its corner; both are kept. */
function ChatWindow({ children }: { children: (onDrag: (event: ReactPointerEvent<HTMLElement>) => void) => React.ReactNode }) {
  const [box, setBox] = useState<Box>(() => fit(load(KEY.window, { x: -1, y: -1, w: 390, h: 560 })));
  const now = useRef(box);
  now.current = box;
  const el = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onResize = () => setBox((old) => fit(old));
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  useEffect(() => {
    if (!el.current || typeof ResizeObserver === "undefined") return;
    const seen = new ResizeObserver(() => { // its corner was pulled
      const w = el.current?.offsetWidth ?? 0;
      const h = el.current?.offsetHeight ?? 0;
      if (!w || (w === now.current.w && h === now.current.h)) return;
      const next = { ...now.current, w, h };
      setBox(next);
      save(KEY.window, next);
    });
    seen.observe(el.current);
    return () => seen.disconnect();
  }, []);
  const onDrag = useDrag(
    () => now.current,
    (p) => setBox((old) => ({ ...old, ...inside(p, old.w, old.h) })),
    (moved) => moved && save(KEY.window, now.current),
  );
  return (
    <div ref={el} className="aichan-window" data-aichan
      style={{ left: box.x, top: box.y, width: box.w, height: box.h, minWidth: WINDOW_MIN.w, minHeight: WINDOW_MIN.h }}>
      {children(onDrag)}
    </div>
  );
}
