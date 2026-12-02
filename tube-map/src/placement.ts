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

export function between(from: Point, to: Point, fraction: number): Point {
  return {
    x: from.x + (to.x - from.x) * fraction,
    y: from.y + (to.y - from.y) * fraction,
    z: from.z + (to.z - from.z) * fraction,
  };
}

export function distance(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}
