// What the camera can see: where a point on the map lands in the picture,
// and what a line from the viewer's eye through the pointer runs into.

import type { Point } from "./placement";

// Where the camera is and what it is looking at.
export type Pose = { position: Point; target: Point };

const minus = (a: Point, b: Point): Point => ({
  x: a.x - b.x,
  y: a.y - b.y,
  z: a.z - b.z,
});
const dot = (a: Point, b: Point) => a.x * b.x + a.y * b.y + a.z * b.z;
const cross = (a: Point, b: Point): Point => ({
  x: a.y * b.z - a.z * b.y,
  y: a.z * b.x - a.x * b.z,
  z: a.x * b.y - a.y * b.x,
});
const unit = (a: Point): Point => {
  const length = Math.hypot(a.x, a.y, a.z) || 1;
  return { x: a.x / length, y: a.y / length, z: a.z / length };
};

// Where a point appears in the picture a camera takes: x runs from -1 at the
// left edge to 1 at the right, y from -1 at the bottom to 1 at the top, and
// anything beyond is out of shot. Nothing behind the camera appears at all.
//
// The field of view is the angle from the bottom of the picture to the top,
// in degrees, and the aspect is the picture's width over its height. The
// camera must not be looking straight up or down.
export function inPicture(
  pose: Pose,
  fieldOfViewDegrees: number,
  aspect: number,
  point: Point,
): { x: number; y: number } | undefined {
  const forwards = unit(minus(pose.target, pose.position));
  const rightwards = unit(cross(forwards, { x: 0, y: 1, z: 0 }));
  const upwards = cross(rightwards, forwards);
  const offset = minus(point, pose.position);
  const depth = dot(offset, forwards);
  if (depth <= 0) return undefined;
  const halfHeight = depth * Math.tan((fieldOfViewDegrees * Math.PI) / 360);
  return {
    x: dot(offset, rightwards) / (halfHeight * aspect),
    y: dot(offset, upwards) / halfHeight,
  };
}

// A line of sight: from `origin`, in `direction`, which is one unit long.
export type Ray = { origin: Point; direction: Point };

// How far along a ray it first meets a ball, if it does.
export function distanceToBall(
  ray: Ray,
  centre: Point,
  radius: number,
): number | undefined {
  const offset = minus(centre, ray.origin);
  const along = dot(offset, ray.direction);
  const missBy = dot(offset, offset) - along * along;
  if (missBy > radius * radius) return undefined;
  const halfChord = Math.sqrt(radius * radius - missBy);
  // From inside the ball, the way out doesn't count as meeting it.
  const distance = along - halfChord;
  return distance >= 0 ? distance : undefined;
}

// How far along a ray it meets a disc lying flat, if it does.
export function distanceToDisc(
  ray: Ray,
  centre: Point,
  radius: number,
): number | undefined {
  if (Math.abs(ray.direction.y) < 1e-9) return undefined;
  const distance = (centre.y - ray.origin.y) / ray.direction.y;
  if (distance < 0) return undefined;
  const x = ray.origin.x + ray.direction.x * distance - centre.x;
  const z = ray.origin.z + ray.direction.z * distance - centre.z;
  return x * x + z * z <= radius * radius ? distance : undefined;
}
