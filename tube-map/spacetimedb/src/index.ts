import { ScheduleAt, TimeDuration } from "spacetimedb";
import { SenderError, t } from "spacetimedb/server";
import spacetimedb, { tflPollTimer, type ProcCtx } from "./schema";
import { replaceNetwork, replaceTrains } from "./store";
import {
  ARRIVALS_URL,
  TUBE_LINE_IDS,
  networkFromRouteSequences,
  routeSequenceUrl,
  trainsFromPredictions,
  type Prediction,
  type RouteSequence,
} from "./tfl";

export { default } from "./schema";

// TfL rebuilds its predictions about this often, so asking sooner only gets
// the same answer again.
const POLL_INTERVAL = TimeDuration.fromMillis(30_000);

const REQUEST_TIMEOUT = TimeDuration.fromMillis(20_000);

export const init = spacetimedb.init((ctx) => {
  ctx.db.tflPollTimer.insert({
    scheduledId: 0n,
    scheduledAt: ScheduleAt.interval(POLL_INTERVAL.micros),
  });
});

// Brings the train table up to date with TfL. The stations and track hardly
// ever change, so they are fetched once, the first time this runs.
export const pollTfl = spacetimedb.procedure(
  { onSchedule: tflPollTimer },
  { timer: tflPollTimer.rowType },
  t.unit(),
  (ctx) => {
    if (!ctx.sender.isEqual(ctx.databaseIdentity)) {
      throw new SenderError("Only the scheduler may poll TfL.");
    }

    const hasNetwork = ctx.withTx((tx) => tx.db.station.count() > 0n);
    if (!hasNetwork) {
      const sequences: RouteSequence[] = TUBE_LINE_IDS.map((lineId) =>
        fetchJson(ctx, routeSequenceUrl(lineId)),
      );
      const network = networkFromRouteSequences(sequences);
      ctx.withTx((tx) => replaceNetwork(tx, network));
      console.info(
        `Loaded ${network.stations.length} stations and ${network.trackSegments.length} track segments.`,
      );
    }

    const predictions: Prediction[] = fetchJson(ctx, ARRIVALS_URL);
    const trains = trainsFromPredictions(predictions);
    ctx.withTx((tx) => replaceTrains(tx, trains));
    console.info(
      `Tracking ${trains.length} trains from ${predictions.length} predictions.`,
    );

    return {};
  },
);

function fetchJson(ctx: ProcCtx, url: string) {
  const response = ctx.http.fetch(url, { timeout: REQUEST_TIMEOUT });
  if (!response.ok) {
    throw new Error(`TfL answered ${response.status} for ${url}`);
  }
  return response.json();
}
