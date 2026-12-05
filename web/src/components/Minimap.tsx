import type { MapDocument, OpeningPhase } from "../data/types";

interface MinimapProps {
  map: MapDocument;
  opening: OpeningPhase[];
  selectedPhase: string;
  onSelectPhase(phase: string): void;
}

export function Minimap({ map, opening, selectedPhase, onSelectPhase }: MinimapProps) {
  const markers = opening.map((phase, index) => {
    const zone = phase.zones[0];
    const callout = zone ? map.callouts.find((item) => item.name === zone.name) : undefined;
    return callout ? { phase, zone, callout, index } : null;
  }).filter((marker) => marker !== null);
  const line = markers.map(({ callout }) => `${callout.u * 1000},${callout.v * 1000}`).join(" ");

  return (
    <section className="map-panel" aria-labelledby="map-title">
      <div className="panel-heading">
        <div>
          <p className="eyebrow">P1 · Opening positions</p>
          <h2 id="map-title">Where the Operator starts</h2>
        </div>
        <span className="map-caption">By round phase</span>
      </div>
      <nav className="phase-tabs" aria-label="Round phase">
        {opening.map((item) => (
          <button
            aria-pressed={selectedPhase === item.phase}
            className="phase-tab"
            key={item.phase}
            onClick={() => onSelectPhase(item.phase)}
            type="button"
          >
            {item.phase}
          </button>
        ))}
      </nav>
      <svg
        aria-labelledby="minimap-svg-title minimap-svg-desc"
        className="minimap-svg"
        role="img"
        viewBox="0 0 1000 1000"
      >
        <title id="minimap-svg-title">{map.map_name} Operator opening positions</title>
        <desc id="minimap-svg-desc">
          Numbered callouts show the most common opening zone during each round phase.
        </desc>
        <rect className="map-background" height="1000" width="1000" />
        {map.minimap && (
          <image
            height="1000"
            href={`/data/${map.minimap}`}
            preserveAspectRatio="xMidYMid meet"
            width="1000"
          />
        )}
        {!map.minimap && (
          <g className="map-grid" aria-hidden="true">
            {[200, 400, 600, 800].map((point) => (
              <g key={point}>
                <line x1={point} x2={point} y1="0" y2="1000" />
                <line x1="0" x2="1000" y1={point} y2={point} />
              </g>
            ))}
          </g>
        )}
        {markers.length > 1 && <polyline className="phase-path" points={line} />}
        {markers.map(({ phase, zone, callout, index }) => (
          <g
            className={phase.phase === selectedPhase ? "phase-marker selected" : "phase-marker"}
            key={phase.phase}
          >
            <circle cx={callout.u * 1000} cy={callout.v * 1000} r="25" />
            <text dominantBaseline="central" textAnchor="middle" x={callout.u * 1000} y={callout.v * 1000}>
              {index + 1}
            </text>
            <text className="map-label" x={callout.u * 1000 + 34} y={callout.v * 1000 - 20}>
              {zone.name}
            </text>
          </g>
        ))}
      </svg>
      <div className="phase-summary" aria-live="polite">
        {opening.filter((item) => item.phase === selectedPhase).map((item) => {
          const top = item.zones[0];
          return top ? (
            <p key={item.phase}>
              <strong>{top.name}</strong>
              <span>{top.share.count}/{top.share.total} rounds · {top.share.matches} matches</span>
              <span className={`sample-badge sample-${top.share.level}`}>{top.share.level} sample</span>
            </p>
          ) : <p key={item.phase}>No mapped positions in this phase.</p>;
        })}
        {markers.length === 0 && <p>No callout positions are available for this phase.</p>}
      </div>
      <p className="map-note">Positions are approximate callout locations; view direction is not inferred.</p>
    </section>
  );
}