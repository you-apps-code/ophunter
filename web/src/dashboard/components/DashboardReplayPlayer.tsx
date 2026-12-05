import { useEffect, useRef, useState } from "react";
import type { MapDocument, Replay } from "../../data/types";
import { mapCrop } from "../../data/insights";
import { positionAt } from "../../replay";
import { KillLines } from "./KillLines";
import { useMinimapBounds } from "./useMinimapBounds";

function clock(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${Math.floor(seconds % 60).toString().padStart(2, "0")}`;
}

export function DashboardReplayPlayer({ map, replay }: { map: MapDocument; replay: Replay }) {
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
      if (next >= replay.duration) setPlaying(false);
      else frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [playing, replay, speed]);

  const players = new Map(replay.players.map((player) => [player.player_id, player]));
  const imageBounds = useMinimapBounds(map.minimap);
  const crop = mapCrop(map.callouts, 0.03, imageBounds ?? undefined);
  const playerPositions = replay.tracks.flatMap((track) => {
    const player = players.get(track.player_id);
    const point = positionAt(track.samples, time);
    if (!player || !point || (track.death_t !== null && time >= track.death_t)) return [];
    return [{ player, point }];
  });

  return <section className="oh-replay-player" aria-labelledby="dashboard-replay-title">
    <div className="panel-heading"><div><p className="oh-kicker">ROUND REPLAY</p><h2 id="dashboard-replay-title">R{replay.number} · VS {replay.players.find((player) => player.side === "attacker")?.team_name ?? replay.series_id}</h2></div><span className="oh-replay-clock">{clock(time)} / {clock(replay.duration)}</span></div>
    <svg aria-label={`${map.map_name} replay at ${clock(time)}`} className="oh-replay-svg" role="img" viewBox={`${crop.x * 1000} ${crop.y * 1000} ${crop.width * 1000} ${crop.height * 1000}`}>
      <rect className="map-background" x={crop.x * 1000} y={crop.y * 1000} width={crop.width * 1000} height={crop.height * 1000} />
      {map.minimap && <image height="1000" href={`/data/${map.minimap}`} preserveAspectRatio="xMidYMid meet" width="1000" />}
      <KillLines events={replay.events} time={time} />
      {playerPositions.map(({ player, point }) => <g key={player.player_id}>
        {player.side === "attacker" && !player.operator_after_buy
          ? <rect className="replay-dot attacker" height="26" rx="2" width="26" x={point.u * 1000 - 13} y={point.v * 1000 - 13} />
          : <circle className={`replay-dot ${player.operator_after_buy ? "operator-dot" : player.side}`} cx={point.u * 1000} cy={point.v * 1000} r={player.operator_after_buy ? 19 : 13} />}
        <text className="replay-label" x={point.u * 1000 + 18} y={point.v * 1000 - 14}>{player.operator_after_buy ? "OP" : player.name}</text>
      </g>)}
      {replay.events.filter((event) => event.at && event.t <= time).map((event, index) => <circle className={`event-dot${event.detail === "operator" ? " is-operator" : ""}`} cx={(event.at?.[0] ?? 0) * 1000} cy={(event.at?.[1] ?? 0) * 1000} key={`${event.kind}-${event.t}-${index}`} r="24" />)}
    </svg>
    <p className="oh-replay-legend"><span className="is-op">Op kill</span> / <span className="is-other">Other kill</span> · Line from shooter to victim, from the replay events</p>
    <div className="oh-replay-controls">
      <button className="oh-button oh-button-primary" onClick={() => setPlaying((value) => !value)} type="button">{playing ? "Pause" : "Play"}</button>
      <label className="oh-speed-control">Speed<select aria-label="Replay speed" onChange={(event) => setSpeed(Number(event.target.value))} value={speed}><option value={0.5}>0.5×</option><option value={1}>1×</option><option value={2}>2×</option></select></label>
      <label className="sr-only" htmlFor="dashboard-replay-time">Replay position</label>
      <input aria-label="Replay position" id="dashboard-replay-time" list="dashboard-replay-event-marks" max={replay.duration} min="0" onChange={(event) => setTime(Number(event.target.value))} step="0.1" type="range" value={time} />
      <datalist id="dashboard-replay-event-marks">{replay.events.map((event, index) => <option key={`${event.kind}-${event.t}-${index}`} value={event.t} />)}</datalist>
      <output>{clock(time)}</output>
    </div>
    <ul className="oh-event-list" aria-label="Round events">{replay.events.map((event, index) => <li className={`${event.t > time ? "is-future " : ""}${event.kind === "kill" && event.detail === "operator" ? "is-operator" : event.kind === "kill" ? "is-kill" : event.kind === "plant" ? "is-economy" : ""}`} key={`${event.kind}-${event.t}-${index}`}><time>{clock(event.t)}</time> {event.kind.replaceAll("_", " ")}{event.zone ? ` · ${event.zone}` : ""}</li>)}{replay.events.length === 0 && <li>No recorded events in this sample round.</li>}</ul>
  </section>;
}