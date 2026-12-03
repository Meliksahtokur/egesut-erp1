// DB scripts must stop when SB_PROJECT_REF is unset. Stubbed PATH: no real DB or network.
// Assertion messages never carry script output or source lines (they may hold a real project ref).
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const SCRIPTS = path.join(__dirname, '..', '..', 'scripts');

const ENV_WITHOUT_REF = 'SB_MGMT_TOKEN=t\nLOCAL_LSP_URL=postgres://u:p@h:1/db\n';
const CASES = [
  { script: 'refresh_lsp_schema.sh' },
  { script: 'db-build-baseline.sh' },
  { script: 'ground-truth-audit.sh' }, // reads .env with grep under pipefail
  { script: 'ground-truth-audit.sh', noEnvFile: true },
  { script: 'kabul-db/build.sh' }, // sources $EGESUT_REPO/.env: must point at the temp dir
];

for (const { script, noEnvFile } of CASES) {
  const label = noEnvFile ? `${script} (no .env)` : script;
  test(`${label}: stops before any API call when SB_PROJECT_REF is unset`, t => {
    const root = fs.mkdtempSync(path.join(process.env.TMPDIR || os.homedir(), 'sbref-test-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const [bin, copies] = ['bin', 'scripts'].map(d => path.join(root, d));
    for (const dir of ['bin', '.cache', 'scripts/kabul-db/sql']) fs.mkdirSync(path.join(root, dir), { recursive: true });
    const curlMarker = path.join(root, 'curl-called');
    const stubs = { curl: ': > "$CURL_MARKER"', psql: 'echo 1', createdb: ':', dropdb: ':', pg_dump: ':' };
    for (const [name, body] of Object.entries(stubs)) {
      fs.writeFileSync(path.join(bin, name), `#!/usr/bin/env bash\n${body}\n`, { mode: 0o755 });
    }
    if (!noEnvFile) fs.writeFileSync(path.join(root, '.env'), ENV_WITHOUT_REF);
    fs.writeFileSync(path.join(copies, 'kabul-db', 'sql', 'gen_ddl.sql'), 'select 1;\n');
    fs.copyFileSync(path.join(SCRIPTS, script), path.join(copies, script));
    const env = { ...process.env };
    for (const name of ['SB_PROJECT_REF', 'SB_MGMT_TOKEN', 'BASH_ENV', 'EGESUT_AYNA_KILITLI', 'KABUL_OFFLINE']) delete env[name];
    Object.assign(env, {
      PATH: `${bin}:${process.env.PATH}`, HOME: root, TMPDIR: root, SS_TMP_ROOT: root, CURL_MARKER: curlMarker,
      EGESUT_REPO: root, KABUL_WORK: path.join(root, 'work'), ...(noEnvFile && { SB_MGMT_TOKEN: 't' }),
    });

    const run = spawnSync('bash', [path.join(copies, script)], { encoding: 'utf8', timeout: 60000, env });

    assert.ok(!fs.existsSync(curlMarker), 'curl was called');
    assert.ok(run.status > 0, `expected non-zero exit, got ${run.status}`);
    // The guard's own message, not `set -u`: a guard swallowed by a neighbouring quote must fail here.
    assert.ok(run.stderr.includes('SB_PROJECT_REF missing'), 'stderr lacks the SB_PROJECT_REF guard message');
  });
}

const FALLBACKS = [
  /\$\{SB_PROJECT_REF:?[-=]/, // shell expansion default
  /\bSB_PROJECT_REF=["']?[A-Za-z0-9]/, // literal assignment
  /SB_PROJECT_REF["'\])]*\s*(\|\||\?\?|\bor\b|,\s*["'])/, // JS or Python default
];
const hasFallback = line => FALLBACKS.some(re => re.test(line));

test('fallback patterns match every default form and pass the required form', () => {
  for (const line of [
    ': "${SB_PROJECT_REF:=x}"', 'a="${SB_PROJECT_REF:-x}"', 'a="${SB_PROJECT_REF=x}"', 'a="${SB_PROJECT_REF-x}"',
    'SB_PROJECT_REF=x', 'export SB_PROJECT_REF="x"', "process.env.SB_PROJECT_REF || 'x'",
    "os.environ.get('SB_PROJECT_REF', 'x')",
  ]) assert.ok(hasFallback(line), line);
  assert.ok(!hasFallback(': "${SB_PROJECT_REF:?SB_PROJECT_REF missing}"'));
  assert.ok(!hasFallback('API="https://host/projects/${SB_PROJECT_REF}/query"'));
});

test('no file in scripts/ gives SB_PROJECT_REF a fallback value', () => {
  const hits = [];
  for (const entry of fs.readdirSync(SCRIPTS, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = path.join(entry.parentPath, entry.name);
    fs.readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
      if (hasFallback(line)) hits.push(`${path.relative(SCRIPTS, file)}:${i + 1}`);
    });
  }
  assert.deepStrictEqual(hits, []);
});
