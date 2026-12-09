import { describe, expect, it } from "vitest";
import { distanceToBall, distanceToDisc, inPicture, type Ray } from "./sight";
import type { Point } from "./placement";

// A repeatable run of numbers from 0 up to 1, so that a failure can be
// found again.
function numbers(seed: number) {
  let state = seed;
  return () => {
    state = (state * 1664525 + 1013904223) % 2 ** 32;
    return state / 2 ** 32;
  };
}

const along = ({ origin, direction }: Ray, distance: number): Point => ({
  x: origin.x + direction.x * distance,
  y: origin.y + direction.y * distance,
  z: origin.z + direction.z * distance,
});

function aimedAt(origin: Point, target: Point): Ray {
  const length = Math.hypot(
    target.x - origin.x,
    target.y - origin.y,
    target.z - origin.z,
  );
  return {
    origin,
    direction: {
      x: (target.x - origin.x) / length,
      y: (target.y - origin.y) / length,
      z: (target.z - origin.z) / length,
    },
  };
}

describe("inPicture", () => {
  const pose = {
    position: { x: 0, y: 10, z: 10 },
    target: { x: 0, y: 0, z: 0 },
  };

  it("puts what the camera looks at in the middle", () => {
    const seen = inPicture(pose, 40, 1.5, pose.target)!;
    expect(seen.x).toBeCloseTo(0);
    expect(seen.y).toBeCloseTo(0);
  });

  it("puts east on the right and north at the top, looking north", () => {
    expect(inPicture(pose, 40, 1.5, { x: 1, y: 0, z: 0 })!.x).toBeGreaterThan(
      0,
    );
    expect(inPicture(pose, 40, 1.5, { x: 0, y: 0, z: -1 })!.y).toBeGreaterThan(
      0,
    );
  });

  it("sees nothing behind the camera", () => {
    expect(inPicture(pose, 40, 1.5, { x: 0, y: 20, z: 20 })).toBeUndefined();
  });

  it("puts a point at the edge of the field of view on the edge", () => {
    const level = {
      position: { x: 0, y: 0, z: 0 },
      target: { x: 0, y: 0, z: -1 },
    };
    const rise = Math.tan((20 * Math.PI) / 180);
    const seen = inPicture(level, 40, 2, { x: 2 * rise, y: rise, z: -1 })!;
    expect(seen.x).toBeCloseTo(1);
    expect(seen.y).toBeCloseTo(1);
  });
});

describe("distanceToBall", () => {
  it("finds the near side of any ball it is aimed into, and misses any it is aimed wide of", () => {
    const next = numbers(7);
    const spread = () => (next() - 0.5) * 40;
    for (let run = 0; run < 500; run++) {
      const centre = { x: spread(), y: spread(), z: spread() };
      const radius = 0.1 + next() * 3;
      const origin = { x: spread() + 100, y: spread(), z: spread() };
      // A point somewhere inside the ball, or somewhere well outside it.
      const reach = radius * (next() < 0.5 ? next() * 0.95 : 1.05 + next());
      const [a, b] = [next() * Math.PI, next() * 2 * Math.PI];
      const through = {
        x: centre.x,
        y: centre.y + reach * Math.cos(a) * Math.sin(b),
        z: centre.z + reach * Math.cos(b),
      };
      const ray = aimedAt(origin, through);
      const distance = distanceToBall(ray, centre, radius);
      const closest = Math.hypot(
        ...(["x", "y", "z"] as const).map((axis) => {
          const t =
            (centre.x - origin.x) * ray.direction.x +
            (centre.y - origin.y) * ray.direction.y +
            (centre.z - origin.z) * ray.direction.z;
          return along(ray, t)[axis] - centre[axis];
        }),
      );
      if (closest > radius) {
        expect(distance).toBeUndefined();
      } else {
        const hit = along(ray, distance!);
        expect(
          Math.hypot(hit.x - centre.x, hit.y - centre.y, hit.z - centre.z),
        ).toBeCloseTo(radius, 6);
      }
    }
  });

  it("ignores a ball behind it", () => {
    const ray = aimedAt({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 1 });
    expect(distanceToBall(ray, { x: 0, y: 0, z: -5 }, 1)).toBeUndefined();
  });
});

describe("distanceToDisc", () => {
  it("hits a disc exactly when it is aimed within its rim", () => {
    const next = numbers(11);
    for (let run = 0; run < 500; run++) {
      const centre = { x: next() * 10, y: -next() * 4, z: next() * 10 };
      const radius = 0.1 + next();
      const offset = next() * 2 * radius;
      const angle = next() * 2 * Math.PI;
      const on = {
        x: centre.x + offset * Math.cos(angle),
        y: centre.y,
        z: centre.z + offset * Math.sin(angle),
      };
      const origin = {
        x: next() * 30 - 15,
        y: 1 + next() * 20,
        z: next() * 30,
      };
      const ray = aimedAt(origin, on);
      const distance = distanceToDisc(ray, centre, radius);
      if (Math.abs(offset - radius) < 1e-6) continue;
      if (offset > radius) expect(distance).toBeUndefined();
      else {
        const hit = along(ray, distance!);
        expect(hit.x).toBeCloseTo(on.x, 6);
        expect(hit.y).toBeCloseTo(on.y, 6);
        expect(hit.z).toBeCloseTo(on.z, 6);
      }
    }
  });

  it("ignores a disc it runs level with, or that is behind it", () => {
    const origin = { x: 0, y: 1, z: 0 };
    const level = aimedAt(origin, { x: 1, y: 1, z: 0 });
    const upwards = aimedAt(origin, { x: 0, y: 2, z: 0 });
    expect(distanceToDisc(level, { x: 5, y: 0, z: 0 }, 1)).toBeUndefined();
    expect(distanceToDisc(upwards, { x: 0, y: 0, z: 0 }, 1)).toBeUndefined();
  });
});
