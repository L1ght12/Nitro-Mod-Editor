"use strict";

// Static Nitro G3D resources. Format reference: GBATEK (geometry and texture
// registers) and the MIT-licensed NNS_G3D format notes in noclip.website.
const Nitro3D = (() => {
  const LE = true;
  const fixed = 4096;
  const fullTurn = Math.PI * 2;
  const viewOf = (data, offset, size = data.byteLength - offset) =>
    new DataView(data.buffer, data.byteOffset + offset, size);

  function text(data, start, size) {
    return String.fromCharCode(...new Uint8Array(data.buffer, data.byteOffset + start, size)).split("\0")[0];
  }

  function requireFormat(condition, label) {
    if (!condition) throw new Error(`Dati ${label} non riconosciuti.`);
  }

  function dictionary(data, start) {
    const count = data.getUint8(start + 1);
    const entries = start + data.getUint16(start + 6, LE);
    const stride = data.getUint16(entries, LE);
    const names = entries + data.getUint16(entries + 2, LE);
    const end = start + data.getUint16(start + 2, LE);
    requireFormat(end <= data.byteLength && entries >= start + 8
      && entries + 4 + stride * count <= end && names + 16 * count <= end, "G3D");
    return Array.from({ length: count }, (_, i) => ({
      name: text(data, names + 16 * i, 16),
      offset: entries + 4 + stride * i
    }));
  }

  function sections(data) {
    requireFormat(data.byteLength >= 16, "G3D");
    const magic = text(data, 0, 4);
    if (magic === "TEX0" || magic === "MDL0") return new Map([[magic, data]]);
    requireFormat(magic === "BMD0" || magic === "BTX0", "G3D");
    const count = data.getUint16(14, LE);
    const result = new Map();
    for (let i = 0; i < count; i++) {
      const start = data.getUint32(16 + i * 4, LE);
      const size = data.getUint32(start + 4, LE);
      result.set(text(data, start, 4), viewOf(data, start, size));
    }
    return result;
  }

  function textureBank(data) {
    const textures = new Map(), palettes = new Map();
    if (!data) return { textures, palettes, cache: new Map() };
    const pixels = data.getUint32(0x14, LE);
    const compressed = data.getUint32(0x24, LE);
    const modes = data.getUint32(0x28, LE);
    for (const { name, offset } of dictionary(data, data.getUint16(0x0e, LE))) {
      const param = data.getUint32(offset, LE);
      const format = (param >>> 26) & 7;
      const start = (param & 0xffff) * 8;
      textures.set(name, {
        data, format, width: 8 << ((param >>> 20) & 7), height: 8 << ((param >>> 23) & 7),
        zero: Boolean(param & 0x20000000),
        pixels: start + (format === 5 ? compressed : pixels), modes: modes + start / 2
      });
    }
    const colors = data.getUint32(0x38, LE);
    for (const { name, offset } of dictionary(data, data.getUint16(0x34, LE))) {
      palettes.set(name, colors + data.getUint16(offset, LE) * 8);
    }
    return { textures, palettes, cache: new Map() };
  }

  function rgb(value) {
    return [(value & 31) / 31, ((value >>> 5) & 31) / 31, ((value >>> 10) & 31) / 31];
  }

  function rgba(value, alpha = 255) {
    return [...rgb(value).map(component => Math.round(component * 255)), alpha];
  }

  function pixelsFor(texture, palette) {
    const { data, format, width, height, zero, pixels, modes } = texture;
    const out = new Uint8Array(width * height * 4);
    const colors = new Map();
    const color = index => {
      if (!colors.has(index)) {
        const offset = (palette ?? data.byteLength) + index * 2;
        colors.set(index, rgba(offset + 2 <= data.byteLength ? data.getUint16(offset, LE) : 0));
      }
      return colors.get(index);
    };
    if (format === 5) {
      let block = 0;
      for (let y = 0; y < height; y += 4) {
        for (let x = 0; x < width; x += 4, block++) {
          const values = data.getUint32(pixels + block * 4, LE);
          const parameter = data.getUint16(modes + block * 2, LE);
          const base = (parameter & 0x3fff) * 2;
          const mode = parameter >>> 14;
          const first = color(base), second = color(base + 1);
          const blend = (a, b, weight) => a.map((v, i) => Math.round(weight * v + (1 - weight) * b[i]));
          const table = [
            first, second,
            mode === 1 ? blend(first, second, .5) :
              mode === 3 ? blend(first, second, .625) : color(base + 2),
            mode < 2 ? [0, 0, 0, 0] :
              mode === 3 ? blend(first, second, .375) : color(base + 3)
          ];
          for (let pixel = 0; pixel < 16; pixel++) {
            out.set(table[(values >>> (pixel * 2)) & 3], ((y + (pixel >>> 2)) * width + x + (pixel & 3)) * 4);
          }
        }
      }
      return out;
    }
    for (let i = 0; i < width * height; i++) {
      let index, alpha = 255;
      if (format === 7) {
        const value = data.getUint16(pixels + i * 2, LE);
        out.set(rgba(value, value & 0x8000 ? 255 : 0), i * 4);
        continue;
      }
      if (format === 2) index = (data.getUint8(pixels + (i >>> 2)) >>> ((i & 3) * 2)) & 3;
      else if (format === 3) index = (data.getUint8(pixels + (i >>> 1)) >>> ((i & 1) * 4)) & 15;
      else {
        const value = data.getUint8(pixels + i);
        index = format === 1 ? value & 31 : format === 6 ? value & 7 : value;
        if (format === 1) alpha = Math.round((value >>> 5) * 255 / 7);
        if (format === 6) alpha = Math.round((value >>> 3) * 255 / 31);
      }
      out.set(color(index), i * 4);
      out[i * 4 + 3] = zero && index === 0 && format >= 2 && format <= 4 ? 0 : alpha;
    }
    return out;
  }

  function image(bank, name, paletteName, flags = 0) {
    const texture = bank?.textures.get(name);
    if (!texture?.format) return null;
    const key = `${name}/${paletteName}/${flags & 0xf0000}`;
    if (bank.cache.has(key)) return bank.cache.get(key);
    const palette = bank.palettes.get(paletteName) ?? bank.palettes.values().next().value;
    const data = pixelsFor(texture, palette);
    const map = new THREE.DataTexture(data, texture.width, texture.height);
    map.colorSpace = THREE.SRGBColorSpace;
    map.wrapS = flags & 0x10000 ? (flags & 0x40000 ? THREE.MirroredRepeatWrapping : THREE.RepeatWrapping) :
      THREE.ClampToEdgeWrapping;
    map.wrapT = flags & 0x20000 ? (flags & 0x80000 ? THREE.MirroredRepeatWrapping : THREE.RepeatWrapping) :
      THREE.ClampToEdgeWrapping;
    map.needsUpdate = true;
    bank.cache.set(key, map);
    return map;
  }

  function joint(data, offset) {
    const flags = data.getUint16(offset, LE);
    let at = offset + 4;
    const s16 = () => { const n = data.getInt16(at, LE) / fixed; at += 2; return n; };
    const s32 = () => { const n = data.getInt32(at, LE) / fixed; at += 4; return n; };
    const translation = new THREE.Vector3();
    const scale = new THREE.Vector3(1, 1, 1);
    if (!(flags & 1)) translation.set(s32(), s32(), s32());
    let rotation = [1, 0, 0, 0, 1, 0, 0, 0, 1];
    if (!(flags & 2)) {
      if (flags & 8) {
        const pivot = (flags >>> 4) & 15;
        if (pivot < 9) {
          const a = s16(), b = s16();
          const plane = [a, b, flags & 512 ? -b : b, flags & 1024 ? -a : a];
          const row = Math.floor(pivot / 3), col = pivot % 3;
          let index = 0;
          rotation = rotation.map((_, i) => i === pivot ? (flags & 256 ? -1 : 1)
            : Math.floor(i / 3) === row || i % 3 === col ? 0 : plane[index++]);
        }
      } else {
        rotation = [data.getInt16(offset + 2, LE) / fixed];
        for (let i = 1; i < 9; i++) rotation.push(s16());
      }
    }
    if (!(flags & 4)) scale.set(s32(), s32(), s32());
    const [a, b, c, d, e, f, g, h, i] = rotation;
    return new THREE.Matrix4().set(a, d, g, translation.x, b, e, h, translation.y,
      c, f, i, translation.z, 0, 0, 0, 1).scale(scale);
  }

  function materialTables(data, at) {
    const entries = dictionary(data, at + 4).map(({ name, offset }) => {
      const base = at + data.getUint32(offset, LE);
      const polygon = data.getUint32(base + 0x0c, LE);
      return {
        name,
        flags: data.getUint32(base + 0x14, LE),
        alpha: (polygon >>> 16) & 31,
        shadowMode: ((polygon >>> 4) & 3) === 3,
        polygonId: (polygon >>> 24) & 63,
        width: data.getUint16(base + 0x20, LE) || 1,
        height: data.getUint16(base + 0x22, LE) || 1,
        color: rgb(data.getUint32(base + 4, LE)),
        texture: null, palette: null
      };
    });
    for (const [member, index] of [["texture", 0], ["palette", 2]]) {
      const offset = data.getUint16(at + index, LE);
      if (!offset) continue;
      for (const entry of dictionary(data, at + offset)) {
        const refs = at + data.getUint16(entry.offset, LE);
        const count = data.getUint8(entry.offset + 2);
        for (let i = 0; i < count; i++) {
          const item = entries[data.getUint8(refs + i)];
          if (item) item[member] = entry.name;
        }
      }
    }
    return entries;
  }

  const commandWords = {
    0x00: 0, 0x10: 1, 0x11: 0, 0x12: 1, 0x13: 1, 0x14: 1, 0x15: 0, 0x16: 16,
    0x17: 12, 0x18: 16, 0x19: 12, 0x1a: 9, 0x1b: 3, 0x1c: 3,
    0x20: 1, 0x21: 1, 0x22: 1, 0x23: 2, 0x24: 1, 0x25: 1, 0x26: 1,
    0x27: 1, 0x28: 1, 0x29: 1, 0x2a: 1, 0x2b: 1,
    0x30: 1, 0x31: 1, 0x32: 1, 0x33: 1, 0x34: 32, 0x40: 1, 0x41: 0,
    0x50: 1, 0x60: 1, 0x70: 3, 0x71: 2, 0x72: 1
  };
  const signed10 = n => (n << 22) >> 22;
  const signed16 = n => (n << 16) >> 16;

  function displayList(data, transform, scale, material, matrices) {
    const points = [], uvs = [], colors = [], indices = [];
    let x = 0, y = 0, z = 0, u = 0, v = 0;
    let color = material.texture ? [1, 1, 1] : material.color;
    let mode = -1, start = 0, current = transform;
    const output = new THREE.Vector3();
    function finish() {
      const end = points.length / 3;
      if (mode === 0) for (let i = start; i + 2 < end; i += 3) indices.push(i, i + 1, i + 2);
      if (mode === 1) for (let i = start; i + 3 < end; i += 4) indices.push(i, i + 1, i + 2, i, i + 2, i + 3);
      if (mode === 2) for (let i = start; i + 2 < end; i++)
        indices.push(i, i + 1 + ((i - start) & 1), i + 2 - ((i - start) & 1));
      if (mode === 3) for (let i = start; i + 3 < end; i += 2) indices.push(i, i + 1, i + 2, i + 2, i + 1, i + 3);
      mode = -1;
    }
    let at = 0;
    while (at + 4 <= data.byteLength) {
      const op = data.getUint32(at, LE);
      at += 4;
      for (let k = 0; k < 4; k++) {
        const cmd = (op >>> (k * 8)) & 255;
        const words = commandWords[cmd];
        requireFormat(words !== undefined && at + words * 4 <= data.byteLength, "comandi GX");
        const p = words ? data.getUint32(at, LE) : 0;
        if (cmd === 0x14) current = matrices.get(p & 31) || transform;
        if (cmd === 0x20) color = rgb(p);
        if (cmd === 0x30 && (p & 0x8000)) color = rgb(p);
        if (cmd === 0x22) {
          u = signed16(p) / 16 / material.width;
          v = signed16(p >>> 16) / 16 / material.height;
        }
        if (cmd === 0x23) { x = signed16(p); y = signed16(p >>> 16); z = data.getInt16(at + 4, LE); }
        if (cmd === 0x24) { x = signed10(p) * 64; y = signed10(p >>> 10) * 64; z = signed10(p >>> 20) * 64; }
        if (cmd === 0x25) { x = signed16(p); y = signed16(p >>> 16); }
        if (cmd === 0x26) { x = signed16(p); z = signed16(p >>> 16); }
        if (cmd === 0x27) { y = signed16(p); z = signed16(p >>> 16); }
        if (cmd === 0x28) { x += signed10(p); y += signed10(p >>> 10); z += signed10(p >>> 20); }
        if (cmd >= 0x23 && cmd <= 0x28 && mode >= 0) {
          output.set(x * scale, y * scale, z * scale).applyMatrix4(current);
          points.push(output.x, output.y, output.z);
          uvs.push(u, v);
          colors.push(...color);
        }
        if (cmd === 0x40) { finish(); mode = p & 3; start = points.length / 3; }
        if (cmd === 0x41) finish();
        at += words * 4;
      }
    }
    finish();
    if (!indices.length) return null;
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(points, 3));
    geometry.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
    geometry.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
    geometry.setIndex(indices);
    return geometry;
  }

  const shadowName = /(?:^|[_\-.])(?:shadow|kage)(?:$|[_\-.0-9])/i;

  const darkTextures = new WeakMap();

  function isShadowColor(r, g, b) {
    return Math.max(r, g, b) <= .32 && (r * .2126 + g * .7152 + b * .0722) <= .14;
  }

  function isDarkShadowTexture(texture, opacity) {
    if (!texture) return false;
    let coverage = darkTextures.get(texture);
    if (!coverage) {
      const pixels = texture.image.data;
      let visible = 0, dark = 0;
      for (let i = 0; i < pixels.length; i += 4) {
        if (pixels[i + 3] < 16) continue;
        visible++;
        if (isShadowColor(pixels[i] / 255, pixels[i + 1] / 255, pixels[i + 2] / 255)) dark++;
      }
      coverage = { dark: visible > 0 && dark / visible >= .95, holes: visible < pixels.length / 4 * .94 };
      darkTextures.set(texture, coverage);
    }
    return coverage.dark && (coverage.holes || opacity < 1);
  }

  function isDarkFootprint(geometry, source, material) {
    // A shadow under a prop is a low, horizontal decal. Small vegetation
    // shadows may be tinted or use a cutout texture.
    geometry.computeBoundingBox();
    const { min, max } = geometry.boundingBox;
    if (Math.abs(min.y) > 2 || max.y - min.y > .15 || max.x - min.x < 2 || max.z - min.z < 2) return false;
    if (source.texture) return isDarkShadowTexture(material.map, material.opacity);
    const colors = geometry.getAttribute("color").array;
    for (let i = 0; i < colors.length; i += 3) {
      if (!isShadowColor(colors[i], colors[i + 1], colors[i + 2])) return false;
    }
    return true;
  }

  function softenShadow(material) {
    const shadow = material.clone();
    shadow.opacity = Math.min(material.opacity, .3);
    shadow.alphaTest = .01;
    shadow.transparent = true;
    shadow.depthWrite = false;
    shadow.forceSinglePass = true;
    shadow.polygonOffset = true;
    shadow.polygonOffsetFactor = -1;
    shadow.polygonOffsetUnits = -1;
    return shadow;
  }

  function model(data, external, { prop = false } = {}) {
    const blocks = sections(data);
    const internal = textureBank(blocks.get("TEX0"));
    const mdl = blocks.get("MDL0");
    requireFormat(mdl, "modello MDL0");
    const result = new THREE.Group();
    result.userData.unboundTextures = false;
    for (const { offset } of dictionary(mdl, 8)) {
      const m = viewOf(mdl, mdl.getUint32(offset, LE));
      const codeStart = m.getUint32(4, LE);
      const materialStart = m.getUint32(8, LE);
      const shapeStart = m.getUint32(12, LE);
      const scale = m.getInt32(0x1c, LE) / fixed || 1;
      const nodes = dictionary(m, 0x40).map(({ offset: addr }) => joint(m, 0x40 + m.getUint32(addr, LE)));
      const materials = materialTables(m, materialStart);
      const shapes = dictionary(m, shapeStart).map(({ offset: addr }) => shapeStart + m.getUint32(addr, LE));
      const rendered = materials.map(mat => {
        const map = image(internal, mat.texture, mat.palette, mat.flags)
          || image(external, mat.texture, mat.palette, mat.flags);
        if (mat.texture && !map) result.userData.unboundTextures = true;
        return new THREE.MeshBasicMaterial({
          map, vertexColors: true, side: THREE.DoubleSide,
          opacity: mat.alpha ? mat.alpha / 31 : 1,
          alphaTest: .26, transparent: mat.alpha > 0 && mat.alpha < 31
        });
      });
      const shadows = new Map();
      const states = new Map();
      const composed = [];
      const identity = new THREE.Matrix4();
      let active = identity, currentNode = 0, material = 0, stack = null;
      let at = codeStart;
      while (at < materialStart) {
        const instruction = m.getUint8(at++);
        const cmd = instruction & 31;
        const opt = instruction >>> 5;
        if (cmd === 0) continue;
        if (cmd === 1) break;
        if (cmd === 2) {
          currentNode = m.getUint8(at);
          active = composed[currentNode] || nodes[currentNode] || identity;
          stack = null;
          at += 2;
        } else if (cmd === 3) {
          stack = states.get(m.getUint8(at++));
        } else if (cmd === 4) material = m.getUint8(at++);
        else if (cmd === 5) {
          const shape = shapes[m.getUint8(at++)];
          const mat = materials[material];
          if (shape === undefined || !mat || (mat.shadowMode && mat.polygonId === 0)) continue;
          const start = shape + m.getUint32(shape + 8, LE);
          const length = m.getUint32(shape + 12, LE);
          const geometry = displayList(viewOf(m, start, length), stack || active, scale / fixed, mat, states);
          if (!geometry) continue;
          const ordinary = rendered[material];
          const groundShadow = mat.shadowMode || shadowName.test(mat.name)
            || shadowName.test(mat.texture || "") || (prop && isDarkFootprint(geometry, mat, ordinary));
          if (groundShadow && !shadows.has(material)) shadows.set(material, softenShadow(ordinary));
          const mesh = new THREE.Mesh(geometry, groundShadow ? shadows.get(material) : ordinary);
          if (groundShadow) {
            mesh.userData.groundShadow = true;
            mesh.renderOrder = -1;
          }
          result.add(mesh);
        } else if (cmd === 6) {
          const node = m.getUint8(at++), parent = m.getUint8(at++);
          at++;
          const dest = opt & 1 ? m.getUint8(at++) : null;
          const src = opt & 2 ? m.getUint8(at++) : null;
          const parentWorld = (src !== null ? states.get(src) : null)
            || (node !== parent ? composed[parent] : null) || identity;
          active = parentWorld.clone().multiply(nodes[node] || identity);
          composed[node] = active;
          if (dest !== null) states.set(dest, active);
        } else if (cmd === 7 || cmd === 8) {
          at += 1 + Number(Boolean(opt & 1)) + Number(Boolean(opt & 2));
        } else if (cmd === 9) {
          const dest = m.getUint8(at++);
          const count = m.getUint8(at++);
          states.set(dest, active);
          at += count * 3;
        } else if (cmd === 10) at += 8;
        else if (cmd === 11) continue;
        else if (cmd === 12 || cmd === 13) at += 2;
        else throw new Error(`Comando modello 0x${cmd.toString(16)} non supportato.`);
      }
    }
    return result;
  }

  function sprite(data, size, direction, controller) {
    const bank = textureBank(sections(data).get("TEX0"));
    const name = bank.textures.keys().next().value;
    const atlas = image(bank, name, bank.palettes.keys().next().value);
    if (!atlas) return null;
    const { data: pixels, width, height } = atlas.image;
    if (width < size || height < size) return null;
    const columns = Math.floor(width / size);
    const candidate = controller === 1 ? direction * 3 : 0;
    const frame = candidate < columns * Math.floor(height / size) ? candidate : 0;
    const left = (frame % columns) * size;
    const top = Math.floor(frame / columns) * size;
    const output = new Uint8Array(size * size * 4);
    let visible = false;
    for (let row = 0; row < size; row++) {
      const start = ((top + row) * width + left) * 4;
      const bytes = pixels.subarray(start, start + size * 4);
      output.set(bytes, (size - 1 - row) * size * 4);
      for (let i = 3; i < bytes.length; i += 4) visible ||= bytes[i] !== 0;
    }
    atlas.dispose();
    if (!visible) return null;
    const map = new THREE.DataTexture(output, size, size);
    map.colorSpace = THREE.SRGBColorSpace;
    map.needsUpdate = true;
    return map;
  }

  return { model, sprite, textures: bytes => textureBank(sections(bytes).get("TEX0")), fullTurn, viewOf };
})();
