import { describe, expect, it } from "vitest";
import {
  normaliseName,
  previousStationId,
  progress,
  project,
  runTimeSeconds,
} from "./placement";

const stockwell = { id: "STK", name: "Stockwell" };
const pimlico = { id: "PIM", name: "Pimlico" };

describe("normaliseName", () => {
  it("sees through punctuation and brackets", () => {
    expect(normaliseName("King's Cross St. Pancras")).toBe(
      normaliseName("Kings Cross St Pancras"),
    );
    expect(normaliseName("Edgware Road (Circle Line)")).toBe("edgwareroad");
  });
});

describe("previousStationId", () => {
  // Real location strings, for a train whose next station is Vauxhall.
  it.each([
    ["Between Stockwell and Vauxhall", "STK"],
    ["Left Pimlico", "PIM"],
    ["Departed Stockwell", "STK"],
    ["At Pimlico Platform 1", "PIM"],
  ])("reads %j", (location, expected) => {
    expect(previousStationId(location, [stockwell, pimlico])).toBe(expected);
  });

  it("prefers the longer name when one contains another", () => {
    const ealing = { id: "EAL", name: "Ealing" };
    const southEaling = { id: "SEL", name: "South Ealing" };
    expect(previousStationId("Left South Ealing", [ealing, southEaling])).toBe(
      "SEL",
    );
  });

  it("knows a terminus has one way in", () => {
    expect(previousStationId("", [stockwell])).toBe("STK");
  });

  it("falls back on where the train was last heading", () => {
    const incoming = [stockwell, pimlico];
    expect(previousStationId("Approaching Vauxhall", incoming, "PIM")).toBe(
      "PIM",
    );
    expect(previousStationId("Approaching Vauxhall", incoming)).toBeUndefined();
    expect(
      previousStationId("Approaching Vauxhall", incoming, "ELSEWHERE"),
    ).toBeUndefined();
  });
});

describe("progress", () => {
  it("runs from 0 at departure to 1 on arrival, and stays in range", () => {
    const run = runTimeSeconds(1);
    expect(progress(run, 1)).toBe(0);
    expect(progress(run / 2, 1)).toBeCloseTo(0.5);
    expect(progress(0, 1)).toBe(1);
    expect(progress(run * 3, 1)).toBe(0); // Still waiting to leave.
    expect(progress(-60, 1)).toBe(1); // Overdue.
  });
});

describe("project", () => {
  it("puts north up the screen and east to the right, in kilometres", () => {
    // Walthamstow Central is about 11 km north-north-east of Charing Cross.
    const { x, z } = project(51.582965, -0.019885);
    expect(x).toBeGreaterThan(7);
    expect(x).toBeLessThan(8);
    expect(z).toBeLessThan(-8);
    expect(z).toBeGreaterThan(-9);
  });
});
