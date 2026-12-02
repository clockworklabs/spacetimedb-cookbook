// Redraws the network the way the Tube map does: track running only
// north-south, east-west or on a diagonal, and stations evenly spaced, however
// far apart they really are.
//
// It starts from the real geography, so that north stays north and the
// Circle line stays a loop. First it stretches the middle, as the Tube map
// does, because that is where the stations crowd together. Then it repeats
// two steps until they agree:
//
// 1. Decide what each stretch of track should look like: its current
//    direction turned to the nearest of the eight compass points, at
//    something close to the standard length.
// 2. Move every station to where its neighbours' stretches say it should be,
//    and away from any station that isn't a neighbour but is crowding it.

// A position on the ground, measured from the middle of the map.
export type Spot = { x: number; z: number };

export type LayoutOptions = {
  // How far apart neighbouring stations end up, more or less.
  spacing: number;
  rounds: number;
};

const DEFAULTS: LayoutOptions = { spacing: 1, rounds: 600 };

const EIGHTH_TURN = Math.PI / 4;

// 1 would leave distances from the centre alone; 0 would put every station
// on a ring.
const CENTRE_STRETCH = 0.65;

export function idealise(
  places: ReadonlyMap<string, Spot>,
  stretches: readonly (readonly [string, string])[],
  options: Partial<LayoutOptions> = {},
): Map<string, Spot> {
  const { spacing, rounds } = { ...DEFAULTS, ...options };

  // Each pair of neighbours once, whichever way round and however many lines
  // run between them.
  const pairs = new Map<string, [string, string]>();
  for (const [a, b] of stretches) {
    if (a === b || !places.has(a) || !places.has(b)) continue;
    const pair: [string, string] = a < b ? [a, b] : [b, a];
    pairs.set(pair.join("/"), pair);
  }
  const edges = [...pairs.values()];
  if (edges.length === 0) return new Map(places);

  // Stretch the middle: a station's distance from the centre shrinks more
  // the further out it is.
  const stretched = new Map(
    [...places].map(([id, { x, z }]) => {
      const radius = Math.hypot(x, z);
      const factor = radius > 0 ? Math.pow(radius, CENTRE_STRETCH) / radius : 1;
      return [id, { x: x * factor, z: z * factor }];
    }),
  );

  // Start at a scale where the typical stretch is already the right length.
  const lengths = edges
    .map(([a, b]) => gap(stretched.get(a)!, stretched.get(b)!))
    .sort((x, y) => x - y);
  const scale = spacing / (lengths[Math.floor(lengths.length / 2)] || 1);
  let spots = new Map(
    [...stretched].map(([id, { x, z }]) => [
      id,
      { x: x * scale, z: z * scale },
    ]),
  );

  for (let round = 0; round < rounds; round++) {
    // Late rounds insist on the standard length less, so that the angles can
    // come out exact where a loop can't have both.
    const insistence = 0.6 * Math.max(0, 1 - round / (rounds * 0.7));

    const pulls = new Map<string, { x: number; z: number; count: number }>();
    const pull = (id: string, x: number, z: number) => {
      const sum = pulls.get(id) ?? { x: 0, z: 0, count: 0 };
      pulls.set(id, { x: sum.x + x, z: sum.z + z, count: sum.count + 1 });
    };

    for (const [a, b] of edges) {
      const from = spots.get(a)!;
      const to = spots.get(b)!;
      const dx = to.x - from.x;
      const dz = to.z - from.z;
      const angle = Math.round(Math.atan2(dz, dx) / EIGHTH_TURN) * EIGHTH_TURN;
      // The stretch's length along its new direction, nudged towards the
      // standard and kept within reason.
      const along = dx * Math.cos(angle) + dz * Math.sin(angle);
      const length = Math.min(
        spacing * 2.5,
        Math.max(spacing * 0.7, along + (spacing - along) * insistence),
      );
      const wantX = Math.cos(angle) * length;
      const wantZ = Math.sin(angle) * length;
      // Each end moves half the difference; the middle stays put.
      pull(a, to.x - wantX, to.z - wantZ);
      pull(b, from.x + wantX, from.z + wantZ);
    }

    const next = new Map<string, Spot>();
    for (const [id, spot] of spots) {
      const sum = pulls.get(id);
      next.set(
        id,
        sum
          ? {
              x: (spot.x + sum.x / sum.count) / 2,
              z: (spot.z + sum.z / sum.count) / 2,
            }
          : spot,
      );
    }
    // The last rounds are left to straighten the angles in peace.
    const settling = round > rounds * 0.85;
    spots = settling ? next : uncrowd(next, pairs, spacing * 0.8);
  }

  return spots;
}

// Pushes apart stations that have no track between them and are closer than
// `room`. Without this the centre of London folds up on itself.
function uncrowd(
  spots: Map<string, Spot>,
  neighbours: ReadonlyMap<string, unknown>,
  room: number,
): Map<string, Spot> {
  const moved = new Map([...spots].map(([id, spot]) => [id, { ...spot }]));
  const ids = [...spots.keys()].sort();
  for (let i = 0; i < ids.length; i++) {
    for (let j = i + 1; j < ids.length; j++) {
      const a = spots.get(ids[i])!;
      const b = spots.get(ids[j])!;
      const apart = gap(a, b);
      if (apart >= room || neighbours.has(`${ids[i]}/${ids[j]}`)) continue;
      // Two stations in the very same spot part east-west.
      const ux = apart > 0 ? (b.x - a.x) / apart : 1;
      const uz = apart > 0 ? (b.z - a.z) / apart : 0;
      const shove = (room - apart) / 4;
      const movedA = moved.get(ids[i])!;
      const movedB = moved.get(ids[j])!;
      movedA.x -= ux * shove;
      movedA.z -= uz * shove;
      movedB.x += ux * shove;
      movedB.z += uz * shove;
    }
  }
  return moved;
}

function gap(a: Spot, b: Spot): number {
  return Math.hypot(a.x - b.x, a.z - b.z);
}
