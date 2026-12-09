import { describe, expect, it } from "vitest";
import { liveryShape, stripeShape, type Shape } from "./trainModel";

// Each triangle of a shape: its corners, and the way each corner faces.
function triangles({ positions, normals }: Shape) {
  const corner = (list: Float32Array, index: number) =>
    [list[index * 3], list[index * 3 + 1], list[index * 3 + 2]] as const;
  return Array.from({ length: positions.length / 9 }, (_, index) =>
    [0, 1, 2].map((offset) => ({
      at: corner(positions, index * 3 + offset),
      faces: corner(normals, index * 3 + offset),
    })),
  );
}

describe.each([
  ["livery", liveryShape()],
  ["stripe", stripeShape()],
])("the train's %s", (_, shape) => {
  it("has a facing and a colour for every corner", () => {
    expect(shape.positions.length).toBeGreaterThan(0);
    expect(shape.positions.length % 9).toBe(0);
    expect(shape.normals.length).toBe(shape.positions.length);
    expect(shape.colours.length).toBe((shape.positions.length / 3) * 4);
    expect(shape.colours.every((value) => value >= 0 && value <= 1)).toBe(true);
  });

  it("faces every corner in a direction one unit long", () => {
    for (const triangle of triangles(shape)) {
      for (const { faces } of triangle) {
        expect(Math.hypot(...faces)).toBeCloseTo(1, 5);
      }
    }
  });

  // A triangle wound the wrong way is drawn from the inside only, so the
  // train would have a hole in it. Each is wound so that its front is the
  // side its corners say they face, and that side is away from the middle
  // of the train.
  it("has no triangle facing inwards", () => {
    const middle = [0, 0.05, 0];
    for (const triangle of triangles(shape)) {
      const [a, b, c] = triangle.map(({ at }) => at);
      const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
      const v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
      const front = [
        u[1] * v[2] - u[2] * v[1],
        u[2] * v[0] - u[0] * v[2],
        u[0] * v[1] - u[1] * v[0],
      ];
      const dot = (p: readonly number[], q: readonly number[]) =>
        p[0] * q[0] + p[1] * q[1] + p[2] * q[2];
      // Slivers at the tip of the nose have no front worth the name.
      if (Math.hypot(...front) < 1e-12) continue;
      // The body rests on its underframe, and where the two meet they face
      // each other, so one of them faces the middle.
      if (triangle.every(({ at }) => Math.abs(at[1] - 0.018) < 1e-6)) continue;
      const outwards = a.map((value, axis) => value - middle[axis]);
      expect(dot(front, outwards)).toBeGreaterThan(0);
      for (const { faces } of triangle) {
        expect(dot(front, faces)).toBeGreaterThan(0);
      }
    }
  });
});
