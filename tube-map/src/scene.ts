// The three.js scene: the network drawn once, and a model train for every
// row of the train table, moved a little every frame.

import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { idealise, type Spot } from "./layout";
import { lineColour, lineDepth, lineName } from "./lines";
import type { Station, TrackSegment, Train } from "./module_bindings/types";
import {
  between,
  previousStationId,
  project,
  whereabouts,
  type Point,
  type TimedStop,
} from "./placement";
import { liveryGeometry, stripeGeometry } from "./trainModel";

// Sizes, in the scene's units: neighbouring stations are about 1 apart.
const TRACK_WIDTH = 0.09;
const STATION = { radius: 0.14, rim: 0.04, height: 0.06 };
const MAX_TRAINS = 1000;

const PAPER = "#f6f3ea";
const INK = "#1d1d1f";

// How quickly a model closes on where it should be: most of the way in a
// second. It softens whatever correction a fresh set of predictions brings.
const CATCH_UP_PER_SECOND = 2;

type Hover = { title: string; lines: string[] };

type Model = {
  train: Train;
  // The stops ahead that are on the map, soonest first.
  stops: TimedStop[];
  // Where it is coming from on the way to the first of them, if we can tell,
  // and how far that really is.
  previousId: string | undefined;
  firstRunKm: number;
  lastHeadingForId: string | undefined;
  // The stretch it was last drawn on and how far along, so that revised
  // predictions slow it down rather than send it backwards.
  stretch: string;
  fraction: number;
  // Where the model is drawn, once it has been drawn anywhere, and which way
  // it points.
  shown: THREE.Vector3 | undefined;
  heading: number;
};

export type Scene = {
  setNetwork(
    stations: readonly Station[],
    segments: readonly TrackSegment[],
  ): void;
  setTrains(trains: readonly Train[]): void;
  dispose(): void;
};

export function createScene(
  container: HTMLElement,
  onHover: (hover: Hover | undefined, x: number, y: number) => void,
): Scene {
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(window.devicePixelRatio);
  container.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(PAPER);
  scene.add(new THREE.AmbientLight("#ffffff", 2.2));
  const sun = new THREE.DirectionalLight("#ffffff", 1.6);
  sun.position.set(-4, 10, 6);
  scene.add(sun);

  const camera = new THREE.PerspectiveCamera(40, 1, 0.05, 600);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.maxPolarAngle = Math.PI * 0.62;
  controls.minDistance = 1.5;
  controls.maxDistance = 150;

  // The network, rebuilt whenever the station or track tables change.
  const network = new THREE.Group();
  scene.add(network);
  let stationMarkers: THREE.InstancedMesh | undefined;
  let markerNames: string[] = [];
  let stationNames = new Map<string, string>();
  // Where each station really is, in kilometres, for judging journey times.
  let realPlaces = new Map<string, Spot>();
  // "<lineId>/<stationId>" to that station's spot on that line's level.
  let platforms = new Map<string, Point>();
  // "<lineId>/<stationId>" to the stations with track leading there.
  let incoming = new Map<string, Station[]>();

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
    scene.add(mesh);
  }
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

    const placer = new THREE.Object3D();
    const track = new THREE.InstancedMesh(
      new THREE.BoxGeometry(TRACK_WIDTH, TRACK_WIDTH, 1),
      new THREE.MeshLambertMaterial(),
      Math.max(1, lengths.size),
    );
    track.count = lengths.size;
    [...lengths.values()].forEach(({ lineId, a, b }, index) => {
      const midpoint = between(a, b, 0.5);
      placer.position.set(midpoint.x, midpoint.y, midpoint.z);
      placer.scale.set(1, 1, Math.hypot(a.x - b.x, a.z - b.z));
      placer.lookAt(b.x, b.y, b.z);
      placer.updateMatrix();
      track.setMatrixAt(index, placer.matrix);
      track.setColorAt(index, new THREE.Color(lineColour(lineId)));
    });
    network.add(track);

    // Where a line calls at a station, the Tube map's marker: a white disc
    // with a black rim. A pole joins the markers of a station that several
    // lines share.
    const calls = new Map<string, Point[]>();
    for (const [key, point] of platforms) {
      const stationId = key.slice(key.indexOf("/") + 1);
      calls.set(stationId, [...(calls.get(stationId) ?? []), point]);
    }
    const discs = (radius: number, height: number, colour: string) => {
      const mesh = new THREE.InstancedMesh(
        new THREE.CylinderGeometry(radius, radius, height, 24),
        new THREE.MeshLambertMaterial({ color: colour }),
        Math.max(1, platforms.size),
      );
      mesh.count = platforms.size;
      return mesh;
    };
    const rims = discs(STATION.radius, STATION.height, INK);
    const faces = discs(
      STATION.radius - STATION.rim,
      STATION.height + 0.02,
      "#ffffff",
    );
    stationMarkers = rims;
    markerNames = [];
    placer.rotation.set(0, 0, 0);
    placer.scale.set(1, 1, 1);
    for (const [stationId, points] of calls) {
      for (const point of points) {
        placer.position.set(point.x, point.y + TRACK_WIDTH / 2, point.z);
        placer.updateMatrix();
        rims.setMatrixAt(markerNames.length, placer.matrix);
        faces.setMatrixAt(markerNames.length, placer.matrix);
        markerNames.push(stationNames.get(stationId) ?? stationId);
      }
    }

    const interchanges = [...calls.values()].filter((p) => p.length > 1);
    const poles = new THREE.InstancedMesh(
      new THREE.CylinderGeometry(0.02, 0.02, 1, 8),
      new THREE.MeshLambertMaterial({ color: "#8f8d86" }),
      Math.max(1, interchanges.length),
    );
    poles.count = interchanges.length;
    interchanges.forEach((points, index) => {
      const top = Math.max(...points.map((p) => p.y));
      const bottom = Math.min(...points.map((p) => p.y));
      placer.position.set(points[0].x, (top + bottom) / 2, points[0].z);
      placer.scale.set(1, top - bottom, 1);
      placer.updateMatrix();
      poles.setMatrixAt(index, placer.matrix);
    });
    network.add(rims, faces, poles);

    if (!framed && spots.size > 0) {
      frameMap([...spots.values()]);
      framed = true;
    }

    // Trains that arrived before the network did can now be placed.
    for (const model of models.values()) brief(model, model.train);
  }

  // Points the camera at the whole map, from the south and well above. Only
  // once: after that the view is the viewer's to move.
  let framed = false;
  function frameMap(spots: Spot[]) {
    const xs = spots.map((spot) => spot.x);
    const zs = spots.map((spot) => spot.z);
    const middle = {
      x: (Math.min(...xs) + Math.max(...xs)) / 2,
      z: (Math.min(...zs) + Math.max(...zs)) / 2,
    };
    const width = Math.max(...xs) - Math.min(...xs);
    controls.target.set(middle.x, -1, middle.z);
    camera.position.set(middle.x, width * 0.7, middle.z + width * 0.5);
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
    model.previousId =
      first &&
      previousStationId(
        train.currentLocation,
        incoming.get(`${train.lineId}/${first.stationId}`) ?? [],
        model.lastHeadingForId,
      );
    const here = model.previousId && realPlaces.get(model.previousId);
    const there = first && realPlaces.get(first.stationId);
    model.firstRunKm =
      here && there ? Math.hypot(here.x - there.x, here.z - there.z) : 1;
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
          firstRunKm: 1,
          lastHeadingForId: undefined,
          stretch: "",
          fraction: 0,
          shown: undefined,
          heading: 0,
        };
        models.set(train.id, model);
      }
      brief(model, train);
    }
    for (const id of models.keys()) {
      if (!seen.has(id)) models.delete(id);
    }
  }

  // Where a model should be right now, having turned it to face that way.
  function target(model: Model, now: number): Point | undefined {
    const where = whereabouts(
      model.stops,
      now,
      model.previousId,
      model.firstRunKm,
    );
    if (!where) return undefined;
    const { lineId } = model.train;
    const to = platforms.get(`${lineId}/${where.toId}`);
    const from = where.fromId && platforms.get(`${lineId}/${where.fromId}`);
    if (!to) return undefined;
    if (!from) return to;

    const stretch = `${where.fromId}/${where.toId}`;
    const fraction =
      stretch === model.stretch
        ? Math.max(model.fraction, where.fraction)
        : where.fraction;
    model.stretch = stretch;
    model.fraction = fraction;
    if (from.x !== to.x || from.z !== to.z) {
      model.heading = Math.atan2(to.x - from.x, to.z - from.z);
    }
    return between(from, to, fraction);
  }

  const placer = new THREE.Object3D();
  const colour = new THREE.Color();
  const goal = new THREE.Vector3();
  let lastFrame = performance.now();

  function frame() {
    const now = Date.now();
    const elapsed = (performance.now() - lastFrame) / 1000;
    lastFrame = performance.now();
    const catchUp = 1 - Math.exp(-CATCH_UP_PER_SECOND * elapsed);

    drawn = [];
    for (const model of models.values()) {
      if (drawn.length >= MAX_TRAINS) break;
      const point = target(model, now);
      if (!point) continue;
      goal.set(point.x, point.y, point.z);
      // A new train starts in place; after that it glides.
      if (model.shown) model.shown.lerp(goal, catchUp);
      else model.shown = goal.clone();

      placer.position.copy(model.shown);
      placer.position.y += TRACK_WIDTH / 2;
      placer.rotation.set(0, model.heading, 0);
      placer.updateMatrix();
      livery.setMatrixAt(drawn.length, placer.matrix);
      stripes.setMatrixAt(drawn.length, placer.matrix);
      stripes.setColorAt(
        drawn.length,
        colour.set(lineColour(model.train.lineId)),
      );
      drawn.push(model);
    }
    for (const mesh of [livery, stripes]) {
      mesh.count = drawn.length;
      mesh.instanceMatrix.needsUpdate = true;
    }
    if (stripes.instanceColor) stripes.instanceColor.needsUpdate = true;

    controls.update();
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

  function describeTrain({ train, stops }: Model): Hover {
    const now = Date.now();
    const next =
      stops.find((stop) => stop.arrivalMs > now) ?? stops[stops.length - 1];
    const lines = [train.currentLocation || "Location not reported"];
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

  function onPointerMove(event: PointerEvent) {
    const bounds = renderer.domElement.getBoundingClientRect();
    pointer.set(
      ((event.clientX - bounds.left) / bounds.width) * 2 - 1,
      -((event.clientY - bounds.top) / bounds.height) * 2 + 1,
    );
    raycaster.setFromCamera(pointer, camera);
    // The trains have moved since the mesh last measured itself.
    livery.computeBoundingSphere();

    const [hit] = raycaster.intersectObjects(
      stationMarkers ? [livery, stationMarkers] : [livery],
    );
    let hover: Hover | undefined;
    if (hit?.instanceId !== undefined) {
      if (hit.object === livery) {
        const model = drawn[hit.instanceId];
        if (model) hover = describeTrain(model);
      } else {
        hover = { title: markerNames[hit.instanceId] ?? "", lines: [] };
      }
    }
    onHover(hover, event.clientX, event.clientY);
  }
  const onPointerLeave = () => onHover(undefined, 0, 0);
  renderer.domElement.addEventListener("pointermove", onPointerMove);
  renderer.domElement.addEventListener("pointerleave", onPointerLeave);

  return {
    setNetwork,
    setTrains,
    dispose() {
      renderer.setAnimationLoop(null);
      resizeObserver.disconnect();
      renderer.domElement.removeEventListener("pointermove", onPointerMove);
      renderer.domElement.removeEventListener("pointerleave", onPointerLeave);
      controls.dispose();
      disposeOf(network);
      disposeOf(livery);
      disposeOf(stripes);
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
