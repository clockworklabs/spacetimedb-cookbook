// What TfL's API doesn't say about each line: its colour, and how deep to
// draw it.
//
// The depths are made up. The API has no depth data, so each line gets a
// level of its own, which keeps lines apart where they cross and where they
// share track. The order is roughly true: the four sub-surface lines run just
// under the street, and the rest are deep tubes.

export type Line = { id: string; name: string; colour: string };

export const LINES: Line[] = [
  { id: "metropolitan", name: "Metropolitan", colour: "#9b0056" },
  { id: "hammersmith-city", name: "Hammersmith & City", colour: "#f3a9bb" },
  { id: "circle", name: "Circle", colour: "#ffd300" },
  { id: "district", name: "District", colour: "#00782a" },
  { id: "bakerloo", name: "Bakerloo", colour: "#b36305" },
  { id: "central", name: "Central", colour: "#e32017" },
  { id: "piccadilly", name: "Piccadilly", colour: "#003688" },
  // Black on the real map, which would vanish against a dark background.
  { id: "northern", name: "Northern", colour: "#525a70" },
  { id: "jubilee", name: "Jubilee", colour: "#a0a5a9" },
  { id: "victoria", name: "Victoria", colour: "#0098d4" },
  { id: "waterloo-city", name: "Waterloo & City", colour: "#95cdba" },
];

const LEVEL_SPACING_KM = 0.18;

const levels = new Map(LINES.map((line, index) => [line.id, index]));
const byId = new Map(LINES.map((line) => [line.id, line]));

// How far below the surface a line is drawn, in the scene's kilometres.
export function lineDepth(lineId: string): number {
  return (levels.get(lineId) ?? LINES.length) * LEVEL_SPACING_KM;
}

export function lineColour(lineId: string): string {
  return byId.get(lineId)?.colour ?? "#ffffff";
}

export function lineName(lineId: string): string {
  return byId.get(lineId)?.name ?? lineId;
}
