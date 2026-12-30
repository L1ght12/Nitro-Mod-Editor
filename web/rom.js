"use strict";

const Rom = (() => {
  const games = { IREO: "Pokémon Nero 2", IRDO: "Pokémon Bianco 2" };
  const names = { 427: "Alisopoli" };
  const archivePaths = { headers: "a/0/1/2", events: "a/1/2/6", matrix: "a/0/0/9", terrain: "a/0/0/8" };
  const chunkSize = 32;
  const tileKey = (x, z) => `${x}:${z}`;
  // ARM9 overlay 36, as documented by pokebw2's b2_us and w2_us maps.
  const heightTableAddresses = {
    IREO: { load: 0x0217f600, normals: 0x021d2a04, offsets: 0x021d3174 },
    IRDO: { load: 0x0217f640, normals: 0x021d2a38, offsets: 0x021d31a8 }
  };
  const normalTableSize = 0x76e, offsetTableSize = 0x1414;

  function check(condition, message = "I dati della ROM sono incompleti o in un formato inatteso.") {
    if (!condition) throw new Error(message);
  }

  function ascii(view, offset, length) {
    return String.fromCharCode(...new Uint8Array(view.buffer, view.byteOffset + offset, length));
  }

  async function read(file, offset, length) {
    check(offset >= 0 && length >= 0 && offset + length <= file.size);
    return new DataView(await file.slice(offset, offset + length).arrayBuffer());
  }

  function decompressOverlay(view, expectedSize) {
    const length = view.byteLength;
    check(length >= 8);
    const footer = view.getUint32(length - 8, true);
    const headerSize = footer >>> 24, packedSize = footer & 0xffffff;
    check(headerSize >= 8 && packedSize >= headerSize && packedSize <= length
      && length + view.getUint32(length - 4, true) === expectedSize);
    const bytes = new Uint8Array(expectedSize);
    bytes.set(new Uint8Array(view.buffer, view.byteOffset, length));
    const prefix = length - packedSize;
    let readAt = length - headerSize, writeAt = expectedSize;
    while (readAt > prefix) {
      const flags = bytes[--readAt];
      for (let bit = 128; bit && readAt > prefix; bit >>= 1) {
        if (flags & bit) {
          check(readAt - prefix >= 2);
          const high = bytes[--readAt], low = bytes[--readAt];
          const count = (high >>> 4) + 3;
          const distance = ((high & 15) * 256 + low) + 3;
          check(writeAt - count >= readAt && writeAt + distance <= expectedSize);
          for (let i = 0; i < count; i++) {
            writeAt--;
            bytes[writeAt] = bytes[writeAt + distance];
          }
        } else {
          check(writeAt >= readAt);
          bytes[--writeAt] = bytes[--readAt];
        }
      }
    }
    check(writeAt === prefix);
    return new DataView(bytes.buffer);
  }

  async function loadHeightTables(file, header, fat, code) {
    const length = header.getUint32(0x54, true);
    if (!length || length % 32 || length > 65536) return null;
    const entries = await read(file, header.getUint32(0x50, true), length);
    const addresses = heightTableAddresses[code];
    for (let at = 0; at < length; at += 32) {
      if (entries.getUint32(at, true) !== 36) continue;
      const load = entries.getUint32(at + 4, true);
      if (load !== addresses.load) return null;
      const size = entries.getUint32(at + 8, true);
      const flags = entries.getUint32(at + 28, true);
      const fileEntry = entries.getUint32(at + 24, true) * 8;
      check(fileEntry + 8 <= fat.byteLength && size <= 2 ** 20);
      const start = fat.getUint32(fileEntry, true), end = fat.getUint32(fileEntry + 4, true);
      const compressed = Boolean(flags & 0x01000000);
      const storedSize = compressed ? flags & 0xffffff : size;
      check(storedSize <= size && start + storedSize <= end);
      const stored = await read(file, start, storedSize);
      const data = compressed ? decompressOverlay(stored, size) : stored;
      const normals = addresses.normals - load, offsets = addresses.offsets - load;
      check(normals + normalTableSize <= data.byteLength && offsets + offsetTableSize <= data.byteLength);
      return { data, normals, offsets };
    }
    return null;
  }

  function collisionPlanes(view, tables, x, z) {
    if (!view || !tables) return null;
    const terrain = view.getUint32(8, true);
    const offset = terrain + 4 + 8 * (z * chunkSize + x);
    const planar = (normal, height) => {
      if (normal * 6 + 6 > normalTableSize || height * 4 + 4 > offsetTableSize) return null;
      const at = tables.normals + normal * 6;
      const nx = tables.data.getInt16(at, true), ny = tables.data.getInt16(at + 2, true);
      const nz = -tables.data.getInt16(at + 4, true);
      const magnitude = Math.hypot(nx, ny, nz);
      if (ny <= 0 || magnitude < 4092 || magnitude > 4100) return null;
      const d = tables.data.getInt32(tables.offsets + height * 4, true) / 16;
      const center = chunkSize / 2;
      return (dx, dz) => -(d + nx * (x + dx - center) + nz * (z + dz - center)) / ny;
    };
    const shape = view.getUint16(offset, true);
    const height = view.getUint16(offset + 2, true);
    if ((shape & 3) === 2) {
      // The first terrain section ends at the props in WB or the second layer in GC.
      const end = view.getUint32(12, true);
      const split = terrain + 4 + 8 * (chunkSize ** 2 + height);
      if (split + 8 > end || split + 8 > view.byteLength) return null;
      const first = planar(view.getUint16(split, true) >>> 2, view.getUint16(split + 4, true));
      const second = planar(view.getUint16(split + 2, true), view.getUint16(split + 6, true));
      return first && second ? { first, second, diagonal: Boolean(view.getUint32(offset + 4, true) >>> 31) } : null;
    }
    const first = (shape & 3) === 0 ? planar(shape >>> 2, height) : () => 0;
    return first ? { first, second: first, diagonal: false } : null;
  }

  function fileId(fnt, path) {
    const parts = path.split("/");
    let directory = 0;
    for (const [index, part] of parts.entries()) {
      check(directory * 8 + 8 <= fnt.byteLength);
      let offset = fnt.getUint32(directory * 8, true);
      let id = fnt.getUint16(directory * 8 + 4, true);
      let found = false;
      while (offset < fnt.byteLength) {
        const tag = fnt.getUint8(offset++);
        if (!tag) break;
        const length = tag & 127;
        const isDirectory = Boolean(tag & 128);
        check(length > 0 && offset + length + (isDirectory ? 2 : 0) <= fnt.byteLength);
        const name = ascii(fnt, offset, length);
        offset += length;
        if (!isDirectory) {
          if (name === part && index === parts.length - 1) return id;
          id++;
          continue;
        }
        const next = fnt.getUint16(offset, true);
        offset += 2;
        if (name === part && index < parts.length - 1) {
          check((next & 0xf000) === 0xf000);
          directory = next & 0xfff;
          found = true;
          break;
        }
      }
      check(found, `Archivio ${path} assente nella ROM.`);
    }
    throw new Error(`Archivio ${path} assente nella ROM.`);
  }

  async function archive(file) {
    const header = await read(file, 0, 16);
    check(ascii(header, 0, 4) === "NARC");
    const total = header.getUint32(8, true);
    let offset = header.getUint16(12, true);
    check(total <= file.size && offset >= 16 && offset + 12 <= total);
    const allocation = await read(file, offset, 12);
    check(ascii(allocation, 0, 4) === "BTAF");
    const allocationBytes = allocation.getUint32(4, true);
    const count = allocation.getUint16(8, true);
    check(allocationBytes >= 12 + count * 8 && offset + allocationBytes + 8 <= total);
    const entries = await read(file, offset + 12, count * 8);
    offset += allocationBytes;
    const names = await read(file, offset, 8);
    check(ascii(names, 0, 4) === "BTNF");
    const namesBytes = names.getUint32(4, true);
    check(namesBytes >= 8 && offset + namesBytes + 8 <= total);
    offset += namesBytes;
    const data = await read(file, offset, 8);
    check(ascii(data, 0, 4) === "GMIF");
    const dataBytes = data.getUint32(4, true);
    check(dataBytes >= 8 && offset + dataBytes <= total);
    return {
      count,
      async member(index, limit) {
        check(index >= 0 && index < count);
        const start = entries.getUint32(index * 8, true);
        const end = entries.getUint32(index * 8 + 4, true);
        check(end >= start && end <= dataBytes - 8);
        return read(file, offset + 8 + start, Math.min(end - start, limit));
      }
    };
  }

  function readEvents(view) {
    check(view.byteLength >= 8);
    const backgroundCount = view.getUint8(4);
    const npcCount = view.getUint8(5);
    const warpCount = view.getUint8(6);
    const triggerCount = view.getUint8(7);
    let offset = 8 + backgroundCount * 20;
    check(offset + npcCount * 36 + warpCount * 20 + triggerCount * 22 <= view.byteLength);
    const actors = [];
    let rails = 0;
    for (let index = 0; index < npcCount; index++, offset += 36) {
      if (view.getUint32(offset + 24, true)) {
        rails++;
        continue;
      }
      actors.push({
        uid: view.getUint16(offset, true),
        model: view.getUint16(offset + 2, true),
        flag: view.getUint16(offset + 8, true),
        direction: view.getUint16(offset + 12, true),
        y: view.getInt32(offset + 32, true) / 65536,
        x: view.getUint16(offset + 28, true),
        z: view.getUint16(offset + 30, true)
      });
    }
    const uidCounts = new Map();
    for (const actor of actors) uidCounts.set(actor.uid, (uidCounts.get(actor.uid) || 0) + 1);
    for (const actor of actors) actor.editable = uidCounts.get(actor.uid) === 1;
    const warps = [];
    for (let index = 0; index < warpCount; index++, offset += 20) {
      if (view.getUint16(offset + 6, true)) continue;
      warps.push({
        x: view.getInt16(offset + 8, true) >> 4,
        z: view.getInt16(offset + 12, true) >> 4
      });
    }
    return { actors, rails, warps };
  }

  function readMatrix(view, id, actualId) {
    check(view.byteLength >= 8);
    const format = view.getUint16(0, true);
    const width = view.getUint16(4, true);
    const height = view.getUint16(6, true);
    const size = width * height;
    check(format === 0 || format === 1, "La matrice di questa mappa non è supportata.");
    check(size > 0 && size <= 16384 && 8 + (format === 1 ? 8 : 4) * size <= view.byteLength);
    const chunks = [];
    for (let i = 0; i < size; i++) {
      const terrainId = view.getUint32(8 + i * 4, true);
      const zone = format === 1 ? view.getUint32(8 + (size + i) * 4, true) : id;
      if (terrainId !== 0xffffffff && (zone === id || zone === actualId)) {
        chunks.push({ x: (i % width) * chunkSize, z: Math.floor(i / width) * chunkSize, terrainId });
      }
    }
    return chunks;
  }

  function readTerrain(view) {
    if (view.byteLength < 12 || ![0x4257, 0x4347].includes(view.getUint16(0, true))) return null;
    const offset = view.getUint32(8, true);
    const length = chunkSize * chunkSize;
    if (offset + 4 + length * 8 > view.byteLength
        || view.getUint16(offset, true) !== chunkSize
        || view.getUint16(offset + 2, true) !== chunkSize) return null;
    const tiles = new Uint8Array(length);
    const floors = new Uint8Array(length);
    for (let i = 0; i < length; i++) {
      const tile = view.getUint32(offset + 8 + i * 8, true);
      const valid = tile !== 0xffffffff && (tile & 0xffff) !== 0xff;
      const blocked = Boolean(tile & 0x10000);
      floors[i] = valid ? ((tile & 0x20000) ? 3 : 1) : 0;
      tiles[i] = !valid || blocked ? 2 : floors[i];
    }
    return { tiles, floors };
  }

  async function open(file) {
    const header = await read(file, 0, 0x58);
    const code = ascii(header, 0x0c, 4);
    check(Object.hasOwn(games, code), "Scegli una ROM .nds di Nero 2 (IREO) o Bianco 2 (IRDO).");
    const fntLength = header.getUint32(0x44, true);
    const fatLength = header.getUint32(0x4c, true);
    check(fntLength >= 8 && fntLength <= 2 ** 21 && fatLength >= 8 && fatLength <= 2 ** 21);
    const [fnt, fat] = await Promise.all([
      read(file, header.getUint32(0x40, true), fntLength),
      read(file, header.getUint32(0x48, true), fatLength)
    ]);

    function resourceFile(path) {
      const offset = 8 * fileId(fnt, path);
      check(offset + 8 <= fat.byteLength, `Indice del file ${path} fuori dalla tabella della ROM.`);
      const start = fat.getUint32(offset, true);
      const end = fat.getUint32(offset + 4, true);
      check(end > start && end <= file.size, `Il file ${path} è incompleto.`);
      return file.slice(start, end);
    }

    const archives = new Map();
    function resourceArchive(path) {
      if (!archives.has(path)) archives.set(path, archive(resourceFile(path)));
      return archives.get(path);
    }
    const arcs = Object.fromEntries(await Promise.all(Object.entries(archivePaths).map(async ([name, path]) =>
      [name, await resourceArchive(path)])));

    const headers = await arcs.headers.member(0, 48 * 616);
    check(headers.byteLength > 0 && headers.byteLength % 48 === 0 && headers.byteLength <= 48 * 615);
    const events = new Map();
    const headerCount = headers.byteLength / 48;
    const whiteVariants = new Map([[0, 424], [294, 295], [326, 551]]);
    const zones = [];
    for (let id = 0; id < headerCount; id++) {
      const actualId = code === "IRDO" ? (whiteVariants.get(id) ?? id) : id;
      if (actualId >= headerCount) continue;
      const offset = actualId * 48;
      const eventId = headers.getUint16(offset + 0x16, true);
      const matrixId = headers.getUint16(offset + 4, true);
      if (eventId >= arcs.events.count || matrixId >= arcs.matrix.count) continue;
      const areaId = headers.getUint16(offset + 2, true);
      const cameraId = headers.getUint16(offset + 0x1c, true) >>> 9;
      zones.push({ id, actualId, eventId, matrixId, areaId, cameraId, name: names[id] || `Zona ${id}` });
    }
    const eventCounts = new Map();
    const eventIds = [...new Set(zones.map(zone => zone.eventId))];
    for (let i = 0; i < eventIds.length; i += 32) {
      await Promise.all(eventIds.slice(i, i + 32).map(async id => {
        const head = await arcs.events.member(id, 8);
        eventCounts.set(id, head.byteLength >= 8 ? head.getUint8(5) : 0);
      }));
    }

    return {
      code, game: games[code], zones: zones.filter(zone => eventCounts.get(zone.eventId) > 0),
      async loadZone(zone) {
        if (!events.has(zone.eventId)) {
          events.set(zone.eventId, readEvents(await arcs.events.member(zone.eventId, 26200)));
        }
        const matrix = await arcs.matrix.member(zone.matrixId, 8 + 8 * 16384);
        const chunks = readMatrix(matrix, zone.id, zone.actualId);
        for (let i = 0; i < chunks.length; i += 16) {
          await Promise.all(chunks.slice(i, i + 16).map(async chunk => {
            const bytes = chunk.terrainId < arcs.terrain.count
              ? await arcs.terrain.member(chunk.terrainId, 2 ** 20) : null;
            const terrain = bytes ? readTerrain(bytes) : null;
            chunk.tiles = terrain?.tiles ?? null;
            chunk.floors = terrain?.floors ?? null;
            if (zone.id === 427) chunk.sceneBytes = bytes;
          }));
        }
        return { ...zone, ...events.get(zone.eventId), chunks };
      },
      async loadScene(zone) {
        check(zone.id === 427, "La vista 3D è disponibile ad Alisopoli.");
        // The area table is a flat array at a/0/1/3. The game seeks
        // directly to the area's ten-byte record before loading its NARCs.
        const areaTable = resourceFile("a/0/1/3");
        const areaOffset = zone.areaId * 10;
        check(areaOffset + 10 <= areaTable.size, `La tabella delle aree non contiene la voce ${zone.areaId}.`);
        const area = await read(areaTable, areaOffset, 10);
        const bundleId = area.getUint16(0, true);
        const textureId = area.getUint16(2, true);
        const exterior = Boolean(area.getUint8(6));
        const optional = async (path, id, limit) => {
          try {
            const arc = await resourceArchive(path);
            return await arc.member(id, limit);
          } catch {
            return null;
          }
        };
        const [textures, propTextures, props, camera, config, heightTables] = await Promise.all([
          optional("a/0/1/4", textureId, 5 * 2 ** 20),
          optional(exterior ? "a/1/7/4" : "a/1/7/5", bundleId, 5 * 2 ** 20),
          optional(exterior ? "a/2/2/5" : "a/2/2/6", bundleId, 12 * 2 ** 20),
          optional("a/0/5/9", 0, 128 * 44),
          optional("a/0/4/7", 0, 256 * 1024),
          loadHeightTables(file, header, fat, code).catch(() => null)
        ]);
        const chunks = zone.chunks.filter(chunk => chunk.sceneBytes)
          .map(chunk => ({ x: chunk.x, z: chunk.z, data: chunk.sceneBytes, tiles: chunk.tiles }));
        const byModel = new Map();
        async function character(actor) {
          if (!config) return null;
          const id = actor.model;
          const index = id < 0x179 ? id : id >= 0x1000 && id < 0x126c ? id - 0x1000 + 0x179
            : id >= 0x2000 && id < 0x200b ? id - 0x2000 + 0x3e5 : -1;
          const at = 4 + index * 28;
          if (index < 0 || at + 28 > config.byteLength) return null;
          const size = [32, 16, 64][config.getUint8(at + 7)];
          const controller = config.getUint8(at + 9);
          const resource = config.getUint16(at + 16, true);
          if (!size) return null;
          if (!byModel.has(resource)) byModel.set(resource, optional("a/0/4/8", resource, 2 ** 20));
          const data = await byModel.get(resource);
          return data ? { data, size, controller } : null;
        }
        return {
          textures, propTextures, props, camera, chunks, character,
          collisionPlanes: (chunk, x, z) => collisionPlanes(chunk.sceneBytes, heightTables, x, z)
        };
      }
    };
  }

  return { open, chunkSize, tileKey };
})();
