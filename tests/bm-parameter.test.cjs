const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { test } = require('node:test');
const ts = require('typescript');
const vue = require('vue');

function compile(source, requireModule = require, props) {
  const js = ts.transpileModule(source, { compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS,
  } }).outputText;
  const exports = {};
  const result = new Function('require', 'exports', 'defineProps', js)(requireModule, exports, () => props);
  return result ?? exports;
}
const parameters = compile(readFileSync('src/utils/bmParameter.ts', 'utf8'));
const diff = compile(readFileSync('src/utils/bmDiff.ts', 'utf8'));

test('navigator definitions decode enum, BCD, bit fields and skip missing data', () => {
  const defs = parameters.parseBmDefText(readFileSync('src-tauri/resources/FILE-BM.002.txt', 'utf8'));
  const bytes = Array(0x200).fill(0);
  bytes[0] = 3;
  bytes[1] = 6;
  bytes[0x11] = 0x10;
  const rows = parameters.createFileBmParameterRows(bytes, defs);
  assert.equal(rows[0].meaning, '有');
  assert.equal(rows[1].meaning, 'N');
  assert.equal(rows.find(row => row.address === 0x11).valueText, '10');
  assert.equal(parameters.createFileBmParameterRows([], defs).length, 0);
  const bits = parameters.parseBmDefText('[0000<3-2>]:"flags"\n02:"enabled"');
  const [row] = parameters.createFileBmParameterRows([0xa8], bits);
  assert.equal(row.meaning, 'enabled');
  assert.equal(diff.bmFieldDiffers([0xa8], [0x18], 2, 3), false);
  assert.equal(diff.bmFieldDiffers([0xa8], [0xa4], 2, 3), true);
});

async function view(t) {
  let mount;
  let failSave = false;
  const calls = [];
  const bytes = Array(0x200).fill(0);
  bytes[0] = 3;
  bytes[1] = 6;
  const scope = vue.effectScope();
  t.after(() => scope.stop());
  const source = readFileSync('src/pages/BmParameterView.vue', 'utf8').match(/<script setup lang="ts">([\s\S]*?)<\/script>/)[1];
  const ui = scope.run(() => compile(source + `
    return { rows, displayRows, filters, differs, onEditFileBmRow, bmDraft, bmEditError, bmEdit, saveBmEdit, loadError };
  `, name => {
    if (name === 'vue') return { ...vue, onMounted: callback => { mount = callback; } };
    if (name.endsWith('/bmParameter')) return parameters;
    if (name.endsWith('/bmDiff')) return diff;
    if (name.endsWith('/gridColumnResize')) return { useGridColumnResize: () => ({ resizedWidths: vue.ref(null) }) };
    return { invoke: async (command, args) => {
      calls.push([command, args]);
      if (command === 'read_bm_parameter') return {
        source: [...bytes], work: [...bytes], source_path: 'source/FILE-BM.002', work_path: 'cache/FILE-BM.002',
        definition: readFileSync('src-tauri/resources/FILE-BM.002.txt', 'utf8'),
      };
      if (failSave) throw new Error('write failed');
      assert.equal(command, 'edit_bm_parameter');
      assert.equal(args.path, 'cache/FILE-BM.002');
      bytes.splice(args.address, args.replacement.length, ...args.replacement);
      return [...bytes];
    } };
  }, { directory: 'fixture' }));
  const previousDocument = global.document;
  const previousInput = global.HTMLInputElement;
  global.HTMLInputElement = class {};
  global.document = { querySelector: () => null };
  t.after(() => { global.document = previousDocument; global.HTMLInputElement = previousInput; });
  await mount();
  return { ui, calls, fail: () => { failSave = true; } };
}

test('work edit updates differences, filters, and leaves comparison snapshot unchanged', async t => {
  const { ui, calls } = await view(t);
  assert.equal(ui.rows.value.filter(ui.differs).length, 0);
  await ui.onEditFileBmRow(ui.rows.value[0]);
  ui.bmDraft.value = '2';
  await ui.saveBmEdit();
  assert.equal(ui.bmEdit.value, null);
  assert.equal(ui.rows.value[0].meaning, '未');
  assert.equal(ui.rows.value.filter(ui.differs).length, 1);
  assert.equal(ui.displayRows.value.length, ui.rows.value.length);
  ui.filters.value = ['WiFi'];
  assert.ok(ui.displayRows.value.every(row => row.label.normalize('NFKC').includes('WiFi')));
  ui.filters.value = [];
  assert.equal(ui.displayRows.value.length, ui.rows.value.length);
  assert.equal(calls.filter(([command]) => command === 'edit_bm_parameter').length, 1);
});

test('invalid BCD and write errors retain editor and work values', async t => {
  const { ui, calls, fail } = await view(t);
  await ui.onEditFileBmRow(ui.rows.value.find(row => row.address === 0x11));
  ui.bmDraft.value = 'AA';
  await ui.saveBmEdit();
  assert.match(ui.bmEditError.value, /数字/);
  assert.equal(calls.length, 1);
  fail();
  ui.bmDraft.value = '10';
  await ui.saveBmEdit();
  assert.equal(ui.bmEditError.value, 'write failed');
  assert.ok(ui.bmEdit.value);
  assert.equal(ui.rows.value.filter(ui.differs).length, 0);
});
