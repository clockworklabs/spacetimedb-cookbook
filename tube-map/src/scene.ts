// The three.js scene: the network drawn once, and a model train for every
// row of the train table, moved a little every frame.

import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { lineColour, lineDepth, lineName } from "./lines";
import type { Station, TrackSegment, Train } from "./module_bindings/types";
import {
  between,
  distance,
  previousStationId,
  progress,
  project,
  type Point,
} from "./placement";

// Sizes, in the scene's kilometres. Everything is drawn far bigger than life,
// or a train would be a speck.
const TRACK_WIDTH = 0.05;
const STATION_RADIUS = 0.09;
const TRAIN_SIZE = { width: 0.11, height: 0.11, length: 0.34 };
const MAX_TRAINS = 1000;

// How quickly a model closes on where it should be: most of the way in a
// second. It turns the jump at each 30-second update into a glide.
const CATCH_UP_PER_SECOND = 2;

type Hover = { title: string; lines: string[] };

type Model = {
  train: Train;
  from: Point | undefined;
  to: Point;
  lastHeadingForId: string | undefined;
  // Where the model is drawn, once it has been drawn anywhere.
  shown: THREE.Vector3 | undefined;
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
  scene.background = new THREE.Color("#0a0e1a");
  scene.add(new THREE.AmbientLight("#ffffff", 1.6));
  const sun = new THREE.DirectionalLight("#ffffff", 1.8);
  sun.position.set(-4, 10, 6);
  scene.add(sun);

  const camera = new THREE.PerspectiveCamera(45, 1, 0.05, 400);
  camera.position.set(-2, 15, 23);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.target.set(0, -1, 0);
  controls.enableDamping = true;
  controls.maxPolarAngle = Math.PI * 0.62;
  controls.minDistance = 1;
  controls.maxDistance = 120;

  // The network, rebuilt whenever the station or track tables change.
  const network = new THREE.Group();
  scene.add(network);
  let stationMarkers: THREE.InstancedMesh | undefined;
  let markerNames: string[] = [];
  let stationNames = new Map<string, string>();
  // "<lineId>/<stationId>" to that station's spot on that line's level.
  let platforms = new Map<string, Point>();
  // "<lineId>/<stationId>" to the stations with track leading there.
  let incoming = new Map<string, Station[]>();

  const trainMesh = new THREE.InstancedMesh(
    new THREE.BoxGeometry(
      TRAIN_SIZE.width,
      TRAIN_SIZE.height,
      TRAIN_SIZE.length,
    ),
    new THREE.MeshLambertMaterial(),
    MAX_TRAINS,
  );
  trainMesh.count = 0;
  trainMesh.frustumCulled = false;
  scene.add(trainMesh);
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
    const stationsById = new Map(stations.map((s) => [s.id, s]));
    stationNames = new Map(stations.map((s) => [s.id, s.name]));
    platforms = new Map();
    incoming = new Map();

    const platform = (lineId: string, stationId: string) => {
      const key = `${lineId}/${stationId}`;
      const station = stationsById.get(stationId);
      if (!platforms.has(key) && station) {
        const { x, z } = project(station.latitude, station.longitude);
        platforms.set(key, { x, y: -lineDepth(lineId), z });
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

    const track = new THREE.InstancedMesh(
      new THREE.BoxGeometry(TRACK_WIDTH, TRACK_WIDTH, 1),
      new THREE.MeshLambertMaterial(),
      Math.max(1, lengths.size),
    );
    track.count = lengths.size;
    const placer = new THREE.Object3D();
    [...lengths.values()].forEach(({ lineId, a, b }, index) => {
      const midpoint = between(a, b, 0.5);
      placer.position.set(midpoint.x, midpoint.y, midpoint.z);
      placer.scale.set(1, 1, distance(a, b));
      placer.lookAt(b.x, b.y, b.z);
      placer.updateMatrix();
      track.setMatrixAt(index, placer.matrix);
      track.setColorAt(index, new THREE.Color(lineColour(lineId)));
    });
    network.add(track);

    // A marker where each line calls at a station, and a pole joining the
    // markers of a station that several lines share.
    const calls = new Map<string, Point[]>();
    for (const [key, point] of platforms) {
      const stationId = key.slice(key.indexOf("/") + 1);
      calls.set(stationId, [...(calls.get(stationId) ?? []), point]);
    }
    stationMarkers = new THREE.InstancedMesh(
      new THREE.SphereGeometry(STATION_RADIUS, 12, 8),
      new THREE.MeshLambertMaterial({ color: "#f4f1e8" }),
      Math.max(1, platforms.size),
    );
    stationMarkers.count = platforms.size;
    markerNames = [];
    const interchanges = [...calls.values()].filter((p) => p.length > 1);
    const poles = new THREE.InstancedMesh(
      new THREE.CylinderGeometry(0.025, 0.025, 1, 6),
      new THREE.MeshLambertMaterial({ color: "#8d93a5" }),
      Math.max(1, interchanges.length),
    );
    poles.count = interchanges.length;
    placer.rotation.set(0, 0, 0);
    for (const [stationId, points] of calls) {
      for (const point of points) {
        placer.position.set(point.x, point.y, point.z);
        placer.scale.set(1, 1, 1);
        placer.updateMatrix();
        stationMarkers.setMatrixAt(markerNames.length, placer.matrix);
        markerNames.push(stationNames.get(stationId) ?? stationId);
      }
    }
    interchanges.forEach((points, index) => {
      const top = Math.max(...points.map((p) => p.y));
      const bottom = Math.min(...points.map((p) => p.y));
      placer.position.set(points[0].x, (top + bottom) / 2, points[0].z);
      placer.scale.set(1, top - bottom, 1);
      placer.updateMatrix();
      poles.setMatrixAt(index, placer.matrix);
    });
    network.add(stationMarkers, poles);

    // Trains that arrived before the network did can now be placed.
    for (const model of models.values()) place(model, model.train);
  }

  // Works out which stretch of track a train is on.
  function place(model: Model, train: Train) {
    model.train = train;
    const into = `${train.lineId}/${train.nextStationId}`;
    const to = platforms.get(into);
    if (!to) return;
    const previousId = previousStationId(
      train.currentLocation,
      incoming.get(into) ?? [],
      model.lastHeadingForId,
    );
    model.to = to;
    model.from = previousId
      ? platforms.get(`${train.lineId}/${previousId}`)
      : undefined;
  }

  function target(model: Model, now: number): Point {
    if (!model.from) return model.to;
    const arrival =
      Number(model.train.expectedArrival.microsSinceUnixEpoch) / 1000;
    const fraction = progress(
      (arrival - now) / 1000,
      distance(model.from, model.to),
    );
    return between(model.from, model.to, fraction);
  }

  function setTrains(trains: readonly Train[]) {
    const seen = new Set<string>();
    for (const train of trains) {
      seen.add(train.id);
      let model = models.get(train.id);
      if (model && model.train.nextStationId !== train.nextStationId) {
        model.lastHeadingForId = model.train.nextStationId;
      }
      if (!model) {
        model = {
          train,
          from: undefined,
          to: { x: 0, y: 0, z: 0 },
          lastHeadingForId: undefined,
          shown: undefined,
        };
        models.set(train.id, model);
      }
      place(model, train);
    }
    for (const id of models.keys()) {
      if (!seen.has(id)) models.delete(id);
    }
  }

  const placer = new THREE.Object3D();
  const colour = new THREE.Color();
  const white = new THREE.Color("#ffffff");
  const goal = new THREE.Vector3();
  let lastFrame = performance.now();

  function frame() {
    const now = Date.now();
    const elapsed = (performance.now() - lastFrame) / 1000;
    lastFrame = performance.now();
    const catchUp = 1 - Math.exp(-CATCH_UP_PER_SECOND * elapsed);

    drawn = [];
    for (const model of models.values()) {
      if (
        !platforms.has(`${model.train.lineId}/${model.train.nextStationId}`)
      ) {
        continue;
      }
      if (drawn.length >= MAX_TRAINS) break;
      const { x, y, z } = target(model, now);
      goal.set(x, y, z);
      // A new train starts in place; after that it glides.
      if (model.shown) model.shown.lerp(goal, catchUp);
      else model.shown = goal.clone();

      // Ride on top of the track, nose towards the next station.
      placer.position.copy(model.shown);
      placer.position.y += TRAIN_SIZE.height / 2 + TRACK_WIDTH / 2;
      const facing = model.from ?? model.to;
      if (distance(facing, model.to) > 0) {
        placer.lookAt(
          placer.position.x + model.to.x - facing.x,
          placer.position.y,
          placer.position.z + model.to.z - facing.z,
        );
      }
      placer.updateMatrix();
      trainMesh.setMatrixAt(drawn.length, placer.matrix);
      // Paler than its line, to stand out against the track.
      colour.set(lineColour(model.train.lineId)).lerp(white, 0.55);
      trainMesh.setColorAt(drawn.length, colour);
      drawn.push(model);
    }
    trainMesh.count = drawn.length;
    trainMesh.instanceMatrix.needsUpdate = true;
    if (trainMesh.instanceColor) trainMesh.instanceColor.needsUpdate = true;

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

  function describeTrain({ train }: Model): Hover {
    const seconds = Math.round(
      (Number(train.expectedArrival.microsSinceUnixEpoch) / 1000 - Date.now()) /
        1000,
    );
    const next = stationNames.get(train.nextStationId) ?? "its next station";
    return {
      title: `${lineName(train.lineId)} line to ${train.towards || "?"}`,
      lines: [
        train.currentLocation || "Location not reported",
        seconds > 0 ? `${next} in ${seconds}s` : `Due at ${next}`,
      ],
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
    trainMesh.computeBoundingSphere();

    const [hit] = raycaster.intersectObjects(
      stationMarkers ? [trainMesh, stationMarkers] : [trainMesh],
    );
    let hover: Hover | undefined;
    if (hit?.instanceId !== undefined) {
      if (hit.object === trainMesh) {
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
      disposeOf(trainMesh);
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
