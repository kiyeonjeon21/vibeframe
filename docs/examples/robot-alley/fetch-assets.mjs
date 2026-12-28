// Downloads the 21 Poly Haven assets (CC0) the alley is built from, about 144 MB, and checks each file.
// Usage: node fetch-assets.mjs [folder]   (default: assets). Files that are already there are kept.
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";

const out = resolve(process.argv[2] ?? "assets");
const surfaces = [
  "asphalt_02",
  "brick_wall_006",
  "concrete_pavement",
  "concrete_wall_007",
  "painted_metal_shutter",
  "plastered_wall_04",
];
const models = {
  "2k": [
    "exterior_aircon_unit",
    "plastic_crate_01",
    "plastic_crate_02",
    "potted_plant_02",
    "potted_plant_04",
  ],
  "1k": [
    "cardboard_box_01",
    "metal_trash_can",
    "modular_electric_cables",
    "modular_electricity_poles",
    "modular_metal_gutter",
    "potted_plant_01",
    "street_lamp_01",
    "trashbag",
    "utility_box_01",
    "utility_box_02",
  ],
};

async function get(url) {
  const { protocol, hostname } = new URL(url);
  if (
    protocol !== "https:" ||
    (!hostname.endsWith(".polyhaven.org") && hostname !== "api.polyhaven.com")
  ) {
    throw new Error(`Not a Poly Haven address: ${url}`);
  }
  const response = await fetch(url, {
    headers: { "User-Agent": "asset-list/1.0" },
    signal: AbortSignal.timeout(120_000),
  });
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
}

const listing = async (id) => JSON.parse(await get(`https://api.polyhaven.com/files/${id}`));
const matches = (bytes, file) =>
  bytes.length === file.size && createHash("md5").update(bytes).digest("hex") === file.md5;

const files = [];
function add(id, name, file) {
  const path = resolve(out, id, name);
  if (!path.startsWith(join(out, id) + sep)) throw new Error(`Unsafe file name: ${name}`);
  files.push({ path, file });
}

for (const id of surfaces) {
  const maps = await listing(id);
  for (const map of ["Diffuse", "nor_gl", "Rough"]) add(id, `${map}.jpg`, maps[map]["2k"].jpg);
}
for (const [size, ids] of Object.entries(models)) {
  for (const id of ids) {
    const { gltf } = (await listing(id)).gltf[size];
    add(id, "model.gltf", gltf);
    for (const [name, file] of Object.entries(gltf.include)) add(id, name, file);
  }
}

let kept = 0;
let downloaded = 0;
async function worker(queue) {
  for (let next = queue.pop(); next; next = queue.pop()) {
    const { path, file } = next;
    const existing = await readFile(path).catch(() => null);
    if (existing && matches(existing, file)) {
      kept++;
      continue;
    }
    const bytes = await get(file.url);
    if (!matches(bytes, file)) throw new Error(`${file.url} does not match its checksum`);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, bytes);
    downloaded++;
  }
}
const queue = [...files];
await Promise.all(Array.from({ length: 8 }, () => worker(queue)));
console.log(`${files.length} files in ${out}: ${downloaded} downloaded, ${kept} already there`);
