// Works out where to draw a train. The database says which station a train
// reaches next and when; this turns that into a point on the map.

export type Point = { x: number; y: number; z: number };

// Charing Cross, the traditional centre of London.
const ORIGIN = { latitude: 51.5074, longitude: -0.1278 };
const KM_PER_DEGREE = 111.32;
const KM_PER_DEGREE_OF_LONGITUDE =
  KM_PER_DEGREE * Math.cos((ORIGIN.latitude * Math.PI) / 180);

// Flattens a spot on the globe onto the map, in kilometres from the origin:
// x runs east and z runs south. London is small enough for this to be fair.
export function project(latitude: number, longitude: number) {
  return {
    x: (longitude - ORIGIN.longitude) * KM_PER_DEGREE_OF_LONGITUDE,
    z: -(latitude - ORIGIN.latitude) * KM_PER_DEGREE,
  };
}

// Station names as people and signalling systems variously write them:
// "King's Cross St. Pancras", "Kings Cross St Pancras", "Edgware Road (Circle
// Line)", "Hammersmith & City".
export function normaliseName(name: string): string {
  return name
    .toLowerCase()
    .replace(/\(.*?\)/g, "")
    .replace(/&/g, "and")
    .replace(/[^a-z0-9]/g, "");
}

type NamedStation = { id: string; name: string };

// The station that a train's location text names, out of those given:
// "Between Stockwell and Vauxhall", "Left Pimlico", "At Green Park Platform 3".
export function namedStationId(
  currentLocation: string,
  stations: readonly NamedStation[],
): string | undefined {
  const location = normaliseName(currentLocation);
  const named = stations
    .map((station) => ({ id: station.id, name: normaliseName(station.name) }))
    .filter(({ name }) => name && location.includes(name))
    // "Between Acton Town and South Ealing" names South Ealing and Ealing.
    .sort((a, b) => b.name.length - a.name.length);
  return named[0]?.id;
}

// Which station a train is coming from, out of the stations with track
// leading to the one it's heading for. TfL doesn't say, so this takes hints:
//
// 1. The location text usually names it.
// 2. Failing that, a terminus has only one way in. But that is only where
//    the train must come from eventually: one due at the terminus in half an
//    hour is nowhere near yet. So the guess has to pass `withinReach`, which
//    says whether the train could be on the stretch from that station now.
// 3. Failing that, it's wherever the train was last heading, if we saw.
export function previousStationId(
  currentLocation: string,
  incoming: readonly NamedStation[],
  lastHeadingForId?: string,
  withinReach: (stationId: string) => boolean = () => true,
): string | undefined {
  const named = namedStationId(currentLocation, incoming);
  if (named) return named;

  if (incoming.length === 1 && withinReach(incoming[0].id)) {
    return incoming[0].id;
  }

  return incoming.find((station) => station.id === lastHeadingForId)?.id;
}

// A guess at how long a train takes between two stations: half a minute to
// get away and pull up, and 40 km/h in between.
export function runTimeSeconds(distanceKm: number): number {
  return 30 + distanceKm / (40 / 3600);
}

// How far along the stretch from the previous station to the next a train is,
// from 0 to 1. With longer to go than the run takes, it hasn't set off yet.
export function progress(secondsToArrival: number, distanceKm: number): number {
  const fraction = 1 - secondsToArrival / runTimeSeconds(distanceKm);
  return Math.min(1, Math.max(0, fraction));
}

export type TimedStop = { stationId: string; arrivalMs: number };

// A stretch of track, and how far along it a train is, from 0 to 1. With no
// station to come from, the train is simply at `toId`.
export type Whereabouts = {
  fromId: string | undefined;
  toId: string;
  fraction: number;
};

// The least a train is taken to stand at a platform before setting off.
const SHORTEST_DWELL_MS = 25_000;

// Where a train is at `now`, given the stations ahead of it, soonest first,
// and `kmBetween` to say how far apart two stations are.
//
// TfL says when a train arrives at each station but never when it leaves, so
// departures are worked backwards: a train sets off just in time to make the
// run at its usual pace, and stands at the platform until then. A train with
// minutes in hand is therefore drawn waiting, as the real one is.
//
// On the first stretch that is all there is to go on. Later stretches also
// have the arrival at the station behind, so there the run is squeezed if
// need be to leave time to stand. Those matter because the stops only
// refresh every 30 seconds or so, and a train that waited at each station
// for news would lurch forward when it came.
export function whereabouts(
  stops: readonly TimedStop[],
  now: number,
  previousId: string | undefined,
  kmBetween: (fromId: string, toId: string) => number,
): Whereabouts | undefined {
  if (stops.length === 0) return undefined;

  const next = stops.findIndex((stop) => stop.arrivalMs > now);
  if (next === -1) {
    // Everything we were told has happened. Wait at the last stop.
    return {
      fromId: undefined,
      toId: stops[stops.length - 1].stationId,
      fraction: 1,
    };
  }

  const to = stops[next];
  const msToArrival = to.arrivalMs - now;
  if (next === 0) {
    return {
      fromId: previousId,
      toId: to.stationId,
      fraction: previousId
        ? progress(msToArrival / 1000, kmBetween(previousId, to.stationId))
        : 1,
    };
  }

  const from = stops[next - 1];
  const whole = to.arrivalMs - from.arrivalMs;
  const run = Math.min(
    runTimeSeconds(kmBetween(from.stationId, to.stationId)) * 1000,
    whole - Math.min(SHORTEST_DWELL_MS, whole * 0.3),
  );
  return {
    fromId: from.stationId,
    toId: to.stationId,
    fraction: Math.min(1, Math.max(0, 1 - msToArrival / run)),
  };
}

// The shortest turn from one heading to another, in radians: from -π up to π,
// so that a train pointing just west of north turns a little to face just
// east of it, and not the long way round.
export function turn(from: number, to: number): number {
  const circle = 2 * Math.PI;
  return ((((to - from + Math.PI) % circle) + circle) % circle) - Math.PI;
}

// Trains on one stretch of track, given as how far along it each is, moved
// apart until no two are closer than `gap`. The order they were in is kept,
// and so are the positions they were given.
//
// A train too close behind another drops back, as it would on the real
// line. If that leaves no room behind (the queue reaches back to the start of
// the stretch) the ones in front move up instead. With more trains than the
// stretch can hold, the front of the queue bunches up at the end.
export function spaced(fractions: readonly number[], gap: number): number[] {
  const order = fractions
    .map((_, index) => index)
    .sort((a, b) => fractions[b] - fractions[a]); // Leader first.
  const result = [...fractions];
  for (let i = 1; i < order.length; i++) {
    result[order[i]] = Math.min(result[order[i]], result[order[i - 1]] - gap);
  }
  for (let i = order.length - 1; i >= 0; i--) {
    const behind = i + 1 < order.length ? result[order[i + 1]] + gap : 0;
    result[order[i]] = Math.min(1, Math.max(result[order[i]], behind));
  }
  return result;
}

export function between(from: Point, to: Point, fraction: number): Point {
  return {
    x: from.x + (to.x - from.x) * fraction,
    y: from.y + (to.y - from.y) * fraction,
    z: from.z + (to.z - from.z) * fraction,
  };
}
