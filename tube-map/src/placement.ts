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

// Which station a train is coming from, out of the stations with track
// leading to the one it's heading for. TfL doesn't say, so this takes hints:
//
// 1. The location text usually names it: "Between Stockwell and Vauxhall",
//    "Left Pimlico", "At Green Park Platform 3".
// 2. Failing that, a terminus has only one way in.
// 3. Failing that, it's wherever the train was last heading, if we saw.
export function previousStationId(
  currentLocation: string,
  incoming: NamedStation[],
  lastHeadingForId?: string,
): string | undefined {
  const location = normaliseName(currentLocation);
  const named = incoming
    .map((station) => ({ id: station.id, name: normaliseName(station.name) }))
    .filter(({ name }) => name && location.includes(name))
    // "Between Acton Town and South Ealing" names South Ealing and Ealing.
    .sort((a, b) => b.name.length - a.name.length);
  if (named.length > 0) return named[0].id;

  if (incoming.length === 1) return incoming[0].id;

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

// The longest a train is taken to stand at a platform before setting off.
const LONGEST_DWELL_MS = 25_000;

// Where a train is at `now`, given the stations ahead of it, soonest first.
//
// The first stretch is a guess: we know when it ends but not when it began,
// so `firstRunKm`, the distance from `previousId`, stands in. Later stretches
// are better, since TfL gives the arrival time at both ends. Those matter
// because the stops only refresh every 30 seconds or so, and a train that
// waited at each station for news would lurch forward when it came.
export function whereabouts(
  stops: readonly TimedStop[],
  now: number,
  previousId: string | undefined,
  firstRunKm: number,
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
  if (next === 0) {
    return {
      fromId: previousId,
      toId: to.stationId,
      fraction: previousId
        ? progress((to.arrivalMs - now) / 1000, firstRunKm)
        : 1,
    };
  }

  // Arrive at `from`, stand a while, then run to `to`.
  const from = stops[next - 1];
  const whole = to.arrivalMs - from.arrivalMs;
  const dwell = Math.min(LONGEST_DWELL_MS, whole * 0.3);
  const fraction = (now - from.arrivalMs - dwell) / (whole - dwell);
  return {
    fromId: from.stationId,
    toId: to.stationId,
    fraction: Math.min(1, Math.max(0, fraction)),
  };
}

// The shortest turn from one heading to another, in radians: from -π up to π,
// so that a train pointing just west of north turns a little to face just
// east of it, and not the long way round.
export function turn(from: number, to: number): number {
  const circle = 2 * Math.PI;
  return ((((to - from + Math.PI) % circle) + circle) % circle) - Math.PI;
}

export function between(from: Point, to: Point, fraction: number): Point {
  return {
    x: from.x + (to.x - from.x) * fraction,
    y: from.y + (to.y - from.y) * fraction,
    z: from.z + (to.z - from.z) * fraction,
  };
}
