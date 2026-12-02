// A model tube train: a single car in something like the Underground's
// livery, with white sides, a blue skirt, red doors and a red cab at each end.
//
// It comes as two shapes, because every train shares the livery but each has
// a stripe along its roof in its line's colour, so that you can tell them
// apart from above.
// Both are built nose towards +z, standing on y = 0.

import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";

const CARS = 1;
const CAR = { length: 0.2, width: 0.11, gap: 0.02 };

const FLOOR = 0.025; // Top of the underframe, bottom of the body.
const BODY_HEIGHT = 0.085;
const ROOF_HEIGHT = 0.014;

const WHITE = "#f7f7f5";
const BLUE = "#1c3f94";
const RED = "#dc241f";
const GLASS = "#1b2330";
const STEEL = "#2b2d33";
const LAMP = "#fff3b0";
const ROOF = "#d4d6da";

const TRAIN_LENGTH = CARS * CAR.length + (CARS - 1) * CAR.gap;

// A box of one colour, centred on (0, y, z).
function box(
  [width, height, length]: [number, number, number],
  [y, z]: [number, number],
  colour: string,
  x = 0,
): THREE.BufferGeometry {
  const geometry = new THREE.BoxGeometry(width, height, length);
  geometry.translate(x, y, z);
  const { r, g, b } = new THREE.Color(colour);
  const corners = geometry.getAttribute("position").count;
  const colours = new Float32Array(corners * 3);
  for (let i = 0; i < corners; i++) colours.set([r, g, b], i * 3);
  geometry.setAttribute("color", new THREE.BufferAttribute(colours, 3));
  return geometry;
}

// Where each car's middle is, front car first.
const carCentres = Array.from(
  { length: CARS },
  (_, index) =>
    TRAIN_LENGTH / 2 - CAR.length / 2 - index * (CAR.length + CAR.gap),
);

export function liveryGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const proud = 0.004; // How far trim stands out from the body side.

  carCentres.forEach((z, index) => {
    const bodyMiddle = FLOOR + BODY_HEIGHT / 2;
    parts.push(
      box([CAR.width * 0.75, FLOOR, CAR.length * 0.9], [FLOOR / 2, z], STEEL),
      box([CAR.width, BODY_HEIGHT, CAR.length], [bodyMiddle, z], WHITE),
      box(
        [CAR.width * 0.92, ROOF_HEIGHT, CAR.length * 0.96],
        [FLOOR + BODY_HEIGHT + ROOF_HEIGHT / 2, z],
        ROOF,
      ),
      box([CAR.width + proud, 0.018, CAR.length], [FLOOR + 0.009, z], BLUE),
      box(
        [CAR.width + proud, 0.03, CAR.length * 0.86],
        [FLOOR + 0.058, z],
        GLASS,
      ),
    );
    // Two pairs of doors a side.
    for (const along of [-CAR.length / 4, CAR.length / 4]) {
      parts.push(
        box(
          [CAR.width + proud * 2, BODY_HEIGHT * 0.8, 0.028],
          [FLOOR + BODY_HEIGHT * 0.42, z + along],
          RED,
        ),
      );
    }

    // A cab at each end of the train: red, with a windscreen and lamps.
    const ends = [index === 0 ? 1 : 0, index === CARS - 1 ? -1 : 0].filter(
      (end) => end !== 0,
    );
    for (const end of ends) {
      const face = z + (end * CAR.length) / 2;
      parts.push(
        box([CAR.width, BODY_HEIGHT, 0.012], [bodyMiddle, face], RED),
        box([CAR.width * 0.8, 0.03, 0.016], [FLOOR + 0.058, face], GLASS),
      );
      for (const side of [-1, 1]) {
        parts.push(
          box(
            [0.02, 0.012, 0.02],
            [FLOOR + 0.02, face],
            end === 1 ? LAMP : RED,
            side * CAR.width * 0.32,
          ),
        );
      }
    }
  });

  return merged(parts);
}

// White, to be tinted with the line's colour.
export function stripeGeometry(): THREE.BufferGeometry {
  return merged(
    carCentres.map((z) =>
      box(
        [CAR.width * 0.45, 0.008, CAR.length * 0.9],
        [FLOOR + BODY_HEIGHT + ROOF_HEIGHT + 0.004, z],
        "#ffffff",
      ),
    ),
  );
}

function merged(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const whole = mergeGeometries(parts);
  for (const part of parts) part.dispose();
  return whole;
}
