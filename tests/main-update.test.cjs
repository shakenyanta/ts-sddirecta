const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { test } = require('node:test');
const ts = require('typescript');

// Exercise the shared condition/car-type editor with Vue and IPC boundaries replaced.
function editor(invoke) {
  const source = readFileSync('src/components/MainUpdateEditor.vue', 'utf8')
    .match(/<script setup lang="ts">([\s\S]*?)<\/script>/)[1].replace(/^import .*;\r?$/gm, '');
  const props = { directory: 'C:\\source', files: ['TS-MAIN3.HEX', 'FILE-BC.003'], disabled: false };
  const events = [];
  let changed;
  const bindings = {
    defineProps: () => props, defineEmits: () => (...args) => events.push(args), defineExpose: () => {},
    ref: value => ({ value }), computed: get => ({ get value() { return get(); } }), nextTick: async () => {}, watch: (_, callback) => { changed = callback; },
    invoke, window: { innerWidth: 1000, innerHeight: 600 },
  };
  const js = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;
  const api = new Function(...Object.keys(bindings), `${js}; return { open, choose, save, close, dialog, stage, error, snapshot, versionDraft, calendarDays, clampVersionDay, confirmVersion };`)(...Object.values(bindings));
  const dialog = { open: false, showModal() { this.open = true; }, close() { this.open = false; }, querySelector() { return { focus() {} }; } };
  api.dialog.value = dialog;
  return { ...api, props, events, changed: () => changed() };
}
const data = { source_filename: 'FILE-BC.003', source_path: 'C:\\source\\FILE-BC.003', source: [1, 2], value: '9 ' };
const open = state => state.open('TS-MAIN3.HEX', '9 ', { clientX: 990, clientY: 590 });

test('same selection and cancellation never write; changed selection waits for confirmation', async () => {
  const calls = [];
  const state = editor(async (command, args) => { calls.push([command, args]); return data; });
  await open(state);
  await state.choose('9 ');
  assert.equal(state.dialog.value.open, false);
  assert.equal(calls.length, 0);
  await open(state);
  await state.choose('1 ');
  assert.equal(state.stage.value, 'confirm');
  assert.deepEqual(calls.map(call => call[0]), ['read_main_update']);
  state.close();
  await state.save();
  assert.equal(calls.length, 1);
});

test('NONE saves spaces only on confirmation and emits a refresh after success', async () => {
  const calls = [];
  const state = editor(async (command, args) => { calls.push([command, args]); return data; });
  await open(state);
  await state.choose('  ');
  await state.save();
  assert.equal(calls[1][0], 'update_main_update');
  assert.equal(calls[1][1].value, '  ');
  assert.deepEqual(calls[1][1].expectedSource, data.source);
  assert.equal(calls[1][1].sourceFilename, 'FILE-BC.003');
  assert.equal(state.events[0][0], 'saved');
  assert.equal(state.events[0][1], 'C:\\source');
  assert.equal(state.dialog.value.open, false);
});

test('stale values and save failures stay visible without reporting success', async () => {
  const stale = editor(async () => ({ ...data, value: '1 ' }));
  await open(stale);
  await stale.choose('  ');
  assert.match(stale.error.value, /値が変わって/);
  assert.equal(stale.snapshot.value, null);
  const failed = editor(async command => {
    if (command === 'update_main_update') throw new Error('アクセス拒否');
    return data;
  });
  await open(failed);
  await failed.choose('1 ');
  await failed.save();
  assert.match(failed.error.value, /アクセス拒否/);
  assert.equal(failed.events.length, 0);
  assert.equal(failed.dialog.value.open, true);
});

test('directory changes discard an outstanding read response', async () => {
  let resolve;
  const state = editor(() => new Promise(done => { resolve = done; }));
  await open(state);
  const reading = state.choose('1 ');
  state.props.directory = 'C:\\other';
  state.changed();
  resolve(data);
  await reading;
  assert.equal(state.snapshot.value, null);
  assert.equal(state.dialog.value.open, false);
  await state.save();
  assert.equal(state.events.length, 0);
});

test('disabled state and repeated save clicks cannot issue additional writes', async () => {
  let finish;
  let writes = 0;
  const state = editor(command => {
    if (command === 'read_main_update') return Promise.resolve(data);
    writes++;
    return new Promise(resolve => { finish = resolve; });
  });
  await open(state);
  await state.choose('1 ');
  state.props.disabled = true;
  await state.save();
  assert.equal(writes, 0);
  state.props.disabled = false;
  const saving = state.save();
  await state.save();
  state.close();
  assert.equal(writes, 1);
  assert.equal(state.dialog.value.open, true);
  finish();
  await saving;
  assert.equal(state.dialog.value.open, false);
});

test('condition choices wait for confirmation, save ASCII values, and leave same values unchanged', async () => {
  for (const value of ['00', '01', '02']) {
    const calls = [];
    const current = value === '00' ? '02' : '00';
    const state = editor(async (command, args) => {
      calls.push([command, args]);
      return { ...data, value: current };
    });
    await state.open('TS-MAIN3.HEX', current, { clientX: 900, clientY: 100 }, 'condition');
    await state.choose(current);
    assert.equal(calls.length, 0);
    await state.open('TS-MAIN3.HEX', current, { clientX: 900, clientY: 100 }, 'condition');
    await state.choose(value);
    assert.equal(calls.length, 1);
    assert.equal(calls[0][1].field, 'condition');
    await state.save();
    assert.equal(calls[1][0], 'update_main_update');
    assert.equal(calls[1][1].field, 'condition');
    assert.equal(calls[1][1].value, value);
    assert.match(state.events[0][2], /条件設定/);
  }
});

test('condition cancel and stale reads never save', async () => {
  const calls = [];
  const state = editor(async (command, args) => { calls.push(command); return { ...data, value: '00' }; });
  await state.open('TS-MAIN.HEX', '00', { clientX: 0, clientY: 0 }, 'condition');
  await state.choose('02');
  state.close();
  await state.save();
  assert.deepEqual(calls, ['read_main_update']);
  await state.open('TS-MAIN.HEX', '01', { clientX: 0, clientY: 0 }, 'condition');
  await state.choose('02');
  await state.save();
  assert.match(state.error.value, /値が変わって/);
  assert.deepEqual(calls, ['read_main_update', 'read_main_update']);
});

test('only the TS-MAIN HEX car cells open the editor and respect busy state', () => {
  const source = readFileSync('src/components/OptionGrid.vue', 'utf8')
    .match(/<script setup lang="ts">([\s\S]*?)<\/script>/)[1].replace(/^import .*;\r?$/gm, '');
  const props = { files: [], directory: 'C:\\source', variant: 'files', disabled: false };
  const bindings = {
    ...require('vue'), defineProps: () => props, defineEmits: () => () => {}, onMounted: () => {}, onBeforeUnmount: () => {},
    useGridColumnResize: () => ({ resizedWidths: { value: null } }),
  };
  const js = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;
  const grid = new Function(...Object.keys(bindings), `${js}; return { canEditMainUpdate, editMainUpdate, mainUpdateEditor };`)(...Object.values(bindings));
  const calls = [];
  grid.mainUpdateEditor.value = { open: (...args) => calls.push(args) };
  let prevented = 0;
  const event = { preventDefault() { prevented++; } };
  for (const filename of ['TS-MAIN.HEX', 'TS-MAIN2.HEX', 'ts-main003.hex']) {
    grid.editMainUpdate(event, '車種', { filename, carType: '9 ' });
  }
  assert.equal(calls.length, 3);
  for (const filename of ['_TS-MAIN3.HEX', 'TS-MAIN３.HEX', 'TS-MAIN3.bin', 'TS-MAINA.HEX']) {
    grid.editMainUpdate(event, '車種', { filename, carType: '9 ' });
  }
  const file = { filename: 'TS-MAIN3.HEX', carType: '9 ' };
  grid.editMainUpdate(event, '条件', file);
  grid.editMainUpdate(event, '車種', { ...file, carType: '' });
  props.disabled = true;
  grid.editMainUpdate(event, '車種', file);
  props.disabled = false;
  props.variant = 'output';
  grid.editMainUpdate(event, '車種', file);
  assert.equal(calls.length, 3);
  assert.equal(prevented, 3);
  props.variant = 'files';
  grid.editMainUpdate(event, '条件', { ...file, condition: '00' });
  assert.equal(calls.length, 4);
  assert.equal(calls[3][1], '00');
  assert.equal(calls[3][3], 'condition');
  props.variant = 'output';
  grid.editMainUpdate(event, '条件', { ...file, condition: '00' });
  assert.equal(calls.length, 4);
  props.variant = 'files';
  grid.editMainUpdate(event, '更新Ver', { ...file, updateVer: '260615_02' });
  assert.equal(calls.length, 5);
  assert.equal(calls[4][1], '260615_02');
  assert.equal(calls[4][3], 'version');
  grid.editMainUpdate(event, '更新Ver', { ...file, updateVer: '' });
  grid.editMainUpdate(event, '更新Ver', { ...file, updateVer: '260615_2' });
  props.disabled = true;
  grid.editMainUpdate(event, '更新Ver', { ...file, updateVer: '260615_02' });
  props.disabled = false;
  props.variant = 'output';
  grid.editMainUpdate(event, '更新Ver', { ...file, updateVer: '260615_02' });
  assert.equal(calls.length, 5);
});

test('version calendar starts from the current value and saves only after both confirmations', async () => {
  const calls = [];
  const state = editor(async (command, args) => { calls.push([command, args]); return { ...data, value: '26061502' }; });
  await state.open('TS-MAIN3.HEX', '260615_02', { clientX: 0, clientY: 0 }, 'version');
  assert.equal(state.stage.value, 'version');
  assert.deepEqual(state.versionDraft.value, { year: 2026, month: 6, day: 15, tens: '0', ones: '2' });
  assert.equal(state.calendarDays.value[0], null); // June 2026 begins on Monday.
  assert.equal(state.calendarDays.value.filter(day => day !== null).length, 30);
  await state.confirmVersion();
  assert.equal(calls.length, 0);
  assert.equal(state.dialog.value.open, false);
  await state.open('TS-MAIN3.HEX', '260615_02', { clientX: 0, clientY: 0 }, 'version');
  Object.assign(state.versionDraft.value, { year: 2024, month: 2, day: 29, tens: '9', ones: '9' });
  await state.confirmVersion();
  assert.equal(state.stage.value, 'confirm');
  assert.equal(calls.length, 1);
  assert.equal(calls[0][1].field, 'version');
  await state.save();
  assert.equal(calls[1][1].value, '24022999');
  assert.equal(calls[1][1].field, 'version');
  assert.match(state.events[0][2], /更新Ver設定を 260615_02 → 240229_99/);
});

test('version month and year changes clamp the selected day including leap years', async () => {
  const state = editor(async () => data);
  await state.open('TS-MAIN.HEX', '240131_00', { clientX: 0, clientY: 0 }, 'version');
  state.versionDraft.value.month = 2;
  state.clampVersionDay();
  assert.equal(state.versionDraft.value.day, 29);
  state.versionDraft.value.year = 2025;
  state.clampVersionDay();
  assert.equal(state.versionDraft.value.day, 28);
  assert.equal(state.calendarDays.value.filter(day => day !== null).length, 28);
});

test('invalid version dates, cancellation and external changes cannot save', async () => {
  const calls = [];
  const state = editor(async command => { calls.push(command); return { ...data, value: '26061503' }; });
  await state.open('TS-MAIN.HEX', '230229_00', { clientX: 0, clientY: 0 }, 'version');
  assert.match(state.error.value, /日付が不正/);
  await state.save();
  assert.equal(calls.length, 0);
  await state.open('TS-MAIN.HEX', '260615_02', { clientX: 0, clientY: 0 }, 'version');
  state.versionDraft.value.day = 16;
  state.close();
  await state.save();
  assert.equal(calls.length, 0);
  await state.open('TS-MAIN.HEX', '260615_02', { clientX: 0, clientY: 0 }, 'version');
  state.versionDraft.value.day = 16;
  await state.confirmVersion();
  assert.match(state.error.value, /値が変わって/);
  await state.save();
  assert.deepEqual(calls, ['read_main_update']);
});
