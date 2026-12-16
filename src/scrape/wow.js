import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import lua from 'luaparse';
import { isoToDate, roundHours, suffixedEnvVar, suffixedFile } from './common.js';

export const WOW_PLATFORM = 'Battle.net';
export const wowOutputFile = (suffix) => suffixedFile('wow', suffix);
const DEFAULT_ROOT = '/Applications/World of Warcraft/_forever_/WTF/Account';
// RoadToSixty excludes pre-launch characters from beta and stress-test realms.
const LAUNCH = 1793815200;

// Inspect literal tables only. Never execute the SavedVariables file.
function field(table, name) {
  return table?.fields?.find((f) => f.key?.value === name || f.key?.name === name)?.value;
}
const values = (table) => table?.fields?.map((f) => f.value) ?? [];

// Mirror RoadToSixty Journal:PlayedAt. The level snapshot already includes
// the start of its session. A session without a logout ends at its last event.
function playedSeconds(journey) {
  const snapshots = values(field(journey, 'levels'))
    .map((level) => ({
      time: field(level, 't')?.value,
      seconds: field(level, 'played')?.value,
    }))
    .filter((s) => Number.isInteger(s.time) && Number.isInteger(s.seconds) && s.seconds >= 0);
  const latest = snapshots.sort((a, b) => b.time - a.time)[0];
  if (!latest) return null;
  let total = latest.seconds;
  let start;
  let last;
  function close(end) {
    if (start !== undefined) total += Math.max(0, end - Math.max(start, latest.time));
    start = undefined;
  }
  for (const event of values(field(journey, 'events'))) {
    const [timestamp, kind] = values(event);
    const time = timestamp?.value;
    if (!Number.isInteger(time) || time < last) throw new Error('Invalid RoadToSixty event timestamp');
    if (kind?.value === 'on') {
      close(last);
      start = time;
    } else if (kind?.value === 'off') close(time);
    last = time;
  }
  close(last);
  return total;
}

export function readRoster(contents) {
  const tree = lua.parse(contents, { encodingMode: 'pseudo-latin1' });
  const db = tree.body.find(
    (s) => s.type === 'AssignmentStatement' && s.variables[0].name === 'RoadToSixtyDB',
  );
  const roster = field(db?.init[0], 'roster');
  if (!roster?.fields) throw new Error('Missing RoadToSixty roster');
  const records = [];
  for (const entry of values(roster)) {
    const seen = field(entry, 'seen')?.value;
    if (!Number.isInteger(seen)) throw new Error('Invalid RoadToSixty last-seen date');
    if (seen < LAUNCH) continue;
    const guid = field(entry, 'guid')?.value;
    if (!guid) throw new Error('Missing RoadToSixty character ID');
    const counter = field(entry, 'played')?.value;
    const estimate = playedSeconds(field(entry, 'journey'));
    const seconds = Math.max(counter ?? 0, estimate ?? 0);
    if (!Number.isSafeInteger(seconds) || seconds <= 0)
      throw new Error(
        'Missing RoadToSixty playtime. Log in to the character, run /played and log out before retrying.',
      );
    records.push({ guid, seen, seconds });
  }
  return records;
}

export async function scrapeWowAccount({ suffix, platform = WOW_PLATFORM, log, env = process.env }) {
  const variable = suffixedEnvVar('WOW_ACCOUNT_DIR', suffix);
  const root = env[variable] || (!suffix && DEFAULT_ROOT);
  if (!root) throw new Error(`Set ${variable} to the Forever WTF/Account directory`);
  const characters = new Map();
  const accounts = await readdir(root, { withFileTypes: true });
  for (const account of accounts) {
    if (!account.isDirectory()) continue;
    const file = path.join(root, account.name, 'SavedVariables', 'RoadToSixty.lua');
    let contents;
    try {
      contents = await readFile(file, 'latin1');
    } catch (error) {
      if (error.code === 'ENOENT') continue;
      throw error;
    }
    for (const record of readRoster(contents)) {
      const prior = characters.get(record.guid);
      if (!prior || record.seen > prior.seen) characters.set(record.guid, record);
    }
  }
  if (!characters.size)
    throw new Error(`No Forever characters found. Check ${variable} and log out with RoadToSixty enabled.`);
  const records = [...characters.values()];
  const hoursPlayed = roundHours(records.reduce((sum, r) => sum + r.seconds, 0) / 3600);
  const lastPlayed = isoToDate(new Date(Math.max(...records.map((r) => r.seen)) * 1000).toISOString());
  log.info(
    'RoadToSixty recorded ' +
      records.length +
      ' Forever character(s), approximately ' +
      hoursPlayed +
      ' hours',
  );
  return [
    { game: 'World of Warcraft: Forever', platform, id: 'wow-forever', hoursPlayed, lastPlayed, url: null },
  ];
}
