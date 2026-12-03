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

for (const script of ['refresh_lsp_schema.sh', 'db-build-baseline.sh']) {
  test(`${script}: stops before any API call when SB_PROJECT_REF is unset`, t => {
    const root = fs.mkdtempSync(path.join(process.env.TMPDIR || os.homedir(), 'sbref-test-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const [bin, copies] = ['bin', 'scripts'].map(d => path.join(root, d));
    for (const dir of [bin, copies, path.join(root, '.cache')]) fs.mkdirSync(dir);
    const curlMarker = path.join(root, 'curl-called');
    for (const name of ['curl', 'psql', 'createdb', 'dropdb', 'pg_dump']) {
      const body = name === 'curl' ? ': > "$CURL_MARKER"' : ':';
      fs.writeFileSync(path.join(bin, name), `#!/usr/bin/env bash\n${body}\n`, { mode: 0o755 });
    }
    fs.writeFileSync(path.join(root, '.env'), 'SB_MGMT_TOKEN=t\nLOCAL_LSP_URL=postgres://u:p@h:1/db\n');
    fs.copyFileSync(path.join(SCRIPTS, script), path.join(copies, script));
    const env = {
      ...process.env, PATH: `${bin}:${process.env.PATH}`, HOME: root,
      TMPDIR: root, SS_TMP_ROOT: root, CURL_MARKER: curlMarker,
    };
    for (const name of ['SB_PROJECT_REF', 'BASH_ENV', 'EGESUT_AYNA_KILITLI']) delete env[name];

    const run = spawnSync('bash', [path.join(copies, script)], { encoding: 'utf8', timeout: 60000, env });

    assert.ok(!fs.existsSync(curlMarker), 'curl was called');
    assert.ok(run.status > 0, `expected non-zero exit, got ${run.status}`);
    // The guard's own message, not `set -u`: a guard swallowed by a neighbour's quote must fail here.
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
