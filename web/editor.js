"use strict";

const ui = Object.fromEntries([
  "welcome", "workspace", "open-rom", "welcome-open", "rom-file", "rom-title", "zone", "map",
  "map-fit", "zoom-in", "zoom-out", "map-message", "hover-coordinates", "actors", "actor-count",
  "selection", "actor-title", "actor-position", "move-controls", "revert", "mod-name",
  "change-count", "export", "feedback", "scene", "view-mode", "controls-hint", "grid-legend",
  "object-mode", "actor-panel", "export-panel", "object-panel", "object-list", "object-reset",
  "object-details", "object-footprint", "object-position", "object-collision", "object-move",
  "collision-mode", "collision-legend"
].map(id => [id, document.getElementById(id)]));

const ctx = ui.map.getContext("2d");
const edits = new Map();
const tileColors = ["#26382b", "#3a5947", "#25352d", "#314d5c"];
let rom = null;
let zone = null;
let selected = null;
let chunks = new Map();
let width = 0;
let height = 0;
let camera = { x: 0, z: 0, scale: 12 };
let pointer = null;
let ghost = null;
let request = 0;
let feedbackTimer;
let drawQueued = false;
let scene3D = null;
let use3D = false;
let flatNotice = "";
const contacts = new Map();
let pinching = false;
let objectMode = false;
let showRomCollisions = false;
let objectState = null;
let objectGhost = null;

function feedback(message, error = false) {
  clearTimeout(feedbackTimer);
  ui.feedback.hidden = !message;
  ui.feedback.textContent = message;
  ui.feedback.classList.toggle("error", error);
  if (message) feedbackTimer = setTimeout(() => { ui.feedback.hidden = true; }, 4400);
}

function key(actor) {
  return `${zone.id}:${actor.uid}`;
}

function position(actor) {
  return actor.editable ? (edits.get(key(actor)) || actor) : actor;
}

function px(x) { return width / 2 + (x - camera.x) * camera.scale; }
function py(z) { return height / 2 + (z - camera.z) * camera.scale; }
function cell(x, y) {
  return {
    x: Math.floor(camera.x + (x - width / 2) / camera.scale),
    z: Math.floor(camera.z + (y - height / 2) / camera.scale)
  };
}

function terrainAt(x, z) {
  const size = Rom.chunkSize;
  const chunkX = Math.floor(x / size) * size;
  const chunkZ = Math.floor(z / size) * size;
  const chunk = chunks.get(`${chunkX}:${chunkZ}`);
  return chunk ? (chunk.tiles?.[(z - chunkZ) * size + x - chunkX] ?? 0) : -1;
}

const cellKey = ({ x, z }) => `${x}:${z}`;
const coordinate = new Intl.NumberFormat("it-IT", { maximumFractionDigits: 2 });
const describePosition = (x, z) => `X ${coordinate.format(x)} · Z ${coordinate.format(z)}`;

function updateMapPanels() {
  ui["object-mode"].setAttribute("aria-pressed", String(objectMode));
  ui["collision-mode"].setAttribute("aria-pressed", String(showRomCollisions));
  ui["grid-legend"].hidden = use3D || showRomCollisions;
  ui["collision-legend"].hidden = !showRomCollisions;
  ui["actor-panel"].hidden = objectMode || showRomCollisions;
  ui["export-panel"].hidden = objectMode || showRomCollisions;
  ui["object-panel"].hidden = !objectMode;
}

function setObjectMode(active) {
  objectMode = active;
  if (active) showRomCollisions = false;
  else selectObject(null);
  updateMapPanels();
  redraw();
}

function setCollisionMode(active) {
  showRomCollisions = active;
  if (active && objectMode) setObjectMode(false);
  pointer = ghost = objectGhost = null;
  updateMapPanels();
  redraw();
}

function selectObject(prop, focus = false) {
  if (objectState?.prop !== prop) {
    if (objectState && scene3D) scene3D.placeObject(objectState.prop, 0, 0);
    objectState = null;
    objectGhost = null;
    if (prop) {
      const area = scene3D.footprint(prop);
      const linked = [], unassigned = [];
      for (const cell of area.cells) {
        if (terrainAt(cell.x, cell.z) !== 2) continue;
        // The ROM records blocked cells at grid resolution. A model edge
        // can occupy only part of a cell the game still blocks entirely.
        const shared = area.anchorOnly || scene3D.overlapsObject(prop, cell);
        (shared ? unassigned : linked).push(cell);
      }
      objectState = { prop, area, linked, unassigned, linkedKeys: new Set(linked.map(cellKey)), dx: 0, dz: 0 };
    }
  }
  ui["object-list"].value = prop ? String(scene3D.props.indexOf(prop)) : "";
  if (prop && focus) scene3D.focus({ x: prop.x + objectState.dx - .5, z: prop.z + objectState.dz - .5, y: prop.y });
  refreshObject();
  redraw();
}

function refreshObject() {
  const state = objectState;
  ui["object-details"].hidden = !state;
  ui["object-reset"].disabled = !state || (!state.dx && !state.dz);
  if (!state) return;
  const { area, prop, dx, dz } = state;
  ui["object-footprint"].textContent = area.anchorOnly ? "Una casella di ancoraggio"
    : area.cells.length ? `Base stimata ${area.width} × ${area.depth} · ${area.cells.length} caselle` : "Base fuori scala";
  ui["object-position"].textContent = describePosition(prop.x + dx, prop.z + dz);
  ui["object-collision"].textContent = `${state.linked.length} blocchi associabili · ${state.unassigned.length} da attribuire`;
  for (const button of ui["object-move"].querySelectorAll("button")) button.disabled = area.anchorOnly || !area.cells.length;
}

function objectPlacementError(dx, dz) {
  const { area, linkedKeys } = objectState;
  if (!dx && !dz) return "";
  if (area.anchorOnly || !area.cells.length) return "L’ingombro di questo oggetto non è misurabile.";
  for (const cell of area.cells) {
    const x = cell.x + dx, z = cell.z + dz;
    const floor = terrainAt(x, z);
    if (floor <= 0 || floor === 3) return "Scegli una posizione sul terreno dell’area.";
    if (floor === 2 && !linkedKeys.has(cellKey({ x, z }))) {
      // Shared or independent obstacles may stay under the old base, but
      // the preview never claims them as newly occupied or freed.
      if (!area.cells.some(start => start.x === x && start.z === z)) {
        return "La nuova base incontra una casella già bloccata.";
      }
    }
  }
  return "";
}

function moveObject(dx, dz) {
  if (!objectState) return;
  const error = objectPlacementError(dx, dz);
  if (error) {
    feedback(error, true);
    return;
  }
  objectState.dx = dx;
  objectState.dz = dz;
  refreshObject();
  redraw();
}

function objectTiles() {
  if (!objectMode || !objectState) return [];
  const { prop, area, linked, linkedKeys, unassigned } = objectState;
  const { dx, dz } = objectGhost || objectState;
  const invalid = objectGhost && objectPlacementError(dx, dz);
  const accepted = invalid ? objectState : { dx, dz };
  scene3D.placeObject(prop, accepted.dx, accepted.dz);
  const destinationY = prop.root.position.y;
  const shiftedBlocks = new Set(linked.map(cell => cellKey({ x: cell.x + dx, z: cell.z + dz })));
  const tiles = new Map();
  for (const cell of area.cells) {
    const x = cell.x + dx, z = cell.z + dz;
    const color = invalid || (terrainAt(x, z) === 2 && !linkedKeys.has(cellKey({ x, z })))
      ? "#fb8883" : linkedKeys.has(cellKey(cell)) ? "#ffc370" : "#61ddaa";
    tiles.set(cellKey({ x, z }), { x, z, y: destinationY, color });
  }
  if (!invalid && (dx || dz)) {
    for (const cell of linked) {
      const key = cellKey(cell);
      if (!shiftedBlocks.has(key)) tiles.set(key, { ...cell, y: prop.y, color: "#7bc8fa" });
    }
  }
  for (const cell of unassigned) tiles.set(cellKey(cell), { ...cell, y: prop.y, color: "#fb8883" });
  return [...tiles.values()];
}

function originalFootprint() {
  const offset = objectGhost || objectState;
  if (!objectMode || !objectState || (!offset.dx && !offset.dz)) return null;
  return { cells: objectState.area.cells, y: objectState.prop.y };
}

function placementError(actor, x, z) {
  if (!actor.editable) return "Questo ID è condiviso da più personaggi.";
  if (actor.x === x && actor.z === z) return "";
  const tile = terrainAt(x, z);
  if (tile === -1) return "Scegli una casella dentro la mappa.";
  if (tile === 2 || tile === 3) return "Scegli una casella calpestabile.";
  if (zone.actors.some(other => other !== actor && position(other).x === x && position(other).z === z)) {
    return "Questa casella è occupata da un altro personaggio.";
  }
  return "";
}

function move(actor, x, z) {
  if (!actor || !zone) return;
  const error = placementError(actor, x, z);
  if (error) {
    feedback(error, true);
    return;
  }
  if (actor.x === x && actor.z === z) edits.delete(key(actor));
  else edits.set(key(actor), { zone: zone.id, uid: actor.uid, x, z });
  refreshActors();
  redraw();
}

function actorName(actor) {
  return zone?.id === 427 && actor.uid === 4 && actor.model === 20
    ? "NPC 4 · Maglietta arancione"
    : `NPC ${actor.uid}`;
}

function selectActor(actor, focus = false) {
  selected = actor;
  if (focus && use3D) scene3D.focus(position(actor));
  if (focus && !use3D) {
    const current = position(actor);
    camera.x = current.x + .5;
    camera.z = current.z + .5;
    camera.scale = Math.max(camera.scale, 20);
  }
  refreshSelection();
  for (const [i, button] of Array.from(ui.actors.children).entries()) {
    button.setAttribute("aria-pressed", String(zone.actors[i] === actor));
  }
  redraw();
}

function refreshSelection() {
  ui.selection.hidden = !selected;
  if (!selected) return;

  const pos = position(selected);
  ui["actor-title"].textContent = actorName(selected);
  ui["actor-position"].textContent =
    `X ${pos.x} · Z ${pos.z}` + (pos !== selected ? `  (origine ${selected.x}, ${selected.z})` : "");
  ui.revert.disabled = !edits.has(key(selected));
  for (const button of ui["move-controls"].querySelectorAll("button")) button.disabled = !selected.editable;
}

function refreshActors() {
  const entries = zone?.actors || [];
  const previousScroll = ui.actors.scrollTop;
  const focused = document.activeElement?.dataset.actor;
  const buttons = entries.map((actor, index) => {
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.actor = String(index);
    button.setAttribute("aria-pressed", String(actor === selected));
    const label = document.createElement("span");
    label.textContent = actorName(actor);
    const detail = document.createElement("small");
    const pos = position(actor);
    detail.textContent = actor.editable ? `${pos.x}, ${pos.z}` : "ID condiviso";
    detail.classList.toggle("edited", pos !== actor);
    button.append(label, detail);
    button.addEventListener("click", () => selectActor(actor, true));
    return button;
  });
  ui.actors.replaceChildren(...buttons);
  ui.actors.scrollTop = previousScroll;
  if (focused !== undefined) buttons[Number(focused)]?.focus({ preventScroll: true });
  ui["actor-count"].textContent = entries.length;
  ui["change-count"].textContent = edits.size;
  ui.export.disabled = !edits.size;
  refreshSelection();
}

function fit() {
  if (!zone) return;
  const size = Rom.chunkSize;
  const xs = zone.chunks.flatMap(chunk => [chunk.x, chunk.x + size]);
  const zs = zone.chunks.flatMap(chunk => [chunk.z, chunk.z + size]);
  for (const actor of zone.actors) {
    const pos = position(actor);
    xs.push(pos.x, pos.x + 1);
    zs.push(pos.z, pos.z + 1);
  }
  if (!xs.length) return;
  const minX = Math.min(...xs), maxX = Math.max(...xs);
  const minZ = Math.min(...zs), maxZ = Math.max(...zs);
  camera = {
    x: (minX + maxX) / 2,
    z: (minZ + maxZ) / 2,
    scale: Math.max(2, Math.min(42, (width - 26) / (maxX - minX), (height - 26) / (maxZ - minZ)))
  };
  redraw();
}

function resize() {
  const bounds = ui.map.getBoundingClientRect();
  if (!bounds.width || !bounds.height) return;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  width = bounds.width;
  height = bounds.height;
  ui.map.width = Math.round(width * dpr);
  ui.map.height = Math.round(height * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.imageSmoothingEnabled = false;
  if (use3D) scene3D.resize(width, height);
  redraw();
}

function terrainCanvas(tiles, showBlocks = false) {
  const size = Rom.chunkSize;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const paint = canvas.getContext("2d");
  if (tiles) {
    for (const [i, tile] of tiles.entries()) {
      paint.fillStyle = showBlocks && tile === 2 ? "#ef7770" : tileColors[tile];
      paint.fillRect(i % size, Math.floor(i / size), 1, 1);
    }
  } else {
    paint.fillStyle = tileColors[0];
    paint.fillRect(0, 0, size, size);
  }
  return canvas;
}

function redraw() {
  if (drawQueued) return;
  drawQueued = true;
  requestAnimationFrame(() => {
    drawQueued = false;
    paint();
  });
}

function paint() {
  ctx.clearRect(0, 0, width, height);
  if (!zone) return;
  if (use3D) {
    const blocked = ghost && selected && placementError(selected, ghost.x, ghost.z);
    scene3D.draw(position, objectMode || showRomCollisions ? null : selected,
      ghost, blocked, objectTiles(), originalFootprint(), showRomCollisions);
    return;
  }
  const scale = camera.scale;
  const size = Rom.chunkSize;
  const left = cell(0, 0);
  const right = cell(width, height);
  for (const chunk of zone.chunks) {
    if (chunk.x + size < left.x || chunk.x > right.x || chunk.z + size < left.z || chunk.z > right.z) continue;
    const cache = showRomCollisions ? "collisionImage" : "image";
    chunk[cache] ??= terrainCanvas(chunk.tiles, showRomCollisions);
    ctx.drawImage(chunk[cache], px(chunk.x), py(chunk.z), size * scale, size * scale);
  }
  if (scale >= 7) {
    ctx.strokeStyle = "#90b09920";
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = left.x; x <= right.x; x++) {
      ctx.moveTo(px(x), 0);
      ctx.lineTo(px(x), height);
    }
    for (let z = left.z; z <= right.z; z++) {
      ctx.moveTo(0, py(z));
      ctx.lineTo(width, py(z));
    }
    ctx.stroke();
  }
  if (showRomCollisions) return;
  for (const warp of zone.warps) {
    const x = px(warp.x + .5), y = py(warp.z + .5);
    const r = Math.max(3, scale * .24);
    ctx.fillStyle = "#a4cbee";
    ctx.beginPath();
    ctx.moveTo(x, y - r);
    ctx.lineTo(x + r, y);
    ctx.lineTo(x, y + r);
    ctx.lineTo(x - r, y);
    ctx.fill();
  }
  function drawActor(actor) {
    const pos = position(actor);
    const x = px(pos.x + .5), y = py(pos.z + .5);
    const active = selected === actor;
    const r = Math.min(13, Math.max(3.8, scale * .36));
    ctx.beginPath();
    ctx.arc(x, y, r, 0, 2 * Math.PI);
    ctx.fillStyle = !actor.editable ? "#8d9f91" : pos !== actor ? "#ffd499" : "#c4ee88";
    ctx.fill();
    ctx.lineWidth = active ? 2 : 1;
    ctx.strokeStyle = active ? "#f8fff0" : "#18271b";
    ctx.stroke();
    if (scale >= 18 || active) {
      ctx.fillStyle = scale >= 18 ? "#172219" : "#f8fff0";
      ctx.font = "700 10px system-ui";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(String(actor.uid), x, y + (scale >= 18 ? .5 : -11));
    }
  }
  for (const actor of zone.actors) if (actor !== selected) drawActor(actor);
  if (selected) drawActor(selected);
  if (ghost && selected) {
    ctx.lineWidth = 2;
    ctx.strokeStyle = placementError(selected, ghost.x, ghost.z) ? "#f7ab92" : "#f3fac7";
    ctx.strokeRect(px(ghost.x) + 1, py(ghost.z) + 1, scale - 2, scale - 2);
  }
}

function mapNotice(message) {
  ui["map-message"].textContent = message;
  ui["map-message"].hidden = !message;
}

function viewMode(active) {
  if (!active && objectMode) setObjectMode(false);
  use3D = active;
  ui["object-mode"].hidden = !active || !scene3D.props.length;
  ui.scene.hidden = !active;
  updateMapPanels();
  ui["view-mode"].textContent = active ? "Vista griglia" : "Vista 3D";
  ui["controls-hint"].textContent = active
    ? "Trascina lo sfondo per esplorare. Trascina un NPC o usa le frecce per spostarlo."
    : "Scegli un personaggio. Trascinalo oppure tocca una casella libera.";
  ui["hover-coordinates"].textContent = "";
  mapNotice(active
    ? (scene3D.issues.length ? `Anteprima parziale · ${scene3D.issues.join(", ")}` : "")
    : flatNotice);
  resize();
  redraw();
}

async function changeZone(zoneId) {
  const version = ++request;
  if (objectMode) setObjectMode(false);
  showRomCollisions = false;
  ui["collision-mode"].hidden = true;
  if (scene3D) scene3D.dispose();
  scene3D = null;
  flatNotice = "";
  viewMode(false);
  ui["view-mode"].hidden = true;
  zone = null;
  selected = null;
  ghost = null;
  pointer = null;
  contacts.clear();
  pinching = false;
  chunks = new Map();
  refreshActors();
  redraw();
  ui["map-message"].hidden = false;
  ui["map-message"].textContent = "Lettura della mappa…";
  try {
    const next = await rom.loadZone(rom.zones.find(entry => entry.id === zoneId));
    if (version !== request) return;
    zone = next;
    ui["collision-mode"].hidden = !zone.chunks.some(chunk => chunk.tiles);
    chunks = new Map(zone.chunks.map(chunk => [`${chunk.x}:${chunk.z}`, chunk]));
    const notes = [];
    if (!zone.chunks.length) notes.push("Griglia del terreno indisponibile per questa zona.");
    else if (zone.chunks.some(chunk => !chunk.tiles)) notes.push("Percorribilità parziale.");
    if (zone.rails) notes.push(`${zone.rails} NPC su binario esclusi.`);
    flatNotice = notes.join(" ");
    mapNotice(flatNotice);
    refreshActors();
    resize();
    fit();
    if (zone.id === 427) {
      // The grid remains available while the selected ROM's models load.
      prepareScene(version, rom, zone);
    }
  } catch (error) {
    if (version === request) ui["map-message"].textContent = error.message;
  }
}

async function prepareScene(version, currentRom, currentZone) {
  mapNotice("Lettura della vista 3D di Alisopoli…");
  try {
    const next = await MapScene.load(ui.scene, currentRom, currentZone);
    if (version !== request) { next.dispose(); return; }
    scene3D = next;
    ui["object-list"].replaceChildren(new Option("Scegli un oggetto", ""),
      ...next.props.map((prop, i) => new Option(`Modello ${prop.model} · ${describePosition(prop.x, prop.z)}`, i)));
    ui["view-mode"].hidden = false;
    viewMode(true);
    if (selected) scene3D.focus(position(selected));
  } catch (error) {
    if (version !== request) return;
    console.info("Vista 3D di Alisopoli", error.message);
    flatNotice = `Vista 3D indisponibile. ${error.message}`;
    mapNotice(flatNotice);
  }
}

async function openFile(file) {
  if (!file) return;
  feedback("");
  ui["open-rom"].disabled = ui["welcome-open"].disabled = true;
  ui["welcome-open"].textContent = "Lettura ROM…";
  try {
    const current = await Rom.open(file);
    if (!current.zones.length) throw new Error("Nella ROM non sono state trovate zone con personaggi.");
    rom = current;
    edits.clear();
    ui["rom-title"].textContent = rom.game;
    const zones = [...rom.zones].sort((a, b) => Number(b.id === 427) - Number(a.id === 427) || a.id - b.id);
    ui.zone.replaceChildren(...zones.map(entry => new Option(`${entry.name} · ${rom.code}`, entry.id)));
    ui.welcome.hidden = true;
    ui.workspace.hidden = false;
    await changeZone(zones[0].id);
  } catch (error) {
    feedback(error instanceof RangeError ? "Il file non ha una struttura .nds valida." : error.message, true);
  } finally {
    ui["open-rom"].disabled = ui["welcome-open"].disabled = false;
    ui["welcome-open"].textContent = "Scegli ROM";
  }
}

function pickRom() {
  if (!edits.size || confirm("Aprire una nuova ROM cancellerà le modifiche della sessione. Continuare?")) {
    ui["rom-file"].click();
  }
}

function zoom(factor, x, y) {
  if (use3D) {
    scene3D.zoom(factor, x, y);
    redraw();
    return;
  }
  camera.scale = Math.min(60, Math.max(2, camera.scale * factor));
  redraw();
}

function pointerPosition(event) {
  const bounds = ui.map.getBoundingClientRect();
  return { x: event.clientX - bounds.left, y: event.clientY - bounds.top };
}

function hitActor(x, y) {
  if (!zone) return null;
  if (use3D) return scene3D.actor(x, y);
  let hit = null;
  let range = Math.max(11, camera.scale * .53);
  for (const actor of zone.actors) {
    const pos = position(actor);
    const distance = Math.hypot(x - px(pos.x + .5), y - py(pos.z + .5));
    if (distance < range) {
      range = distance;
      hit = actor;
    }
  }
  return hit;
}

function tileAtScreen(x, y) {
  return use3D ? scene3D.cell(x, y) : cell(x, y);
}

function pinchGeometry() {
  const [a, b] = contacts.values();
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, span: Math.hypot(a.x - b.x, a.y - b.y) };
}

ui.map.addEventListener("pointerdown", event => {
  if (!zone || event.button !== 0 || contacts.size >= 2) return;
  const start = pointerPosition(event);
  contacts.set(event.pointerId, start);
  ui.map.setPointerCapture(event.pointerId);
  if (contacts.size === 2) {
    pinching = true;
    pointer = ghost = objectGhost = null;
    redraw();
    return;
  }
  const prop = objectMode ? scene3D.object(start.x, start.y) : null;
  const actor = objectMode || showRomCollisions ? null : hitActor(start.x, start.y);
  if (prop) selectObject(prop);
  pointer = { id: event.pointerId, start, actor, prop, x: camera.x, z: camera.z, moved: false,
    dx: objectState?.dx, dz: objectState?.dz, anchor: use3D ? scene3D.anchor(start.x, start.y) : null };
  if (actor) selectActor(actor);
});

ui.map.addEventListener("pointermove", event => {
  const { x, y } = pointerPosition(event);
  if (contacts.size === 2 && contacts.has(event.pointerId)) {
    const old = pinchGeometry();
    contacts.set(event.pointerId, { x, y });
    const next = pinchGeometry();
    if (old.span > 3 && next.span > 3) {
      if (use3D) {
        const point = scene3D.anchor(old.x, old.y);
        zoom(next.span / old.span, old.x, old.y);
        scene3D.pan(point, next.x, next.y);
      } else {
        zoom(next.span / old.span);
      }
    }
    return;
  }
  if (contacts.has(event.pointerId)) contacts.set(event.pointerId, { x, y });
  if (pointer?.id !== event.pointerId) {
    if (!pinching) {
      const here = tileAtScreen(x, y);
      ui["hover-coordinates"].textContent = here && terrainAt(here.x, here.z) >= 0
        ? `X ${here.x} · Z ${here.z}` : "";
    }
    return;
  }
  const dx = x - pointer.start.x, dy = y - pointer.start.y;
  if (!pointer.moved && Math.hypot(dx, dy) < 6) return;
  pointer.moved = true;
  ui.map.classList.add("is-moving");
  if (pointer.actor) ghost = tileAtScreen(x, y);
  else if (pointer.prop) {
    const next = scene3D.anchor(x, y);
    const start = pointer.anchor;
    if (start && next) objectGhost = {
      dx: pointer.dx + Math.round(next.x - start.x),
      dz: pointer.dz + Math.round(next.z - start.z)
    };
  } else if (use3D) scene3D.pan(pointer.anchor, x, y);
  else {
    camera.x = pointer.x - dx / camera.scale;
    camera.z = pointer.z - dy / camera.scale;
  }
  redraw();
});

function release(event, canceled) {
  contacts.delete(event.pointerId);
  if (!contacts.size) pinching = false;
  if (pointer?.id !== event.pointerId) {
    if (!contacts.size) ui.map.classList.remove("is-moving");
    return;
  }
  if (!canceled && !showRomCollisions
      && ((pointer.actor && pointer.moved) || (!use3D && !pointer.actor && !pointer.moved))) {
    const { x, y } = pointerPosition(event);
    const drop = tileAtScreen(x, y);
    if (drop) move(selected, drop.x, drop.z);
  }
  if (!canceled && pointer.prop && objectGhost) moveObject(objectGhost.dx, objectGhost.dz);
  pointer = ghost = objectGhost = null;
  ui.map.classList.remove("is-moving");
  redraw();
}

ui.map.addEventListener("pointerup", event => release(event, false));
ui.map.addEventListener("pointercancel", event => release(event, true));
ui.map.addEventListener("pointerleave", () => { ui["hover-coordinates"].textContent = ""; });
ui.map.addEventListener("wheel", event => {
  if (!zone) return;
  event.preventDefault();
  const point = pointerPosition(event);
  zoom(event.deltaY < 0 ? 1.15 : 1 / 1.15, point.x, point.y);
}, { passive: false });

ui["move-controls"].addEventListener("click", event => {
  const button = event.target.closest("button");
  if (!button || !selected) return;
  const pos = position(selected);
  move(selected, pos.x + Number(button.dataset.dx), pos.z + Number(button.dataset.dz));
});

ui.export.addEventListener("click", () => {
  try {
    const { filename, bytes } = Pack.create(rom.code, ui["mod-name"].value, [...edits.values()]);
    if (window.AndroidEditor) {
      const blocks = [];
      for (let i = 0; i < bytes.length; i += 8192) {
        blocks.push(String.fromCharCode(...bytes.subarray(i, i + 8192)));
      }
      window.AndroidEditor.saveMod(filename, btoa(blocks.join("")));
      return;
    }
    const url = URL.createObjectURL(new Blob([bytes], { type: "application/zip" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
    feedback(`Esportato ${filename}`);
  } catch (error) {
    feedback(error.message, true);
  }
});

window.reportAndroidExport = success => {
  feedback(success ? "Pacchetto salvato." : "Salvataggio del pacchetto non riuscito.", !success);
};

ui["open-rom"].addEventListener("click", pickRom);
ui["welcome-open"].addEventListener("click", pickRom);
ui["rom-file"].addEventListener("change", event => {
  openFile(event.target.files[0]);
  event.target.value = "";
});
ui.zone.addEventListener("change", () => changeZone(Number(ui.zone.value)));
ui["zoom-in"].addEventListener("click", () => zoom(1.25));
ui["zoom-out"].addEventListener("click", () => zoom(.8));
ui["map-fit"].addEventListener("click", () => {
  if (use3D) { scene3D.fit(); redraw(); }
  else fit();
});
ui["view-mode"].addEventListener("click", () => {
  if (scene3D) viewMode(!use3D);
});
ui.revert.addEventListener("click", () => {
  if (selected) move(selected, selected.x, selected.z);
});
ui["object-mode"].addEventListener("click", () => setObjectMode(!objectMode));
ui["collision-mode"].addEventListener("click", () => setCollisionMode(!showRomCollisions));
ui["object-list"].addEventListener("change", () => {
  const index = ui["object-list"].value;
  selectObject(index === "" ? null : scene3D.props[Number(index)], true);
});
ui["object-reset"].addEventListener("click", () => moveObject(0, 0));
ui["object-move"].addEventListener("click", event => {
  const button = event.target.closest("button");
  if (button && objectState) {
    moveObject(objectState.dx + Number(button.dataset.dx), objectState.dz + Number(button.dataset.dz));
  }
});
new ResizeObserver(resize).observe(ui.map);
