import type { ReplayEvent } from "../../data/types";
import { killLines } from "../../data/insights";

export function KillLines({ events, time }: { events: ReplayEvent[]; time: number }) {
  return <g className="oh-kill-lines" aria-label="Kill lines from replay events">
    {killLines(events, time).map((item, index) => {
      const endX = item.end[0] * 1000;
      const endY = item.end[1] * 1000;
      const startX = item.start?.[0] ? item.start[0] * 1000 : 0;
      const startY = item.start?.[1] ? item.start[1] * 1000 : 0;
      const color = item.operator ? "operator" : "other";
      return <g key={`${item.time}-${index}`} className={`oh-kill-line is-${color}`}>
        {item.start && <><defs><linearGradient id={`oh-kill-gradient-${index}`}><stop offset="0%" stopColor="currentColor" stopOpacity="0" /><stop offset="100%" stopColor="currentColor" stopOpacity=".95" /></linearGradient></defs><line x1={startX} y1={startY} x2={endX} y2={endY} stroke={`url(#oh-kill-gradient-${index})`} /></>}
        <polygon points={`${endX},${endY - 8} ${endX + 8},${endY} ${endX},${endY + 8} ${endX - 8},${endY}`} />
      </g>;
    })}
  </g>;
}