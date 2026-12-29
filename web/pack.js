"use strict";

const Pack = (() => {
  const encoder = new TextEncoder();
  const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
    for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ (value & 1 ? 0xedb88320 : 0);
    return value;
  });

  function checksum(bytes) {
    let value = 0xffffffff;
    for (const byte of bytes) value = (value >>> 8) ^ crcTable[(value ^ byte) & 255];
    return (value ^ 0xffffffff) >>> 0;
  }

  function zip(files) {
    const entries = Object.entries(files).map(([name, text]) => {
      const file = encoder.encode(text);
      return { name: encoder.encode(name), file, crc: checksum(file) };
    });
    let localLength = 0;
    let directoryLength = 0;
    for (const entry of entries) {
      entry.offset = localLength;
      localLength += 30 + entry.name.length + entry.file.length;
      directoryLength += 46 + entry.name.length;
    }
    const bytes = new Uint8Array(localLength + directoryLength + 22);
    const view = new DataView(bytes.buffer);
    const word = (offset, number) => view.setUint16(offset, number, true);
    const long = (offset, number) => view.setUint32(offset, number, true);
    let central = localLength;
    for (const { offset, name, file, crc } of entries) {
      long(offset, 0x04034b50);
      word(offset + 4, 20);
      word(offset + 12, 0x21);
      long(offset + 14, crc);
      long(offset + 18, file.length);
      long(offset + 22, file.length);
      word(offset + 26, name.length);
      bytes.set(name, offset + 30);
      bytes.set(file, offset + 30 + name.length);
      long(central, 0x02014b50);
      word(central + 4, 20);
      word(central + 6, 20);
      word(central + 14, 0x21);
      long(central + 16, crc);
      long(central + 20, file.length);
      long(central + 24, file.length);
      word(central + 28, name.length);
      long(central + 42, offset);
      bytes.set(name, central + 46);
      central += 46 + name.length;
    }
    long(central, 0x06054b50);
    word(central + 8, entries.length);
    word(central + 10, entries.length);
    long(central + 12, directoryLength);
    long(central + 16, localLength);
    return bytes;
  }

  function idOf(name) {
    return name.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
      .replace(/[^a-z0-9]+/g, "-").replace(/^-+/, "").slice(0, 48).replace(/-+$/, "");
  }

  function create(code, rawName, changes) {
    const name = rawName.trim();
    const id = idOf(name);
    if (!name || name.length > 64 || /[\r\n]/.test(name) || !id) {
      throw new Error("Scrivi un nome per la mod che contenga almeno una lettera o un numero.");
    }
    if (!changes.length) throw new Error("Sposta almeno un personaggio prima di esportare.");
    const positions = [...changes].sort((a, b) => a.zone - b.zone || a.uid - b.uid)
      .map(row => [row.zone, row.uid, row.x, row.z].join("\t")).join("\n");
    if (positions.length > 1024 * 1024 - 40) throw new Error("Troppe modifiche per un singolo pacchetto.");
    return {
      filename: `${id}.nnmod`,
      bytes: zip({
        "mod.properties": `format=1\nid=${id}\ngame=${code}\nname=${name}\n`,
        "npc.tsv": `# zone_id\tnpc_uid\tx\tz\n${positions}\n`
      })
    };
  }

  return { create };
})();
