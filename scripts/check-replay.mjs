/**
 * @fileoverview Check the same build against the example journals on each runtime.
 * Run bun run build, then bun scripts/check-replay.mjs and node scripts/check-replay.mjs.
 */

import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  decodePng,
  encodePng,
  parseJournal,
  renderTimelapse,
  replayJournal,
} from '../dist/index.js';

const examples = join(import.meta.dirname, '../examples');
const names = readdirSync(examples).filter((name) =>
  existsSync(join(examples, name, 'journal.jsonl')),
);
assert(names.length > 0, 'No example journals found');

for (const name of names) {
  const dir = join(examples, name);
  const journal = parseJournal(readFileSync(join(dir, 'journal.jsonl'), 'utf8'));
  const png = readFileSync(join(dir, 'painting.png'));
  const expected = decodePng(png);
  const actual = (await replayJournal(journal)).image();
  assert.equal(actual.width, expected.width, `${name} width`);
  assert.equal(actual.height, expected.height, `${name} height`);
  assert(Buffer.from(actual.rgb).equals(expected.rgb), `${name} RGB differs`);
  // The committed PNGs use Bun's zlib. Node can compress identical pixels differently.
  if (process.versions.bun) assert(png.equals(encodePng(actual)), `${name} PNG differs`);
  const gif = await renderTimelapse(journal);
  assert(readFileSync(join(dir, 'timelapse.gif')).equals(gif.bytes), `${name} GIF differs`);
  console.log(`${name} replay matched`);
}
