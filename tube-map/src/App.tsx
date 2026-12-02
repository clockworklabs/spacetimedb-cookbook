import { useEffect, useRef, useState } from "react";
import { useSpacetimeDB, useTable } from "spacetimedb/react";
import { fromHash, toHash } from "./bookmark";
import { LINES, lineColour, lineName } from "./lines";
import { tables } from "./module_bindings";
import { createScene, type Facts, type Scene } from "./scene";

// The most stops or trains to list in the panel about what was clicked.
const LONGEST_LIST = 8;

// "3 min", as the platform indicators have it.
function timeAway(seconds: number): string {
  return seconds < 30 ? "due" : `${Math.round(seconds / 60)} min`;
}

function App() {
  const { isActive } = useSpacetimeDB();
  const [stations] = useTable(tables.station);
  const [trackSegments] = useTable(tables.trackSegment);
  const [trains] = useTable(tables.train);

  const mapRef = useRef<HTMLDivElement>(null);
  const tooltipRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<Scene>();
  const [hiddenLines, setHiddenLines] = useState<ReadonlySet<string>>(
    new Set(),
  );
  const [selected, setSelected] = useState<Facts>();

  useEffect(() => {
    const tooltip = tooltipRef.current!;
    const scene = createScene(mapRef.current!, {
      onHover(hover, x, y) {
        // Straight to the DOM: this fires on every mouse move.
        tooltip.style.display = hover ? "block" : "none";
        if (!hover) return;
        tooltip.style.left = `${x}px`;
        tooltip.style.top = `${y}px`;
        const title = document.createElement("strong");
        title.textContent = hover.title;
        const lines = hover.lines.map((text) => {
          const line = document.createElement("div");
          line.textContent = text;
          return line;
        });
        tooltip.replaceChildren(title, ...lines);
      },
      onSelect: setSelected,
      onPick(selection) {
        // Into the address bar, where it can be bookmarked. Clearing it
        // properly, rather than leaving a bare "#", takes pushState.
        const hash = toHash(selection);
        if (hash === window.location.hash) return;
        if (hash) window.location.hash = hash;
        else
          window.history.pushState(
            null,
            "",
            window.location.pathname + window.location.search,
          );
      },
    });
    sceneRef.current = scene;

    // And back out of it: on arrival, and when the viewer goes back or
    // forward, or edits it.
    const followAddress = () => scene.select(fromHash(window.location.hash));
    if (fromHash(window.location.hash)) followAddress();
    window.addEventListener("hashchange", followAddress);
    window.addEventListener("popstate", followAddress);
    return () => {
      window.removeEventListener("hashchange", followAddress);
      window.removeEventListener("popstate", followAddress);
      scene.dispose();
    };
  }, []);

  // These run after the effect above, and again whenever the rows change.
  useEffect(() => {
    sceneRef.current?.setNetwork(stations, trackSegments);
  }, [stations, trackSegments]);
  useEffect(() => {
    sceneRef.current?.setTrains(trains);
  }, [trains]);
  useEffect(() => {
    sceneRef.current?.setHiddenLines(hiddenLines);
  }, [hiddenLines]);

  const toggleLine = (lineId: string) =>
    setHiddenLines((hidden) => {
      const next = new Set(hidden);
      if (!next.delete(lineId)) next.add(lineId);
      return next;
    });

  const trainCounts = new Map<string, number>();
  for (const { lineId } of trains) {
    trainCounts.set(lineId, (trainCounts.get(lineId) ?? 0) + 1);
  }

  return (
    <>
      <div className="map" ref={mapRef} />
      <div className="panel">
        <h1>London Underground</h1>
        <div className="status">
          {isActive ? `${trains.length} trains running` : "Connecting…"}
        </div>
        <ul>
          {LINES.map((line) => (
            <li key={line.id}>
              <button
                type="button"
                aria-pressed={!hiddenLines.has(line.id)}
                title={
                  hiddenLines.has(line.id) ? "Show this line" : "Hide this line"
                }
                onClick={() => toggleLine(line.id)}
              >
                <span className="swatch" style={{ background: line.colour }} />
                <span className="name">{line.name}</span>
                <span className="count">{trainCounts.get(line.id) ?? 0}</span>
              </button>
            </li>
          ))}
        </ul>
        <div className="hint">
          Click a line to hide it, a train to follow it, a station to visit it,
          and the background to come back. W, A, S and D move the camera.
        </div>
      </div>
      {selected?.kind === "train" && (
        <div className="facts">
          <div
            className="band"
            style={{ background: lineColour(selected.lineId) }}
          />
          <h2>{lineName(selected.lineId)} line</h2>
          <div className="quiet">
            to {selected.towards || "an unknown destination"}
          </div>
          <dl>
            <dt>Train</dt>
            <dd>{selected.vehicleId}</dd>
            <dt>Now</dt>
            <dd>{selected.currentLocation || "Location not reported"}</dd>
            <dt>Next platform</dt>
            <dd>{selected.platformName || "Not reported"}</dd>
          </dl>
          <h3>Calling at</h3>
          {selected.stops.length === 0 && (
            <div className="quiet">Nothing further reported</div>
          )}
          <ol>
            {selected.stops.slice(0, LONGEST_LIST).map((stop) => (
              <li key={stop.name}>
                {stop.name}
                <span className="count">{timeAway(stop.secondsAway)}</span>
              </li>
            ))}
          </ol>
          {selected.stops.length > LONGEST_LIST && (
            <div className="quiet">
              and {selected.stops.length - LONGEST_LIST} more
            </div>
          )}
        </div>
      )}
      {selected?.kind === "station" && (
        <div className="facts">
          <div className="band" />
          <h2>{selected.name}</h2>
          <div className="quiet">
            {selected.lineIds.map(lineName).join(", ")}
          </div>
          <h3>Next trains</h3>
          {selected.arrivals.length === 0 && (
            <div className="quiet">None reported</div>
          )}
          <ol>
            {selected.arrivals.slice(0, LONGEST_LIST).map((arrival) => (
              <li key={arrival.trainId}>
                <span
                  className="swatch"
                  style={{ background: lineColour(arrival.lineId) }}
                />
                {arrival.towards || lineName(arrival.lineId)}
                <span className="count">{timeAway(arrival.secondsAway)}</span>
              </li>
            ))}
          </ol>
        </div>
      )}
      <div className="tooltip" ref={tooltipRef} />
    </>
  );
}

export default App;
