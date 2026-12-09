// A model tube train: a single car with the rounded shape that gives the
// Tube its name, in something like the Underground's livery: white sides
// over a blue skirt, red doors, and a red cab at each end.
//
// It comes as two shapes, because every train shares the livery but each has
// a stripe along its roof in its line's colour, so that you can tell them
// apart from above. The two fit together into one smooth body.
// Both are built nose towards +z, standing on y = 0.
//
// A shape is loose triangles, three corners each, as plain lists of numbers
// for whatever draws them: where each corner is, which way the surface faces
// there, and its colour as amounts of red, green and blue light and how
// solid it is.

import { linear } from "./colour";

export type Shape = {
  positions: Float32Array;
  normals: Float32Array;
  colours: Float32Array;
};

type Corner = [x: number, y: number, z: number];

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
function profile(): [x: number, y: number][] {
  const corner = (centreX: number, from: number, steps: number[]) =>
    steps.map((step): [number, number] => {
      const angle = from + (step * Math.PI) / 6;
      return [
        centreX + CORNER * Math.cos(angle),
        FLOOR + CORNER + CORNER * Math.sin(angle),
      ];
    });
  const side = [SKIRT_TOP, WINDOW_BOTTOM, WINDOW_TOP, SHOULDER];
  const roof = Array.from({ length: ROOF_STRIPS - 1 }, (_, index) => {
    const angle = ((index + 1) * Math.PI) / ROOF_STRIPS;
    return [
      HALF_WIDTH * Math.cos(angle),
      SHOULDER + ROOF_RISE * Math.sin(angle),
    ] as [number, number];
  });
  return [
    [-HALF_WIDTH + CORNER, FLOOR],
    [HALF_WIDTH - CORNER, FLOOR],
    ...corner(HALF_WIDTH - CORNER, -Math.PI / 2, [1, 2, 3]),
    ...side.map((y): [number, number] => [HALF_WIDTH, y]),
    ...roof,
    ...side.reverse().map((y): [number, number] => [-HALF_WIDTH, y]),
    // Round to where the outline began, which closes it.
    ...corner(-HALF_WIDTH + CORNER, Math.PI, [0, 1, 2]),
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

// Which way a triangle faces, scaled by its size.
function facing([a, b, c]: Corner[]): Corner {
  const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
  return [
    u[1] * v[2] - u[2] * v[1],
    u[2] * v[0] - u[0] * v[2],
    u[0] * v[1] - u[1] * v[0],
  ];
}

function unit([x, y, z]: Corner): Corner {
  const length = Math.hypot(x, y, z) || 1;
  return [x / length, y / length, z / length];
}

// Gathers triangles into a shape.
function shaper() {
  const positions: number[] = [];
  const normals: number[] = [];
  const colours: number[] = [];
  return {
    add(corners: Corner[], facings: Corner[], colour: string) {
      const light = linear(colour);
      corners.forEach((corner, index) => {
        positions.push(...corner);
        normals.push(...facings[index]);
        colours.push(...light, 1);
      });
    },
    // A flat piece in one colour, given as triangles.
    addFlat(corners: Corner[], colour: string) {
      for (let first = 0; first < corners.length; first += 3) {
        const triangle = corners.slice(first, first + 3);
        const normal = unit(facing(triangle));
        this.add(triangle, [normal, normal, normal], colour);
      }
    },
    shape: (): Shape => ({
      positions: new Float32Array(positions),
      normals: new Float32Array(normals),
      colours: new Float32Array(colours),
    }),
  };
}

// The body, shaded smoothly all the way round, and sorted into the livery
// (with its colours) and the stripe.
function body(
  livery: ReturnType<typeof shaper>,
  stripe: ReturnType<typeof shaper>,
) {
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
    outline.map(([x, y]): Corner => [
      x * scale,
      middleHeight + (y - middleHeight) * scale,
      z,
    ]),
  );

  const triangles: Corner[][] = [];
  const around = outline.map((_, index) => [
    index,
    (index + 1) % outline.length,
  ]);
  for (let hoop = 0; hoop + 1 < hoops.length; hoop++) {
    const back = hoops[hoop];
    const front = hoops[hoop + 1];
    for (const [i, j] of around) {
      triangles.push(
        [back[i], back[j], front[j]],
        [back[i], front[j], front[i]],
      );
    }
  }
  // A flat face closes each end.
  const tail = hoops[0];
  const nose = hoops[hoops.length - 1];
  const centreOf = (hoop: Corner[]): Corner => [0, middleHeight, hoop[0][2]];
  for (const [i, j] of around) {
    triangles.push([centreOf(nose), nose[i], nose[j]]);
    triangles.push([centreOf(tail), tail[j], tail[i]]);
  }

  // For smooth shading, a corner faces the way the triangles that meet
  // there do between them, the bigger ones counting for more.
  const spot = (corner: Corner) =>
    corner.map((value) => Math.round(value * 1e6)).join(",");
  const meeting = new Map<string, Corner>();
  for (const triangle of triangles) {
    const [x, y, z] = facing(triangle);
    for (const corner of triangle) {
      const sum = meeting.get(spot(corner)) ?? [0, 0, 0];
      meeting.set(spot(corner), [sum[0] + x, sum[1] + y, sum[2] + z]);
    }
  }

  for (const triangle of triangles) {
    const middle = (axis: 0 | 1 | 2) =>
      triangle.reduce((sum, corner) => sum + corner[axis], 0) / 3;
    const painted = paint(middle(0), middle(1), middle(2));
    const facings = triangle.map((corner) => unit(meeting.get(spot(corner))!));
    if (painted === "stripe") stripe.add(triangle, facings, "#ffffff");
    else livery.add(triangle, facings, painted);
  }
}

// A box, as triangles facing outwards.
function box(centre: Corner, size: Corner): Corner[] {
  const triangles: Corner[] = [];
  for (const axis of [0, 1, 2]) {
    const across = (axis + 1) % 3;
    const up = (axis + 2) % 3;
    for (const sign of [1, -1]) {
      const corner = (a: number, b: number): Corner => {
        const at: Corner = [...centre];
        at[axis] += (sign * size[axis]) / 2;
        at[across] += (a * size[across]) / 2;
        at[up] += (b * size[up]) / 2;
        return at;
      };
      const face = [corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1)];
      if (sign === -1) face.reverse();
      triangles.push(face[0], face[1], face[2], face[0], face[2], face[3]);
    }
  }
  return triangles;
}

// A flat outline on one end of the train, as triangles facing out from it.
// The outline is given as seen from in front of that end, anticlockwise.
function onEnd(
  outline: [x: number, y: number][],
  end: 1 | -1,
  z: number,
): Corner[] {
  const corners = outline.map(([x, y]): Corner => [end * x, y, end * z]);
  return corners
    .slice(1, -1)
    .flatMap((corner, index) => [corners[0], corner, corners[index + 2]]);
}

function shapes(): { livery: Shape; stripe: Shape } {
  const livery = shaper();
  const stripe = shaper();
  body(livery, stripe);

  // The underframe, between the body and the track.
  livery.addFlat(
    box([0, FLOOR / 2, 0], [HALF_WIDTH * 1.3, FLOOR, LENGTH * 0.8]),
    STEEL,
  );

  // On the flat of each end, a windscreen and a pair of lamps: white at the
  // front, red at the back.
  const proud = LENGTH / 2 + 0.002;
  for (const end of [1, -1] as const) {
    const halfGlass = HALF_WIDTH * 0.6;
    livery.addFlat(
      onEnd(
        [
          [-halfGlass, WINDOW_BOTTOM],
          [halfGlass, WINDOW_BOTTOM],
          [halfGlass, WINDOW_TOP],
          [-halfGlass, WINDOW_TOP],
        ],
        end,
        proud,
      ),
      GLASS,
    );
    for (const side of [-1, 1]) {
      const lamp = Array.from({ length: 12 }, (_, index) => {
        const angle = (index / 12) * 2 * Math.PI;
        return [
          side * HALF_WIDTH * 0.45 + 0.005 * Math.cos(angle),
          0.038 + 0.005 * Math.sin(angle),
        ] as [number, number];
      });
      livery.addFlat(onEnd(lamp, end, proud), end === 1 ? LAMP : "#8c1512");
    }
  }
  return { livery: livery.shape(), stripe: stripe.shape() };
}

export function liveryShape(): Shape {
  return shapes().livery;
}

// White, to be tinted with the line's colour.
export function stripeShape(): Shape {
  return shapes().stripe;
}
