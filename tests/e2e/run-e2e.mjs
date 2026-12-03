import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const STAGE_FILES = {
  static: ['01-static-contracts.test.mjs'],
  parsers: ['02-parsers-and-diff.test.mjs'],
  pglite: ['03-pglite-migrations.test.mjs'],
  api: ['04-sales-api-e2e.test.mjs', '05-people-payroll-api.test.mjs'],
  ui: ['06-ui-mobile-bilingual.test.mjs'],
  audit: ['07-live-production-audit.test.mjs'],
  phase2: ['02-parsers-and-diff.test.mjs', '03-pglite-migrations.test.mjs'],
  live: [
    '04-sales-api-e2e.test.mjs',
    '05-people-payroll-api.test.mjs',
    '06-ui-mobile-bilingual.test.mjs',
    '07-live-production-audit.test.mjs',
  ],
  all: [
    '01-static-contracts.test.mjs',
    '02-parsers-and-diff.test.mjs',
    '03-pglite-migrations.test.mjs',
    '04-sales-api-e2e.test.mjs',
    '05-people-payroll-api.test.mjs',
    '06-ui-mobile-bilingual.test.mjs',
    '07-live-production-audit.test.mjs',
  ],
};

function parseStageArg(argv) {
  const arg = argv.find((a) => a.startsWith('--stage='));
  if (!arg) return 'all';
  return arg.slice('--stage='.length).trim().toLowerCase();
}

const stage = parseStageArg(process.argv.slice(2));
const selected = STAGE_FILES[stage];

if (!selected) {
  console.error(
    `Unknown --stage="${stage}". Valid stages: ${Object.keys(STAGE_FILES).join(' | ')}`
  );
  process.exit(2);
}

const missingFiles = selected.filter((f) => !fs.existsSync(path.join(__dirname, f)));
if (missingFiles.length > 0) {
  console.error(
    `Stage "${stage}" cannot run: missing suite file(s): ${missingFiles.join(', ')}`
  );
  process.exit(1);
}

const testPaths = selected.map((f) => path.join(__dirname, f));
console.log(`=== Ghoomar Yatra E2E Runner (stage=${stage}) ===`);
console.log(`Running ${testPaths.length} suite file(s): ${selected.join(', ')}`);

const result = spawnSync(process.execPath, ['--test', '--test-concurrency=1', ...testPaths], {
  stdio: 'inherit',
  cwd: path.resolve(__dirname, '../..'),
});

process.exit(result.status ?? 1);
