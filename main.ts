// Launch Radar entrypoint (Node 22+, standard library only, no network).
//
// Reads the sealed snapshot (/input/snapshot.json, or --input <file|dir>), values every protocol
// that records no token with the comparable-set model in lib/model.ts, writes /output/board.json
// and /output/data.js, copies dashboard/ to /output/dashboard, materialises the three screenshots
// into /output/screenshots, and writes /output/dossier.json last with the vendored library.
//
// Screenshots live in this repository as base64 text (screenshots/*.png.b64) because the files were
// pushed through a UTF-8-only channel that cannot carry binary PNGs; they are decoded here, byte
// for byte, into the PNGs the gate reads. Locally: MAKEFUN_OUTPUT_DIR=out node main.ts --input
// ../token-radar-01-kit/input/snapshot.json

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { boardIssue, buildRadar, dataScript, parseSnapshot } from './lib/model.ts';
import { buildDossier } from './vendor/makefun-board.ts';

const here = fileURLToPath(new URL('.', import.meta.url));

function arg(name: string, fallback: string): string {
  const at = process.argv.indexOf(`--${name}`);
  if (at >= 0 && at + 1 < process.argv.length) return process.argv[at + 1]!;
  const eq = process.argv.find((a) => a.startsWith(`--${name}=`));
  return eq === undefined ? fallback : eq.slice(name.length + 3);
}

const inputArg = arg('input', '/input');
const inputFile = inputArg.endsWith('.json') ? inputArg : join(inputArg, 'snapshot.json');
if (!existsSync(inputFile)) {
  process.stderr.write(`launch radar: no snapshot at ${inputFile}; pass --input <snapshot.json|directory>\n`);
  process.exit(2);
}
const out = arg('output', process.env.MAKEFUN_OUTPUT_DIR ?? '/output');

const snapshot = parseSnapshot(readFileSync(inputFile, 'utf8'));
const { board, radar } = buildRadar(snapshot);
const issue = boardIssue(board, snapshot);
if (issue !== null) {
  process.stderr.write(`launch radar: refusing to write an invalid board: ${issue}\n`);
  process.exit(1);
}

mkdirSync(out, { recursive: true });
writeFileSync(join(out, 'board.json'), `${JSON.stringify({ rows: board })}\n`);
writeFileSync(join(out, 'data.js'), dataScript(radar));

// Dashboard: copy regular files in sorted order so both runs write identical trees.
const dashboardFrom = join(here, 'dashboard');
const dashboardTo = join(out, 'dashboard');
mkdirSync(dashboardTo, { recursive: true });
const dashboardFiles = readdirSync(dashboardFrom)
  .filter((name) => !name.startsWith('.') && statSync(join(dashboardFrom, name)).isFile())
  .sort();
for (const name of dashboardFiles) copyFileSync(join(dashboardFrom, name), join(dashboardTo, name));

// Screenshots: decode the base64 text files committed in screenshots/ into PNGs.
const shotsFrom = join(here, 'screenshots');
const shotsTo = join(out, 'screenshots');
mkdirSync(shotsTo, { recursive: true });
const shotSources = readdirSync(shotsFrom).filter((name) => name.endsWith('.png.b64')).sort();
if (shotSources.length !== 3) {
  process.stderr.write(`launch radar: expected 3 screenshots/*.png.b64, found ${shotSources.length}\n`);
  process.exit(1);
}
for (const name of shotSources) {
  const png = Buffer.from(readFileSync(join(shotsFrom, name), 'utf8').replace(/\s+/g, ''), 'base64');
  writeFileSync(join(shotsTo, name.slice(0, -'.b64'.length)), png);
}

// Dossier last: the scorer rebuilds it from /output and compares bytes.
writeFileSync(
  join(out, 'dossier.json'),
  buildDossier(out, {
    text_max_bytes: 65_536,
    screenshots: { max: 4, max_bytes: 524_288 },
    dashboard: { max_files: 400, max_bytes: 4_194_304 },
  }),
);

process.stdout.write(
  `launch radar: ${snapshot.protocols.length} protocols, ${snapshot.watchlist.length} watchlist, ` +
    `${board.length} ranked (all record no token), ${radar.live.length} live comparables shown apart\n` +
    `launch radar: wrote board.json, data.js, dashboard/ (${dashboardFiles.length} files), ` +
    `screenshots/ (${shotSources.length} PNGs decoded), dossier.json under ${out}\n`,
);
