// The scene, drawn with PixiJS 3D: the network built once, and a model train
// for every row of the train table, moved a little every frame.

import {
  BaseMaterial3D,
  BatchedMesh3D,
  Box,
  Container3D,
  createLightingBit,
  CubeGeometry,
  CylinderGeometry,
  DirectionalLight,
  FlatMaterial,
  Geometry3D,
  Material3D,
  Matrix4,
  Mesh3D,
  PlaneGeometry,
  RenderPassBit,
  View3D,
  type ShaderBit,
} from "@pixi/3d";
import { OrbitCamera } from "@pixi/3d/extras";
import { Application, Point as ScreenPoint } from "pixi.js";
import type { Selection } from "./bookmark";
import { isPale, linear, mixed, rgb } from "./colour";
import { idealise, type Spot } from "./layout";
import { LINES, lineColour, lineDepth, lineName } from "./lines";
import type { Station, TrackSegment, Train } from "./module_bindings/types";
import {
  between,
  namedStationId,
  previousStationId,
  project,
  runTimeSeconds,
  spaced,
  turn,
  whereabouts,
  type Point,
  type TimedStop,
} from "./placement";
import { distanceToBall, distanceToDisc, inPicture, type Ray } from "./sight";
import { liveryShape, stripeShape, type Shape } from "./trainModel";

// How far apart neighbouring stations are drawn, give or take. Trains run in
// real time, so the further apart the stations are compared with the size of
// a train, the faster the trains appear to go.
//
// This is roughly to scale. The model is one carriage, 0.17 long where a real
// one is about 17 metres, and stations on the Underground are about a
// kilometre apart: sixty carriage-lengths, or 10 here.
const STATION_SPACING = 10;

// Sizes, in the scene's units.
// The track is just wide enough to reach under the outer wheels of a train
// each way: twice a train's distance from the middle (LANE) plus the width
// of its underframe. A station's marker is wider still, so that it covers
// the corner where two lengths of track meet.
const TRACK = { width: 0.2, height: 0.09 };
const STATION = { radius: 0.22, rim: 0.055, height: 0.06 };
const MAX_TRAINS = 1000;

const PAPER = "#f6f3ea";
// Paper with a shadow on it.
const SHADED_PAPER = "#dad6cc";
const INK = "#1d1d1f";

// How quickly a model closes on where it should be: most of the way in a
// second. It softens whatever correction a fresh set of predictions brings.
const CATCH_UP_PER_SECOND = 2;

// Trains keep to the left of the track, as far as this from its middle, so
// that two passing in opposite directions go side by side and not through
// each other.
const LANE = 0.07;

// The least room between the middles of two trains following each other: a
// train's length and a little over.
const HEADWAY = 0.22;

// A train with no known station behind it is drawn at the one ahead, if it
// is due there within this long. Any further off and that would be a fib.
const NEARLY_THERE_MS = 3 * 60_000;
// How much longer than the usual run a train may take from a station and
// still be believed to have set off from there.
const REACH_SLACK_SECONDS = 120;

// A moving train leaves a streak behind it as long as the ground it covered
// in the last `seconds`, up to `longest`. At real speeds on a map this size
// a train creeps, and the streak is what shows at a glance that it is moving.
const TRAIL = { seconds: 30, longest: 0.7 * STATION_SPACING, width: 0.07 };
// Speeds are capped at about three times a train's usual pace, and smoothed,
// so that a model catching up with fresh predictions doesn't flare.
const FASTEST = 0.05 * STATION_SPACING;
const SPEED_EASE_PER_SECOND = 1.5;

// A ring spreads from a station's marker whenever a train arrives or leaves.
const PULSE = { ms: 1800, reach: 3.2, most: 400 };

// The ticks across the track. Half of each is sunk into it.
const SLEEPER = { gap: 0.12, length: 0.03, height: 0.01 };

// How quickly a model swings round to a new heading. A turn of more than
// `REVERSAL` is a train setting off back the way it came, which real trains
// do without turning round, so the model doesn't either.
const TURN_PER_SECOND = 5;
const REVERSAL = Math.PI * 0.8;

// Where the camera sits to follow a train: behind it, above, and a little to
// one side, looking down the track ahead.
const FOLLOW = { behind: 1.1, above: 0.5, aside: 0.18, ahead: 1.6 };
const CAMERA_EASE_PER_SECOND = 3;

// The keys that slide the camera over the map, as (rightwards, forwards).
// Holding one crosses about this share of the distance to the map a second.
const SLIDE_KEYS: Record<string, [number, number]> = {
  KeyW: [0, 1],
  KeyS: [0, -1],
  KeyA: [-1, 0],
  KeyD: [1, 0],
};
const SLIDE_PER_SECOND = 0.35;

// The keys that swing the camera round what it is looking at, so that the
// map turns on the screen: clockwise for 1, anticlockwise for -1. Holding
// one turns it this many radians a second.
const TURN_KEYS: Record<string, number> = { KeyQ: 1, KeyE: -1 };
const SWING_PER_SECOND = 1.2;

// A unit-long step in a direction.
function towards({ x, y, z }: Point): Point {
  const length = Math.hypot(x, y, z);
  return { x: x / length, y: y / length, z: z / length };
}

const distance = (a: Point, b: Point) =>
  Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

// Moves a point some share of the way to another.
function approach(point: Point, goal: Point, share: number) {
  point.x += (goal.x - point.x) * share;
  point.y += (goal.y - point.y) * share;
  point.z += (goal.z - point.z) * share;
}

export type Hover = { title: string; lines: string[] };

// How far off the camera settles to look at a station.
// The pillar joining an interchange's levels is thin enough to pass between
// the trains on either side of the track's middle (LANE less half a train's
// width leaves 0.025).
const PILLAR_RADIUS = 0.02;

// The default view takes in this line with a little room to spare, from the
// south and well above. The whole network is too big to watch trains move
// on, and this line rings the middle of it.
const HOME_LINE_ID = "circle";
const HOME_MARGIN = 1.15;
const HOME_DIRECTION = towards({ x: 0, y: 0.7, z: 0.5 });

// Which way the sun is: up, to the west and a little to the south.
const SUNWARDS = towards({ x: -0.45, y: 1, z: 0.35 });

const STATION_VIEW_DISTANCE = 4.5;

// What there is to say about the train being followed, or the station being
// looked at.
export type Facts =
  | {
      kind: "train";
      lineId: string;
      towards: string;
      vehicleId: string;
      lastSeen: string;
      stops: { name: string; secondsAway: number }[];
    }
  | {
      kind: "station";
      name: string;
      lineIds: string[];
      arrivals: {
        trainId: string;
        lineId: string;
        towards: string;
        secondsAway: number;
      }[];
    };

export type Listeners = {
  onHover(hover: Hover | undefined, x: number, y: number): void;
  // Called when a train or station is picked, about once a second while it
  // stays picked, and with nothing when it is let go.
  onSelect(facts: Facts | undefined): void;
  // Called when the viewer clicks on a train or station, or on neither.
  onPick(selection: Selection | undefined): void;
};

// The camera sees from this near to this far. The map is hundreds of units
// across and its details are hundredths of one apart, which is more than a
// depth buffer can tell apart all at once, so the near limit moves out as
// the camera does.
const NEAREST = 0.05;
const FARTHEST = 6000;

// How big a train is to the pointer: a ball this far across its middle.
const TRAIN_GRIP = 0.09;

type Model = {
  train: Train;
  // The stops ahead that are on the map, soonest first.
  stops: TimedStop[];
  // Where it is coming from on the way to the first of them, if we can tell.
  previousId: string | undefined;
  // Failing that, a station on its line that its location names, where it
  // can at least be drawn waiting.
  elsewhereId: string | undefined;
  lastHeadingForId: string | undefined;
  // The stretch it was last drawn on and how far along, so that revised
  // predictions slow it down rather than send it backwards.
  stretch: string;
  fraction: number;
  // Where the model is drawn, once it has been drawn anywhere, and which way
  // it points. `heading` is the way it ought to face, `facing` the way it
  // does while it swings round.
  shown: Point | undefined;
  heading: number;
  facing: number;
  // Where it was last meant to be, and from that how fast it is going, in
  // the scene's units a second.
  aimedAt: Point | undefined;
  speed: number;
};

export type Scene = {
  setNetwork(
    stations: readonly Station[],
    segments: readonly TrackSegment[],
  ): void;
  setTrains(trains: readonly Train[]): void;
  setHiddenLines(lineIds: ReadonlySet<string>): void;
  // Follows a train or visits a station, as though it had been clicked, or
  // with nothing goes back to the default view. One that isn't on the map
  // yet is picked when it turns up.
  select(selection: Selection | undefined): void;
};

// PixiJS 3D misbehaves when one page makes a second application, which
// React does to every component while developing. So there is one scene for
// the life of the page: mounting it moves its canvas into place and says
// who is listening, and unmounting parks it.
let shared: Promise<{ scene: Scene; dock(): void }> | undefined;
let host: HTMLElement | undefined;
let listeners: Listeners | undefined;

export function mountScene(
  container: HTMLElement,
  listening: Listeners,
): Promise<Scene> {
  host = container;
  listeners = listening;
  shared ??= (async () => {
    const app = new Application();
    await app.init({
      preference: "webgpu",
      antialias: true,
      resolution: window.devicePixelRatio,
      autoDensity: true,
      backgroundColor: PAPER,
    });
    return createScene(app);
  })();
  return shared.then(({ scene, dock }) => {
    dock();
    return scene;
  });
}

export function unmountScene(container: HTMLElement) {
  if (host !== container) return;
  host = undefined;
  listeners = undefined;
  void shared?.then(({ dock }) => dock());
}

// Something that changes a material's colour for each copy drawn of it.
const tintBit: ShaderBit = {
  name: "tint",
  bindings: { instance: { tint: "vec4<f32>" } },
  gpu: {
    fragment: {
      material:
        "{ albedo *= decodeColor(instance.tint.rgb); alpha *= instance.tint.a; }",
    },
  },
  gl: {
    fragment: {
      material:
        "{ albedo *= decodeColor(instance.tint.rgb); alpha *= instance.tint.a; }",
    },
  },
};

// A surface that is one colour where the sun reaches it and another where
// it doesn't, and takes no other notice of the light: paper for shadows to
// fall on.
function shadowCatcher(lit: string, shaded: string): BaseMaterial3D {
  const [l, s] = [linear(lit), linear(shaded)].map((c) => c.join(", "));
  const bit = createLightingBit({
    name: "shadowCatcher",
    preLighting: { gpu: "var reached = 1.0;", gl: "float reached = 1.0;" },
    perLight: { gpu: "reached = shadow;", gl: "reached = shadow;" },
    postLighting: {
      gpu: `finalColor = mix(vec3<f32>(${s}), vec3<f32>(${l}), reached);`,
      gl: `finalColor = mix(vec3(${s}), vec3(${l}), reached);`,
    },
  });
  return new BaseMaterial3D({ descriptor: { bitsGpu: [bit], bitsGl: [bit] } });
}

function geometryOf(shape: Shape): Geometry3D {
  return new Geometry3D({
    positions: shape.positions,
    normals: shape.normals,
    colors: shape.colours,
  });
}

// A strip lying flat, one unit wide, from the origin back to z = -1: solid
// at the origin and fading to nothing.
function trailGeometry(): Geometry3D {
  return new Geometry3D({
    positions: new Float32Array([
      -0.5, 0, 0, 0.5, 0, 0, 0.5, 0, -1, -0.5, 0, -1,
    ]),
    normals: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]),
    colors: new Float32Array([
      1, 1, 1, 0.9, 1, 1, 1, 0.9, 1, 1, 1, 0, 1, 1, 1, 0,
    ]),
    indices: new Uint16Array([0, 1, 2, 0, 2, 3]),
  });
}

// A ring lying flat, one unit in radius.
function ringGeometry(): Geometry3D {
  const SEGMENTS = 48;
  const INNER = 0.86;
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  for (let step = 0; step <= SEGMENTS; step++) {
    const angle = (step / SEGMENTS) * 2 * Math.PI;
    const [x, z] = [Math.cos(angle), Math.sin(angle)];
    positions.push(x * INNER, 0, z * INNER, x, 0, z);
    normals.push(0, 1, 0, 0, 1, 0);
    if (step === SEGMENTS) break;
    const first = step * 2;
    indices.push(first, first + 2, first + 1, first + 1, first + 2, first + 3);
  }
  return new Geometry3D({
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    indices: new Uint16Array(indices),
  });
}

// Where a copy of a shape goes: at a spot, turned to face a heading, and
// stretched. The result is only good until the next call.
const cells = new Float32Array(16);
const matrix = new Matrix4();
function placed(
  { x, y, z }: Point,
  heading = 0,
  wide = 1,
  tall = 1,
  long = 1,
): Matrix4 {
  const cos = Math.cos(heading);
  const sin = Math.sin(heading);
  cells[0] = cos * wide;
  cells[2] = -sin * wide;
  cells[5] = tall;
  cells[8] = sin * long;
  cells[10] = cos * long;
  cells[12] = x;
  cells[13] = y;
  cells[14] = z;
  cells[15] = 1;
  return matrix.fromArray(cells);
}

// A batch is made with all the slots it will ever have. This shows the
// first `count` of them (each `per` slots) and hides the rest, touching only
// those that change.
function pool(batch: BatchedMesh3D, per = 1) {
  for (let slot = 0; slot < batch.size; slot++) batch.setVisibleAt(slot, false);
  let showing = 0;
  return (count: number) => {
    const from = Math.min(showing, count) * per;
    const to = Math.max(showing, count) * per;
    for (let slot = from; slot < to; slot++) {
      batch.setVisibleAt(slot, count > showing);
    }
    showing = count;
  };
}

function createScene(app: Application): { scene: Scene; dock(): void } {
  // Light from all round, a little warmer from above than from the paper
  // below, and a sun over the viewer's left shoulder that casts shadows: each
  // line's onto the lines beneath it, and everything's onto the paper, which
  // is what shows how the levels are stacked.
  const view = new View3D({
    autoResize: true,
    shadowQuality: "ultra",
    // three.js, where these numbers were chosen, divides this light by π.
    environment: {
      skyColor: 0xffffff,
      groundColor: 0xcfc8b4,
      intensity: 2.0 / Math.PI,
    },
  });
  app.stage.addChild(view);

  const sun = new DirectionalLight({
    color: 0xfff6e6,
    intensity: 1.7,
    castShadow: true,
    position: SUNWARDS,
    shadow: {
      bounds: Box.fromCenterSize({ x: 0, y: 0, z: 0 }, 12),
      normalBias: 0.02,
    },
  });
  sun.lookAt({ x: 0, y: 0, z: 0 });
  view.root.addChild(sun);

  // The paper itself: nothing but the shadows that fall on it.
  const paperDepth = LINES.length * lineDepth(LINES[1].id) + 0.3;
  view.root.addChild(
    new Mesh3D({
      geometry: new PlaneGeometry({ width: 5000, height: 5000 }),
      material: shadowCatcher(PAPER, SHADED_PAPER),
      rotation: { x: -Math.PI / 2, y: 0, z: 0 },
      position: { x: 0, y: -paperDepth, z: 0 },
      castShadow: false,
    }),
  );

  const camera = view.camera;
  camera.fov = 40;
  camera.near = NEAREST;
  camera.far = FARTHEST;
  camera.position.set(0, 70, 50);
  const orbit = new OrbitCamera({
    view,
    enableDamping: true,
    maxPolarAngle: Math.PI * 0.62,
    minDistance: 1.5,
    maxDistance: 150 * STATION_SPACING,
    // Stepped from the frame loop below, so that it never undoes a frame's
    // own camera work.
    autoUpdate: false,
  });
  const target = orbit.target;

  // The shadows are only worked out around what is being looked at, and more
  // finely the closer the camera is. The depth of view is fitted likewise.
  function aimSun() {
    const away = distance(camera.position, target);
    const reach = Math.min(500, Math.max(6, away * 0.9));
    sun.shadow.bounds = Box.fromCenterSize(
      { x: target.x, y: -paperDepth / 2, z: target.z },
      { x: reach * 2, y: paperDepth + 2, z: reach * 2 },
    );
    camera.near = Math.min(20, Math.max(NEAREST, away * 0.02));
  }

  // The network, rebuilt whenever the station or track tables change.
  const network = new Container3D();
  view.root.addChild(network);
  // Each line's track and station markers, so that a line can be hidden.
  let lineParts = new Map<
    string,
    { group: Container3D; stops: { stationId: string; point: Point }[] }
  >();
  let hiddenLines: ReadonlySet<string> = new Set();
  // Station id to where each line calls there.
  let calls = new Map<string, { lineId: string; point: Point }[]>();
  let poles: { batch: BatchedMesh3D; show(count: number): void } | undefined;
  let stationNames = new Map<string, string>();
  // Where each station really is, in kilometres, for judging journey times.
  let realPlaces = new Map<string, Spot>();
  // "<lineId>/<stationId>" to that station's spot on that line's level.
  let platforms = new Map<string, Point>();
  // "<lineId>/<stationId>" to the stations with track leading there.
  let incoming = new Map<string, Station[]>();
  // Line id to the stations it calls at.
  let lineStations = new Map<string, Station[]>();

  // The shapes and surfaces the network is made of. They outlive any one
  // drawing of it.
  const matt = { roughness: 1, metallic: 0 };
  const shapes = {
    track: new CubeGeometry({
      width: TRACK.width,
      height: TRACK.height,
      depth: 1,
    }),
    sleeper: new CubeGeometry({
      width: TRACK.width,
      height: SLEEPER.height,
      depth: SLEEPER.length,
    }),
    rim: new CylinderGeometry({
      radiusTop: STATION.radius,
      radiusBottom: STATION.radius,
      height: STATION.height,
      radialSegments: 24,
    }),
    face: new CylinderGeometry({
      radiusTop: STATION.radius - STATION.rim,
      radiusBottom: STATION.radius - STATION.rim,
      height: STATION.height + 0.008,
      radialSegments: 24,
    }),
    pole: new CylinderGeometry({
      radiusTop: PILLAR_RADIUS,
      radiusBottom: PILLAR_RADIUS,
      height: 1,
      radialSegments: 12,
      openEnded: true,
    }),
  };
  const surfaces = {
    rim: new Material3D({ baseColor: INK, ...matt }),
    face: new Material3D({ baseColor: "#ffffff", ...matt }),
    // Faint glass: a hint that the levels are one station, and no more.
    pole: new FlatMaterial({
      baseColor: INK,
      alphaMode: "blend",
      alpha: 0.15,
      doubleSided: true,
    }),
    lines: new Map(
      LINES.map(({ id, colour }) => [
        id,
        {
          track: new Material3D({ baseColor: colour, ...matt }),
          // A shade off the track's colour.
          sleeper: new Material3D({
            baseColor: mixed(
              colour,
              isPale(colour) ? "#000000" : "#ffffff",
              0.22,
            ),
            ...matt,
          }),
        },
      ]),
    ),
  };

  // The trains. Every one is the shared livery and a stripe along its roof,
  // in slots side by side, the stripe tinted with its line's colour.
  const SOLID = RenderPassBit.OPAQUE | RenderPassBit.SHADOW;
  const trainSurface = new Material3D({
    baseColor: "#ffffff",
    vertexColors: true,
    extraBits: [tintBit],
    ...matt,
  });
  const trainBatch = new BatchedMesh3D({
    size: MAX_TRAINS * 2,
    instanceData: { tint: { value: [1, 1, 1, 1], type: "vec4<f32>" } },
  });
  const trainShapes = [geometryOf(liveryShape()), geometryOf(stripeShape())];
  for (let slot = 0; slot < trainBatch.size; slot++) {
    trainBatch.setGeometryAt(slot, trainShapes[slot % 2]);
    trainBatch.setMaterialAt(slot, trainSurface);
    trainBatch.setMatrixAt(slot, placed({ x: 0, y: 0, z: 0 }));
    trainBatch.setPassesAt(slot, SOLID);
  }
  const showTrains = pool(trainBatch, 2);

  // What is see-through and tinted: the streak behind each moving train (a
  // strip lying on the track, solid at the train and fading away behind
  // it), and the rings spreading from stations.
  const faint = new FlatMaterial({
    baseColor: "#ffffff",
    vertexColors: true,
    alphaMode: "blend",
    doubleSided: true,
    extraBits: [tintBit],
  });
  function faintBatch(size: number, geometry: Geometry3D) {
    const batch = new BatchedMesh3D({
      size,
      instanceData: { tint: { value: [1, 1, 1, 1], type: "vec4<f32>" } },
    });
    for (let slot = 0; slot < size; slot++) {
      batch.setGeometryAt(slot, geometry);
      batch.setMaterialAt(slot, faint);
      batch.setMatrixAt(slot, placed({ x: 0, y: 0, z: 0 }));
      batch.setPassesAt(slot, RenderPassBit.TRANSPARENT);
    }
    return batch;
  }
  const trails = faintBatch(MAX_TRAINS, trailGeometry());
  const showTrails = pool(trails);
  const rings = faintBatch(PULSE.most, ringGeometry());
  const showRings = pool(rings);
  view.root.addChild(trainBatch, trails, rings);

  let pulses: { at: Point; colour: string; bornMs: number }[] = [];

  function pulse(lineId: string, stationId: string, now: number) {
    const at = platforms.get(`${lineId}/${stationId}`);
    if (!at || pulses.length >= PULSE.most) return;
    pulses.push({ at, colour: lineColour(lineId), bornMs: now });
  }

  // On a pale line a white streak wouldn't show, nor a dark one on a dark.
  const trailColours = new Map(
    LINES.map((line) => [line.id, rgb(isPale(line.colour) ? INK : "#ffffff")]),
  );
  const stripeColours = new Map(
    LINES.map((line) => [line.id, rgb(line.colour)]),
  );
  const models = new Map<string, Model>();
  let drawn: Model[] = [];

  // Old drawings of the network, waiting to be thrown away. One destroyed
  // in the frame it was last drawn takes buffers the renderer is still
  // holding, and PixiJS warns of it; so each waits until two frames have
  // been drawn without it.
  let retired: Container3D[][] = [[], [], []];

  function setNetwork(
    stations: readonly Station[],
    segments: readonly TrackSegment[],
  ) {
    for (const child of [...network.children]) {
      network.removeChild(child);
      retired[0].push(child);
    }
    stationNames = new Map(stations.map((s) => [s.id, s.name]));
    const stationsById = new Map(stations.map((s) => [s.id, s]));
    realPlaces = new Map(
      stations.map((s) => [s.id, project(s.latitude, s.longitude)]),
    );
    const spots = idealise(
      realPlaces,
      segments.map((s) => [s.fromStationId, s.toStationId] as const),
      { spacing: STATION_SPACING },
    );
    platforms = new Map();
    incoming = new Map();

    const platform = (lineId: string, stationId: string) => {
      const key = `${lineId}/${stationId}`;
      const spot = spots.get(stationId);
      if (!platforms.has(key) && spot) {
        platforms.set(key, { x: spot.x, y: -lineDepth(lineId), z: spot.z });
      }
      return platforms.get(key);
    };

    // One length of track per pair of stations, whichever way trains run.
    const lengths = new Map<string, { lineId: string; a: Point; b: Point }>();
    for (const { lineId, fromStationId, toStationId } of segments) {
      const a = platform(lineId, fromStationId);
      const b = platform(lineId, toStationId);
      const from = stationsById.get(fromStationId);
      if (!a || !b || !from) continue;

      const into = `${lineId}/${toStationId}`;
      incoming.set(into, [...(incoming.get(into) ?? []), from]);

      const ends = [fromStationId, toStationId].sort().join("/");
      lengths.set(`${lineId}/${ends}`, { lineId, a, b });
    }

    calls = new Map();
    lineStations = new Map();
    for (const [key, point] of platforms) {
      const [lineId, stationId] = key.split("/");
      const station = stationsById.get(stationId);
      if (station) {
        lineStations.set(lineId, [
          ...(lineStations.get(lineId) ?? []),
          station,
        ]);
      }
      calls.set(stationId, [
        ...(calls.get(stationId) ?? []),
        { lineId, point },
      ]);
    }

    lineParts = new Map();
    for (const lineId of new Set([...lengths.values()].map((l) => l.lineId))) {
      const surface = surfaces.lines.get(lineId);
      if (!surface) continue;
      const stretches = [...lengths.values()]
        .filter((l) => l.lineId === lineId)
        .map(({ a, b }) => ({
          a,
          b,
          length: Math.hypot(a.x - b.x, a.z - b.z),
          heading: Math.atan2(b.x - a.x, b.z - a.z),
        }));

      // Sleepers: ticks across the track at even steps. They are what gives
      // a sense of speed from behind a train, where otherwise the track
      // ahead is one flat colour.
      const sleepers = stretches.flatMap(({ a, b, length, heading }) => {
        const clear = length - 2 * STATION.radius;
        const count = Math.max(0, Math.floor(clear / SLEEPER.gap));
        const first = (length - (count - 1) * SLEEPER.gap) / 2;
        return Array.from({ length: count }, (_, index) => ({
          at: between(a, b, (first + index * SLEEPER.gap) / length),
          heading,
        }));
      });

      // Where the line calls at a station, the Tube map's marker: a white
      // disc with a black rim.
      const stops = [...calls].flatMap(([stationId, there]) =>
        there
          .filter((call) => call.lineId === lineId)
          .map(({ point }) => ({ stationId, point })),
      );

      // The whole line is one batch: a slot for each piece of it.
      const batch = new BatchedMesh3D({
        size: Math.max(
          1,
          stretches.length + sleepers.length + stops.length * 2,
        ),
      });
      let slot = 0;
      const add = (
        geometry: Geometry3D,
        material: Material3D,
        where: Matrix4,
        passes: number,
      ) => {
        batch.setGeometryAt(slot, geometry);
        batch.setMaterialAt(slot, material);
        batch.setMatrixAt(slot, where);
        batch.setPassesAt(slot++, passes);
      };
      for (const { a, b, length, heading } of stretches) {
        add(
          shapes.track,
          surface.track,
          placed(between(a, b, 0.5), heading, 1, 1, length),
          SOLID,
        );
      }
      for (const { at, heading } of sleepers) {
        add(
          shapes.sleeper,
          surface.sleeper,
          placed({ ...at, y: at.y + TRACK.height / 2 }, heading),
          RenderPassBit.OPAQUE,
        );
      }
      for (const { point } of stops) {
        // Sunk until its top is only just proud of the track's, so that a
        // train standing here stands on it, not in it.
        const sunk = {
          ...point,
          y: point.y + TRACK.height / 2 + 0.006 - STATION.height / 2,
        };
        add(shapes.rim, surfaces.rim, placed(sunk), SOLID);
        add(shapes.face, surfaces.face, placed(sunk), SOLID);
      }

      const group = new Container3D();
      group.visible = !hiddenLines.has(lineId);
      group.addChild(batch);
      network.addChild(group);
      lineParts.set(lineId, { group, stops });
    }

    const poleBatch = new BatchedMesh3D({ size: Math.max(1, calls.size) });
    for (let slot = 0; slot < poleBatch.size; slot++) {
      poleBatch.setGeometryAt(slot, shapes.pole);
      poleBatch.setMaterialAt(slot, surfaces.pole);
      poleBatch.setMatrixAt(slot, placed({ x: 0, y: 0, z: 0 }));
      poleBatch.setPassesAt(slot, RenderPassBit.TRANSPARENT);
    }
    poles = { batch: poleBatch, show: pool(poleBatch) };
    network.addChild(poleBatch);
    drawPoles();

    if (!framed && spots.size > 0) {
      const inFrame = [...platforms]
        .filter(([key]) => key.startsWith(`${HOME_LINE_ID}/`))
        .map(([, point]) => point);
      frameMap(inFrame.length > 0 ? inFrame : [...spots.values()]);
      framed = true;
    }

    // Trains that arrived before the network did can now be placed.
    for (const model of models.values()) brief(model, model.train);
    seek();
  }

  // A glass pillar joins the markers of a station that several lines share,
  // as far as those lines are showing.
  function drawPoles() {
    if (!poles) return;
    let count = 0;
    for (const there of calls.values()) {
      const heights = there
        .filter((call) => !hiddenLines.has(call.lineId))
        .map((call) => call.point.y);
      if (heights.length < 2) continue;
      const top = Math.max(...heights);
      const bottom = Math.min(...heights);
      poles.batch.setMatrixAt(
        count++,
        placed(
          { x: there[0].point.x, y: (top + bottom) / 2, z: there[0].point.z },
          0,
          1,
          top - bottom,
        ),
      );
    }
    poles.show(count);
  }

  function setHiddenLines(lineIds: ReadonlySet<string>) {
    hiddenLines = lineIds;
    for (const [lineId, { group }] of lineParts) {
      group.visible = !hiddenLines.has(lineId);
    }
    drawPoles();
  }

  // Points the camera at the default view. Only
  // once: after that the view is the viewer's to move, though a click on the
  // background brings it back here.
  type View = { position: Point; target: Point };
  let framed = false;
  const home: View = {
    position: { x: 0, y: 70, z: 50 },
    target: { x: 0, y: 0, z: 0 },
  };
  function frameMap(spots: Spot[]) {
    const xs = spots.map((spot) => spot.x);
    const zs = spots.map((spot) => spot.z);
    const level = -lineDepth(HOME_LINE_ID);
    home.target = {
      x: (Math.min(...xs) + Math.max(...xs)) / 2,
      y: level,
      z: (Math.min(...zs) + Math.max(...zs)) / 2,
    };

    // Back off until every spot is on screen with the margin to spare. The
    // view is at a slant, so the near spots spread wider than the far ones
    // and there is no neat sum for it: try it and see.
    const aspect = host ? host.clientWidth / Math.max(1, host.clientHeight) : 1;
    const from = (away: number): Point => ({
      x: home.target.x + HOME_DIRECTION.x * away,
      y: home.target.y + HOME_DIRECTION.y * away,
      z: home.target.z + HOME_DIRECTION.z * away,
    });
    const fits = (away: number) =>
      spots.every((spot) => {
        const seen = inPicture(
          { position: from(away), target: home.target },
          camera.fov,
          aspect,
          { x: spot.x, y: level, z: spot.z },
        );
        return (
          seen &&
          Math.max(Math.abs(seen.x), Math.abs(seen.y)) * HOME_MARGIN <= 1
        );
      });
    let away = 1;
    while (!fits(away) && away < orbit.maxDistance) away *= 1.03;

    home.position = from(away);
    camera.position.copyFrom(home.position);
    target.copyFrom(home.target);
    camera.lookAt(target);
  }

  // Takes in a train's latest row.
  function brief(model: Model, train: Train) {
    const firstStopId = (t: Train) => t.upcomingStops[0]?.stationId;
    if (firstStopId(model.train) !== firstStopId(train)) {
      model.lastHeadingForId = firstStopId(model.train);
    }
    model.train = train;
    model.stops = train.upcomingStops
      .filter((stop) => platforms.has(`${train.lineId}/${stop.stationId}`))
      .map((stop) => ({
        stationId: stop.stationId,
        arrivalMs: Number(stop.expectedArrival.microsSinceUnixEpoch) / 1000,
      }));

    const [first] = model.stops;
    const secondsAway = first ? (first.arrivalMs - Date.now()) / 1000 : 0;
    model.previousId =
      first &&
      previousStationId(
        train.currentLocation,
        incoming.get(`${train.lineId}/${first.stationId}`) ?? [],
        model.lastHeadingForId,
        (stationId) =>
          secondsAway <=
          runTimeSeconds(kmBetween(stationId, first.stationId)) +
            REACH_SLACK_SECONDS,
      );
    model.elsewhereId =
      first && !model.previousId
        ? namedStationId(
            train.currentLocation,
            (lineStations.get(train.lineId) ?? []).filter(
              (station) => station.id !== first.stationId,
            ),
          )
        : undefined;
  }

  // How far apart two stations really are, whatever the map makes of them.
  function kmBetween(fromId: string, toId: string): number {
    const here = realPlaces.get(fromId);
    const there = realPlaces.get(toId);
    return here && there ? Math.hypot(here.x - there.x, here.z - there.z) : 1;
  }

  function setTrains(trains: readonly Train[]) {
    const seen = new Set<string>();
    for (const train of trains) {
      seen.add(train.id);
      let model = models.get(train.id);
      if (!model) {
        model = {
          train,
          stops: [],
          previousId: undefined,
          elsewhereId: undefined,
          lastHeadingForId: undefined,
          stretch: "",
          fraction: 0,
          shown: undefined,
          heading: 0,
          facing: 0,
          aimedAt: undefined,
          speed: 0,
        };
        models.set(train.id, model);
      }
      brief(model, train);
    }
    for (const id of models.keys()) {
      if (!seen.has(id)) models.delete(id);
    }
    seek();
  }

  // Where a model should be right now: at a spot, or some way along a
  // stretch of track, in which case it is turned to face along it.
  type OnTrack = { from: Point; to: Point; stretch: string; fraction: number };
  type Place = { point: Point } | OnTrack;

  function place(model: Model, now: number): Place | undefined {
    const where = whereabouts(model.stops, now, model.previousId, kmBetween);
    if (!where) return undefined;
    const { lineId } = model.train;
    const to = platforms.get(`${lineId}/${where.toId}`);
    const from = where.fromId && platforms.get(`${lineId}/${where.fromId}`);
    if (!to) return undefined;
    if (!from) {
      // With stops still to come, it is on its way from we know not where.
      const msAway = model.stops[0].arrivalMs - now;
      if (msAway <= 0) return { point: to };
      const elsewhere =
        model.elsewhereId && platforms.get(`${lineId}/${model.elsewhereId}`);
      if (elsewhere) return { point: elsewhere };
      return msAway <= NEARLY_THERE_MS ? { point: to } : undefined;
    }

    const stretch = `${where.fromId}/${where.toId}`;
    const fraction =
      stretch === model.stretch
        ? Math.max(model.fraction, where.fraction)
        : where.fraction;
    // Reaching the end of the stretch it was on, or pulling away from the
    // start of this one, is an arrival or a departure.
    const arrived =
      stretch !== model.stretch && model.stretch.endsWith(`/${where.fromId}`);
    const departed =
      stretch === model.stretch && model.fraction === 0 && fraction > 0;
    if (arrived || departed) pulse(lineId, where.fromId!, now);
    model.stretch = stretch;
    model.fraction = fraction;
    if (from.x !== to.x || from.z !== to.z) {
      model.heading = Math.atan2(to.x - from.x, to.z - from.z);
    }
    return { from, to, stretch: `${lineId}/${stretch}`, fraction };
  }

  // Every model's place, with the trains that share a stretch of track moved
  // apart so that none is drawn inside another. The predictions put them
  // there: two trains a kilometre apart on a long run that the map draws
  // short, or a train held behind another and given the same arrival time.
  function places(now: number): Map<Model, Point> {
    const points = new Map<Model, Point>();
    const queues = new Map<string, { model: Model; place: OnTrack }[]>();
    for (const model of models.values()) {
      if (hiddenLines.has(model.train.lineId)) continue;
      const found = place(model, now);
      if (!found) continue;
      if ("point" in found) points.set(model, found.point);
      else {
        queues.set(found.stretch, [
          ...(queues.get(found.stretch) ?? []),
          { model, place: found },
        ]);
      }
    }
    for (const queue of queues.values()) {
      const { from, to } = queue[0].place;
      const length = Math.hypot(to.x - from.x, to.z - from.z);
      const fractions = queue.map(({ place }) => place.fraction);
      const apart =
        queue.length > 1 && length > 0
          ? spaced(fractions, HEADWAY / length)
          : fractions;
      queue.forEach(({ model }, index) =>
        points.set(model, between(from, to, apart[index])),
      );
    }
    return points;
  }

  // The camera is the viewer's to move, unless it is following a train or
  // flying to a view: of a station, or the default one. What was picked stays
  // picked, with its facts on show, until something else is.
  let followingId: string | undefined;
  let stationId: string | undefined;
  let flight: View | undefined;
  let factsSentAt = 0;

  function follow(id: string) {
    followingId = id;
    stationId = undefined;
    flight = undefined;
    orbit.enabled = false;
    factsSentAt = 0; // Send the facts on the next frame.
  }

  // Flies in on a station from whichever side the camera is already on.
  function visit(id: string) {
    const there = (calls.get(id) ?? []).filter(
      (call) => !hiddenLines.has(call.lineId),
    );
    if (there.length === 0) return;
    const heights = there.map((call) => call.point.y);
    const centre = {
      x: there[0].point.x,
      y: (Math.max(...heights) + Math.min(...heights)) / 2,
      z: there[0].point.z,
    };
    let across = {
      x: camera.position.x - centre.x,
      z: camera.position.z - centre.z,
    };
    if (Math.hypot(across.x, across.z) < 1e-4) across = { x: 0, z: 1 };
    const level = towards({ x: across.x, y: 0, z: across.z });
    const outwards = towards({ x: level.x * 0.8, y: 0.6, z: level.z * 0.8 });

    followingId = undefined;
    stationId = id;
    flight = {
      position: {
        x: centre.x + outwards.x * STATION_VIEW_DISTANCE,
        y: centre.y + outwards.y * STATION_VIEW_DISTANCE,
        z: centre.z + outwards.z * STATION_VIEW_DISTANCE,
      },
      target: centre,
    };
    orbit.enabled = false;
    factsSentAt = 0;
  }

  // What `select` asked for, until it can be found on the map.
  let wanted: Selection | undefined;

  function select(selection: Selection | undefined) {
    wanted = selection;
    if (selection) seek();
    else goHome();
  }

  function seek() {
    // A train can't be followed until there is track to put it on.
    if (!wanted || platforms.size === 0) return;
    if (wanted.kind === "train" && models.has(wanted.id)) follow(wanted.id);
    else if (wanted.kind === "station" && calls.has(wanted.id))
      visit(wanted.id);
    else return;
    wanted = undefined;
  }

  function goHome() {
    if (followingId || stationId) listeners?.onSelect(undefined);
    followingId = undefined;
    stationId = undefined;
    flight = home;
    orbit.enabled = false;
  }

  // Where TfL last reported a train. Often it says only "At Platform",
  // without saying whose; then the station is the one the train must be at
  // to be heading for its next stop, if we have worked that out.
  function lastSeen({ train, previousId }: Model): string {
    const reported = train.currentLocation.trim();
    const station = previousId && stationNames.get(previousId);
    return /^at platform$/i.test(reported) && station
      ? `${reported} (${station})`
      : reported;
  }

  function trainFacts(model: Model, now: number): Facts {
    const { train, stops } = model;
    return {
      kind: "train",
      lineId: train.lineId,
      towards: train.towards,
      vehicleId: train.vehicleId,
      lastSeen: lastSeen(model),
      stops: stops
        .filter((stop) => stop.arrivalMs > now)
        .map((stop) => ({
          name: stationNames.get(stop.stationId) ?? stop.stationId,
          secondsAway: Math.round((stop.arrivalMs - now) / 1000),
        })),
    };
  }

  function stationFacts(id: string, now: number): Facts {
    const arrivals = [...models.values()].flatMap(({ train, stops }) =>
      stops
        .filter((stop) => stop.stationId === id && stop.arrivalMs > now)
        .map((stop) => ({
          trainId: train.id,
          lineId: train.lineId,
          towards: train.towards,
          secondsAway: Math.round((stop.arrivalMs - now) / 1000),
        })),
    );
    return {
      kind: "station",
      name: stationNames.get(id) ?? id,
      lineIds: (calls.get(id) ?? []).map((call) => call.lineId),
      arrivals: arrivals.sort((a, b) => a.secondsAway - b.secondsAway),
    };
  }

  // Slides the camera and what it looks at across the map together, in the
  // directions of the keys held down, as the viewer sees them, and swings it
  // round what it looks at.
  const held = new Set<string>();
  function slide(elapsed: number) {
    let rightwards = 0;
    let forwards = 0;
    let clockwise = 0;
    for (const key of held) {
      rightwards += SLIDE_KEYS[key]?.[0] ?? 0;
      forwards += SLIDE_KEYS[key]?.[1] ?? 0;
      clockwise += TURN_KEYS[key] ?? 0;
    }
    if (clockwise !== 0) {
      // For the map to turn one way, the camera goes round it the other.
      const angle = -clockwise * SWING_PER_SECOND * elapsed;
      const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
      const [out, along] = [
        camera.position.x - target.x,
        camera.position.z - target.z,
      ];
      camera.position.x = target.x + out * cos - along * sin;
      camera.position.z = target.z + out * sin + along * cos;
    }
    if (rightwards === 0 && forwards === 0) return;
    const x = target.x - camera.position.x;
    const z = target.z - camera.position.z;
    // Looking straight down there is no forwards, so nothing to slide along.
    if (Math.hypot(x, z) < 1e-4) return;
    const forward = towards({ x, y: 0, z });
    const reach =
      distance(camera.position, target) * SLIDE_PER_SECOND * elapsed;
    const way = towards({
      x: -forward.z * rightwards + forward.x * forwards,
      y: 0,
      z: forward.x * rightwards + forward.z * forwards,
    });
    const shift = { x: way.x * reach, y: 0, z: way.z * reach };
    camera.position.add(shift);
    target.add(shift);
  }

  function onKeyDown(event: KeyboardEvent) {
    if (!host || !(event.code in SLIDE_KEYS || event.code in TURN_KEYS)) return;
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    held.add(event.code);
    // Taking the controls cuts a flight short.
    if (flight) {
      flight = undefined;
      orbit.enabled = true;
    }
  }
  window.addEventListener("keydown", onKeyDown);
  window.addEventListener("keyup", (event) => held.delete(event.code));
  window.addEventListener("blur", () => held.clear());

  let lastFrame = performance.now();

  function frame() {
    const now = Date.now();
    const elapsed = (performance.now() - lastFrame) / 1000;
    lastFrame = performance.now();
    const catchUp = 1 - Math.exp(-CATCH_UP_PER_SECOND * elapsed);
    const swing = 1 - Math.exp(-TURN_PER_SECOND * elapsed);
    const quicken = 1 - Math.exp(-SPEED_EASE_PER_SECOND * elapsed);

    for (const old of retired.pop()!) old.destroy({ children: true });
    retired = [[], ...retired];

    drawn = [];
    let followed: Model | undefined;
    const points = places(now);
    for (const model of models.values()) {
      if (drawn.length >= MAX_TRAINS) break;
      const point = points.get(model);
      if (!point) {
        // When it is next drawn, it starts afresh.
        model.shown = undefined;
        model.aimedAt = undefined;
        model.speed = 0;
        continue;
      }
      // Leftwards of the way it is heading.
      const goal = {
        x: point.x + Math.cos(model.heading) * LANE,
        y: point.y,
        z: point.z - Math.sin(model.heading) * LANE,
      };
      const pace = model.aimedAt
        ? Math.min(
            FASTEST,
            distance(model.aimedAt, goal) / Math.max(elapsed, 1e-3),
          )
        : 0;
      model.speed += (pace - model.speed) * quicken;
      model.aimedAt = goal;

      // A new train starts in place; after that it glides and swings round.
      if (model.shown) {
        approach(model.shown, goal, catchUp);
        const by = turn(model.facing, model.heading);
        model.facing += Math.abs(by) > REVERSAL ? by : by * swing;
      } else {
        model.shown = { ...goal };
        model.facing = model.heading;
      }

      const index = drawn.length;
      const { lineId } = model.train;
      const onTrack = { ...model.shown, y: model.shown.y + TRACK.height / 2 };
      trainBatch.setMatrixAt(index * 2, placed(onTrack, model.facing));
      trainBatch.setMatrixAt(index * 2 + 1, placed(onTrack, model.facing));
      const [red, green, blue] = stripeColours.get(lineId) ?? [1, 1, 1];
      trainBatch.setInstanceDataAt(index * 2 + 1, "tint", red, green, blue, 1);

      onTrack.y += 0.014;
      const streak = Math.min(TRAIL.longest, model.speed * TRAIL.seconds);
      trails.setMatrixAt(
        index,
        placed(onTrack, model.facing, TRAIL.width, 1, Math.max(streak, 1e-4)),
      );
      const [r, g, b] = trailColours.get(lineId) ?? rgb(INK);
      trails.setInstanceDataAt(index, "tint", r, g, b, 1);

      drawn.push(model);
      if (model.train.id === followingId) followed = model;
    }
    showTrains(drawn.length);
    showTrails(drawn.length);

    pulses = pulses.filter(({ bornMs }) => now - bornMs < PULSE.ms);
    pulses.forEach(({ at, colour, bornMs }, index) => {
      const age = (now - bornMs) / PULSE.ms;
      const radius =
        STATION.radius * (1 + (PULSE.reach - 1) * (1 - (1 - age) ** 2));
      rings.setMatrixAt(
        index,
        placed(
          { x: at.x, y: at.y + TRACK.height / 2 + 0.016, z: at.z },
          0,
          radius,
          1,
          radius,
        ),
      );
      const [red, green, blue] = rgb(colour);
      const fade = 0.85 * (1 - age) ** 1.5;
      rings.setInstanceDataAt(index, "tint", red, green, blue, fade);
    });
    showRings(pulses.length);

    // The followed train has left the map, or its line has been hidden.
    if (followingId && !followed) goHome();

    const ease = 1 - Math.exp(-CAMERA_EASE_PER_SECOND * elapsed);
    if (followed?.shown) {
      const forward = {
        x: Math.sin(followed.facing),
        z: Math.cos(followed.facing),
      };
      const { x, y, z } = followed.shown;
      approach(
        camera.position,
        {
          x: x - forward.x * FOLLOW.behind - forward.z * FOLLOW.aside,
          y: y + FOLLOW.above,
          z: z - forward.z * FOLLOW.behind + forward.x * FOLLOW.aside,
        },
        ease,
      );
      approach(
        target,
        { x: x + forward.x * FOLLOW.ahead, y, z: z + forward.z * FOLLOW.ahead },
        ease,
      );
      camera.lookAt(target);
    } else if (flight) {
      approach(camera.position, flight.position, ease);
      approach(target, flight.target, ease);
      if (distance(camera.position, flight.position) < 0.05) {
        camera.position.copyFrom(flight.position);
        target.copyFrom(flight.target);
        flight = undefined;
        orbit.enabled = true;
      }
      camera.lookAt(target);
    } else {
      slide(elapsed);
      orbit.update(app.ticker);
    }

    if ((followed || stationId) && now - factsSentAt >= 1000) {
      factsSentAt = now;
      listeners?.onSelect(
        followed ? trainFacts(followed, now) : stationFacts(stationId!, now),
      );
    }
    aimSun();
  }
  app.ticker.add(frame);

  function describeTrain(model: Model): Hover {
    const { train, stops } = model;
    const now = Date.now();
    const next =
      stops.find((stop) => stop.arrivalMs > now) ?? stops[stops.length - 1];
    const lines = [lastSeen(model) || "Location not reported"];
    if (next) {
      const name = stationNames.get(next.stationId) ?? "its next station";
      const seconds = Math.round((next.arrivalMs - now) / 1000);
      lines.push(seconds > 0 ? `${name} in ${seconds}s` : `Due at ${name}`);
    }
    return {
      title: `${lineName(train.lineId)} line to ${train.towards || "?"}`,
      lines,
    };
  }

  // What is under the pointer: a train, a station's id, or nothing. Batches
  // have no say in what the pointer is over, so this works it out from where
  // things were last drawn: whichever the line of sight meets first.
  const pointer = new ScreenPoint();
  function pick(event: PointerEvent): Model | string | undefined {
    const bounds = app.canvas.getBoundingClientRect();
    pointer.set(event.clientX - bounds.left, event.clientY - bounds.top);
    const ray: Ray = view.screenToRay(pointer);

    let nearest = Infinity;
    let picked: Model | string | undefined;
    const consider = (found: number | undefined, what: Model | string) => {
      if (found === undefined || found >= nearest) return;
      nearest = found;
      picked = what;
    };
    for (const model of drawn) {
      const { x, y, z } = model.shown!;
      consider(
        distanceToBall(
          ray,
          { x, y: y + TRACK.height / 2 + 0.05, z },
          TRAIN_GRIP,
        ),
        model,
      );
    }
    for (const { group, stops } of lineParts.values()) {
      if (!group.visible) continue;
      for (const { stationId, point } of stops) {
        consider(
          distanceToDisc(
            ray,
            { ...point, y: point.y + TRACK.height / 2 + 0.01 },
            STATION.radius,
          ),
          stationId,
        );
      }
    }
    return picked;
  }

  function onPointerMove(event: PointerEvent) {
    const picked = pick(event);
    view.cursor = picked ? "pointer" : "default";
    const hover =
      typeof picked === "object"
        ? describeTrain(picked)
        : picked !== undefined
          ? { title: stationNames.get(picked) ?? picked, lines: [] }
          : undefined;
    listeners?.onHover(hover, event.clientX, event.clientY);
  }
  const onPointerLeave = () => listeners?.onHover(undefined, 0, 0);

  // A click is a press and release in one place; anything else is a drag,
  // which moves the camera. A click on a train follows it, a click on a
  // station flies in on it, and a click anywhere else goes back to the
  // default view.
  let pressedAt: { x: number; y: number } | undefined;
  function onPointerDown(event: PointerEvent) {
    pressedAt =
      event.button === 0 ? { x: event.clientX, y: event.clientY } : undefined;
  }
  function onPointerUp(event: PointerEvent) {
    const press = pressedAt;
    pressedAt = undefined;
    if (!press) return;
    if (Math.hypot(event.clientX - press.x, event.clientY - press.y) > 4)
      return;
    const picked = pick(event);
    wanted = undefined;
    if (typeof picked === "object") {
      follow(picked.train.id);
      listeners?.onPick({ kind: "train", id: picked.train.id });
    } else if (picked !== undefined) {
      visit(picked);
      listeners?.onPick({ kind: "station", id: picked });
    } else {
      goHome();
      listeners?.onPick(undefined);
    }
  }
  app.canvas.addEventListener("pointermove", onPointerMove);
  app.canvas.addEventListener("pointerleave", onPointerLeave);
  app.canvas.addEventListener("pointerdown", onPointerDown);
  app.canvas.addEventListener("pointerup", onPointerUp);

  // Somewhere for a debugging session to get hold of the scene.
  if (import.meta.env.DEV) Object.assign(window, { __scene: { app, view } });

  return {
    scene: { setNetwork, setTrains, setHiddenLines, select },
    // Puts the canvas wherever it is wanted now, or parks it.
    dock() {
      const { canvas, ticker } = app;
      if (!host) {
        ticker.stop();
        held.clear();
        canvas.remove();
      } else if (canvas.parentElement !== host) {
        host.appendChild(canvas);
        app.resizeTo = host;
        app.resize();
        ticker.start();
      }
    },
  };
}
