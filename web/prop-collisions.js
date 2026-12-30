"use strict";

const PropCollisions = (() => {
  const unknown = -1;
  const shared = -2;
  const key = (x, z) => `${x}:${z}`;
  const neighbours = [[-1, 0], [1, 0], [0, -1], [0, 1]];

  function touchingTiles(value) {
    // At an integer grid boundary the object's anchor touches both cells.
    const tile = Math.floor(value);
    return value === tile ? [tile - 1, tile] : [tile];
  }

  function link(chunks, anchors, size) {
    const cells = [];
    const indices = new Map();
    for (const { x, z, blockers } of chunks) {
      if (!blockers) continue;
      for (let i = 0; i < blockers.length; i++) {
        if (!blockers[i]) continue;
        const cell = { x: x + i % size, z: z + Math.floor(i / size) };
        indices.set(key(cell.x, cell.z), cells.length);
        cells.push(cell);
      }
    }

    const groups = anchors.map(() => ({ cells: [], seeded: false }));
    const distances = new Int32Array(cells.length).fill(unknown);
    const owners = new Int32Array(cells.length).fill(unknown);
    const queue = [];
    for (const [owner, { x, z }] of anchors.entries()) {
      if (!Number.isFinite(x) || !Number.isFinite(z)) continue;
      for (const nx of touchingTiles(x)) {
        for (const nz of touchingTiles(z)) {
          const index = indices.get(key(nx, nz));
          if (index === undefined) continue;
          groups[owner].seeded = true;
          if (distances[index] === unknown) {
            distances[index] = 0;
            owners[index] = owner;
            queue.push(index);
          } else if (owners[index] !== owner) {
            owners[index] = shared;
          }
        }
      }
    }

    // Traverse the collision grid from all anchors together. A free tile
    // separates groups. Ties stay on the original map without an owner.
    for (let n = 0; n < queue.length; n++) {
      const index = queue[n];
      const { x, z } = cells[index];
      const distance = distances[index] + 1;
      for (const [dx, dz] of neighbours) {
        const next = indices.get(key(x + dx, z + dz));
        if (next === undefined) continue;
        if (distances[next] === unknown) {
          distances[next] = distance;
          owners[next] = owners[index];
          queue.push(next);
        } else if (distances[next] === distance && owners[next] !== owners[index]) {
          owners[next] = shared;
        }
      }
    }
    for (let i = 0; i < owners.length; i++) {
      if (owners[i] >= 0) groups[owners[i]].cells.push(cells[i]);
    }
    return groups;
  }

  return { link };
})();
