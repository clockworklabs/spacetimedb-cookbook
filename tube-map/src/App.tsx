import { useEffect, useRef } from "react";
import { useSpacetimeDB, useTable } from "spacetimedb/react";
import { LINES } from "./lines";
import { tables } from "./module_bindings";
import { createScene, type Scene } from "./scene";

function App() {
  const { isActive } = useSpacetimeDB();
  const [stations] = useTable(tables.station);
  const [trackSegments] = useTable(tables.trackSegment);
  const [trains] = useTable(tables.train);

  const mapRef = useRef<HTMLDivElement>(null);
  const tooltipRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<Scene>();

  useEffect(() => {
    const tooltip = tooltipRef.current!;
    const scene = createScene(mapRef.current!, (hover, x, y) => {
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
    });
    sceneRef.current = scene;
    return () => scene.dispose();
  }, []);

  // These run after the effect above, and again whenever the rows change.
  useEffect(() => {
    sceneRef.current?.setNetwork(stations, trackSegments);
  }, [stations, trackSegments]);
  useEffect(() => {
    sceneRef.current?.setTrains(trains);
  }, [trains]);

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
              <span className="swatch" style={{ background: line.colour }} />
              {line.name}
              <span className="count">{trainCounts.get(line.id) ?? 0}</span>
            </li>
          ))}
        </ul>
      </div>
      <div className="tooltip" ref={tooltipRef} />
    </>
  );
}

export default App;
