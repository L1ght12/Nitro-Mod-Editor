"use strict";

const Rom = (() => {
  const games = { IREO: "Pokémon Nero 2", IRDO: "Pokémon Bianco 2" };
  const names = { 427: "Alisopoli" };
  const archivePaths = { headers: "a/0/1/2", events: "a/1/2/6", matrix: "a/0/0/9", terrain: "a/0/0/8" };
  const chunkSize = 32;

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
    for (let i = 0; i < length; i++) {
      const tile = view.getUint32(offset + 8 + i * 8, true);
      tiles[i] = (tile & 0xffff) === 0xff || (tile & 0x10000) ? 2 : (tile & 0x20000) ? 3 : 1;
    }
    return tiles;
  }

  async function open(file) {
    const header = await read(file, 0, 0x50);
    const code = ascii(header, 0x0c, 4);
    check(Object.hasOwn(games, code), "Scegli una ROM .nds di Nero 2 (IREO) o Bianco 2 (IRDO).");
    const fntLength = header.getUint32(0x44, true);
    const fatLength = header.getUint32(0x4c, true);
    check(fntLength >= 8 && fntLength <= 2 ** 21 && fatLength >= 8 && fatLength <= 2 ** 21);
    const [fnt, fat] = await Promise.all([
      read(file, header.getUint32(0x40, true), fntLength),
      read(file, header.getUint32(0x48, true), fatLength)
    ]);

    const arcs = Object.fromEntries(await Promise.all(Object.entries(archivePaths).map(async ([name, path]) => {
      const offset = 8 * fileId(fnt, path);
      check(offset + 8 <= fat.byteLength);
      const start = fat.getUint32(offset, true);
      const end = fat.getUint32(offset + 4, true);
      check(end > start && end <= file.size);
      return [name, await archive(file.slice(start, end))];
    })));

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
      zones.push({ id, actualId, eventId, matrixId, name: names[id] || `Zona ${id}` });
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
            chunk.tiles = chunk.terrainId < arcs.terrain.count
              ? readTerrain(await arcs.terrain.member(chunk.terrainId, 2 ** 20)) : null;
          }));
        }
        return { ...zone, ...events.get(zone.eventId), chunks };
      }
    };
  }

  return { open, chunkSize };
})();
