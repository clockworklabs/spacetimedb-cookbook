// Writes what tfl.ts worked out into the tables.

import type { Timestamp } from "spacetimedb";
import type { Train, TxCtx } from "./schema";
import type { Network } from "./tfl";

export function replaceNetwork(tx: TxCtx, network: Network): void {
  for (const row of [...tx.db.trackSegment.iter()]) {
    tx.db.trackSegment.id.delete(row.id);
  }
  for (const row of [...tx.db.station.iter()]) {
    tx.db.station.id.delete(row.id);
  }
  for (const station of network.stations) {
    tx.db.station.insert(station);
  }
  for (const trackSegment of network.trackSegments) {
    tx.db.trackSegment.insert({ id: 0n, ...trackSegment });
  }
}

// Makes the train table match the latest set of trains, touching only the
// rows that differ so that subscribers hear about real changes and no others.
export function replaceTrains(tx: TxCtx, trains: Train[]): void {
  const latest = new Map(trains.map((train) => [train.id, train]));

  for (const existing of [...tx.db.train.iter()]) {
    const replacement = latest.get(existing.id);
    if (!replacement) {
      tx.db.train.id.delete(existing.id);
    } else if (!sameTrain(existing, replacement)) {
      tx.db.train.id.update(replacement);
    }
    latest.delete(existing.id);
  }
  for (const train of latest.values()) {
    tx.db.train.insert(train);
  }
}

function sameTrain(a: Train, b: Train): boolean {
  return (
    a.lineId === b.lineId &&
    a.vehicleId === b.vehicleId &&
    a.nextStationId === b.nextStationId &&
    sameInstant(a.expectedArrival, b.expectedArrival) &&
    a.platformName === b.platformName &&
    a.currentLocation === b.currentLocation &&
    a.towards === b.towards
  );
}

function sameInstant(a: Timestamp, b: Timestamp): boolean {
  return a.microsSinceUnixEpoch === b.microsSinceUnixEpoch;
}
