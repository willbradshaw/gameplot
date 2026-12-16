import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import fs from 'fs-extra';
import { silentLogger } from '../src/lib/log.js';
import { runScrapeBatch } from '../src/scrape/batch.js';
import { readRoster } from '../src/scrape/wow.js';

const character = (guid, seen, seconds, journey = '{}') =>
  `{["guid"]="${guid}",["seen"]=${seen},["played"]=${seconds},["journey"]=${journey}}`;
const file = (...entries) => `RoadToSixtyDB={["roster"]={${entries.join(',')}}}\nRoadToSixtyCache=nil`;

test('counts only time online since the latest timed level, closing interrupted sessions at the last event', () => {
  const journey = `{levels={[1]={t=1797380000,played=10},[2]={t=1797388809,played=78497}},events={
 {1797384682,"on"},{1797388809,"lvl"},{1797391603,"off"},
 {1797391700,"on"},{1797391800,"zone"},{1797392000,"on"},{1797392010,"off"}}}`;
  assert.equal(
    readRoster(file(character('a', 1797392010, 78497, journey)))[0].seconds,
    78497 + 2794 + 100 + 10,
  );
  assert.equal(readRoster(file(character('a', 1797392010, 90000, journey)))[0].seconds, 90000);
});
test('rejects missing counters and invalid data without executing Lua', () => {
  assert.throws(() => readRoster(file(character('a', 1797391603, 'nil'))), /Missing RoadToSixty playtime/);
  assert.throws(() => readRoster('error("unexpected")'), /Missing RoadToSixty roster/);
});
test('batch aggregates Forever characters across accounts once and excludes pre-launch entries and personal identifiers', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'wow-test-'));
  t.after(() => fs.remove(root));
  await fs.outputFile(
    path.join(root, 'one/SavedVariables/RoadToSixty.lua'),
    file(character('old', 1793000000, 10000), character('a', 1797380000, 1800)),
  );
  await fs.outputFile(
    path.join(root, 'two/SavedVariables/RoadToSixty.lua'),
    file(character('a', 1797391603, 3600), character('b', 1797380000, 5400)),
  );
  const out = path.join(root, 'batch.json');
  const prior = process.env.WOW_ACCOUNT_DIR;
  process.env.WOW_ACCOUNT_DIR = root;
  t.after(() => {
    if (prior === undefined) delete process.env.WOW_ACCOUNT_DIR;
    else process.env.WOW_ACCOUNT_DIR = prior;
  });
  await runScrapeBatch({ env: { GAMEPLOT_BATCH: 'wow' }, out, log: silentLogger });
  assert.deepEqual(await fs.readJson(out), [
    {
      game: 'World of Warcraft: Forever',
      source: 'wow',
      platform: 'Battle.net',
      hoursPlayed: 2.5,
      lastPlayed: '2026-12-16',
      id: 'wow-forever',
      url: null,
    },
  ]);
});
