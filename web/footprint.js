"use strict";

const Footprint = (() => {
  const epsilon = 1e-5;

  function clip(polygon, axis, limit, sign) {
    if (!polygon.length) return [];
    const output = [];
    let last = polygon.at(-1);
    let distance = (last[axis] - limit) * sign;
    for (const point of polygon) {
      const next = (point[axis] - limit) * sign;
      if ((distance >= 0) !== (next >= 0)) {
        const t = distance / (distance - next);
        output.push({
          x: last.x + (point.x - last.x) * t,
          y: last.y + (point.y - last.y) * t,
          z: last.z + (point.z - last.z) * t
        });
      }
      if (next >= 0) output.push(point);
      last = point;
      distance = next;
    }
    return output;
  }

  function cross(a, b, c) {
    return (b.x - a.x) * (c.z - a.z) - (b.z - a.z) * (c.x - a.x);
  }

  function hull(points) {
    points.sort((a, b) => a.x - b.x || a.z - b.z);
    const turn = list => {
      const result = [];
      for (const point of list) {
        while (result.length >= 2 && cross(result.at(-2), result.at(-1), point) <= epsilon) result.pop();
        result.push(point);
      }
      result.pop();
      return result;
    };
    return [...turn(points), ...turn(points.reverse())];
  }

  function bounds(cells) {
    if (!cells.length) return { width: 0, depth: 0 };
    const x = cells.map(cell => cell.x);
    const z = cells.map(cell => cell.z);
    return {
      width: Math.max(...x) - Math.min(...x) + 1,
      depth: Math.max(...z) - Math.min(...z) + 1
    };
  }

  function area(polygon) {
    let twice = 0;
    for (const [i, point] of polygon.entries()) {
      const next = polygon[(i + 1) % polygon.length];
      twice += point.x * next.z - next.x * point.z;
    }
    return Math.abs(twice) / 2;
  }

  function build(object) {
    const group = object.root;
    group.updateWorldMatrix(true, true);
    const floor = Math.max(object.bounds.min.y, object.y) + .4;
    const points = [];
    group.traverse(mesh => {
      const vertices = mesh.geometry?.getAttribute("position");
      if (!vertices || mesh.userData.groundShadow) return;
      const buffer = [];
      for (let n = 0; n < vertices.count; n++) {
        buffer.push(new THREE.Vector3().fromBufferAttribute(vertices, n).applyMatrix4(mesh.matrixWorld));
      }
      const indices = mesh.geometry.index;
      const count = indices ? indices.count : vertices.count;
      for (let n = 0; n + 2 < count; n += 3) {
        const triangle = indices
          ? [buffer[indices.getX(n)], buffer[indices.getX(n + 1)], buffer[indices.getX(n + 2)]]
          : buffer.slice(n, n + 3);
        points.push(...clip(triangle, "y", floor, -1));
      }
    });
    const polygon = hull(points);
    if (polygon.length < 3 || area(polygon) < epsilon) {
      return { cells: [{ x: Math.floor(object.x), z: Math.floor(object.z) }], width: 1, depth: 1, anchorOnly: true };
    }

    const xs = polygon.map(point => point.x), zs = polygon.map(point => point.z);
    const x0 = Math.floor(Math.min(...xs) + epsilon), z0 = Math.floor(Math.min(...zs) + epsilon);
    const x1 = Math.ceil(Math.max(...xs) - epsilon), z1 = Math.ceil(Math.max(...zs) - epsilon);
    if ((x1 - x0) * (z1 - z0) > 1024) return { cells: [], width: 0, depth: 0 };
    const cells = [];
    for (let z = z0; z < z1; z++) {
      const strip = clip(clip(polygon, "z", z, 1), "z", z + 1, -1);
      for (let x = x0; x < x1; x++) {
        const coverage = area(clip(clip(strip, "x", x, 1), "x", x + 1, -1));
        if (coverage > .015) cells.push({ x, z, coverage });
      }
    }
    if (!cells.length) {
      return { cells: [{ x: Math.floor(object.x), z: Math.floor(object.z) }], width: 1, depth: 1, anchorOnly: true };
    }
    return { cells, ...bounds(cells), anchorOnly: false };
  }

  return { build };
})();
