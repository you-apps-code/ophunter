import { useEffect, useRef, useState } from "react";
import type { MapDocument, Replay } from "../data/types";
import { positionAt } from "../replay";

interface ReplayPlayerProps {
  map: MapDocument;
  replay: Replay;
}

function clock(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${Math.floor(seconds % 60).toString().padStart(2, "0")}`;
}

export function ReplayPlayer({ map, replay }: ReplayPlayerProps) {
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [speed, setSpeed] = useState(1);
  const timeRef = useRef(time);

  useEffect(() => {
    timeRef.current = time;
  }, [time]);

  useEffect(() => {
    setPlaying(false);
    setTime(0);
    timeRef.current = 0;
  }, [replay]);

  useEffect(() => {
    if (!playing) return;
    let frame = 0;
    let previous = 0;
    let elapsed = timeRef.current;
    const tick = (now: number) => {
      if (previous !== 0) elapsed += ((now - previous) / 1000) * speed;
      previous = now;
      const next = Math.min(elapsed, replay.duration);
      timeRef.current = next;
      setTime(next);
      if (next >= replay.duration) {
        setPlaying(false);
      } else {
        frame = requestAnimationFrame(tick);
      }
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [playing, replay, speed]);

  const players = new Map(replay.players.map((player) => [player.player_id, player]));
  const playerPositions = replay.tracks.flatMap((track) => {
    const player = players.get(track.player_id);
    const point = positionAt(track.samples, time);
    if (!player || !point || (track.death_t !== null && time >= track.death_t)) return [];
    return [{ player, point }];
  });

  return (
    <section className="replay-panel" aria-labelledby="replay-title">
      <div className="panel-heading">
        <div>
          <p className="eyebrow">Round review</p>
          <h2 id="replay-title">{replay.series_id} · Round {replay.number}</h2>
        </div>
        <span className="replay-clock">{clock(time)} / {clock(replay.duration)}</span>
      </div>
      <svg
        aria-label={`${map.map_name} replay at ${clock(time)}`}
        className="replay-svg"
        role="img"
        viewBox="0 0 1000 1000"
      >
        <rect className="map-background" height="1000" width="1000" />
        {map.minimap && (
          <image height="1000" href={`/data/${map.minimap}`} preserveAspectRatio="xMidYMid meet" width="1000" />
        )}
        {playerPositions.map(({ player, point }) => (
          <g key={player.player_id}>
            <circle
              className={player.operator_after_buy ? "replay-dot operator-dot" : `replay-dot ${player.side}`}
              cx={point.u * 1000}
              cy={point.v * 1000}
              r={player.operator_after_buy ? 19 : 13}
            />
            <text className="replay-label" x={point.u * 1000 + 18} y={point.v * 1000 - 14}>
              {player.name}
            </text>
          </g>
        ))}
        {replay.events.filter((event) => event.at).map((event, index) => (
          <circle
            className="event-dot"
            cx={(event.at?.[0] ?? 0) * 1000}
            cy={(event.at?.[1] ?? 0) * 1000}
            key={`${event.kind}-${event.t}-${index}`}
            r="24"
          />
        ))}
      </svg>
      <div className="replay-controls">
        <button className="button button-primary" onClick={() => setPlaying((value) => !value)} type="button">
          {playing ? "Pause" : "Play"}
        </button>
        <label className="speed-control">
          Speed
          <select aria-label="Replay speed" onChange={(event) => setSpeed(Number(event.target.value))} value={speed}>
            <option value={0.5}>0.5×</option>
            <option value={1}>1×</option>
            <option value={2}>2×</option>
          </select>
        </label>
        <label className="sr-only" htmlFor="replay-time">Replay position</label>
        <input
          aria-label="Replay position"
          id="replay-time"
          max={replay.duration}
          min="0"
          onChange={(event) => setTime(Number(event.target.value))}
          step="0.1"
          type="range"
          value={time}
        />
        <output>{clock(time)}</output>
      </div>
      <ul className="event-list" aria-label="Round events">
        {replay.events.map((event, index) => (
          <li key={`${event.kind}-${event.t}-${index}`}>
            <time>{clock(event.t)}</time> {event.kind.replaceAll("_", " ")}
            {event.zone ? ` · ${event.zone}` : ""}
          </li>
        ))}
        {replay.events.length === 0 && <li>No recorded events in this sample round.</li>}
      </ul>
    </section>
  );
}