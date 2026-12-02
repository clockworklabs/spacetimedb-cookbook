// A model tube train: a single car with the rounded shape that gives the
// Tube its name, in something like the Underground's livery: white sides
// over a blue skirt, red doors, and a red cab at each end.
//
// It comes as two shapes, because every train shares the livery but each has
// a stripe along its roof in its line's colour, so that you can tell them
// apart from above. The two fit together into one smooth body.
// Both are built nose towards +z, standing on y = 0.

import * as THREE from "three";
import {
  mergeGeometries,
  mergeVertices,
} from "three/examples/jsm/utils/BufferGeometryUtils.js";

const LENGTH = 0.17;
const HALF_WIDTH = 0.045;

// Heights, from the track up.
const FLOOR = 0.018; // Bottom of the body.
const SKIRT_TOP = 0.03;
const WINDOW_BOTTOM = 0.046;
const WINDOW_TOP = 0.064;
const SHOULDER = 0.07; // Where the sides give way to the arch of the roof.
const ROOF_RISE = 0.022;

// How far the ends are rounded off, inwards and along the train.
const NOSE = { inset: 0.014, length: 0.022 };
const CORNER = 0.01; // The rounding where the sides meet the floor.

// The sides are divided along the train into this many panels, each a door,
// a window or part of a cab.
const PANELS = 16;
const DOOR_PANELS = [3, 4, 11, 12];
const STRAIGHT = LENGTH - 2 * NOSE.length;

// The roof arch is drawn as this many flat strips, and the middle third of
// them is the stripe.
const ROOF_STRIPS = 12;

const WHITE = "#f7f7f5";
const BLUE = "#1c3f94";
const RED = "#dc241f";
const GLASS = "#1b2330";
const STEEL = "#2b2d33";
const LAMP = "#fff3b0";
const ROOF = "#d4d6da";

// The body's cross-section, anticlockwise from the bottom left, with a
// corner wherever the colour changes on the way up the side.
function profile(): THREE.Vector2[] {
  const corner = (centreX: number, from: number) =>
    [1, 2, 3].map((step) => {
      const angle = from + (step * Math.PI) / 6;
      return new THREE.Vector2(
        centreX + CORNER * Math.cos(angle),
        FLOOR + CORNER + CORNER * Math.sin(angle),
      );
    });
  const side = [SKIRT_TOP, WINDOW_BOTTOM, WINDOW_TOP, SHOULDER];
  const roof = Array.from({ length: ROOF_STRIPS - 1 }, (_, index) => {
    const angle = ((index + 1) * Math.PI) / ROOF_STRIPS;
    return new THREE.Vector2(
      HALF_WIDTH * Math.cos(angle),
      SHOULDER + ROOF_RISE * Math.sin(angle),
    );
  });
  return [
    new THREE.Vector2(-HALF_WIDTH + CORNER, FLOOR),
    new THREE.Vector2(HALF_WIDTH - CORNER, FLOOR),
    ...corner(HALF_WIDTH - CORNER, -Math.PI / 2),
    ...side.map((y) => new THREE.Vector2(HALF_WIDTH, y)),
    ...roof,
    ...side.reverse().map((y) => new THREE.Vector2(-HALF_WIDTH, y)),
    ...corner(-HALF_WIDTH + CORNER, Math.PI / 2),
  ];
}

type Paint = string | "stripe";

// What colour a spot on the body is.
function paint(x: number, y: number, z: number): Paint {
  if (Math.abs(z) > STRAIGHT / 2) return RED; // The rounded nose and tail.
  if (y > SHOULDER) {
    return Math.abs(x) < HALF_WIDTH * Math.cos(Math.PI / 3) ? "stripe" : ROOF;
  }
  if (y < SKIRT_TOP) return BLUE;

  const panel = Math.floor((z / STRAIGHT + 0.5) * PANELS);
  const cab = panel === 0 || panel === PANELS - 1;
  if (y > WINDOW_BOTTOM && y < WINDOW_TOP) return cab ? RED : GLASS;
  return cab || DOOR_PANELS.includes(panel) ? RED : WHITE;
}

// The body as loose triangles, shaded smoothly all the way round, and sorted
// into the livery (with its colours) and the stripe.
function body(): {
  livery: THREE.BufferGeometry;
  stripe: THREE.BufferGeometry;
} {
  // The cross-section, repeated along the train as a row of hoops. Along the
  // straight they are full size; over the nose and tail they shrink towards
  // the middle, quickly at first and then gently, which rounds the ends.
  const outline = profile();
  const middleHeight = (FLOOR + SHOULDER + ROOF_RISE) / 2;
  const NOSE_HOOPS = 6;
  const end = (direction: 1 | -1) =>
    Array.from({ length: NOSE_HOOPS }, (_, index) => {
      const angle = ((index + 1) / NOSE_HOOPS) * (Math.PI / 2);
      return {
        z: direction * (STRAIGHT / 2 + NOSE.length * Math.sin(angle)),
        scale: 1 - (NOSE.inset / HALF_WIDTH) * (1 - Math.cos(angle)),
      };
    });
  const hoops = [
    ...end(-1).reverse(),
    ...Array.from({ length: PANELS + 1 }, (_, index) => ({
      z: -STRAIGHT / 2 + (index / PANELS) * STRAIGHT,
      scale: 1,
    })),
    ...end(1),
  ].map(({ z, scale }) =>
    outline.map(
      ({ x, y }) =>
        new THREE.Vector3(
          x * scale,
          middleHeight + (y - middleHeight) * scale,
          z,
        ),
    ),
  );

  const triangles: THREE.Vector3[] = [];
  const around = outline.map((_, index) => [
    index,
    (index + 1) % outline.length,
  ]);
  for (let hoop = 0; hoop + 1 < hoops.length; hoop++) {
    const back = hoops[hoop];
    const front = hoops[hoop + 1];
    for (const [i, j] of around) {
      triangles.push(back[i], back[j], front[j], back[i], front[j], front[i]);
    }
  }
  // A flat face closes each end.
  const tail = hoops[0];
  const nose = hoops[hoops.length - 1];
  const centreOf = (hoop: THREE.Vector3[]) =>
    new THREE.Vector3(0, middleHeight, hoop[0].z);
  for (const [i, j] of around) {
    triangles.push(centreOf(nose), nose[i], nose[j]);
    triangles.push(centreOf(tail), tail[j], tail[i]);
  }

  const faceted = new THREE.BufferGeometry().setFromPoints(triangles);
  const welded = mergeVertices(faceted);
  welded.computeVertexNormals();
  const loose = welded.toNonIndexed();
  const positions = loose.getAttribute("position");
  const normals = loose.getAttribute("normal");
  faceted.dispose();
  welded.dispose();

  const parts = {
    livery: {
      positions: [] as number[],
      normals: [] as number[],
      colours: [] as number[],
    },
    stripe: {
      positions: [] as number[],
      normals: [] as number[],
      colours: [] as number[],
    },
  };
  const colour = new THREE.Color();
  for (let first = 0; first < positions.count; first += 3) {
    const corners = [first, first + 1, first + 2];
    const middle = (axis: "getX" | "getY" | "getZ") =>
      corners.reduce((sum, corner) => sum + positions[axis](corner), 0) / 3;
    const painted = paint(middle("getX"), middle("getY"), middle("getZ"));
    const part = painted === "stripe" ? parts.stripe : parts.livery;
    colour.set(painted === "stripe" ? "#ffffff" : painted);
    for (const corner of corners) {
      part.positions.push(
        positions.getX(corner),
        positions.getY(corner),
        positions.getZ(corner),
      );
      part.normals.push(
        normals.getX(corner),
        normals.getY(corner),
        normals.getZ(corner),
      );
      part.colours.push(colour.r, colour.g, colour.b);
    }
  }
  loose.dispose();

  const geometry = (part: typeof parts.livery) =>
    new THREE.BufferGeometry()
      .setAttribute(
        "position",
        new THREE.Float32BufferAttribute(part.positions, 3),
      )
      .setAttribute("normal", new THREE.Float32BufferAttribute(part.normals, 3))
      .setAttribute("color", new THREE.Float32BufferAttribute(part.colours, 3));
  return { livery: geometry(parts.livery), stripe: geometry(parts.stripe) };
}

// A flat or boxy extra in one colour, as loose triangles like the body.
function trim(
  geometry: THREE.BufferGeometry,
  colour: string,
): THREE.BufferGeometry {
  const loose = geometry.toNonIndexed();
  geometry.dispose();
  loose.deleteAttribute("uv");
  const { r, g, b } = new THREE.Color(colour);
  const corners = loose.getAttribute("position").count;
  const colours = new Float32Array(corners * 3);
  for (let i = 0; i < corners; i++) colours.set([r, g, b], i * 3);
  loose.setAttribute("color", new THREE.BufferAttribute(colours, 3));
  return loose;
}

export function liveryGeometry(): THREE.BufferGeometry {
  const parts = [
    body().livery,
    trim(
      new THREE.BoxGeometry(HALF_WIDTH * 1.3, FLOOR, LENGTH * 0.8).translate(
        0,
        FLOOR / 2,
        0,
      ),
      STEEL,
    ),
  ];

  // On the flat of each end, a windscreen and a pair of lamps: white at the
  // front, red at the back.
  const proud = 0.002;
  for (const end of [1, -1]) {
    const face = (geometry: THREE.BufferGeometry, x: number, y: number) =>
      geometry
        .rotateY(end === 1 ? 0 : Math.PI)
        .translate(x, y, end * (LENGTH / 2 + proud));
    parts.push(
      trim(
        face(
          new THREE.PlaneGeometry(HALF_WIDTH * 1.2, WINDOW_TOP - WINDOW_BOTTOM),
          0,
          (WINDOW_TOP + WINDOW_BOTTOM) / 2,
        ),
        GLASS,
      ),
    );
    for (const side of [-1, 1]) {
      parts.push(
        trim(
          face(
            new THREE.CircleGeometry(0.005, 12),
            side * HALF_WIDTH * 0.45,
            0.038,
          ),
          end === 1 ? LAMP : "#8c1512",
        ),
      );
    }
  }

  const whole = mergeGeometries(parts);
  for (const part of parts) part.dispose();
  return whole;
}

// White, to be tinted with the line's colour.
export function stripeGeometry(): THREE.BufferGeometry {
  return body().stripe;
}
