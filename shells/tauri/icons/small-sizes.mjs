// Puts a set of desktop icons made by `tauri icon` into this folder, with
// every picture of 32 px or less taken from a second set, made from
// app-icon-small.svg: the stone on its own, which stays clear at the sizes
// of a taskbar and a title bar, where the mark's four letters do not.
//
//   node icons/small-sizes.mjs <set from app-icon.svg> <set from app-icon-small.svg>
//
// It writes the PNG files here and in ios/, icon.ico and icon.icns, and
// leaves android/ alone. It needs Node 22 or later, and nothing else.

import { copyFile, readFile, readdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const [large, small] = process.argv.slice(2);
if (!large || !small) {
  console.error('Give two folders: the set made from app-icon.svg, then the one made from app-icon-small.svg.');
  process.exit(1);
}
const SMALL = 32;

function pick(list, same, what) {
  const found = list.find(same);
  if (!found) throw new Error(`The small set has no ${what}.`);
  return found;
}

for (const dir of ['', 'ios']) {
  for (const name of await readdir(join(large, dir))) {
    if (!name.endsWith('.png')) continue;
    const width = (await readFile(join(large, dir, name))).readUInt32BE(16);
    await copyFile(join(width <= SMALL ? small : large, dir, name), join(here, dir, name));
  }
}

// icon.ico: a directory of layers, then each layer's picture.
function icoLayers(file) {
  return Array.from({ length: file.readUInt16LE(4) }, (_, i) => {
    const entry = Buffer.from(file.subarray(6 + i * 16, 22 + i * 16));
    const at = entry.readUInt32LE(12);
    return { entry, width: entry[0] || 256, data: file.subarray(at, at + entry.readUInt32LE(8)) };
  });
}
{
  const from = icoLayers(await readFile(join(small, 'icon.ico')));
  const layers = icoLayers(await readFile(join(large, 'icon.ico'))).map((layer) =>
    layer.width <= SMALL ? pick(from, (s) => s.width === layer.width, `${layer.width} px layer in icon.ico`) : layer,
  );
  const head = Buffer.alloc(6 + 16 * layers.length);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(layers.length, 4);
  let at = head.length;
  layers.forEach((layer, i) => {
    layer.entry.writeUInt32LE(at, 12);
    layer.entry.copy(head, 6 + i * 16);
    at += layer.data.length;
  });
  await writeFile(join(here, 'icon.ico'), Buffer.concat([head, ...layers.map((layer) => layer.data)]));
}

// icon.icns: pictures one after another, each under a four-letter type.
// These types are the 16 and 32 px ones. `tauri icon` writes the pictures in
// an order that changes from run to run, so they are sorted here: the same
// pictures always make the same file.
const ICNS_SMALL = new Set(['is32', 's8mk', 'il32', 'l8mk', 'icp4', 'icp5', 'ic11']);
function icnsParts(file) {
  const parts = [];
  for (let at = 8; at < file.length; at += file.readUInt32BE(at + 4)) {
    parts.push({ type: file.toString('latin1', at, at + 4), data: file.subarray(at, at + file.readUInt32BE(at + 4)) });
  }
  return parts;
}
{
  const from = icnsParts(await readFile(join(small, 'icon.icns')));
  const parts = icnsParts(await readFile(join(large, 'icon.icns'))).map((part) =>
    ICNS_SMALL.has(part.type) ? pick(from, (s) => s.type === part.type, `${part.type} picture in icon.icns`) : part,
  );
  parts.sort((a, b) => (a.type < b.type ? -1 : 1));
  const body = Buffer.concat(parts.map((part) => part.data));
  const head = Buffer.alloc(8);
  head.write('icns', 'latin1');
  head.writeUInt32BE(8 + body.length, 4);
  await writeFile(join(here, 'icon.icns'), Buffer.concat([head, body]));
}
console.log('Icons written. Pictures of 32 px or less come from the small set.');
