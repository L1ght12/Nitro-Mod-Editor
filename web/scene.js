"use strict";

const MapScene = (() => {
  const tile = 16;
  const radians = Nitro3D.fullTurn / 65536;
  const rgba = color => new THREE.Color(color);

  function preset(data, id) {
    const at = id * 44;
    if (!data || at + 44 > data.byteLength) {
      return { distance: 23, yaw: 0, pitch: .6, fov: 36, x: 0, y: 0, z: 0, approximate: true };
    }
    const distance = data.getInt32(at, true) / tile;
    const fov = data.getUint16(at + 18, true) * 720 / 65536;
    if (distance < 1 || fov < 3 || fov > 130) return preset(null, 0);
    return {
      distance, fov,
      yaw: (data.getUint32(at + 8, true) & 0xffff) * radians,
      pitch: (data.getUint32(at + 4, true) & 0xffff) * radians,
      x: data.getInt32(at + 32, true) / 65536,
      y: data.getInt32(at + 36, true) / 65536,
      z: data.getInt32(at + 40, true) / 65536,
      approximate: false
    };
  }

  function unpackChunk(data) {
    const magic = data.getUint16(0, true);
    if (magic !== 0x4257 && magic !== 0x4347) throw new Error("Formato del blocco non supportato.");
    const header = magic === 0x4257 ? 12 : 16;
    const model = data.getUint32(4, true);
    const terrain = data.getUint32(8, true);
    const start = data.getUint32(header, true);
    const end = data.getUint32(header + 4, true);
    const props = [];
    if (start < end && end <= data.byteLength) {
      const count = data.getUint32(start, true);
      if (count <= 128 && start + 4 + 16 * count <= end) {
        for (let i = 0; i < count; i++) {
          const at = start + 4 + 16 * i;
          props.push({
            x: data.getInt32(at, true) / 65536,
            y: data.getInt32(at + 4, true) / 65536,
            z: -data.getInt32(at + 8, true) / 65536,
            rotation: data.getUint16(at + 12, true) * radians,
            id: (data.getUint8(at + 14) << 8) | data.getUint8(at + 15)
          });
        }
      }
    }
    return { data: Nitro3D.viewOf(data, model, terrain - model), props };
  }

  function bundle(data) {
    const entries = new Map();
    if (!data || data.byteLength < 4) return entries;
    const count = data.getUint8(2) >>> 1;
    if (data.byteLength < 4 + count * 8) return entries;
    for (let i = 0; i < count; i++) {
      const at = data.getUint32(4 + i * 4, true);
      const model = data.getUint32(4 + (count + i) * 4, true);
      if (at + 12 > data.byteLength || model + 16 > data.byteLength) continue;
      const length = data.getUint32(model + 8, true);
      if (length <= 16 || model + length > data.byteLength) continue;
      entries.set(data.getUint16(at, true), {
        data: Nitro3D.viewOf(data, model, length),
        doorId: data.getUint16(at + 4, true),
        doorX: data.getInt16(at + 6, true) / tile,
        doorY: data.getInt16(at + 8, true) / tile,
        doorZ: data.getInt16(at + 10, true) / tile
      });
    }
    return entries;
  }

  function collisionTexture(tiles) {
    const size = Rom.chunkSize;
    const pixels = new Uint8Array(size * size * 4);
    for (let i = 0; i < size * size; i++) {
      if (tiles?.[i] === 2) pixels[i * 4] = 255;
      pixels[i * 4 + 3] = 255;
    }
    const texture = new THREE.DataTexture(pixels, size, size);
    texture.needsUpdate = true;
    return texture;
  }

  function addGrid(material) {
    material.onBeforeCompile = shader => {
      shader.vertexShader = "varying vec3 worldTile;\n" + shader.vertexShader;
      shader.vertexShader = shader.vertexShader.replace("#include <project_vertex>",
        "worldTile = (modelMatrix * vec4(transformed, 1.0)).xyz;\n#include <project_vertex>");
      shader.fragmentShader = "varying vec3 worldTile;\n" + shader.fragmentShader;
      shader.fragmentShader = shader.fragmentShader.replace("#include <color_fragment>", `
        #include <color_fragment>
        vec2 shift = abs(fract(worldTile.xz - 0.5) - 0.5);
        vec2 span = fwidth(worldTile.xz);
        vec2 lines = vec2(1.0) - smoothstep(span * 0.6, span * 1.2 + 0.0001, shift);
        float mask = 1.0 - smoothstep(0.13, 0.23, max(span.x, span.y));
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.15, 0.23, 0.16), max(lines.x, lines.y) * mask * 0.25);
      `);
    };
    material.needsUpdate = true;
  }

  function fallbackGroundLevel(ground) {
    const areas = new Map();
    const ab = new THREE.Vector3(), ac = new THREE.Vector3();
    ground?.updateWorldMatrix(true, true);
    ground?.traverse(mesh => {
      const positions = mesh.geometry?.getAttribute("position");
      if (!positions || mesh.userData.groundShadow) return;
      const points = [];
      for (let i = 0; i < positions.count; i++) {
        points.push(new THREE.Vector3().fromBufferAttribute(positions, i).applyMatrix4(mesh.matrixWorld));
      }
      const indices = mesh.geometry.index;
      const count = indices ? indices.count : positions.count;
      for (let i = 0; i + 2 < count; i += 3) {
        const a = points[indices ? indices.getX(i) : i];
        const b = points[indices ? indices.getX(i + 1) : i + 1];
        const c = points[indices ? indices.getX(i + 2) : i + 2];
        if (Math.max(a.y, b.y, c.y) - Math.min(a.y, b.y, c.y) > 1 / 32) continue;
        ab.subVectors(b, a);
        ac.subVectors(c, a);
        const area = Math.abs(ab.x * ac.z - ab.z * ac.x);
        const level = Math.round(((a.y + b.y + c.y) / 3) * 32);
        areas.set(level, (areas.get(level) || 0) + area);
      }
    });
    let bestArea = 0, level = 0;
    for (const [candidate, area] of areas) {
      if (area > bestArea) {
        bestArea = area;
        level = candidate / 32;
      }
    }
    return level;
  }

  function collisionSurface(chunk, ground, mask, collisionPlanes) {
    const size = Rom.chunkSize;
    const positions = new Float32Array(size * size * 6 * 3);
    const uv = new Float32Array(size * size * 6 * 2);
    // Each tile owns its corners so height steps never stretch to the next tile.
    const corners = [[0, 0], [1, 0], [0, 1], [1, 1]];
    const triangles = [[0, 2, 1, 2, 3, 1], [0, 3, 1, 0, 2, 3]];
    let vertex = 0, fallback;
    for (let z = 0; z < size; z++) {
      for (let x = 0; x < size; x++) {
        const planes = collisionPlanes(chunk, x, z);
        if (!planes) fallback ??= fallbackGroundLevel(ground);
        const order = triangles[Number(planes?.diagonal ?? false)];
        for (const [i, corner] of order.entries()) {
          const [dx, dz] = corners[corner];
          const plane = i < 3 ? planes?.first : planes?.second;
          const height = plane ? plane(dx, dz) : fallback;
          positions[vertex * 3] = x + dx;
          positions[vertex * 3 + 1] = height + .04;
          positions[vertex * 3 + 2] = z + dz;
          uv[vertex * 2] = (x + dx) / size;
          uv[vertex * 2 + 1] = (z + dz) / size;
          vertex++;
        }
      }
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute("uv", new THREE.BufferAttribute(uv, 2));

    const material = new THREE.ShaderMaterial({
      uniforms: {
        collisionMask: { value: mask },
        blockColor: { value: rgba("#ef7770") }
      },
      vertexShader: `
        varying vec2 collisionUV;
        void main() {
          collisionUV = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform sampler2D collisionMask;
        uniform vec3 blockColor;
        varying vec2 collisionUV;
        void main() {
          if (texture2D(collisionMask, collisionUV).r < 0.5) discard;
          vec2 tile = collisionUV * ${size}.0;
          vec2 span = fwidth(tile);
          vec2 edge = abs(fract(tile - 0.5) - 0.5);
          vec2 lines = 1.0 - smoothstep(span * 0.6, span * 1.2 + 0.0001, edge);
          float line = max(lines.x, lines.y) * (1.0 - smoothstep(0.13, 0.23, max(span.x, span.y)));
          gl_FragColor = vec4(blockColor * (1.0 - 0.32 * line), 0.58);
          #include <colorspace_fragment>
        }
      `,
      side: THREE.DoubleSide,
      transparent: true,
      depthTest: false,
      depthWrite: false
    });
    const overlay = new THREE.Mesh(geometry, material);
    overlay.position.set(chunk.x, 0, chunk.z);
    overlay.renderOrder = 10;
    return overlay;
  }

  function numberedSprite(uid) {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 64;
    const ctx = canvas.getContext("2d");
    ctx.beginPath();
    ctx.arc(32, 32, 27, 0, Math.PI * 2);
    ctx.fillStyle = "#c4ee88";
    ctx.fill();
    ctx.lineWidth = 3;
    ctx.strokeStyle = "#20321b";
    ctx.stroke();
    ctx.fillStyle = "#172219";
    ctx.font = "bold 28px system-ui";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(String(uid), 32, 33);
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    return texture;
  }

  async function load(canvas, rom, zone) {
    const source = await rom.loadScene(zone);
    const issues = new Set();
    function decodeTextures(data, label) {
      if (!data) { issues.add(label); return null; }
      try {
        return Nitro3D.textures(data);
      } catch {
        issues.add(label);
        return null;
      }
    }
    const tex = decodeTextures(source.textures, "texture del terreno");
    const propTex = decodeTextures(source.propTextures, "texture degli edifici");
    const propDefinitions = bundle(source.props);
    const map = new THREE.Group();
    const mapChunks = new Map(zone.chunks.map(chunk => [Rom.tileKey(chunk.x, chunk.z), chunk]));
    const terrainByChunk = new Map();
    const masksByChunk = new Map();
    const collisionLayer = new THREE.Group();
    const objects = new THREE.Group();
    const props = [];
    const models = new Map();
    const propModel = id => {
      if (!models.has(id)) {
        const definition = propDefinitions.get(id);
        try {
          models.set(id, definition ? Nitro3D.model(definition.data, propTex, { prop: true }) : null);
        } catch {
          models.set(id, null);
        }
      }
      return models.get(id);
    };
    function modelPart(object, x, y, z, rotation) {
      const prop = object.clone(true);
      prop.position.set(x, y, z);
      prop.rotation.y = rotation;
      prop.scale.setScalar(1 / tile);
      return prop;
    }
    let firstChunkError;
    for (const chunk of source.chunks) {
      try {
        const { data, props: placements } = unpackChunk(chunk.data);
        const ground = Nitro3D.model(data, tex);
        if (!ground.children.length) throw new Error("Blocco senza geometrie.");
        if (ground.userData.unboundTextures) issues.add("alcune texture del terreno");
        ground.position.set(chunk.x + 16, 0, chunk.z + 16);
        ground.scale.setScalar(1 / tile);
        for (const mesh of ground.children) {
          if (!mesh.userData.groundShadow) addGrid(mesh.material);
        }
        map.add(ground);
        terrainByChunk.set(Rom.tileKey(chunk.x, chunk.z), ground);
        for (const prop of placements) {
          const object = propModel(prop.id);
          if (!object?.children.length) { issues.add("alcuni edifici e oggetti"); continue; }
          if (object.userData.unboundTextures) issues.add("alcune texture degli edifici");
          const x = chunk.x + 16 + prop.x, z = chunk.z + 16 + prop.z;
          const root = new THREE.Group();
          root.position.set(x, prop.y, z);
          root.add(modelPart(object, 0, 0, 0, prop.rotation));
          const definition = propDefinitions.get(prop.id);
          if (definition && definition.doorId !== 0xffff) {
            const door = propModel(definition.doorId);
            if (door) root.add(modelPart(door, definition.doorX, definition.doorY, definition.doorZ, prop.rotation));
          }
          root.userData.propIndex = props.length;
          objects.add(root);
          props.push({ root, index: root.userData.propIndex, model: prop.id, x, y: prop.y, z });
        }
      } catch (error) {
        firstChunkError ??= `Blocco X ${chunk.x}, Z ${chunk.z}. ${error.message}`;
        console.info("Blocco di Alisopoli", chunk.x, chunk.z, error.message);
        issues.add("alcuni blocchi");
      }
    }
    if (!map.children.length) {
      throw new Error(firstChunkError || "Nessun blocco di Alisopoli contiene un modello leggibile.");
    }

    const actors = new Map();
    let spriteCount = 0;
    for (const actor of zone.actors) {
      let image = null;
      let size = .7;
      try {
        const sourceArt = await source.character(actor);
        if (sourceArt) {
          image = Nitro3D.sprite(sourceArt.data, sourceArt.size, actor.direction, sourceArt.controller);
          if (image) { size = sourceArt.size * 1.75 / 32; spriteCount++; }
        }
      } catch {
        // The numerical marker remains editable if the graphic uses a different resource layout.
      }
      const art = new THREE.Sprite(new THREE.SpriteMaterial({
        map: image || numberedSprite(actor.uid), alphaTest: .28, transparent: true
      }));
      art.center.set(.5, image ? .05 : .25);
      art.scale.set(size, size, 1);
      actors.set(actor, art);
    }
    if (spriteCount < zone.actors.length) issues.add("alcuni sprite");

    const webgl = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: "high-performance" });
    webgl.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    const scene = new THREE.Scene();
    scene.background = rgba("#1c2822");
    scene.add(map, objects, ...actors.values());
    const cameraSetup = preset(source.camera, zone.cameraId);
    if (cameraSetup.approximate) issues.add("preset della telecamera");
    const camera = new THREE.PerspectiveCamera(cameraSetup.fov, 1, .2, 400);
    const planCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, .2, 400);
    planCamera.up.set(0, 0, -1);
    const ray = new THREE.Raycaster();
    const ndc = new THREE.Vector2();
    const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    const groundPoint = new THREE.Vector3();
    const eye = new THREE.Vector3();
    const selection = new THREE.LineLoop(
      new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(-.48, 0, -.48), new THREE.Vector3(-.48, 0, .48),
        new THREE.Vector3(.48, 0, .48), new THREE.Vector3(.48, 0, -.48)
      ]), new THREE.LineBasicMaterial({ color: "#ecffc6" })
    );
    scene.add(selection, collisionLayer);
    let shownCollisionEdits = null;
    let lastPlan = null;
    const bounds = {
      x0: Math.min(...zone.chunks.map(chunk => chunk.x)), x1: Math.max(...zone.chunks.map(chunk => chunk.x)) + 32,
      z0: Math.min(...zone.chunks.map(chunk => chunk.z)), z1: Math.max(...zone.chunks.map(chunk => chunk.z)) + 32
    };
    const clamp = (n, low, high) => Math.min(high, Math.max(low, n));
    const startingActor = zone.actors.find(actor => actor.uid === 4) || zone.actors[0];
    const target = new THREE.Vector3();
    const heightCache = new Map();
    let width = 1, height = 1, zoom = 1;

    function groundHeight(x, z, fallback = 0) {
      const key = `${x}:${z}`;
      if (!heightCache.has(key)) {
        ray.set(new THREE.Vector3(x, 100, z), new THREE.Vector3(0, -1, 0));
        const hit = ray.intersectObject(map, true).find(entry => !entry.object.userData.groundShadow);
        heightCache.set(key, hit?.point.y ?? null);
      }
      return heightCache.get(key) ?? fallback;
    }

    function modelGroundHeight(x, z, fallback) {
      const size = Rom.chunkSize;
      const chunkX = Math.floor(x / size) * size, chunkZ = Math.floor(z / size) * size;
      const chunk = mapChunks.get(Rom.tileKey(chunkX, chunkZ));
      const tileX = Math.floor(x) - chunkX, tileZ = Math.floor(z) - chunkZ;
      const planes = chunk?.tiles && source.collisionPlanes(chunk, tileX, tileZ);
      if (!planes) return groundHeight(x, z, fallback);
      const dx = x - Math.floor(x), dz = z - Math.floor(z);
      const first = planes.diagonal ? dx > dz : dx + dz < 1;
      return (first ? planes.first : planes.second)(dx, dz);
    }

    function updateCamera() {
      const pitch = cameraSetup.pitch, yaw = cameraSetup.yaw;
      const cosine = Math.max(.125, Math.abs(Math.cos(pitch)));
      eye.set(Math.sin(yaw) * cosine, Math.sin(pitch), Math.cos(yaw) * cosine);
      eye.normalize().multiplyScalar(cameraSetup.distance / zoom);
      camera.position.copy(target).add(eye);
      camera.lookAt(target.x + cameraSetup.x, target.y + cameraSetup.y, target.z + cameraSetup.z);
      camera.updateMatrixWorld();
    }

    function spatialRay(x, y) {
      ndc.set(2 * x / width - 1, 1 - 2 * y / height);
      ray.setFromCamera(ndc, camera);
    }

    function showCollisionLayer() {
      if (masksByChunk.size) return;
      for (const chunk of zone.chunks) {
        if (!chunk.tiles) continue;
        const key = Rom.tileKey(chunk.x, chunk.z);
        const mask = collisionTexture(chunk.tiles);
        masksByChunk.set(key, mask);
        collisionLayer.add(collisionSurface(chunk, terrainByChunk.get(key), mask, source.collisionPlanes));
      }
    }

    function showCollisionEdits(edits) {
      if (shownCollisionEdits === edits) return;
      const size = Rom.chunkSize;
      const dirty = new Set();
      function update({ x, z }, blocked) {
        const chunkX = Math.floor(x / size) * size, chunkZ = Math.floor(z / size) * size;
        const key = Rom.tileKey(chunkX, chunkZ);
        const mask = masksByChunk.get(key);
        if (!mask) return;
        const index = (z - chunkZ) * size + x - chunkX;
        mask.image.data[index * 4] = (blocked ?? mapChunks.get(key).tiles[index] === 2) ? 255 : 0;
        dirty.add(mask);
      }
      for (const [key, change] of shownCollisionEdits ?? []) {
        if (!edits?.has(key)) update(change);
      }
      for (const [key, change] of edits ?? []) {
        if (shownCollisionEdits?.get(key) !== change) update(change, change.blocked);
      }
      shownCollisionEdits = edits;
      for (const mask of dirty) mask.needsUpdate = true;
    }

    function anchor(x, y, height = target.y) {
      spatialRay(x, y);
      plane.constant = -height;
      return ray.ray.intersectPlane(plane, groundPoint)?.clone() || null;
    }

    function moveTarget(dx, dz) {
      target.x = clamp(target.x + dx, bounds.x0 + .5, bounds.x1 - .5);
      target.z = clamp(target.z + dz, bounds.z0 + .5, bounds.z1 - .5);
      updateCamera();
    }

    const controller = {
      issues: [...issues],
      props,
      placeModel(prop, x, z) {
        if (prop.root.position.x === x && prop.root.position.z === z) return;
        const originY = modelGroundHeight(prop.x, prop.z, prop.y);
        const y = prop.y + modelGroundHeight(x, z, originY) - originY;
        prop.root.position.set(x, y, z);
        prop.root.updateMatrixWorld(true);
        lastPlan = null;
      },
      propAt(x, y) {
        spatialRay(x, y);
        const hit = ray.intersectObjects([map, objects], true).find(entry => !entry.object.userData.groundShadow);
        let root = hit?.object;
        while (root && root.userData.propIndex === undefined) root = root.parent;
        return props[root?.userData.propIndex] ?? null;
      },
      reset() {
        target.set(startingActor?.x + .5 || (bounds.x0 + bounds.x1) / 2, startingActor?.y || 0,
          startingActor?.z + .5 || (bounds.z0 + bounds.z1) / 2);
        zoom = 1;
        updateCamera();
      },
      focus(pos) {
        target.set(pos.x + .5, groundHeight(pos.x + .5, pos.z + .5, pos.y || target.y), pos.z + .5);
        zoom = Math.max(zoom, 1);
        updateCamera();
      },
      fit() {
        target.set((bounds.x0 + bounds.x1) / 2, target.y, (bounds.z0 + bounds.z1) / 2);
        const span = Math.max((bounds.x1 - bounds.x0) / camera.aspect, bounds.z1 - bounds.z0);
        const normalHeight = 2 * cameraSetup.distance * Math.tan(cameraSetup.fov * Math.PI / 360);
        zoom = Math.min(1, normalHeight / span * .9);
        updateCamera();
      },
      resize(w, h) {
        if (w === width && h === height) return;
        width = w;
        height = h;
        lastPlan = null;
        webgl.setSize(w, h, false);
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
        updateCamera();
      },
      anchor,
      pan(point, x, y) {
        if (!point) return;
        const next = anchor(x, y);
        if (next) moveTarget(point.x - next.x, point.z - next.z);
      },
      zoom(factor, x = width / 2, y = height / 2) {
        const before = anchor(x, y);
        zoom = clamp(zoom * factor, .08, 3.8);
        updateCamera();
        if (before) this.pan(before, x, y);
      },
      cell(x, y) {
        spatialRay(x, y);
        const hit = ray.intersectObject(map, true).find(entry => !entry.object.userData.groundShadow);
        const point = hit?.point || anchor(x, y);
        return point ? { x: Math.floor(point.x), z: Math.floor(point.z) } : null;
      },
      actor(x, y) {
        spatialRay(x, y);
        const hit = ray.intersectObjects([...actors.values()])[0];
        if (!hit) return null;
        const wall = ray.intersectObjects([map, objects], true).find(entry => !entry.object.userData.groundShadow);
        if (wall && wall.distance + .1 < hit.distance) return null;
        for (const [actor, art] of actors) if (art === hit.object) return actor;
        return null;
      },
      invalidatePlan() {
        lastPlan = null;
      },
      drawPlan(x, z, scale) {
        if (lastPlan?.x === x && lastPlan.z === z && lastPlan.scale === scale) return;
        const halfWidth = width / (2 * scale), halfHeight = height / (2 * scale);
        planCamera.left = -halfWidth;
        planCamera.right = halfWidth;
        planCamera.top = halfHeight;
        planCamera.bottom = -halfHeight;
        planCamera.position.set(x, 100, z);
        planCamera.lookAt(x, 0, z);
        planCamera.updateProjectionMatrix();
        collisionLayer.visible = selection.visible = false;
        for (const art of actors.values()) art.visible = false;
        webgl.render(scene, planCamera);
        for (const art of actors.values()) art.visible = true;
        lastPlan = { x, z, scale };
      },
      draw(position, selected, ghost, blocked, showCollisions, collisionEdits) {
        lastPlan = null;
        if (showCollisions) showCollisionLayer();
        collisionLayer.visible = showCollisions;
        if (showCollisions) showCollisionEdits(collisionEdits);
        for (const [actor, art] of actors) {
          const pos = position(actor);
          const x = pos.x + .5, z = pos.z + .5;
          const y = pos === actor ? actor.y || 0 : groundHeight(x, z, actor.y || 0);
          art.position.set(x, y + .05, z);
        }
        selection.visible = Boolean(selected);
        if (selected) {
          const pos = ghost || position(selected);
          const x = pos.x + .5, z = pos.z + .5;
          selection.position.set(x, groundHeight(x, z, selected.y || 0) + .05, z);
          selection.material.color.set(blocked ? "#ffa597" : "#ecffc6");
        }
        webgl.render(scene, camera);
      },
      dispose() {
        const geometries = new Set(), materials = new Set(), textures = new Set(masksByChunk.values());
        scene.traverse(object => {
          if (object.geometry) geometries.add(object.geometry);
          if (object.material) materials.add(object.material);
        });
        for (const mat of materials) {
          if (mat.map) textures.add(mat.map);
          mat.dispose();
        }
        for (const texture of textures) texture.dispose();
        for (const geometry of geometries) geometry.dispose();
        webgl.dispose();
      }
    };
    controller.reset();
    return controller;
  }

  return { load };
})();
