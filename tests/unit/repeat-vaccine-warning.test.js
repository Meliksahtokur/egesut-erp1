// tests/unit/repeat-vaccine-warning.test.js — planned vaccine task: "already had this vaccine" warning.
// Real submitTaskAdd + _asiTekrarUyariBilgisi from js/forms.js. History lives only in IDB
// (pullTables writes IDB, never app state); DOM, rpc, IDB and confirm dialog are fakes.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const vm = require('node:vm');
const { makeDomStub, makeElement, extractFunctionSource } = require('./support/loadModule.js');

const today = new Date().toISOString().slice(0, 10);
const UNCHECKED = /Aşı geçmişi kontrol edilemedi/;
const TABLES = {
  vaccines: [{ id: 'V-ROTA', name: 'Rota A' }, { id: 'V-ROTA2', name: 'Rota B' }],
  vaccine_diseases: [{ vaccine_id: 'V-ROTA', disease_id: 'D-1' }, { vaccine_id: 'V-ROTA2', disease_id: 'D-1' }],
  vaccination_log: [],
  gorev_log: [],
};
const given = (vaccine_id) => ({ animal_id: 'H-1', vaccine_id, vaccination_date: today });

// server = what the pull would deliver; cache = what IDB holds before the pull.
function scene({ server = [], cache = [], pull = 'ok', readError = false, rpcError = null } = {}) {
  const rec = { rpc: [], toast: [], confirm: [] };
  const idb = { ...TABLES, vaccination_log: cache };
  const document = makeDomStub();
  for (const [id, value] of [['ta-desc', ''], ['ta-tarih', today], ['ta-tip', 'ASI_PLANLI'], ['ta-hid', '906']]) {
    const el = makeElement('input'); el.value = value; document.__setEl(id, el);
  }
  const ctx = vm.createContext({
    document, console, Promise, navigator: { onLine: true },
    v: (id) => document.getElementById(id).value,
    getState: () => undefined,
    getData: async (table, fn) => {
      if (readError && table === 'vaccination_log') throw new Error('IDB');
      return fn ? idb[table].filter(fn) : idb[table];
    },
    pullTables: async (tables) => {
      if (!tables.includes('vaccination_log')) return { ok: tables, failed: [] };
      if (pull === 'throw') throw new Error('network');
      if (pull !== 'ok') return { ok: tables.filter(t => t !== pull), failed: [pull] };
      idb.vaccination_log = server;
      return { ok: tables, failed: [] };
    },
    taskAddSeciliAsilar: () => [{ vaccine_id: 'V-ROTA', doz: 2, name: 'Rota A' }],
    hayvanByKupeRef: () => ({ id: 'H-1' }),
    _taVaxCache: TABLES.vaccines, _curTaskFilter: 'today',
    rpc: async (name) => { rec.rpc.push(name); if (rpcError) throw new Error(rpcError); return { ok: true }; },
    openConfirm: (title, desc, onConfirm) => rec.confirm.push({ title, desc, onConfirm }),
    toast: (m, isError) => rec.toast.push([m, !!isError]),
    getUserMessage: (e) => String(e?.message || e), fmtTarih: (x) => x,
    closeM: () => {}, taskAddFormSifirla: () => {}, loadTasks: async () => {}, loadDash: () => {},
  });
  for (const f of ['_asiTekrarUyariBilgisi', 'submitTaskAdd'])
    vm.runInContext(extractFunctionSource('js/forms.js', f), ctx);
  return { rec, submit: () => ctx.submitTaskAdd(null) };
}

test('repeat: vaccine given after app start warns; cancel creates no task, OK creates it', async () => {
  const { rec, submit } = scene({ server: [given('V-ROTA')] });
  await submit();
  assert.strictEqual(rec.confirm.length, 1);
  assert.match(rec.confirm[0].desc, /Rota A.*olmuş/);
  assert.doesNotMatch(rec.confirm[0].desc, UNCHECKED);
  assert.deepStrictEqual(rec.rpc, [], 'nothing is written until the user confirms (cancel = never)');
  await rec.confirm[0].onConfirm();
  assert.deepStrictEqual(rec.rpc, ['asi_gorev_planla']);
});

test('repeat: another brand covering the same disease warns', async () => {
  const { rec, submit } = scene({ server: [given('V-ROTA2')] });
  await submit();
  assert.match(rec.confirm[0]?.desc || '', /Rota B/);
});

test('first dose: no dialog, task created', async () => {
  const { rec, submit } = scene();
  await submit();
  assert.strictEqual(rec.confirm.length, 0);
  assert.deepStrictEqual(rec.rpc, ['asi_gorev_planla']);
});

for (const [label, opts] of [
  ['history pull fails', { pull: 'vaccination_log' }],
  ['disease map pull fails', { pull: 'vaccine_diseases' }],
  ['pull rejects', { pull: 'throw' }],
  ['local read fails', { readError: true }],
]) {
  test(`load failure (${label}): "could not be checked" confirm, user decides`, async () => {
    const { rec, submit } = scene(opts);
    await submit();
    assert.strictEqual(rec.confirm.length, 1);
    assert.match(rec.confirm[0].desc, UNCHECKED);
    assert.deepStrictEqual(rec.rpc, []);
    await rec.confirm[0].onConfirm();
    assert.deepStrictEqual(rec.rpc, ['asi_gorev_planla']);
  });
}

test('load failure with a cached earlier dose: shows both the dose and "could not be checked"', async () => {
  const { rec, submit } = scene({ pull: 'vaccination_log', cache: [given('V-ROTA')] });
  await submit();
  assert.match(rec.confirm[0]?.desc || '', UNCHECKED);
  assert.match(rec.confirm[0]?.desc || '', /Rota A.*olmuş/);
});

test('rpc error after confirming is shown to the user, not swallowed', async () => {
  const { rec, submit } = scene({ pull: 'throw', rpcError: 'RPC-DOWN' });
  await submit();
  await rec.confirm[0]?.onConfirm();
  assert.deepStrictEqual(rec.toast, [['RPC-DOWN', true]]);
});

// vaccine_diseases has a composite primary key (no id column) while its IDB store uses keyPath 'id'.
test('pull: vaccine_diseases rows are storable in the id-keyed IDB store', async () => {
  const stored = {};
  const ctx = vm.createContext({
    console, Promise, document: makeDomStub(),
    db: { from: () => ({ select: async () => ({ data: [{ vaccine_id: 'V-ROTA', disease_id: 'D-1' }, { vaccine_id: 'V-ROTA', disease_id: 'D-2' }], error: null }) }) },
    idbClearAndPut: async (store, rows) => {
      if (rows.some(r => r.id === undefined)) throw new Error('DataError: key path did not yield a value');
      stored[store] = rows;
    },
  });
  vm.runInContext(extractFunctionSource('js/api.js', '_pullTablesNow'), ctx);
  const res = await ctx._pullTablesNow(['vaccine_diseases']);
  assert.deepStrictEqual([...res.ok], ['vaccine_diseases']);
  assert.strictEqual(new Set(stored.vaccine_diseases.map(r => r.id)).size, 2, 'both rows kept, ids unique');
});
