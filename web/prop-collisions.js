"use strict";

const PropCollisions = (() => {
  const epsilon = 1e-6;
  const cellEdgeTolerance = 1 / 128;
  const key = (x, z) => `${x}:${z}`;
  const turn = (a, b, x, z) => (b.x - a.x) * (z - a.z) - (b.z - a.z) * (x - a.x);

  function convexOutline(points) {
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

  function closedOutlines(segments) {
    const nodes = new Map();
    function node(point) {
      const id = key(Math.round(point.x / epsilon), Math.round(point.z / epsilon));
      if (!nodes.has(id)) nodes.set(id, { point, neighbours: new Set() });
      return nodes.get(id);
    }
    for (const [a, b] of segments) {
      const start = node(a), end = node(b);
      if (start === end) continue;
      start.neighbours.add(end);
      end.neighbours.add(start);
    }
    const outlines = [];
    const visited = new Set();
    for (const start of nodes.values()) {
      if (start.neighbours.size !== 2 || visited.has(start)) continue;
      const points = [];
      let prev = null, current = start;
      while (current?.neighbours.size === 2 && !visited.has(current)) {
        points.push(current.point);
        visited.add(current);
        const next = [...current.neighbours].find(other => other !== prev);
        prev = current;
        current = next;
      }
      if (current === start && points.length >= 3) outlines.push(points);
    }
    return outlines;
  }

  function sampleBase(part, y, useFallback) {
    const meshes = [];
    let lowest = Infinity;
    part.updateWorldMatrix(true, true);
    part.traverse(mesh => {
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
    const limit = Math.max(y, lowest) + 1 / 16;
    const contacts = [];
    const faces = [];
    const segments = [];
    for (const { points, indices } of meshes) {
      const count = indices ? indices.count : points.length;
      for (let i = 0; i + 2 < count; i += 3) {
        const triangle = indices
          ? [points[indices.getX(i)], points[indices.getX(i + 1)], points[indices.getX(i + 2)]]
          : [points[i], points[i + 1], points[i + 2]];
        const clipped = [];
        const cut = [];
        let a = triangle[2];
        for (const b of triangle) {
          if ((a.y <= limit) !== (b.y <= limit)) {
            const point = a.clone().lerp(b, (limit - a.y) / (b.y - a.y));
            cut.push(point);
            clipped.push(point);
          }
          if (b.y <= limit) clipped.push(b);
          a = b;
        }
        if (cut.length === 2) segments.push(cut);
        if (useFallback) contacts.push(...clipped);
        const area = clipped.reduce((sum, point, j) => {
          const next = clipped[(j + 1) % clipped.length];
          return sum + point.x * next.z - point.z * next.x;
        }, 0);
        if (Math.abs(area) > epsilon) faces.push(clipped);
      }
    }
    const outlines = closedOutlines(segments);
    if (!outlines.length && useFallback) {
      const outline = convexOutline(contacts);
      if (outline.length >= 3) outlines.push(outline);
    }
    return { outlines, faces };
  }

  function edgesOf(polygon) {
    return polygon.map((point, i) => [point, polygon[(i + 1) % polygon.length]]);
  }

  function crossesCell(a, b, x, z) {
    let near = 0, far = 1;
    for (const [start, end, lower] of [[a.x, b.x, x], [a.z, b.z, z]]) {
      // Ignore slivers that only cross a grid line by the edge tolerance.
      const lo = lower + cellEdgeTolerance, hi = lower + 1 - cellEdgeTolerance;
      const delta = end - start;
      if (Math.abs(delta) <= epsilon) {
        if (start <= lo || start >= hi) return false;
        continue;
      }
      const t0 = (lo - start) / delta, t1 = (hi - start) / delta;
      near = Math.max(near, Math.min(t0, t1));
      far = Math.min(far, Math.max(t0, t1));
      if (near >= far) return false;
    }
    return true;
  }

  function addCells(polygons, bounds, cells) {
    if (!polygons.length) return;
    let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
    for (const polygon of polygons) {
      for (const { x, z } of polygon) {
        minX = Math.min(minX, x);
        minZ = Math.min(minZ, z);
        maxX = Math.max(maxX, x);
        maxZ = Math.max(maxZ, z);
      }
    }
    const x0 = Math.floor(minX + cellEdgeTolerance), x1 = Math.ceil(maxX - cellEdgeTolerance);
    const z0 = Math.floor(minZ + cellEdgeTolerance), z1 = Math.ceil(maxZ - cellEdgeTolerance);
    if (x0 < bounds.x0 || x1 > bounds.x1 || z0 < bounds.z0 || z1 > bounds.z1) return;
    const edges = polygons.flatMap(edgesOf);
    for (let z = z0; z < z1; z++) {
      for (let x = x0; x < x1; x++) {
        let inside = false;
        const midZ = z + .5;
        for (const [a, b] of edges) {
          if (crossesCell(a, b, x, z)) {
            inside = true;
            break;
          }
          if ((a.z > midZ) !== (b.z > midZ)
              && a.x + (midZ - a.z) * (b.x - a.x) / (b.z - a.z) > x + .5) inside = !inside;
        }
        if (inside) cells.set(key(x, z), { x, z });
      }
    }
  }

  function baseCells(prop, bounds) {
    const cells = new Map();
    for (const part of prop.root.children) {
      const { outlines, faces } = sampleBase(part, prop.y, part === prop.modelPart);
      addCells(outlines, bounds, cells);
      for (const face of faces) addCells([face], bounds, cells);
    }
    return [...cells.values()];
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
