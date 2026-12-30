"use strict";

const ui = Object.fromEntries([
  "welcome", "workspace", "open-rom", "welcome-open", "rom-file", "rom-title", "zone", "map",
  "map-fit", "zoom-in", "zoom-out", "map-message", "hover-coordinates", "actors", "actor-count",
  "selection", "actor-title", "actor-position", "move-controls", "revert", "mod-name",
  "change-count", "export", "feedback", "scene", "view-mode", "controls-hint", "grid-legend",
  "actor-panel", "export-panel", "collision-mode", "collision-legend",
  "object-mode", "object-panel", "object-list", "object-details",
  "object-position", "object-reset", "object-move",
  "paint-mode", "collision-tools", "paint-panel", "paint-count", "paint-hint"
].map(id => [id, document.getElementById(id)]));

const ctx = ui.map.getContext("2d");
const edits = new Map();
const layouts = new Map();
let layout = null;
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
let mode = "actors";
let selectedModel = null;
let modelGhost = null;
let collisionTool = "paint";
let stroke = null;
const coordinate = new Intl.NumberFormat("it-IT", { maximumFractionDigits: 2 });
const describePosition = (x, z) => `X ${coordinate.format(x)} · Z ${coordinate.format(z)}`;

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

function terrainEntry(x, z) {
  const size = Rom.chunkSize;
  const chunkX = Math.floor(x / size) * size;
  const chunkZ = Math.floor(z / size) * size;
  return {
    chunk: chunks.get(Rom.tileKey(chunkX, chunkZ)),
    index: (z - chunkZ) * size + x - chunkX
  };
}

function terrainAt(x, z) {
  const { chunk, index } = terrainEntry(x, z);
  return chunk ? (chunk.tiles?.[index] ?? 0) : -1;
}

function showPlan() {
  return mode === "collisions" && !use3D && Boolean(scene3D);
}

function updateMapPanels() {
  const collisions = mode !== "actors";
  ui["collision-mode"].setAttribute("aria-pressed", String(mode === "rom"));
  ui["object-mode"].setAttribute("aria-pressed", String(mode === "models"));
  ui["paint-mode"].setAttribute("aria-pressed", String(mode === "collisions"));
  ui["grid-legend"].hidden = use3D || collisions;
  ui["collision-legend"].hidden = !collisions;
  ui["actor-panel"].hidden = collisions;
  ui["export-panel"].hidden = collisions;
  ui["object-panel"].hidden = mode !== "models";
  ui["paint-panel"].hidden = mode !== "collisions";
  ui["collision-tools"].hidden = mode !== "collisions" || use3D;
  ui["paint-hint"].textContent = use3D ? "Passa a Vista griglia per modificare le caselle."
    : "Trascina sulla griglia per disegnare o cancellare blocchi.";
  ui["paint-count"].textContent = layout?.collisions.size ?? 0;
  const plan = showPlan();
  if (ui.map.classList.contains("model-plan") !== plan) scene3D?.invalidatePlan();
  ui.map.classList.toggle("model-plan", plan);
  ui.scene.hidden = !use3D && !plan;
  ui.map.setAttribute("aria-label", mode === "collisions" ? "Griglia delle collisioni"
    : mode === "models" ? "Mappa dei modelli" : "Vista della mappa");
}

function cancelGesture() {
  if (modelGhost) {
    const { prop } = modelGhost;
    const { x, z } = modelPosition(prop);
    scene3D.placeModel(prop, x, z);
  }
  pointer = ghost = modelGhost = stroke = null;
  ui.map.classList.remove("is-moving");
}

function setMode(next) {
  mode = mode === next ? "actors" : next;
  if (mode === "collisions") viewMode(false);
  else if (mode === "models") viewMode(true);
  else {
    cancelGesture();
    updateMapPanels();
    redraw();
  }
}

function modelPosition(prop) {
  return layout.models.get(prop.index) ?? prop;
}

function focusModel() {
  const { x, z } = modelPosition(selectedModel);
  if (use3D) scene3D.focus({ x: x - .5, z: z - .5, y: selectedModel.root.position.y });
  else {
    camera.x = x;
    camera.z = z;
    camera.scale = Math.max(20, camera.scale);
  }
}

function selectModel(prop, focus = false) {
  selectedModel = prop;
  ui["object-list"].value = prop ? String(prop.index) : "";
  if (prop && focus) focusModel();
  refreshModel();
  redraw();
}

function modelLabel(prop) {
  const { x, z } = modelPosition(prop);
  return `Modello ${prop.model} · ${describePosition(x, z)}`;
}

function refreshModel() {
  ui["object-details"].hidden = !selectedModel;
  ui["object-reset"].disabled = !selectedModel || !layout.models.has(selectedModel.index);
  if (!selectedModel) return;
  const { x, z } = modelPosition(selectedModel);
  ui["object-position"].textContent = describePosition(x, z);
}

function canPlaceModel(x, z) {
  return terrainAt(Math.floor(x), Math.floor(z)) > 0;
}

function moveModel(prop, x, z) {
  if (!canPlaceModel(x, z) && (x !== prop.x || z !== prop.z)) {
    feedback("Scegli una posizione dentro la mappa.", true);
    return;
  }
  if (x === prop.x && z === prop.z) layout.models.delete(prop.index);
  else layout.models.set(prop.index, { x, z });
  scene3D.placeModel(prop, x, z);
  ui["object-list"].options[prop.index + 1].textContent = modelLabel(prop);
  refreshModel();
  redraw();
}

function paintStroke(to) {
  const from = stroke.last ?? to;
  const dx = Math.abs(to.x - from.x), dz = -Math.abs(to.z - from.z);
  const sx = from.x < to.x ? 1 : -1, sz = from.z < to.z ? 1 : -1;
  let x = from.x, z = from.z, error = dx + dz;
  for (;;) {
    const { chunk, index } = terrainEntry(x, z);
    const floor = chunk?.floors?.[index];
    if (floor) {
      stroke.cells.set(Rom.tileKey(x, z), { x, z, floor, blocked: stroke.blocked });
    }
    if (x === to.x && z === to.z) break;
    const direction = 2 * error;
    if (direction >= dz) { error += dz; x += sx; }
    if (direction <= dx) { error += dx; z += sz; }
  }
  stroke.last = to;
  redraw();
}

function commitStroke() {
  if (!stroke.cells.size) {
    feedback("Scegli una casella del terreno nella griglia.", true);
    return;
  }
  const collisions = new Map(layout.collisions);
  for (const [key, change] of stroke.cells) {
    if (change.blocked === (terrainAt(change.x, change.z) === 2)) collisions.delete(key);
    else collisions.set(key, change);
  }
  layout.collisions = collisions;
  ui["paint-count"].textContent = collisions.size;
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
  if (scene3D) scene3D.resize(width, height);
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
  const collisions = mode !== "actors";
  const collisionEdits = mode === "models" || mode === "collisions" ? layout.collisions : null;
  if (use3D) {
    const blocked = ghost && selected && placementError(selected, ghost.x, ghost.z);
    scene3D.draw(position, collisions ? null : selected, ghost, blocked, collisions, collisionEdits);
    return;
  }
  const scale = camera.scale;
  const size = Rom.chunkSize;
  const left = cell(0, 0);
  const right = cell(width, height);
  if (showPlan()) scene3D.drawPlan(camera.x, camera.z, scale);
  for (const chunk of zone.chunks) {
    if (chunk.x + size < left.x || chunk.x > right.x || chunk.z + size < left.z || chunk.z > right.z) continue;
    const cache = collisions ? "collisionImage" : "image";
    chunk[cache] ??= terrainCanvas(chunk.tiles, collisions);
    ctx.drawImage(chunk[cache], px(chunk.x), py(chunk.z), size * scale, size * scale);
  }
  for (const layer of [collisionEdits, stroke?.cells]) {
    for (const { x, z, floor, blocked } of layer?.values() ?? []) {
      ctx.fillStyle = blocked ? "#ef7770" : tileColors[floor];
      ctx.fillRect(px(x), py(z), scale, scale);
    }
  }
  if (scale >= 7 || mode === "collisions" || mode === "models") {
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
  if (mode === "models" && selectedModel) {
    const { x, z } = modelGhost ?? modelPosition(selectedModel);
    ctx.beginPath();
    ctx.arc(px(x), py(z), Math.min(9, Math.max(4, scale * .25)), 0, 2 * Math.PI);
    ctx.fillStyle = "#e7f8bd";
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = "#18271b";
    ctx.stroke();
  }
  if (collisions) return;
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
  cancelGesture();
  use3D = active;
  if (selectedModel && (mode === "models" || mode === "collisions")) focusModel();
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
  cancelGesture();
  mode = "actors";
  selectedModel = null;
  layout = null;
  ui["collision-mode"].hidden = true;
  ui["object-mode"].hidden = true;
  ui["paint-mode"].hidden = true;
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
    if (!layouts.has(zone.id)) layouts.set(zone.id, { models: new Map(), collisions: new Map() });
    layout = layouts.get(zone.id);
    ui["collision-mode"].hidden = !zone.chunks.some(chunk => chunk.tiles);
    ui["paint-mode"].hidden = !zone.chunks.some(chunk => chunk.floors?.some(Boolean));
    chunks = new Map(zone.chunks.map(chunk => [Rom.tileKey(chunk.x, chunk.z), chunk]));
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
    for (const [index, pos] of layout.models) {
      const prop = next.props[index];
      if (prop) next.placeModel(prop, pos.x, pos.z);
    }
    ui["object-list"].replaceChildren(new Option("Scegli un modello", ""),
      ...next.props.map(prop => new Option(modelLabel(prop), prop.index)));
    ui["object-mode"].hidden = !next.props.length;
    ui["view-mode"].hidden = false;
    if (mode === "collisions") {
      mapNotice(flatNotice);
      updateMapPanels();
      resize();
      return;
    }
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
    layouts.clear();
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
  const hasChanges = edits.size || [...layouts.values()].some(entry => entry.models.size || entry.collisions.size);
  if (!hasChanges || confirm("Aprire una nuova ROM cancellerà le modifiche della sessione. Continuare?")) {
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

function objectAtScreen(x, y) {
  if (use3D) return scene3D.propAt(x, y);
  if (!selectedModel) return null;
  const pos = modelPosition(selectedModel);
  return Math.hypot(px(pos.x) - x, py(pos.z) - y) <= Math.max(12, camera.scale / 2)
    ? selectedModel : null;
}

function brushCell(x, y) {
  return cell(Math.min(width - .01, Math.max(0, x)), Math.min(height - .01, Math.max(0, y)));
}

ui.map.addEventListener("pointerdown", event => {
  if (!zone || event.button !== 0 || contacts.size >= 2) return;
  const start = pointerPosition(event);
  contacts.set(event.pointerId, start);
  ui.map.setPointerCapture(event.pointerId);
  if (contacts.size === 2) {
    pinching = true;
    cancelGesture();
    redraw();
    return;
  }
  if (mode === "collisions" && !use3D && collisionTool !== "pan") {
    pointer = { id: event.pointerId };
    stroke = { blocked: collisionTool === "paint", cells: new Map(), last: null };
    paintStroke(brushCell(start.x, start.y));
    return;
  }
  const prop = mode === "models" ? objectAtScreen(start.x, start.y) : null;
  const actor = mode === "actors" ? hitActor(start.x, start.y) : null;
  if (prop) selectModel(prop);
  pointer = { id: event.pointerId, start, actor, x: camera.x, z: camera.z, moved: false,
    prop, origin: prop ? modelPosition(prop) : null, propHeight: prop?.root.position.y,
    anchor: use3D ? scene3D.anchor(start.x, start.y, prop?.root.position.y) : null };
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
  if (stroke) {
    paintStroke(brushCell(x, y));
    return;
  }
  const dx = x - pointer.start.x, dy = y - pointer.start.y;
  if (!pointer.moved && Math.hypot(dx, dy) < 6) return;
  pointer.moved = true;
  ui.map.classList.add("is-moving");
  if (pointer.actor) {
    ghost = tileAtScreen(x, y);
  } else if (pointer.prop) {
    let deltaX = dx / camera.scale, deltaZ = dy / camera.scale;
    if (use3D) {
      const end = scene3D.anchor(x, y, pointer.propHeight);
      if (!pointer.anchor || !end) return;
      deltaX = end.x - pointer.anchor.x;
      deltaZ = end.z - pointer.anchor.z;
    }
    const moveX = pointer.origin.x + Math.round(deltaX);
    const moveZ = pointer.origin.z + Math.round(deltaZ);
    pointer.drop = { x: moveX, z: moveZ };
    if (canPlaceModel(moveX, moveZ)) {
      modelGhost = { prop: pointer.prop, ...pointer.drop };
      scene3D.placeModel(pointer.prop, moveX, moveZ);
    } else if (modelGhost) {
      scene3D.placeModel(pointer.prop, pointer.origin.x, pointer.origin.z);
      modelGhost = null;
    }
  } else if (use3D) {
    scene3D.pan(pointer.anchor, x, y);
  } else {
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
  if (!canceled && stroke) {
    const { x, y } = pointerPosition(event);
    paintStroke(brushCell(x, y));
    commitStroke();
  }
  if (!canceled && mode === "actors"
      && ((pointer.actor && pointer.moved) || (!use3D && !pointer.actor && !pointer.moved))) {
    const { x, y } = pointerPosition(event);
    const drop = tileAtScreen(x, y);
    if (drop) move(selected, drop.x, drop.z);
  }
  if (!canceled && pointer.drop) moveModel(pointer.prop, pointer.drop.x, pointer.drop.z);
  cancelGesture();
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
ui["collision-mode"].addEventListener("click", () => setMode("rom"));
ui["paint-mode"].addEventListener("click", () => setMode("collisions"));
ui["object-mode"].addEventListener("click", () => setMode("models"));
ui["collision-tools"].addEventListener("click", event => {
  const button = event.target.closest("button[data-tool]");
  if (!button) return;
  cancelGesture();
  collisionTool = button.dataset.tool;
  for (const option of ui["collision-tools"].querySelectorAll("button")) {
    option.setAttribute("aria-pressed", String(option === button));
  }
  redraw();
});
ui["object-list"].addEventListener("change", () => {
  cancelGesture();
  const value = ui["object-list"].value;
  selectModel(value === "" ? null : scene3D.props[Number(value)], true);
});
ui["object-reset"].addEventListener("click", () => {
  if (selectedModel) moveModel(selectedModel, selectedModel.x, selectedModel.z);
});
ui["object-move"].addEventListener("click", event => {
  const button = event.target.closest("button");
  if (!button || !selectedModel) return;
  const { x, z } = modelPosition(selectedModel);
  moveModel(selectedModel, x + Number(button.dataset.dx), z + Number(button.dataset.dz));
});
new ResizeObserver(resize).observe(ui.map);
