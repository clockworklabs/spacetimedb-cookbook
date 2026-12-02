import { describe, expect, it } from "vitest";
import {
  normaliseName,
  previousStationId,
  progress,
  project,
  runTimeSeconds,
  spaced,
  turn,
  whereabouts,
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

  it("doubts the way in to a terminus for a train that is nowhere near", () => {
    expect(
      previousStationId(
        "Left Stepney Green",
        [stockwell],
        undefined,
        () => false,
      ),
    ).toBeUndefined();
    expect(
      previousStationId(
        "Left Stepney Green",
        [stockwell],
        undefined,
        () => true,
      ),
    ).toBe("STK");
    // Being told is still good enough.
    expect(
      previousStationId("Left Stockwell", [stockwell], undefined, () => false),
    ).toBe("STK");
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

describe("whereabouts", () => {
  const minute = 60_000;
  // Due at A after one minute, B after three, C after five.
  const stops = [
    { stationId: "A", arrivalMs: 1 * minute },
    { stationId: "B", arrivalMs: 3 * minute },
    { stationId: "C", arrivalMs: 5 * minute },
  ];
  const oneKm = () => 1;

  it("is nowhere without any stops", () => {
    expect(whereabouts([], 0, "Z", oneKm)).toBeUndefined();
  });

  it("guesses at the first stretch from its length", () => {
    const run = runTimeSeconds(1) * 1000;
    expect(whereabouts(stops, minute - run / 2, "Z", oneKm)).toEqual({
      fromId: "Z",
      toId: "A",
      fraction: expect.closeTo(0.5),
    });
  });

  it("puts a train from nowhere at its first stop", () => {
    expect(whereabouts(stops, 0, undefined, oneKm)).toEqual({
      fromId: undefined,
      toId: "A",
      fraction: 1,
    });
  });

  it("carries on past a stop without being told", () => {
    // Just arrived at A: standing there, pointed at B.
    expect(whereabouts(stops, minute + 1000, "Z", oneKm)).toEqual({
      fromId: "A",
      toId: "B",
      fraction: 0,
    });
    // Two minutes from A to B, which a kilometre takes all of, so the run is
    // squeezed to leave the first 25 seconds standing.
    const halfway = minute + 25_000 + (2 * minute - 25_000) / 2;
    expect(whereabouts(stops, halfway, "Z", oneKm)).toEqual({
      fromId: "A",
      toId: "B",
      fraction: expect.closeTo(0.5),
    });
    expect(whereabouts(stops, 4.9 * minute, "Z", oneKm)?.toId).toBe("C");
  });

  it("stands at the platform while there is time in hand", () => {
    // Half a kilometre takes 75 seconds, so of the two minutes from A to B
    // the first 45 seconds are spent at A.
    const halfKm = () => 0.5;
    expect(whereabouts(stops, minute + 44_000, "Z", halfKm)?.fraction).toBe(0);
    expect(
      whereabouts(stops, minute + 46_000, "Z", halfKm)?.fraction,
    ).toBeGreaterThan(0);
    expect(whereabouts(stops, 3 * minute - 37_500, "Z", halfKm)).toEqual({
      fromId: "A",
      toId: "B",
      fraction: expect.closeTo(0.5),
    });
  });

  it("waits at the last stop when the news runs out", () => {
    expect(whereabouts(stops, 9 * minute, "Z", oneKm)).toEqual({
      fromId: undefined,
      toId: "C",
      fraction: 1,
    });
  });

  it("never goes backwards as time passes", () => {
    const order = ["Z", "A", "B", "C"];
    let last = -1;
    for (let now = 0; now < 6 * minute; now += 1000) {
      const { fromId, toId, fraction } = whereabouts(stops, now, "Z", oneKm)!;
      // Distance travelled, in stations.
      const travelled = fromId
        ? order.indexOf(fromId) + fraction
        : order.indexOf(toId);
      expect(travelled).toBeGreaterThanOrEqual(last);
      last = travelled;
    }
  });
});

describe("turn", () => {
  it("takes the short way round", () => {
    expect(turn(0, Math.PI / 2)).toBeCloseTo(Math.PI / 2);
    expect(turn(Math.PI / 2, 0)).toBeCloseTo(-Math.PI / 2);
    // Across the join at due south, where headings flip from π to -π.
    expect(turn(3, -3)).toBeCloseTo(2 * Math.PI - 6);
    expect(turn(-3, 3)).toBeCloseTo(6 - 2 * Math.PI);
  });

  it("is never more than half a circle, and lands on the same heading", () => {
    for (let from = -10; from <= 10; from += 0.37) {
      for (let to = -10; to <= 10; to += 0.41) {
        const by = turn(from, to);
        expect(Math.abs(by)).toBeLessThanOrEqual(Math.PI);
        expect(Math.sin(from + by)).toBeCloseTo(Math.sin(to));
        expect(Math.cos(from + by)).toBeCloseTo(Math.cos(to));
      }
    }
  });
});

describe("spaced", () => {
  it("leaves trains alone that are far enough apart", () => {
    expect(spaced([0.1, 0.9, 0.5], 0.2)).toEqual([0.1, 0.9, 0.5]);
    expect(spaced([], 0.2)).toEqual([]);
  });

  it("drops the train behind back", () => {
    const [behind, ahead] = spaced([0.5, 0.55], 0.2);
    expect(ahead).toBe(0.55);
    expect(behind).toBeCloseTo(0.35);
  });

  it("moves the train ahead up when there is no room behind", () => {
    const [behind, ahead] = spaced([0, 0.05], 0.2);
    expect(behind).toBe(0);
    expect(ahead).toBeCloseTo(0.2);
  });

  it("parts trains at the very same spot", () => {
    const result = spaced([0.5, 0.5, 0.5], 0.1).sort();
    expect(result[1] - result[0]).toBeCloseTo(0.1);
    expect(result[2] - result[1]).toBeCloseTo(0.1);
  });

  // A stream of made-up stretches: a few trains each, anywhere along it.
  it("keeps every train on the stretch, in order, and apart if they fit", () => {
    let seed = 12345;
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let run = 0; run < 2000; run++) {
      const fractions = Array.from(
        { length: 1 + Math.floor(random() * 6) },
        random,
      );
      const gap = random() * 0.4;
      const result = spaced(fractions, gap);

      for (const fraction of result) {
        expect(fraction).toBeGreaterThanOrEqual(0);
        expect(fraction).toBeLessThanOrEqual(1);
      }
      for (let i = 0; i < fractions.length; i++) {
        for (let j = 0; j < fractions.length; j++) {
          if (fractions[i] < fractions[j]) {
            expect(result[i]).toBeLessThanOrEqual(result[j]);
            if ((fractions.length - 1) * gap <= 1) {
              expect(result[j] - result[i]).toBeGreaterThanOrEqual(gap - 1e-9);
            }
          }
        }
      }
    }
  });
});
