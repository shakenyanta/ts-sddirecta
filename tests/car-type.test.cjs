const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { test } = require('node:test');
const ts = require('typescript');

// Run the editor's real handlers with only Vue and IPC boundaries replaced.
function editor(invoke) {
  const source = readFileSync('src/components/CarTypeEditor.vue', 'utf8')
    .match(/<script setup lang="ts">([\s\S]*?)<\/script>/)[1].replace(/^import .*;\r?$/gm, '');
  const props = { directory: 'C:\\source', files: ['TS-MAIN3.HEX', 'FILE-BC.003'], disabled: false };
  const events = [];
  let changed;
  const bindings = {
    defineProps: () => props, defineEmits: () => (...args) => events.push(args), defineExpose: () => {},
    ref: value => ({ value }), nextTick: async () => {}, watch: (_, callback) => { changed = callback; },
    invoke, window: { innerWidth: 1000, innerHeight: 600 },
  };
  const js = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;
  const api = new Function(...Object.keys(bindings), `${js}; return { open, choose, save, close, dialog, stage, error, snapshot };`)(...Object.values(bindings));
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
  assert.deepEqual(calls.map(call => call[0]), ['read_car_type']);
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
  assert.equal(calls[1][0], 'update_car_type');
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
    if (command === 'update_car_type') throw new Error('アクセス拒否');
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
    if (command === 'read_car_type') return Promise.resolve(data);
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

test('only the TS-MAIN HEX car cells open the editor and respect busy state', () => {
  const source = readFileSync('src/components/OptionGrid.vue', 'utf8')
    .match(/<script setup lang="ts">([\s\S]*?)<\/script>/)[1].replace(/^import .*;\r?$/gm, '');
  const props = { files: [], directory: 'C:\\source', variant: 'files', disabled: false };
  const bindings = {
    ...require('vue'), defineProps: () => props, defineEmits: () => () => {}, onMounted: () => {}, onBeforeUnmount: () => {},
    useGridColumnResize: () => ({ resizedWidths: { value: null } }),
  };
  const js = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;
  const grid = new Function(...Object.keys(bindings), `${js}; return { canEditCarType, editCarType, carTypeEditor };`)(...Object.values(bindings));
  const calls = [];
  grid.carTypeEditor.value = { open: (...args) => calls.push(args) };
  let prevented = 0;
  const event = { preventDefault() { prevented++; } };
  for (const filename of ['TS-MAIN.HEX', 'TS-MAIN2.HEX', 'ts-main003.hex']) {
    grid.editCarType(event, '車種', { filename, carType: '9 ' });
  }
  assert.equal(calls.length, 3);
  for (const filename of ['_TS-MAIN3.HEX', 'TS-MAIN３.HEX', 'TS-MAIN3.bin', 'TS-MAINA.HEX']) {
    grid.editCarType(event, '車種', { filename, carType: '9 ' });
  }
  const file = { filename: 'TS-MAIN3.HEX', carType: '9 ' };
  grid.editCarType(event, '条件', file);
  grid.editCarType(event, '車種', { ...file, carType: '' });
  props.disabled = true;
  grid.editCarType(event, '車種', file);
  props.disabled = false;
  props.variant = 'output';
  grid.editCarType(event, '車種', file);
  assert.equal(calls.length, 3);
  assert.equal(prevented, 3);
});
