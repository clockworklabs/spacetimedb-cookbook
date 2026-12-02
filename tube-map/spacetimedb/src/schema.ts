import {
  schema,
  table,
  t,
  type Infer,
  type InferSchema,
  type ProcedureCtx,
  type ReducerCtx,
} from "spacetimedb/server";

// A tube station. The id is TfL's NaPTAN id, such as 940GZZLUGPK.
export const station = table(
  { name: "station", public: true },
  {
    id: t.string().primaryKey(),
    name: t.string(),
    latitude: t.f64(),
    longitude: t.f64(),
  },
);

// One stretch of track that a line's trains run along, from one station to
// the next. A two-way stretch has a row for each direction.
export const trackSegment = table(
  { name: "track_segment", public: true },
  {
    id: t.u64().primaryKey().autoInc(),
    lineId: t.string().index("btree"),
    fromStationId: t.string(),
    toStationId: t.string(),
  },
);

// One station on a train's way, and when it should get there.
export const Stop = t.object("Stop", {
  stationId: t.string(),
  expectedArrival: t.timestamp(),
});

// A train in service, as TfL last reported it. TfL publishes no positions,
// only predictions of when each train reaches each station ahead of it, so
// that is what this holds. A reader works out where the train is from where
// it's due and when.
export const train = table(
  { name: "train", public: true },
  {
    // "<lineId>/<vehicleId>": a vehicle id is only unique within its line.
    id: t.string().primaryKey(),
    lineId: t.string(),
    vehicleId: t.string(),
    // The stations ahead, soonest first. TfL revises these every 30 seconds
    // or so, which is far longer than a train stands at a platform, so a
    // reader needs more than the first to follow the train between updates.
    upcomingStops: t.array(Stop),
    // Where it will stand at the first of those: "Northbound - Platform 3".
    // TfL's direction field is often missing; this isn't.
    platformName: t.string(),
    // Free text from the signalling system, such as "At Green Park Platform
    // 3", "Between Euston and Camden Town", or nothing at all.
    currentLocation: t.string(),
    // What the front of the train says.
    towards: t.string(),
  },
);

export const tflPollTimer = table(
  { name: "tfl_poll_timer" },
  {
    scheduledId: t.u64().primaryKey().autoInc(),
    scheduledAt: t.scheduleAt(),
  },
);

const spacetimedb = schema({ station, trackSegment, train, tflPollTimer });
export default spacetimedb;

export type Station = Infer<typeof station.rowType>;
export type TrackSegment = Infer<typeof trackSegment.rowType>;
export type Train = Infer<typeof train.rowType>;
export type Stop = Infer<typeof Stop>;

type Schema = InferSchema<typeof spacetimedb>;
export type TxCtx = ReducerCtx<Schema>;
export type ProcCtx = ProcedureCtx<Schema>;
