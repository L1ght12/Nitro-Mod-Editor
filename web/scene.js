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

  function addGrid(material, mask, chunk, shown) {
    material.onBeforeCompile = shader => {
      shader.uniforms.romCollisionMask = { value: mask };
      shader.uniforms.romCollisionOrigin = { value: new THREE.Vector2(chunk.x, chunk.z) };
      shader.uniforms.romCollisionsShown = shown;
      shader.vertexShader = "varying vec3 worldTile;\n" + shader.vertexShader;
      shader.vertexShader = shader.vertexShader.replace("#include <project_vertex>",
        "worldTile = (modelMatrix * vec4(transformed, 1.0)).xyz;\n#include <project_vertex>");
      shader.fragmentShader = `
        varying vec3 worldTile;
        uniform sampler2D romCollisionMask;
        uniform vec2 romCollisionOrigin;
        uniform float romCollisionsShown;
      ` + shader.fragmentShader;
      shader.fragmentShader = shader.fragmentShader.replace("#include <color_fragment>", `
        #include <color_fragment>
        vec2 shift = abs(fract(worldTile.xz - 0.5) - 0.5);
        vec2 span = fwidth(worldTile.xz);
        vec2 lines = vec2(1.0) - smoothstep(span * 0.6, span * 1.2 + 0.0001, shift);
        float mask = 1.0 - smoothstep(0.13, 0.23, max(span.x, span.y));
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.15, 0.23, 0.16), max(lines.x, lines.y) * mask * 0.25);
        if (romCollisionsShown > 0.5) {
          vec2 uv = (worldTile.xz - romCollisionOrigin) / ${Rom.chunkSize}.0;
          vec3 surface = cross(dFdx(worldTile), dFdy(worldTile));
          bool inside = all(greaterThanEqual(uv, vec2(0.0))) && all(lessThan(uv, vec2(1.0)));
          bool groundFace = abs(surface.y) > 0.2 * length(surface);
          if (inside && groundFace && texture2D(romCollisionMask, uv).r > 0.5) {
            diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.9, 0.085, 0.065), 0.64 - 0.13 * max(lines.x, lines.y));
          }
        }
      `);
    };
    material.needsUpdate = true;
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
    const collisionTextures = [];
    const collisionsShown = { value: 0 };
    const objects = new THREE.Group();
    const propsInScene = [];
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
    function modelPart(object, x = 0, y = 0, z = 0) {
      const part = object.clone(true);
      part.position.set(x, y, z);
      part.scale.setScalar(1 / tile);
      return part;
    }
    function place(object, prop, chunk) {
      const root = new THREE.Group();
      const x = chunk.x + 16 + prop.x, z = chunk.z + 16 + prop.z;
      root.position.set(x, prop.y, z);
      root.add(modelPart(object));
      root.children[0].rotation.y = prop.rotation;
      const definition = propDefinitions.get(prop.id);
      if (definition && definition.doorId !== 0xffff) {
        const door = propModel(definition.doorId);
        if (door) {
          const part = modelPart(door, definition.doorX, definition.doorY, definition.doorZ);
          part.rotation.y = prop.rotation;
          root.add(part);
        }
      }
      root.userData.propIndex = propsInScene.length;
      objects.add(root);
      propsInScene.push({ root, model: prop.id, x, y: prop.y, z, footprint: null });
    }
    let firstChunkError;
    for (const chunk of source.chunks) {
      try {
        const { data, props } = unpackChunk(chunk.data);
        const ground = Nitro3D.model(data, tex);
        if (!ground.children.length) throw new Error("Blocco senza geometrie.");
        if (ground.userData.unboundTextures) issues.add("alcune texture del terreno");
        ground.position.set(chunk.x + 16, 0, chunk.z + 16);
        ground.scale.setScalar(1 / tile);
        const mask = collisionTexture(chunk.tiles);
        collisionTextures.push(mask);
        for (const mesh of ground.children) {
          if (!mesh.userData.groundShadow) addGrid(mesh.material, mask, chunk, collisionsShown);
        }
        map.add(ground);
        for (const prop of props) {
          const object = propModel(prop.id);
          if (!object?.children.length) { issues.add("alcuni edifici e oggetti"); continue; }
          if (object.userData.unboundTextures) issues.add("alcune texture degli edifici");
          place(object, prop, chunk);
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
    const tileGeometry = new THREE.PlaneGeometry(.92, .92).rotateX(-Math.PI / 2);
    const tileMaterial = new THREE.MeshBasicMaterial({
      transparent: true, opacity: .48, depthTest: false, depthWrite: false, side: THREE.DoubleSide
    });
    const objectTiles = new THREE.InstancedMesh(tileGeometry, tileMaterial, 2048);
    objectTiles.count = 0;
    objectTiles.frustumCulled = false;
    objectTiles.renderOrder = 10;
    const originOutline = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineDashedMaterial({
      color: "#fff6db", dashSize: .22, gapSize: .14, depthTest: false, depthWrite: false,
      transparent: true, opacity: .92
    }));
    originOutline.visible = false;
    originOutline.renderOrder = 11;
    scene.add(selection, objectTiles, originOutline);
    scene.updateMatrixWorld(true);
    for (const prop of propsInScene) prop.bounds = new THREE.Box3().setFromObject(prop.root);
    const objectTileMatrix = new THREE.Matrix4();
    const bounds = {
      x0: Math.min(...zone.chunks.map(chunk => chunk.x)), x1: Math.max(...zone.chunks.map(chunk => chunk.x)) + 32,
      z0: Math.min(...zone.chunks.map(chunk => chunk.z)), z1: Math.max(...zone.chunks.map(chunk => chunk.z)) + 32
    };
    const clamp = (n, low, high) => Math.min(high, Math.max(low, n));
    const startingActor = zone.actors.find(actor => actor.uid === 4) || zone.actors[0];
    const target = new THREE.Vector3();
    const heightCache = new Map();
    let width = 1, height = 1, zoom = 1;
    let outlinedCells = null;

    function groundHeight(x, z, fallback = 0) {
      const key = `${x}:${z}`;
      if (!heightCache.has(key)) {
        ray.set(new THREE.Vector3(x, 100, z), new THREE.Vector3(0, -1, 0));
        const hit = ray.intersectObject(map, true).find(entry => !entry.object.userData.groundShadow);
        heightCache.set(key, hit?.point.y ?? null);
      }
      return heightCache.get(key) ?? fallback;
    }

    function footprint(prop) {
      prop.footprint ??= Footprint.build(prop);
      return prop.footprint;
    }

    function drawObjectTiles(tiles) {
      if (!tiles?.length) { objectTiles.count = 0; return; }
      for (const [i, tile] of tiles.entries()) {
        const x = tile.x + .5, z = tile.z + .5;
        // The overlay represents grid coordinates on the object's base
        // plane. Sampling the visual scene can lift individual tiles onto
        // decorative geometry and displace them in perspective.
        objectTileMatrix.makeTranslation(x, tile.y + .04, z);
        objectTiles.setMatrixAt(i, objectTileMatrix);
        objectTiles.setColorAt(i, rgba(tile.color));
      }
      objectTiles.count = tiles.length;
      objectTiles.instanceMatrix.needsUpdate = true;
      objectTiles.instanceColor.needsUpdate = true;
    }

    function drawOrigin(origin) {
      originOutline.visible = Boolean(origin?.cells.length);
      if (!originOutline.visible || outlinedCells === origin.cells) return;
      const { cells, y } = origin;
      outlinedCells = cells;
      const occupied = new Set(cells.map(({ x, z }) => `${x}:${z}`));
      const vertices = [];
      for (const { x, z } of cells) {
        for (const [dx, dz, x1, z1, x2, z2] of [
          [-1, 0, x, z, x, z + 1], [1, 0, x + 1, z, x + 1, z + 1],
          [0, -1, x, z, x + 1, z], [0, 1, x, z + 1, x + 1, z + 1]
        ]) {
          if (occupied.has(`${x + dx}:${z + dz}`)) continue;
          vertices.push(x1, y + .04, z1, x2, y + .04, z2);
        }
      }
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute("position", new THREE.Float32BufferAttribute(vertices, 3));
      originOutline.geometry.dispose();
      originOutline.geometry = geometry;
      originOutline.computeLineDistances();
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

    function anchor(x, y) {
      spatialRay(x, y);
      plane.constant = -target.y;
      return ray.ray.intersectPlane(plane, groundPoint)?.clone() || null;
    }

    function moveTarget(dx, dz) {
      target.x = clamp(target.x + dx, bounds.x0 + .5, bounds.x1 - .5);
      target.z = clamp(target.z + dz, bounds.z0 + .5, bounds.z1 - .5);
      updateCamera();
    }

    const controller = {
      issues: [...issues],
      props: propsInScene,
      footprint,
      overlapsObject(prop, { x, z }) {
        return propsInScene.some(other => other !== prop && other.bounds.min.x < x + 1
          && other.bounds.max.x > x && other.bounds.min.z < z + 1 && other.bounds.max.z > z
          && footprint(other).cells.some(cell => cell.x === x && cell.z === z));
      },
      object(x, y) {
        spatialRay(x, y);
        const hit = ray.intersectObjects([map, objects], true).find(entry => !entry.object.userData.groundShadow);
        let root = hit?.object;
        while (root && root !== objects && root.userData.propIndex === undefined) root = root.parent;
        return propsInScene[root?.userData.propIndex] || null;
      },
      placeObject(prop, dx, dz) {
        const x = prop.x + dx, z = prop.z + dz;
        const origin = groundHeight(prop.x, prop.z, prop.y);
        const y = prop.y + groundHeight(x, z, origin) - origin;
        prop.root.position.set(x, y, z);
        prop.root.updateMatrixWorld(true);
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
      draw(position, selected, ghost, blocked, propTiles, origin, showCollisions) {
        collisionsShown.value = showCollisions ? 1 : 0;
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
        drawObjectTiles(propTiles);
        drawOrigin(origin);
        webgl.render(scene, camera);
      },
      dispose() {
        const geometries = new Set(), materials = new Set(), textures = new Set(collisionTextures);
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
