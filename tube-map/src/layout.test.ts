import { describe, expect, it } from "vitest";
import { idealise, type Spot } from "./layout";

const EIGHTH_TURN = Math.PI / 4;

// How far a stretch is from the nearest compass point, in degrees.
function skew(a: Spot, b: Spot): number {
  const turns = Math.atan2(b.z - a.z, b.x - a.x) / EIGHTH_TURN;
  return Math.abs(turns - Math.round(turns)) * 45;
}

const gap = (a: Spot, b: Spot) => Math.hypot(a.x - b.x, a.z - b.z);

// Stations A, B, C… strung out along a line, unevenly, at an odd angle.
function chain(count: number, degrees: number, offset: Spot = { x: 0, z: 0 }) {
  const angle = (degrees * Math.PI) / 180;
  const places = new Map<string, Spot>();
  let along = 3;
  for (let i = 0; i < count; i++) {
    along += 0.4 + (i % 3) * 0.9;
    places.set(String.fromCharCode(65 + i), {
      x: offset.x + Math.cos(angle) * along,
      z: offset.z + Math.sin(angle) * along,
    });
  }
  const ids = [...places.keys()];
  const stretches = ids.slice(1).map((id, i) => [ids[i], id] as const);
  return { places, stretches };
}

describe("idealise", () => {
  it.each([7, 18, 31, 52, 80])(
    "straightens a line running at %i° and evens out its stations",
    (degrees) => {
      const { places, stretches } = chain(8, degrees);
      const spots = idealise(places, stretches);

      const gaps = stretches.map(([a, b]) => gap(spots.get(a)!, spots.get(b)!));
      for (const [a, b] of stretches) {
        expect(skew(spots.get(a)!, spots.get(b)!)).toBeLessThan(1);
      }
      expect(Math.min(...gaps)).toBeGreaterThan(0.6);
      expect(Math.max(...gaps)).toBeLessThan(1.6);
    },
  );

  it("keeps every station, and gives the same answer each time", () => {
    const { places, stretches } = chain(8, 31);
    places.set("Lonely", { x: -5, z: 5 });

    const spots = idealise(places, stretches);
    expect([...spots.keys()].sort()).toEqual([...places.keys()].sort());
    expect(idealise(places, stretches)).toEqual(spots);
  });

  it("doesn't care which way round a stretch is given, or how often", () => {
    const { places, stretches } = chain(8, 31);
    const muddled = [
      ...stretches.map(([a, b]) => [b, a] as const),
      ...stretches,
    ].reverse();
    const spots = idealise(places, stretches);
    for (const [id, spot] of idealise(places, muddled)) {
      expect(gap(spot, spots.get(id)!)).toBeLessThan(1e-6);
    }
  });

  it("ignores track to a station it hasn't been told about", () => {
    const { places, stretches } = chain(4, 31);
    const spots = idealise(places, [...stretches, ["A", "Nowhere"]]);
    expect(spots.size).toBe(4);
  });
});
