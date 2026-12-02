import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  networkFromRouteSequences,
  trainsFromPredictions,
  type Prediction,
  type RouteSequence,
} from "../src/tfl";
import arrivals from "./fixtures/arrivals.json";
import routeSequences from "./fixtures/route-sequences.json";

const byId = <T extends { id: string }>(rows: T[]) =>
  [...rows].sort((a, b) => (a.id < b.id ? -1 : 1));

// Small alphabets, so that trains, lines, places and times collide often.
const prediction: fc.Arbitrary<Prediction> = fc.record({
  lineId: fc.constantFrom("victoria", "district", "hammersmith-city", "circle"),
  vehicleId: fc.constantFrom("001", "002", "003"),
  naptanId: fc.constantFrom("A", "B", "C", "D"),
  expectedArrival: fc
    .integer({ min: 0, max: 5 })
    .map((minutes) => `2026-12-02T13:0${minutes}:00Z`),
  platformName: fc.constantFrom("Northbound - Platform 1", "Platform 2"),
  currentLocation: fc.constantFrom("", "At A", "Between A and B"),
  towards: fc.constantFrom("Brixton", "Upminster"),
});

// Each train reports one location per snapshot; the sightings rule relies on
// it. So give every prediction of a train the location of its first.
const snapshot = fc.array(prediction, { maxLength: 30 }).map((predictions) => {
  const locations = new Map<string, string | undefined>();
  return predictions.map((p) => {
    const id = `${p.lineId}/${p.vehicleId}`;
    if (!locations.has(id)) locations.set(id, p.currentLocation);
    return { ...p, currentLocation: locations.get(id) };
  });
});

describe("trainsFromPredictions", () => {
  it("reads the real feed", () => {
    const trains = byId(trainsFromPredictions(arrivals));

    // District 060 is echoed as hammersmith-city/060 in the same place, and is
    // one train. The two 055s are in different places, and are two.
    expect(trains.map((train) => train.id)).toEqual([
      "district/055",
      "district/060",
      "hammersmith-city/055",
      "victoria/214",
      "victoria/215",
      "victoria/216",
    ]);
    const district060 = trains.find((train) => train.id === "district/060")!;
    expect(district060).toMatchObject({
      platformName: "Eastbound - Platform 2",
      towards: "Tower Hill",
    });
    // Westminster first, then on along the river to Tower Hill.
    expect(district060.upcomingStops.map((stop) => stop.stationId)).toEqual([
      "940GZZLUWSM",
      "940GZZLUEMB",
      "940GZZLUTMP",
      "940GZZLUBKF",
      "940GZZLUMSH",
      "940GZZLUCST",
      "940GZZLUMMT",
      "940GZZLUTWH",
    ]);
  });

  it("doesn't depend on the order of the predictions", () => {
    fc.assert(
      fc.property(
        snapshot.chain((predictions) =>
          fc.tuple(
            fc.constant(predictions),
            fc.shuffledSubarray(predictions, { minLength: predictions.length }),
          ),
        ),
        ([predictions, shuffled]) => {
          expect(byId(trainsFromPredictions(shuffled))).toEqual(
            byId(trainsFromPredictions(predictions)),
          );
        },
      ),
      { numRuns: 1000 },
    );
  });

  it("reports each train once, with its stops soonest first", () => {
    fc.assert(
      fc.property(snapshot, (predictions) => {
        const trains = trainsFromPredictions(predictions);

        expect(new Set(trains.map((train) => train.id)).size).toBe(
          trains.length,
        );
        for (const train of trains) {
          const mine = predictions.filter(
            (p) => p.lineId === train.lineId && p.vehicleId === train.vehicleId,
          );
          const times = train.upcomingStops.map((stop) =>
            Number(stop.expectedArrival.microsSinceUnixEpoch / 1000n),
          );
          const stationIds = train.upcomingStops.map((stop) => stop.stationId);

          expect(times).toEqual([...times].sort((a, b) => a - b));
          expect(times[0]).toBe(
            Math.min(...mine.map((p) => Date.parse(p.expectedArrival))),
          );
          // Every station it's predicted at, once each.
          expect([...stationIds].sort()).toEqual(
            [...new Set(mine.map((p) => p.naptanId))].sort(),
          );
        }
      }),
    );
  });

  it("loses a train only to another line's sighting of it", () => {
    fc.assert(
      fc.property(snapshot, (predictions) => {
        const trains = trainsFromPredictions(predictions);
        const reported = new Set(trains.map((train) => train.id));

        for (const p of predictions) {
          if (reported.has(`${p.lineId}/${p.vehicleId}`)) continue;
          expect(
            trains.some(
              (train) =>
                train.lineId !== p.lineId &&
                train.vehicleId === p.vehicleId &&
                train.currentLocation === p.currentLocation,
            ),
          ).toBe(true);
        }
      }),
    );
  });

  it("skips a prediction with no usable arrival time", () => {
    const [good] = arrivals;
    const bad = { ...good, vehicleId: "999", expectedArrival: "soon" };
    expect(trainsFromPredictions([good, bad])).toHaveLength(1);
  });
});

const routeSequence: fc.Arbitrary<RouteSequence> = fc.record({
  lineId: fc.constantFrom("victoria", "northern"),
  stopPointSequences: fc.array(
    fc.record({
      stopPoint: fc.array(
        fc.constantFrom("A", "B", "C", "D", "E").map((id) => ({
          id,
          name: `${id} Underground Station`,
          lat: 51.5,
          lon: -0.1,
        })),
        { maxLength: 6 },
      ),
    }),
    { maxLength: 4 },
  ),
});

describe("networkFromRouteSequences", () => {
  it("reads the real routes", () => {
    const { stations, trackSegments } =
      networkFromRouteSequences(routeSequences);

    // Victoria has 16 stations and the Northern line 52, sharing 4:
    // Stockwell, Warren Street, Euston and King's Cross St. Pancras.
    expect(stations).toHaveLength(64);
    expect(stations.find((station) => station.id === "940GZZLUGPK")).toEqual({
      id: "940GZZLUGPK",
      name: "Green Park",
      latitude: 51.506947,
      longitude: -0.142787,
    });
    // An unbranched line of 16 stations: 15 stretches, each in two directions.
    expect(
      trackSegments.filter((segment) => segment.lineId === "victoria"),
    ).toHaveLength(30);
  });

  it("joins known stations, and each pair only once per line", () => {
    fc.assert(
      fc.property(fc.array(routeSequence, { maxLength: 4 }), (sequences) => {
        const { stations, trackSegments } =
          networkFromRouteSequences(sequences);
        const stationIds = stations.map((station) => station.id);
        const segmentKeys = trackSegments.map(
          (s) => `${s.lineId}/${s.fromStationId}/${s.toStationId}`,
        );

        expect(new Set(stationIds).size).toBe(stationIds.length);
        expect(new Set(segmentKeys).size).toBe(segmentKeys.length);
        for (const segment of trackSegments) {
          expect(stationIds).toContain(segment.fromStationId);
          expect(stationIds).toContain(segment.toStationId);
        }
      }),
    );
  });

  it("gives the same network however the sequences are split up", () => {
    fc.assert(
      fc.property(
        fc.array(routeSequence, { maxLength: 4 }),
        fc.nat(),
        (sequences, cut) => {
          const at = sequences.length ? cut % (sequences.length + 1) : 0;
          const whole = networkFromRouteSequences(sequences);
          const first = networkFromRouteSequences(sequences.slice(0, at));
          const second = networkFromRouteSequences(sequences.slice(at));

          const ids = (stations: { id: string }[]) =>
            new Set(stations.map((station) => station.id));
          expect(ids(whole.stations)).toEqual(
            new Set([...ids(first.stations), ...ids(second.stations)]),
          );
        },
      ),
    );
  });
});
