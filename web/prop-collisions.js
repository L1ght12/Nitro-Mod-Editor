"use strict";

const PropCollisions = (() => {
  const epsilon = 1e-6;
  const key = (x, z) => `${x}:${z}`;
  const turn = (a, b, x, z) => (b.x - a.x) * (z - a.z) - (b.z - a.z) * (x - a.x);

  function perimeter(points) {
    points.sort((a, b) => a.x - b.x || a.z - b.z);
    function chain(ordered) {
      const path = [];
      for (const point of ordered) {
        while (path.length > 1 && turn(path.at(-2), path.at(-1), point.x, point.z) <= epsilon) path.pop();
        path.push(point);
      }
      return path.slice(0, -1);
    }
    return [...chain(points), ...chain(points.reverse())];
  }

  function baseCells(prop, bounds) {
    const meshes = [];
    let lowest = Infinity;
    prop.modelPart.updateWorldMatrix(true, true);
    prop.modelPart.traverse(mesh => {
      const vertices = mesh.geometry?.getAttribute("position");
      if (!vertices || mesh.userData.groundShadow) return;
      const points = [];
      for (let i = 0; i < vertices.count; i++) {
        const point = new THREE.Vector3().fromBufferAttribute(vertices, i).applyMatrix4(mesh.matrixWorld);
        lowest = Math.min(lowest, point.y);
        points.push(point);
      }
      meshes.push({ points, indices: mesh.geometry.index });
    });

    // Clip the mesh one model unit above its base to keep the wall line
    // and exclude upper walls and roof overhangs.
    const limit = Math.max(prop.y, lowest) + 1 / 16;
    const contacts = [];
    for (const { points, indices } of meshes) {
      const count = indices ? indices.count : points.length;
      for (let i = 0; i + 2 < count; i += 3) {
        const triangle = indices
          ? [points[indices.getX(i)], points[indices.getX(i + 1)], points[indices.getX(i + 2)]]
          : [points[i], points[i + 1], points[i + 2]];
        let a = triangle[2];
        for (const b of triangle) {
          if ((a.y <= limit) !== (b.y <= limit)) contacts.push(a.clone().lerp(b, (limit - a.y) / (b.y - a.y)));
          if (b.y <= limit) contacts.push(b);
          a = b;
        }
      }
    }
    const outline = perimeter(contacts);
    if (outline.length < 3) return [];

    const xs = outline.map(point => point.x), zs = outline.map(point => point.z);
    const x0 = Math.floor(Math.min(...xs) + epsilon), x1 = Math.ceil(Math.max(...xs) - epsilon);
    const z0 = Math.floor(Math.min(...zs) + epsilon), z1 = Math.ceil(Math.max(...zs) - epsilon);
    if (x0 < bounds.x0 || x1 > bounds.x1 || z0 < bounds.z0 || z1 > bounds.z1) return [];
    const edges = outline.map((a, i) => {
      const b = outline[(i + 1) % outline.length];
      return { a, b, x: b.z < a.z ? 1 : 0, z: b.x > a.x ? 1 : 0 };
    });
    const cells = [];
    for (let z = z0; z < z1; z++) {
      for (let x = x0; x < x1; x++) {
        // A cell intersects the base if none of its edges or the base's
        // edges separate them. Contact on a grid line alone stays outside.
        if (edges.every(edge => turn(edge.a, edge.b, x + edge.x, z + edge.z) > epsilon)) cells.push({ x, z });
      }
    }
    return cells;
  }

  function link(props, chunks, size) {
    const blocks = new Set();
    const bounds = { x0: Infinity, z0: Infinity, x1: -Infinity, z1: -Infinity };
    for (const { x, z, blockers } of chunks) {
      bounds.x0 = Math.min(bounds.x0, x);
      bounds.z0 = Math.min(bounds.z0, z);
      bounds.x1 = Math.max(bounds.x1, x + size);
      bounds.z1 = Math.max(bounds.z1, z + size);
      blockers?.forEach((blocked, i) => {
        if (blocked) blocks.add(key(x + i % size, z + Math.floor(i / size)));
      });
    }
    const owners = new Map();
    for (const prop of props) {
      prop.baseCells = baseCells(prop, bounds);
      for (const { x, z } of prop.baseCells) {
        const id = key(x, z);
        if (blocks.has(id)) owners.set(id, owners.has(id) ? null : prop);
      }
    }
    for (const prop of props) {
      prop.blocks = prop.baseCells.filter(({ x, z }) => owners.get(key(x, z)) === prop);
      prop.blockKeys = new Set(prop.blocks.map(({ x, z }) => key(x, z)));
    }
  }

  return { link, key };
})();
