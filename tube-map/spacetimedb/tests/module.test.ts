import fc from "fast-check";
import { ConnectionId, Timestamp } from "spacetimedb";
import {
  createModuleTestHarness,
  TestAuth,
} from "spacetimedb/server/test-utils";
import { describe, expect, it } from "vitest";
import spacetimedb, * as moduleExports from "../src/index";
import type { Train } from "../src/schema";
import { replaceTrains } from "../src/store";
import arrivals from "./fixtures/arrivals.json";
import routeSequences from "./fixtures/route-sequences.json";

const newHarness = () => createModuleTestHarness(spacetimedb, moduleExports);

const byId = (trains: Iterable<Train>) =>
  [...trains].sort((a, b) => (a.id < b.id ? -1 : 1));

const train: fc.Arbitrary<Train> = fc
  .record({
    lineId: fc.constantFrom("victoria", "district"),
    vehicleId: fc.constantFrom("001", "002", "003", "004"),
    upcomingStops: fc.array(
      fc.record({
        stationId: fc.constantFrom("A", "B"),
        expectedArrival: fc
          .integer({ min: 0, max: 2 })
          .map((micros) => new Timestamp(BigInt(micros))),
      }),
      { maxLength: 3 },
    ),
    platformName: fc.constantFrom("Platform 1", "Platform 2"),
    currentLocation: fc.constantFrom("", "At A"),
    towards: fc.constantFrom("Brixton", "Upminster"),
  })
  .map((row) => ({ id: `${row.lineId}/${row.vehicleId}`, ...row }));

const trains = fc.uniqueArray(train, { selector: (row) => row.id });

describe("replaceTrains", () => {
  it("leaves the table holding exactly the latest trains", () => {
    fc.assert(
      fc.property(fc.array(trains, { maxLength: 4 }), (snapshots) => {
        const test = newHarness();
        for (const snapshot of snapshots) {
          test.withReducerTx(TestAuth.internal(), (tx) =>
            replaceTrains(tx, snapshot),
          );
          expect(byId(test.db.train.iter())).toEqual(byId(snapshot));
        }
      }),
      { numRuns: 30 },
    );
  });
});

describe("pollTfl", () => {
  // Answers as TfL would, and counts what it was asked.
  function tfl(test: ReturnType<typeof newHarness>, status = 200) {
    const requests: string[] = [];
    const ctx = test
      .procedureContextBuilder(TestAuth.internal())
      .http((_test, request) => {
        requests.push(request.uri);
        const body = request.uri.endsWith("/Arrivals")
          ? arrivals
          : (routeSequences.filter(({ lineId }) =>
              request.uri.includes(`/Line/${lineId}/`),
            )[0] ?? { lineId: "other", stopPointSequences: [] });
        return {
          code: status,
          headers: { entries: [] },
          version: { tag: "Http11" },
          body: JSON.stringify(body),
        };
      })
      .build();
    return { ctx, requests };
  }

  const timer = { scheduledId: 0n, scheduledAt: undefined as never };

  it("loads the network once, and the trains every time", () => {
    const test = newHarness();
    const { ctx, requests } = tfl(test);

    moduleExports.pollTfl(ctx, { timer });
    expect(requests).toHaveLength(12); // 11 lines' routes, then the arrivals.
    expect(test.db.station.count()).toBe(64n);
    expect(test.db.train.count()).toBe(6n);

    moduleExports.pollTfl(ctx, { timer });
    expect(requests).toHaveLength(13);
    expect(test.db.train.count()).toBe(6n);
  });

  it("keeps the trains it has when TfL fails", () => {
    const test = newHarness();
    moduleExports.pollTfl(tfl(test).ctx, { timer });

    expect(() => moduleExports.pollTfl(tfl(test, 503).ctx, { timer })).toThrow(
      /503/,
    );
    expect(test.db.train.count()).toBe(6n);
  });

  it("refuses anyone but the scheduler", () => {
    const test = newHarness();
    const stranger = test.procedureContext(
      TestAuth.fromJwtPayload(
        JSON.stringify({ iss: "test", sub: "stranger" }),
        new ConnectionId(1n),
      ),
    );
    expect(() => moduleExports.pollTfl(stranger, { timer })).toThrow(
      /scheduler/,
    );
  });
});
