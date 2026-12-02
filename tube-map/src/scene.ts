// The three.js scene: the network drawn once, and a model train for every
// row of the train table, moved a little every frame.

import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import type { Selection } from "./bookmark";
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
import { liveryGeometry, stripeGeometry } from "./trainModel";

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
const HOME_DIRECTION = new THREE.Vector3(0, 0.7, 0.5).normalize();

// Which way the sun is: up, to the west and a little to the south.
const SUNWARDS = new THREE.Vector3(-0.45, 1, 0.35).normalize();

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
  shown: THREE.Vector3 | undefined;
  heading: number;
  facing: number;
  // Where it was last meant to be, and from that how fast it is going, in
  // the scene's units a second.
  aimedAt: THREE.Vector3 | undefined;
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
  dispose(): void;
};

export function createScene(
  container: HTMLElement,
  { onHover, onSelect, onPick }: Listeners,
): Scene {
  const renderer = new THREE.WebGLRenderer({
    antialias: true,
    // The map is hundreds of units across and its details are hundredths of
    // one apart, which is more than an ordinary depth buffer can tell apart.
    logarithmicDepthBuffer: true,
  });
  renderer.setPixelRatio(window.devicePixelRatio);
  container.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(PAPER);
  // Light from all round, a little warmer from above than from the paper
  // below, and a sun over the viewer's left shoulder that casts shadows: each
  // line's onto the lines beneath it, and everything's onto the paper, which
  // is what shows how the levels are stacked.
  scene.add(new THREE.HemisphereLight("#ffffff", "#cfc8b4", 2.0));
  const sun = new THREE.DirectionalLight("#fff6e6", 1.7);
  sun.castShadow = true;
  sun.shadow.mapSize.set(4096, 4096);
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.02;
  scene.add(sun, sun.target);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  // The paper itself: nothing but the shadows that fall on it.
  const paper = new THREE.Mesh(
    new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2),
    new THREE.ShadowMaterial({ color: "#3a3320", opacity: 0.15 }),
  );
  paper.scale.set(5000, 1, 5000);
  paper.position.y = -(LINES.length * lineDepth(LINES[1].id) + 0.3);
  paper.receiveShadow = true;
  scene.add(paper);

  // The shadows are only worked out around what is being looked at, and more
  // finely the closer the camera is.
  function aimSun() {
    const reach = THREE.MathUtils.clamp(
      camera.position.distanceTo(controls.target) * 0.9,
      6,
      500,
    );
    sun.target.position.copy(controls.target);
    sun.position
      .copy(controls.target)
      .addScaledVector(SUNWARDS, reach * 2 + 50);
    const shade = sun.shadow.camera;
    shade.left = shade.bottom = -reach;
    shade.right = shade.top = reach;
    shade.near = 1;
    shade.far = reach * 4 + 100;
    shade.updateProjectionMatrix();
  }

  const camera = new THREE.PerspectiveCamera(40, 1, 0.05, 6000);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.maxPolarAngle = Math.PI * 0.62;
  controls.minDistance = 1.5;
  controls.maxDistance = 150 * STATION_SPACING;

  // The network, rebuilt whenever the station or track tables change.
  const network = new THREE.Group();
  scene.add(network);
  // Each line's track and station markers, so that a line can be hidden.
  let lineParts = new Map<
    string,
    { group: THREE.Group; markers: THREE.InstancedMesh; stationIds: string[] }
  >();
  let hiddenLines: ReadonlySet<string> = new Set();
  // Station id to where each line calls there.
  let calls = new Map<string, { lineId: string; point: Point }[]>();
  let poles: THREE.InstancedMesh | undefined;
  let stationNames = new Map<string, string>();
  // Where each station really is, in kilometres, for judging journey times.
  let realPlaces = new Map<string, Spot>();
  // "<lineId>/<stationId>" to that station's spot on that line's level.
  let platforms = new Map<string, Point>();
  // "<lineId>/<stationId>" to the stations with track leading there.
  let incoming = new Map<string, Station[]>();
  // Line id to the stations it calls at.
  let lineStations = new Map<string, Station[]>();

  const livery = new THREE.InstancedMesh(
    liveryGeometry(),
    new THREE.MeshLambertMaterial({ vertexColors: true }),
    MAX_TRAINS,
  );
  const stripes = new THREE.InstancedMesh(
    stripeGeometry(),
    new THREE.MeshLambertMaterial(),
    MAX_TRAINS,
  );
  for (const mesh of [livery, stripes]) {
    mesh.count = 0;
    mesh.frustumCulled = false;
    mesh.castShadow = true;
    scene.add(mesh);
  }

  // The streak behind each moving train: a strip lying on the track, solid
  // at the train and fading away behind it.
  const trailShape = new THREE.PlaneGeometry(1, 1)
    .rotateX(-Math.PI / 2)
    .translate(0, 0, -0.5);
  const trailPositions = trailShape.getAttribute("position");
  trailShape.setAttribute(
    "color",
    new THREE.Float32BufferAttribute(
      Array.from({ length: trailPositions.count }, (_, corner) => [
        1,
        1,
        1,
        trailPositions.getZ(corner) > -0.5 ? 0.9 : 0,
      ]).flat(),
      4,
    ),
  );
  const trails = new THREE.InstancedMesh(
    trailShape,
    new THREE.MeshBasicMaterial({
      vertexColors: true,
      transparent: true,
      depthWrite: false,
    }),
    MAX_TRAINS,
  );
  trails.count = 0;
  trails.frustumCulled = false;
  scene.add(trails);

  // The rings spreading from stations. Each fades as it grows, which takes a
  // number per ring that three.js has no place for, so the material is
  // taught to read one.
  const fades = new THREE.InstancedBufferAttribute(
    new Float32Array(PULSE.most),
    1,
  );
  const ringMaterial = new THREE.MeshBasicMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  ringMaterial.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        "#include <common>\nattribute float fade;\nvarying float vFade;",
      )
      .replace(
        "#include <begin_vertex>",
        "#include <begin_vertex>\nvFade = fade;",
      );
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nvarying float vFade;")
      .replace(
        "#include <color_fragment>",
        "#include <color_fragment>\ndiffuseColor.a *= vFade;",
      );
  };
  const rings = new THREE.InstancedMesh(
    new THREE.RingGeometry(0.86, 1, 48)
      .rotateX(-Math.PI / 2)
      .setAttribute("fade", fades),
    ringMaterial,
    PULSE.most,
  );
  rings.count = 0;
  rings.frustumCulled = false;
  scene.add(rings);
  let pulses: { at: Point; colour: string; bornMs: number }[] = [];

  function pulse(lineId: string, stationId: string, now: number) {
    const at = platforms.get(`${lineId}/${stationId}`);
    if (!at || pulses.length >= PULSE.most) return;
    pulses.push({ at, colour: lineColour(lineId), bornMs: now });
  }

  // On a pale line a white streak wouldn't show, nor a dark one on a dark.
  const trailColours = new Map(
    LINES.map((line) => {
      const { r, g, b } = new THREE.Color(line.colour);
      const pale = 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.35;
      return [line.id, new THREE.Color(pale ? INK : "#ffffff")];
    }),
  );
  const models = new Map<string, Model>();
  let drawn: Model[] = [];

  function setNetwork(
    stations: readonly Station[],
    segments: readonly TrackSegment[],
  ) {
    for (const child of [...network.children]) {
      network.remove(child);
      disposeOf(child);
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

    const placer = new THREE.Object3D();
    lineParts = new Map();
    for (const lineId of new Set([...lengths.values()].map((l) => l.lineId))) {
      const group = new THREE.Group();
      group.visible = !hiddenLines.has(lineId);

      const stretches = [...lengths.values()].filter(
        (l) => l.lineId === lineId,
      );
      const track = new THREE.InstancedMesh(
        new THREE.BoxGeometry(TRACK.width, TRACK.height, 1),
        new THREE.MeshLambertMaterial({ color: lineColour(lineId) }),
        stretches.length,
      );
      stretches.forEach(({ a, b }, index) => {
        const midpoint = between(a, b, 0.5);
        placer.position.set(midpoint.x, midpoint.y, midpoint.z);
        placer.scale.set(1, 1, Math.hypot(a.x - b.x, a.z - b.z));
        placer.lookAt(b.x, b.y, b.z);
        placer.updateMatrix();
        track.setMatrixAt(index, placer.matrix);
      });

      // Sleepers: ticks across the track at even steps, a shade off its
      // colour. They are what gives a sense of speed from behind a train,
      // where otherwise the track ahead is one flat colour.
      const sleeperPlaces = stretches.flatMap(({ a, b }) => {
        const length = Math.hypot(a.x - b.x, a.z - b.z);
        const clear = length - 2 * STATION.radius;
        const count = Math.max(0, Math.floor(clear / SLEEPER.gap));
        const first = (length - (count - 1) * SLEEPER.gap) / 2;
        return Array.from({ length: count }, (_, index) => ({
          at: between(a, b, (first + index * SLEEPER.gap) / length),
          towards: b,
        }));
      });
      const shade = new THREE.Color(lineColour(lineId));
      const pale =
        0.2126 * shade.r + 0.7152 * shade.g + 0.0722 * shade.b > 0.35;
      shade.lerp(new THREE.Color(pale ? "#000000" : "#ffffff"), 0.22);
      const sleepers = new THREE.InstancedMesh(
        new THREE.BoxGeometry(TRACK.width, SLEEPER.height, SLEEPER.length),
        new THREE.MeshLambertMaterial({ color: shade }),
        Math.max(1, sleeperPlaces.length),
      );
      sleepers.count = sleeperPlaces.length;
      sleepers.receiveShadow = true;
      placer.scale.set(1, 1, 1);
      sleeperPlaces.forEach(({ at, towards }, index) => {
        placer.position.set(at.x, at.y + TRACK.height / 2, at.z);
        placer.lookAt(towards.x, at.y + TRACK.height / 2, towards.z);
        placer.updateMatrix();
        sleepers.setMatrixAt(index, placer.matrix);
      });
      group.add(sleepers);

      // Where the line calls at a station, the Tube map's marker: a white
      // disc with a black rim.
      const stops = [...calls].flatMap(([stationId, there]) =>
        there
          .filter((call) => call.lineId === lineId)
          .map(({ point }) => ({ stationId, point })),
      );
      const discs = (radius: number, height: number, colour: string) =>
        new THREE.InstancedMesh(
          new THREE.CylinderGeometry(radius, radius, height, 24),
          new THREE.MeshLambertMaterial({ color: colour }),
          Math.max(1, stops.length),
        );
      const rims = discs(STATION.radius, STATION.height, INK);
      const faces = discs(
        STATION.radius - STATION.rim,
        STATION.height + 0.008,
        "#ffffff",
      );
      rims.count = faces.count = stops.length;
      placer.rotation.set(0, 0, 0);
      placer.scale.set(1, 1, 1);
      stops.forEach(({ point }, index) => {
        // Sunk until its top is only just proud of the track's, so that a
        // train standing here stands on it, not in it.
        placer.position.set(
          point.x,
          point.y + TRACK.height / 2 + 0.006 - STATION.height / 2,
          point.z,
        );
        placer.updateMatrix();
        rims.setMatrixAt(index, placer.matrix);
        faces.setMatrixAt(index, placer.matrix);
      });

      for (const mesh of [track, rims, faces]) {
        mesh.castShadow = true;
        mesh.receiveShadow = true;
      }
      group.add(track, rims, faces);
      network.add(group);
      lineParts.set(lineId, {
        group,
        markers: rims,
        stationIds: stops.map(({ stationId }) => stationId),
      });
    }

    poles = new THREE.InstancedMesh(
      new THREE.CylinderGeometry(PILLAR_RADIUS, PILLAR_RADIUS, 1, 12, 1, true),
      // Faint glass: a hint that the levels are one station, and no more.
      new THREE.MeshBasicMaterial({
        color: INK,
        transparent: true,
        opacity: 0.15,
        depthWrite: false,
        side: THREE.DoubleSide,
      }),
      Math.max(1, calls.size),
    );
    network.add(poles);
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
    const placer = new THREE.Object3D();
    let count = 0;
    for (const there of calls.values()) {
      const heights = there
        .filter((call) => !hiddenLines.has(call.lineId))
        .map((call) => call.point.y);
      if (heights.length < 2) continue;
      const top = Math.max(...heights);
      const bottom = Math.min(...heights);
      placer.position.set(
        there[0].point.x,
        (top + bottom) / 2,
        there[0].point.z,
      );
      placer.scale.set(1, top - bottom, 1);
      placer.updateMatrix();
      poles.setMatrixAt(count++, placer.matrix);
    }
    poles.count = count;
    poles.instanceMatrix.needsUpdate = true;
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
  let framed = false;
  const home = { position: new THREE.Vector3(), target: new THREE.Vector3() };
  function frameMap(spots: Spot[]) {
    const xs = spots.map((spot) => spot.x);
    const zs = spots.map((spot) => spot.z);
    const level = -lineDepth(HOME_LINE_ID);
    home.target.set(
      (Math.min(...xs) + Math.max(...xs)) / 2,
      level,
      (Math.min(...zs) + Math.max(...zs)) / 2,
    );

    // Back off until every spot is on screen with the margin to spare. The
    // view is at a slant, so the near spots spread wider than the far ones
    // and there is no neat sum for it: try it and see.
    const seen = new THREE.Vector3();
    const fits = (distance: number) => {
      camera.position
        .copy(home.target)
        .addScaledVector(HOME_DIRECTION, distance);
      camera.lookAt(home.target);
      camera.updateMatrixWorld();
      return spots.every((spot) => {
        seen.set(spot.x, level, spot.z).project(camera);
        return Math.max(Math.abs(seen.x), Math.abs(seen.y)) * HOME_MARGIN <= 1;
      });
    };
    let distance = 1;
    while (!fits(distance) && distance < controls.maxDistance) distance *= 1.03;

    home.position.copy(camera.position);
    controls.target.copy(home.target);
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
  type View = { position: THREE.Vector3; target: THREE.Vector3 };
  let followingId: string | undefined;
  let stationId: string | undefined;
  let flight: View | undefined;
  let factsSentAt = 0;

  function follow(id: string) {
    followingId = id;
    stationId = undefined;
    flight = undefined;
    controls.enabled = false;
    factsSentAt = 0; // Send the facts on the next frame.
  }

  // Flies in on a station from whichever side the camera is already on.
  function visit(id: string) {
    const there = (calls.get(id) ?? []).filter(
      (call) => !hiddenLines.has(call.lineId),
    );
    if (there.length === 0) return;
    const heights = there.map((call) => call.point.y);
    const target = new THREE.Vector3(
      there[0].point.x,
      (Math.max(...heights) + Math.min(...heights)) / 2,
      there[0].point.z,
    );
    const outwards = camera.position.clone().sub(target);
    outwards.y = 0;
    if (outwards.lengthSq() < 1e-9) outwards.set(0, 0, 1);
    outwards.normalize().multiplyScalar(0.8).setY(0.6).normalize();

    followingId = undefined;
    stationId = id;
    flight = {
      position: target.clone().addScaledVector(outwards, STATION_VIEW_DISTANCE),
      target,
    };
    controls.enabled = false;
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
    if (followingId || stationId) onSelect(undefined);
    followingId = undefined;
    stationId = undefined;
    flight = home;
    controls.enabled = false;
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
  // directions of the keys held down, as the viewer sees them.
  const held = new Set<string>();
  const shift = new THREE.Vector3();
  function slide(elapsed: number) {
    let rightwards = 0;
    let forwards = 0;
    for (const key of held) {
      rightwards += SLIDE_KEYS[key][0];
      forwards += SLIDE_KEYS[key][1];
    }
    if (rightwards === 0 && forwards === 0) return;
    camera.getWorldDirection(forward);
    forward.y = 0;
    // Looking straight down there is no forwards, so nothing to slide along.
    if (forward.lengthSq() < 1e-9) return;
    forward.normalize();
    const reach =
      camera.position.distanceTo(controls.target) * SLIDE_PER_SECOND * elapsed;
    shift
      .set(-forward.z * rightwards, 0, forward.x * rightwards)
      .addScaledVector(forward, forwards)
      .normalize()
      .multiplyScalar(reach);
    camera.position.add(shift);
    controls.target.add(shift);
  }

  function onKeyDown(event: KeyboardEvent) {
    if (!(event.code in SLIDE_KEYS)) return;
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    held.add(event.code);
    // Taking the controls cuts a flight short.
    if (flight) {
      flight = undefined;
      controls.enabled = true;
    }
  }
  const onKeyUp = (event: KeyboardEvent) => held.delete(event.code);
  const onBlur = () => held.clear();
  window.addEventListener("keydown", onKeyDown);
  window.addEventListener("keyup", onKeyUp);
  window.addEventListener("blur", onBlur);

  const placer = new THREE.Object3D();
  const colour = new THREE.Color();
  const goal = new THREE.Vector3();
  const forward = new THREE.Vector3();
  const seat = new THREE.Vector3();
  const sight = new THREE.Vector3();
  let lastFrame = performance.now();

  function frame() {
    const now = Date.now();
    const elapsed = (performance.now() - lastFrame) / 1000;
    lastFrame = performance.now();
    const catchUp = 1 - Math.exp(-CATCH_UP_PER_SECOND * elapsed);
    const swing = 1 - Math.exp(-TURN_PER_SECOND * elapsed);
    const quicken = 1 - Math.exp(-SPEED_EASE_PER_SECOND * elapsed);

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
      goal.set(
        point.x + Math.cos(model.heading) * LANE,
        point.y,
        point.z - Math.sin(model.heading) * LANE,
      );
      const pace = model.aimedAt
        ? Math.min(
            FASTEST,
            model.aimedAt.distanceTo(goal) / Math.max(elapsed, 1e-3),
          )
        : 0;
      model.speed += (pace - model.speed) * quicken;
      model.aimedAt = (model.aimedAt ?? new THREE.Vector3()).copy(goal);

      // A new train starts in place; after that it glides and swings round.
      if (model.shown) {
        model.shown.lerp(goal, catchUp);
        const by = turn(model.facing, model.heading);
        model.facing += Math.abs(by) > REVERSAL ? by : by * swing;
      } else {
        model.shown = goal.clone();
        model.facing = model.heading;
      }

      placer.position.copy(model.shown);
      placer.position.y += TRACK.height / 2;
      placer.rotation.set(0, model.facing, 0);
      placer.updateMatrix();
      livery.setMatrixAt(drawn.length, placer.matrix);
      stripes.setMatrixAt(drawn.length, placer.matrix);

      placer.position.y += 0.014;
      placer.scale.set(
        TRAIL.width,
        1,
        Math.min(TRAIL.longest, model.speed * TRAIL.seconds),
      );
      placer.updateMatrix();
      placer.scale.set(1, 1, 1);
      trails.setMatrixAt(drawn.length, placer.matrix);
      trails.setColorAt(
        drawn.length,
        trailColours.get(model.train.lineId) ?? colour.set(INK),
      );

      stripes.setColorAt(
        drawn.length,
        colour.set(lineColour(model.train.lineId)),
      );
      drawn.push(model);
      if (model.train.id === followingId) followed = model;
    }
    for (const mesh of [livery, stripes, trails]) {
      mesh.count = drawn.length;
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    }

    pulses = pulses.filter(({ bornMs }) => now - bornMs < PULSE.ms);
    pulses.forEach(({ at, colour: ringColour, bornMs }, index) => {
      const age = (now - bornMs) / PULSE.ms;
      const radius =
        STATION.radius * (1 + (PULSE.reach - 1) * (1 - (1 - age) ** 2));
      placer.position.set(at.x, at.y + TRACK.height / 2 + 0.016, at.z);
      placer.rotation.set(0, 0, 0);
      placer.scale.set(radius, 1, radius);
      placer.updateMatrix();
      placer.scale.set(1, 1, 1);
      rings.setMatrixAt(index, placer.matrix);
      rings.setColorAt(index, colour.set(ringColour));
      fades.setX(index, 0.85 * (1 - age) ** 1.5);
    });
    rings.count = pulses.length;
    rings.instanceMatrix.needsUpdate = true;
    if (rings.instanceColor) rings.instanceColor.needsUpdate = true;
    fades.needsUpdate = true;

    // The followed train has left the map, or its line has been hidden.
    if (followingId && !followed) goHome();

    const ease = 1 - Math.exp(-CAMERA_EASE_PER_SECOND * elapsed);
    if (followed?.shown) {
      forward.set(Math.sin(followed.facing), 0, Math.cos(followed.facing));
      seat
        .copy(followed.shown)
        .addScaledVector(forward, -FOLLOW.behind)
        .add({
          x: -forward.z * FOLLOW.aside,
          y: FOLLOW.above,
          z: forward.x * FOLLOW.aside,
        });
      sight.copy(followed.shown).addScaledVector(forward, FOLLOW.ahead);
      camera.position.lerp(seat, ease);
      controls.target.lerp(sight, ease);
      camera.lookAt(controls.target);
    } else if (flight) {
      camera.position.lerp(flight.position, ease);
      controls.target.lerp(flight.target, ease);
      if (camera.position.distanceTo(flight.position) < 0.05) {
        camera.position.copy(flight.position);
        controls.target.copy(flight.target);
        flight = undefined;
        controls.enabled = true;
      }
      camera.lookAt(controls.target);
    } else {
      slide(elapsed);
      controls.update();
    }

    if ((followed || stationId) && now - factsSentAt >= 1000) {
      factsSentAt = now;
      onSelect(
        followed ? trainFacts(followed, now) : stationFacts(stationId!, now),
      );
    }
    aimSun();
    renderer.render(scene, camera);
  }
  renderer.setAnimationLoop(frame);

  function resize() {
    const { clientWidth, clientHeight } = container;
    renderer.setSize(clientWidth, clientHeight);
    camera.aspect = clientWidth / Math.max(1, clientHeight);
    camera.updateProjectionMatrix();
  }
  const resizeObserver = new ResizeObserver(resize);
  resizeObserver.observe(container);
  resize();

  const raycaster = new THREE.Raycaster();
  const pointer = new THREE.Vector2();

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

  // What is under the pointer: a train, a station's id, or nothing.
  function pick(event: PointerEvent): Model | string | undefined {
    const bounds = renderer.domElement.getBoundingClientRect();
    pointer.set(
      ((event.clientX - bounds.left) / bounds.width) * 2 - 1,
      -((event.clientY - bounds.top) / bounds.height) * 2 + 1,
    );
    raycaster.setFromCamera(pointer, camera);
    // The trains have moved since the mesh last measured itself.
    livery.computeBoundingSphere();
    stripes.computeBoundingSphere();

    const showing = [...lineParts.values()].filter(
      ({ group }) => group.visible,
    );
    const [hit] = raycaster.intersectObjects([
      livery,
      stripes,
      ...showing.map(({ markers }) => markers),
    ]);
    if (hit?.instanceId === undefined) return undefined;
    if (hit.object === livery || hit.object === stripes)
      return drawn[hit.instanceId];
    return showing.find(({ markers }) => markers === hit.object)?.stationIds[
      hit.instanceId
    ];
  }

  function onPointerMove(event: PointerEvent) {
    const picked = pick(event);
    const isTrain = typeof picked === "object";
    renderer.domElement.style.cursor = picked ? "pointer" : "";
    const hover = isTrain
      ? describeTrain(picked)
      : picked !== undefined
        ? { title: stationNames.get(picked) ?? picked, lines: [] }
        : undefined;
    onHover(hover, event.clientX, event.clientY);
  }
  const onPointerLeave = () => onHover(undefined, 0, 0);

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
      onPick({ kind: "train", id: picked.train.id });
    } else if (picked !== undefined) {
      visit(picked);
      onPick({ kind: "station", id: picked });
    } else {
      goHome();
      onPick(undefined);
    }
  }
  renderer.domElement.addEventListener("pointermove", onPointerMove);
  renderer.domElement.addEventListener("pointerleave", onPointerLeave);
  renderer.domElement.addEventListener("pointerdown", onPointerDown);
  renderer.domElement.addEventListener("pointerup", onPointerUp);

  return {
    setNetwork,
    setTrains,
    setHiddenLines,
    select,
    dispose() {
      renderer.setAnimationLoop(null);
      resizeObserver.disconnect();
      renderer.domElement.removeEventListener("pointermove", onPointerMove);
      renderer.domElement.removeEventListener("pointerleave", onPointerLeave);
      renderer.domElement.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
      renderer.domElement.removeEventListener("pointerup", onPointerUp);
      controls.dispose();
      disposeOf(network);
      disposeOf(livery);
      disposeOf(stripes);
      disposeOf(trails);
      disposeOf(rings);
      disposeOf(paper);
      renderer.dispose();
      renderer.domElement.remove();
    },
  };
}

function disposeOf(object: THREE.Object3D) {
  object.traverse((child) => {
    if (child instanceof THREE.Mesh) {
      child.geometry.dispose();
      (child.material as THREE.Material).dispose();
    }
  });
}
