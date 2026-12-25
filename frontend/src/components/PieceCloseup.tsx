import type { DailyCloseup, DailyEntry } from "../api";
import { translate, type Language } from "../i18n";

type Props = { language: Language; closeup: DailyCloseup; tone: "ok" | "ng" | "plain"; used: DailyEntry["used"]; side: string; other: string; onLoad?: () => void };

// The measured piece with the lines that were fitted to its sides, to see whether they lie on them. The side that
// counts is drawn thick, the other one thin.
export function PieceCloseup({ language, closeup, tone, used, side, other, onLoad }: Props) {
  const [w, h] = closeup.size;
  const [a, b, c, d] = closeup.corners;
  const wide = used === "width";
  const text = Math.max(w, h) / 18;
  const middle = (p: [number, number], q: [number, number]): [number, number] => [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
  const top = middle(a, b);
  const right = middle(b, c);
  const counts = wide ? [[a, b], [d, c]] : [[b, c], [a, d]];
  return (
    <div className={`piece-closeup ${tone}`} data-keep-clear>
      <img src={`data:image/jpeg;base64,${closeup.jpeg}`} alt={translate(language, "dailyCloseup")} onLoad={onLoad} />
      <svg viewBox={`0 0 ${w} ${h}`} aria-hidden="true">
        <polygon points={[a, b, c, d].map((p) => p.join(",")).join(" ")} />
        {counts.map(([p, q]) => <line key={p.join()} x1={p[0]} y1={p[1]} x2={q[0]} y2={q[1]} />)}
        <text className={wide ? undefined : "other"} x={top[0]} y={top[1] - text * 0.7} fontSize={wide ? text : text * 0.75} textAnchor="middle">{wide ? side : other}</text>
        {/* Inside: beside the piece there is not always room for it. */}
        <text className={wide ? "other" : undefined} x={right[0] - text * 0.5} y={right[1]} fontSize={wide ? text * 0.75 : text} textAnchor="end" dominantBaseline="middle">{wide ? other : side}</text>
      </svg>
    </div>
  );
}
