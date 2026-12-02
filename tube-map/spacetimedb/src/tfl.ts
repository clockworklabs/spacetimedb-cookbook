// Turns responses from TfL's Unified API (https://api.tfl.gov.uk) into rows.
// Nothing here touches the database or the network.

import { Timestamp } from "spacetimedb";
import type { Station, Stop, TrackSegment, Train } from "./schema";

const API_URL = "https://api.tfl.gov.uk";

export const TUBE_LINE_IDS = [
  "bakerloo",
  "central",
  "circle",
  "district",
  "hammersmith-city",
  "jubilee",
  "metropolitan",
  "northern",
  "piccadilly",
  "victoria",
  "waterloo-city",
];

export function routeSequenceUrl(lineId: string): string {
  return `${API_URL}/Line/${lineId}/Route/Sequence/all`;
}

// Every prediction for every tube train, in one response of about 3 MB. TfL
// rebuilds it every 30 seconds or so.
export const ARRIVALS_URL = `${API_URL}/Line/${TUBE_LINE_IDS.join(",")}/Arrivals`;

// The parts of the responses that we read.

export type RouteSequence = {
  lineId: string;
  // Each sequence is one branch of the line in one direction, stations in the
  // order a train calls at them.
  stopPointSequences: {
    stopPoint: { id: string; name: string; lat: number; lon: number }[];
  }[];
};

// "Train <vehicleId> on <lineId> should reach <naptanId> at <expectedArrival>."
export type Prediction = {
  lineId: string;
  vehicleId: string;
  naptanId: string;
  expectedArrival: string;
  platformName?: string;
  currentLocation?: string;
  towards?: string;
};

export type NewTrackSegment = Omit<TrackSegment, "id">;

export type Network = { stations: Station[]; trackSegments: NewTrackSegment[] };

export function networkFromRouteSequences(sequences: RouteSequence[]): Network {
  const stations = new Map<string, Station>();
  const trackSegments = new Map<string, NewTrackSegment>();

  for (const { lineId, stopPointSequences } of sequences) {
    for (const { stopPoint: stops } of stopPointSequences) {
      for (const stop of stops) {
        stations.set(stop.id, {
          id: stop.id,
          name: stop.name.replace(/ Underground Station$/, ""),
          latitude: stop.lat,
          longitude: stop.lon,
        });
      }
      // Branches of a line overlap, so the same pair of stations turns up in
      // several sequences.
      for (let i = 1; i < stops.length; i++) {
        const fromStationId = stops[i - 1].id;
        const toStationId = stops[i].id;
        trackSegments.set(`${lineId}/${fromStationId}/${toStationId}`, {
          lineId,
          fromStationId,
          toStationId,
        });
      }
    }
  }

  return {
    stations: [...stations.values()],
    trackSegments: [...trackSegments.values()],
  };
}

// Boils the predictions down to one row per train: the stations it will
// reach, and when.
export function trainsFromPredictions(predictions: Prediction[]): Train[] {
  const byTrain = new Map<string, Prediction[]>();
  for (const prediction of predictions) {
    if (Number.isNaN(Date.parse(prediction.expectedArrival))) continue;
    const id = `${prediction.lineId}/${prediction.vehicleId}`;
    const group = byTrain.get(id);
    if (group) group.push(prediction);
    else byTrain.set(id, [prediction]);
  }

  // The lines that share track also share predictions: a District line train
  // calling at Tower Hill is listed again as a Hammersmith & City train. Two
  // of those lines claiming the same vehicle id in the same place means one
  // train, and it belongs to the line that has more to say about it.
  const bySighting = new Map<string, Sighting>();
  for (const [id, unsorted] of byTrain) {
    const predictions = [...unsorted].sort((a, b) =>
      arrivesBefore(a, b) ? -1 : 1,
    );
    const [next] = predictions;
    const sighting = { next, predictions };
    const key =
      SHARED_TRACK_LINE_IDS.has(next.lineId) && next.currentLocation
        ? `${next.vehicleId}@${next.currentLocation}`
        : id;
    const rival = bySighting.get(key);
    if (!rival || outranks(sighting, rival)) bySighting.set(key, sighting);
  }

  return [...bySighting.values()].map(({ next, predictions }) => ({
    id: `${next.lineId}/${next.vehicleId}`,
    lineId: next.lineId,
    vehicleId: next.vehicleId,
    upcomingStops: stopsFromPredictions(predictions),
    platformName: next.platformName ?? "",
    currentLocation: next.currentLocation ?? "",
    towards: next.towards ?? "",
  }));
}

const SHARED_TRACK_LINE_IDS = new Set([
  "circle",
  "district",
  "hammersmith-city",
  "metropolitan",
]);

// A train's predictions, soonest first, and the soonest of them.
type Sighting = { next: Prediction; predictions: Prediction[] };

// A terminus with two platforms is predicted once for each, so a station can
// turn up twice. The sooner one stands.
function stopsFromPredictions(soonestFirst: Prediction[]): Stop[] {
  const stops = new Map<string, Stop>();
  for (const { naptanId, expectedArrival } of soonestFirst) {
    if (stops.has(naptanId)) continue;
    stops.set(naptanId, {
      stationId: naptanId,
      expectedArrival: new Timestamp(
        BigInt(Date.parse(expectedArrival)) * 1000n,
      ),
    });
  }
  return [...stops.values()];
}

// The tie-breaks make the answers independent of the order TfL lists things.

function outranks(a: Sighting, b: Sighting): boolean {
  if (a.predictions.length !== b.predictions.length) {
    return a.predictions.length > b.predictions.length;
  }
  return a.next.lineId < b.next.lineId;
}

function arrivesBefore(a: Prediction, b: Prediction): boolean {
  const difference =
    Date.parse(a.expectedArrival) - Date.parse(b.expectedArrival);
  if (difference !== 0) return difference < 0;
  // Every field that ends up in the train row has to take part, or two
  // predictions that tie on the rest would leave the row to chance.
  const rest = (p: Prediction) =>
    [p.naptanId, p.platformName, p.towards, p.currentLocation].join("\n");
  return rest(a) < rest(b);
}
