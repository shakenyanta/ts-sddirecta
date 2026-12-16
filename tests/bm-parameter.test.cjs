const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { test } = require('node:test');
const ts = require('typescript');
const vue = require('vue');
const { parse, compileScript } = require('@vue/compiler-sfc');
const { renderToString } = require('@vue/server-renderer');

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

test('TS01 decodes its own device, voice, receipt and payment addresses', () => {
  const defs = parameters.parseBmDefText(readFileSync('src-tauri/resources/FILE-BM.001.txt', 'utf8'));
  const bytes = Array(0x200).fill(0xff);
  for (const [address, value] of Object.entries({
    1: 0x11, 3: 2, 4: 8, 6: 8, 7: 0xf, 8: 1, 9: 0,
    0xa: 0x15, 0xb: 0x16, 0x58: 0x10, 0x90: 0x30, 0xa0: 0,
    0xb7: 0, 0xb8: 0, 0xc2: 2, 0xc3: 0, 0xc5: 2, 0xc6: 0, 0xc7: 0,
  })) bytes[Number(address)] = value;
  const rows = parameters.createFileBmParameterRows(bytes, defs);
  const at = address => rows.find(row => row.address === address);
  assert.match(at(1).meaning, /大阪/);
  assert.match(at(3).meaning, /B方式/);
  assert.equal(at(4).meaning, 'AT3100 Edy');
  assert.match(at(6).meaning, /MFIB/);
  assert.equal(at(7).meaning, 'TAIB');
  assert.match(at(8).meaning, /スマホクレジットあり/);
  assert.match(at(9).meaning, /Suicaなし/);
  assert.equal(at(0xa).meaning, 'SEIKO');
  assert.equal(at(0xb).meaning, 'Square');
  assert.equal(at(0x58).meaning, '空車なし・実車あり');
  const voices = rows.filter(row => /^音声番号/.test(row.label));
  assert.deepEqual(voices.map(row => row.address), Array.from({ length: 20 }, (_, i) => 0x81 + i));
  assert.match(at(0x90).label, /^音声番号15/);
  assert.equal(at(0x90).valueText, '30');
  assert.match(at(0xa0).label, /領収書自動印字/);
  assert.equal(at(0xa0).meaning, '有');
  assert.equal(defs[0xb7].length, 1);
  assert.equal(defs[0xb8].length, 1);
  assert.equal(at(0xb8).editTarget.entry.bitLow, undefined);
  assert.match(at(0xc2).meaning, /東京無線.*26/);
  assert.match(at(0xc3).meaning, /実車・支払/);
  assert.match(at(0xc5).meaning, /割付けなし/);
  assert.match(at(0xc6).meaning, /テンキー入力/);
  assert.equal(at(0xc7).meaning, '記録する');
  for (const address of [0xc, 0x1e, 0x47, 0x5c, 0x65, 0x68, 0xd0, 0x180]) assert.equal(defs[address], undefined);
  assert.equal(parameters.createFileBmParameterRows(Array(0x90).fill(0), defs).some(row => row.address === 0x90), false);
  const ts02 = parameters.parseBmDefText(readFileSync('src-tauri/resources/FILE-BM.002.txt', 'utf8'));
  assert.match(ts02[0xaa][0].label, /領収書自動印字/);
  assert.equal(ts02[0x77], undefined);
});

test('TS01 switch colors and DeNA bit edits preserve adjacent settings', async t => {
  const { ui, calls } = await view(t, { [0x77]: 0x21, [0x96]: 0x34, [0xc4]: 0xff }, 'FILE-BM.001');
  for (const [address, bitLow, draft, expected] of [
    [0x77, 4, '7', 0x71], [0x77, 0, '2', 0x72],
    [0x96, 4, '6', 0x64], [0xc4, 2, '0', 0xfb], [0xc4, 3, '0', 0xf3],
  ]) {
    const row = ui.rows.value.find(row => row.address === address && row.editTarget.entry.bitLow === bitLow);
    await ui.onEditFileBmRow(row);
    ui.bmDraft.value = draft;
    await ui.saveBmEdit();
    assert.equal(ui.bmEditError.value, '');
    assert.equal(ui.workBytes.value[address], expected);
    assert.equal(calls.at(-1)[1].address, address);
  }
  assert.equal(ui.sourceBytes.value[0x77], 0x21);
  assert.equal(ui.sourceBytes.value[0xc4], 0xff);
});

test('TS01 BCD amounts, rest counts and paper feed reject invalid input without saving', async t => {
  const { ui, calls } = await view(t, {}, 'FILE-BM.001');
  for (const [address, draft, expected] of [
    [0x13, '123450', [0x12, 0x34, 0x50]],
    [0x25, '999990', [0x00, 0x99, 0x99, 0x90]],
    [0x34, '9', [0x09]], [0xa6, '8', [0x08]], [0x6d, 'FF', [0xff]],
  ]) {
    await ui.onEditFileBmRow(ui.rows.value.find(row => row.address === address));
    ui.bmDraft.value = draft;
    await ui.saveBmEdit();
    assert.equal(ui.bmEditError.value, '');
    assert.deepEqual(calls.at(-1)[1].replacement, expected);
  }
  for (const [address, draft] of [[0x13, '123451'], [0x25, '1000000'], [0x34, '10'], [0xa6, '10']]) {
    await ui.onEditFileBmRow(ui.rows.value.find(row => row.address === address));
    const before = calls.length;
    ui.bmDraft.value = draft;
    await ui.saveBmEdit();
    assert.ok(ui.bmEditError.value);
    assert.equal(calls.length, before);
    ui.cancelBmEdit();
  }
});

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

async function view(t, initialValues = {}, filename = 'FILE-BM.002') {
  let mount;
  let failSave = false;
  const calls = [];
  const bytes = Array(0x200).fill(0);
  bytes[0] = 3;
  bytes[1] = 6;
  for (const [address, value] of Object.entries(initialValues)) bytes[Number(address)] = value;
  const scope = vue.effectScope();
  t.after(() => scope.stop());
  const source = readFileSync('src/pages/BmParameterView.vue', 'utf8').match(/<script setup lang="ts">([\s\S]*?)<\/script>/)[1];
  const ui = scope.run(() => compile(source + `
    return { rows, displayRows, filters, search, differs, onEditFileBmRow, bmDraft, bmEditError, bmEdit, bmEditOptions, bmEditHint, bmEditIsBit, bmSaving, saveBmEdit, cancelBmEdit, key, loadError,
      hasChanges, canUpdate, requestUpdate, cancelUpdate, updateSource, updateDialog, updateError, sourceBytes, workBytes, workPath };
  `, name => {
    if (name === 'vue') return { ...vue, onMounted: callback => { mount = callback; } };
    if (name.endsWith('/bmParameter')) return parameters;
    if (name.endsWith('/bmDiff')) return diff;
    if (name.endsWith('/gridColumnResize')) return { useGridColumnResize: () => ({ resizedWidths: vue.ref(null) }) };
    return { invoke: async (command, args) => {
      calls.push([command, args]);
      if (command === 'read_bm_parameter') {
        assert.equal(args.filename, filename);
        return {
          source: [...bytes], work: [...bytes], source_path: `source/${filename}`, work_path: `cache/${filename}`,
          definition: readFileSync(`src-tauri/resources/${filename}.txt`, 'utf8'),
        };
      }
      if (failSave) throw new Error('write failed');
      if (command === 'update_bm_parameter') {
        assert.equal(args.filename, filename);
        assert.equal(args.directory, 'fixture');
        assert.deepEqual(args.expectedWork, bytes);
        return { source: [...bytes], work: [...bytes], work_path: `cache/rebased/${filename}` };
      }
      assert.equal(command, 'edit_bm_parameter');
      assert.equal(args.path, `cache/${filename}`);
      assert.deepEqual(bytes.slice(args.address, args.address + args.expected.length), args.expected);
      const replacement = args.mask == null ? args.replacement : [
        (bytes[args.address] & ~args.mask) | (args.replacement[0] & args.mask),
      ];
      bytes.splice(args.address, replacement.length, ...replacement);
      return [...bytes];
    } };
  }, { directory: 'fixture', filename }));
  const previousDocument = global.document;
  const previousInput = global.HTMLInputElement;
  global.HTMLInputElement = class {};
  global.document = { querySelector: () => null };
  t.after(() => { global.document = previousDocument; global.HTMLInputElement = previousInput; });
  await mount();
  return { ui, calls, fail: () => { failSave = true; } };
}

test('pen click renders enum choices, numeric input, and toggles the editor closed', async t => {
  const { ui, calls } = await view(t, { [0xb]: 0xff });
  const { descriptor } = parse(readFileSync('src/components/BmInlineEditor.vue', 'utf8'));
  const editor = compile(compileScript(descriptor, { id: 'bm-editor-test', inlineTemplate: true }).content).default;
  const template = readFileSync('src/pages/BmParameterView.vue', 'utf8')
    .match(/<BmInlineEditor[\s\S]*?<\/template>/)[0];
  async function render(row) {
    return renderToString(vue.createSSRApp({
      components: { BmInlineEditor: editor },
      setup: () => ({ ...ui, row }),
      render: vue.compile(template),
    }));
  }
  const gps = ui.rows.value.find(row => row.address === 0xb);
  assert.doesNotMatch(await render(gps), /<select/);
  await ui.onEditFileBmRow(gps);
  const html = await render(gps);
  assert.match(html, /<select/);
  assert.match(html, /FF \[無\]/);
  assert.match(html, /<select value="255"/);
  assert.match(html, /確定して保存/);
  assert.match(html, /キャンセル/);
  await ui.onEditFileBmRow(gps);
  assert.equal(ui.bmEdit.value, null);
  assert.doesNotMatch(await render(gps), /<select/);
  const numeric = ui.rows.value.find(row => row.address === 0x11);
  await ui.onEditFileBmRow(numeric);
  assert.match(await render(numeric), /<input/);
  assert.doesNotMatch(await render(numeric), /<select/);
  assert.equal(calls.length, 1);
});

test('update requires differences and YES; NO preserves pending edits; success refreshes comparison', async t => {
  const { ui, calls } = await view(t);
  const dialog = { open: false, showModal() { this.open = true; }, close() { this.open = false; } };
  ui.updateDialog.value = dialog;
  assert.equal(ui.canUpdate.value, false);
  ui.requestUpdate();
  assert.equal(dialog.open, false);
  await ui.onEditFileBmRow(ui.rows.value[0]);
  ui.bmDraft.value = '2';
  await ui.saveBmEdit();
  ui.search.value = 'no matching rows';
  assert.equal(ui.displayRows.value.length, 0);
  assert.equal(ui.canUpdate.value, true);
  await ui.updateSource();
  assert.equal(calls.filter(([name]) => name === 'update_bm_parameter').length, 0);
  ui.requestUpdate();
  assert.equal(dialog.open, true);
  ui.cancelUpdate();
  assert.equal(dialog.open, false);
  assert.equal(ui.hasChanges.value, true);
  assert.equal(calls.filter(([name]) => name === 'update_bm_parameter').length, 0);
  ui.requestUpdate();
  await ui.updateSource();
  assert.equal(dialog.open, false);
  assert.equal(ui.canUpdate.value, false);
  assert.equal(ui.rows.value.filter(ui.differs).length, 0);
  assert.equal(ui.workPath.value, 'cache/rebased/FILE-BM.002');
  assert.equal(calls.filter(([name]) => name === 'update_bm_parameter').length, 1);
});

test('parameter1 opens, edits and updates the selected file', async t => {
  const { ui, calls } = await view(t, {}, 'FILE-BM.001');
  assert.equal(ui.loadError.value, '');
  ui.updateDialog.value = { open: false, showModal() { this.open = true; }, close() { this.open = false; } };
  await ui.onEditFileBmRow(ui.rows.value[0]);
  ui.bmDraft.value = '2';
  await ui.saveBmEdit();
  assert.equal(ui.hasChanges.value, true);
  ui.requestUpdate();
  await ui.updateSource();
  assert.equal(ui.updateError.value, '');
  assert.equal(ui.hasChanges.value, false);
  assert.equal(ui.workPath.value, 'cache/rebased/FILE-BM.001');
  assert.equal(calls.filter(([name]) => name === 'update_bm_parameter').length, 1);
});

test('both parameter files show the details icon and retain individual information', async () => {
  const { descriptor } = parse(readFileSync('src/components/OptionGrid.vue', 'utf8'));
  const Grid = compile(compileScript(descriptor, { id: 'bm-grid-test', inlineTemplate: true }).content, name => {
    if (name === './MainUpdateEditor.vue') return { default: { render: () => null } };
    if (name.endsWith('/gridColumnResize')) return { useGridColumnResize: () => ({ resizedWidths: vue.ref(null) }) };
    if (name.endsWith('/fileTimestamp')) return { formatFileTimestamp: () => '' };
    return require(name);
  }).default;
  for (const variant of ['files', 'output']) {
    for (const filename of ['FILE-BM.001', 'FILE-BM.002', 'FILE-BM.003']) {
      for (const disabled of [false, true]) {
        const html = await renderToString(vue.createSSRApp(Grid, {
          files: [{ filename, description: '', individualInfo: '03 06 07' }], directory: 'fixture', variant, disabled,
        }));
        assert.ok(html.includes('03 06 07'));
        const button = html.match(/<button[^>]*class="details-button"[^>]*>/)?.[0];
        assert.equal(!!button, filename !== 'FILE-BM.003');
        if (button) assert.equal(button.includes('disabled'), disabled);
      }
    }
  }
});

test('failed update preserves comparison and work edits and reports the error', async t => {
  const { ui, fail } = await view(t);
  ui.updateDialog.value = { open: false, showModal() { this.open = true; }, close() { this.open = false; } };
  await ui.onEditFileBmRow(ui.rows.value[0]);
  ui.bmDraft.value = '2';
  await ui.saveBmEdit();
  const original = [...ui.sourceBytes.value];
  const work = [...ui.workBytes.value];
  fail();
  ui.requestUpdate();
  await ui.updateSource();
  assert.match(ui.updateError.value, /write failed/);
  assert.equal(ui.updateDialog.value.open, true);
  assert.deepEqual(ui.sourceBytes.value, original);
  assert.deepEqual(ui.workBytes.value, work);
  assert.equal(ui.bmSaving.value, false);
  assert.equal(ui.canUpdate.value, true);
});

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

test('search normalizes text, matches addresses and meanings, and combines with checkbox filters', async t => {
  const { ui } = await view(t, { [0x4c]: 0xff });
  ui.search.value = '  ｗｉｆｉ  ';
  assert.ok(ui.displayRows.value.length > 0);
  assert.ok(ui.displayRows.value.every(row => row.label.includes('WiFi')));
  ui.search.value = 'ﾎﾟｰﾄ';
  assert.ok(ui.displayRows.value.some(row => row.address === 0xd6));
  ui.search.value = '０１６ｂ';
  assert.deepEqual(ui.displayRows.value.map(row => row.address), [0x16b]);
  ui.search.value = '東京無線';
  assert.deepEqual(ui.displayRows.value.map(row => row.address), [0x4c]);
  ui.search.value = '有';
  assert.ok(ui.displayRows.value.some(row => row.address === 0));
  ui.filters.value = ['WiFi'];
  ui.search.value = 'ポート';
  assert.equal(ui.displayRows.value.length, 3);
  ui.search.value = '存在しない項目';
  assert.equal(ui.displayRows.value.length, 0);
  ui.search.value = '';
  assert.ok(ui.displayRows.value.length > 3);
  assert.ok(ui.displayRows.value.every(row => row.label.includes('WiFi')));
  ui.filters.value = [];
  ui.search.value = '　 ';
  assert.equal(ui.displayRows.value.length, ui.rows.value.length);
});

test('search finds both comparison and work values and cancels unsaved edits without saving', async t => {
  const { ui, calls } = await view(t, { [0x4c]: 0xff });
  await ui.onEditFileBmRow(ui.rows.value.find(row => row.address === 0x4c));
  ui.bmDraft.value = '0';
  await ui.saveBmEdit();
  for (const query of ['東京無線', '取り消さない']) {
    ui.search.value = query;
    assert.ok(ui.displayRows.value.some(row => row.address === 0x4c));
  }
  await ui.onEditFileBmRow(ui.rows.value.find(row => row.address === 0x4c));
  ui.bmDraft.value = '255';
  const before = calls.length;
  ui.search.value = 'ポート';
  await vue.nextTick();
  assert.equal(ui.bmEdit.value, null);
  assert.equal(calls.length, before);
  assert.equal(ui.rows.value.find(row => row.address === 0x4c).valueText, '00');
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

test('added definitions preserve nonzero meanings, numeric sentinels and file boundaries', () => {
  const defs = parameters.parseBmDefText(readFileSync('src-tauri/resources/FILE-BM.002.txt', 'utf8'));
  const bytes = Array(0x200).fill(0xff);
  bytes[0x161] = 1;
  bytes[0xa0] = 0x24;
  bytes[0x175] = 0x01;
  bytes[0x176] = 0x23;
  bytes[0x177] = 0x45;
  const rows = parameters.createFileBmParameterRows(bytes, defs);
  assert.equal(rows.find(row => row.address === 0x161).meaning, '有効');
  assert.equal(rows.find(row => row.address === 0x161).isUndefined, false);
  assert.equal(rows.find(row => row.addressLabel === '00A0<7-4>').meaning, '緑');
  assert.equal(rows.find(row => row.addressLabel === '00A0<3-0>').meaning, '青');
  assert.equal(rows.find(row => row.address === 0x169).meaning, '自動再送しない');
  assert.equal(rows.find(row => row.address === 0x175).valueText, '012345');
  assert.equal(rows.find(row => row.address === 0x183).meaning, '無制限');
  assert.match(rows.find(row => row.address === 0x183).label, /自動/);
  assert.equal(parameters.createFileBmParameterRows(bytes.slice(0, 0x177), defs).some(row => row.address === 0x175), false);
  for (const address of [0x1f, 0x39, 0x3a, 0x5a, 0x5d, 0x65, 0xad, 0xb1, 0xbc, 0x164, 0x173, 0x174]) {
    assert.equal(defs[address], undefined, `unresolved address ${address.toString(16)}`);
  }
});

test('BCD fields with special meanings remain numeric editors and save both values', async t => {
  const { ui } = await view(t);
  for (const address of [...Array.from({ length: 20 }, (_, i) => 0x81 + i), 0x183, 0x184, 0x185, 0x186]) {
    for (const draft of ['25', 'FF', '00']) {
      await ui.onEditFileBmRow(ui.rows.value.find(row => row.address === address));
      assert.deepEqual(ui.bmEditOptions.value, []);
      ui.bmDraft.value = draft;
      await ui.saveBmEdit();
      assert.equal(ui.bmEditError.value, '');
      assert.equal(ui.bmEdit.value, null);
      const row = ui.rows.value.find(row => row.address === address);
      assert.equal(row.valueText, draft);
      if (draft === 'FF') assert.equal(row.meaning, address < 0x183 ? '再生しない' : '無制限');
    }
  }
});

test('an enabled noncanonical value stays selectable and round trips without changing its byte', async t => {
  const { ui, calls } = await view(t, { [0x161]: 1 });
  await ui.onEditFileBmRow(ui.rows.value.find(row => row.address === 0x161));
  assert.ok(ui.bmEditOptions.value.some(([value, meaning]) => value === '1' && meaning === '有効'));
  assert.equal(ui.bmDraft.value, '1');
  await ui.saveBmEdit();
  assert.equal(ui.bmEditError.value, '');
  assert.equal(ui.bmEdit.value, null);
  assert.equal(calls.at(-1)[1].replacement[0], 1);
  assert.equal(ui.rows.value.filter(ui.differs).length, 0);
});

test('new bit editors preserve neighboring settings and new numeric editors validate bounds', async t => {
  const { ui, calls } = await view(t);
  async function edit(label, value) {
    await ui.onEditFileBmRow(ui.rows.value.find(row => row.addressLabel === label));
    ui.bmDraft.value = value;
    await ui.saveBmEdit();
  }
  await edit('00A0<7-4>', '2');
  await edit('00A0<3-0>', '4');
  assert.equal(ui.rows.value.find(row => row.addressLabel === '00A0<7-4>').meaning, '緑');
  assert.equal(ui.rows.value.find(row => row.addressLabel === '00A0<3-0>').meaning, '青');
  await edit('00CE<7>', '1');
  await edit('00CE<2>', '1');
  await edit('00CE<3>', '1');
  assert.equal(ui.rows.value.find(row => row.addressLabel === '00CE').valueText, '8C');
  const before = calls.length;
  await edit('009F', '00');
  assert.match(ui.bmEditError.value, /範囲/);
  assert.equal(calls.length, before);
  ui.bmDraft.value = '99';
  await ui.saveBmEdit();
  assert.equal(ui.bmEdit.value, null);
  for (const value of ['0', '20001']) {
    await edit('0175-0177', value);
    assert.match(ui.bmEditError.value, /範囲/);
    // Close the failed editor before trying another value.
    await ui.onEditFileBmRow(ui.bmEdit.value.row);
  }
  await edit('0175-0177', '20000');
  assert.equal(ui.rows.value.find(row => row.address === 0x175).valueText, '020000');
  await edit('0169', 'FE');
  assert.equal(ui.rows.value.find(row => row.address === 0x169).meaning, '254');
  await edit('0169', 'FF');
  assert.equal(ui.rows.value.find(row => row.address === 0x169).meaning, '自動再送しない');
});

for (const filename of ['FILE-BM.001', 'FILE-BM.002']) {
test(`${filename} definitions have unique fields and no overlapping byte or bit ownership`, () => {
  const defs = parameters.parseBmDefText(readFileSync(`src-tauri/resources/${filename}.txt`, 'utf8'));
  const ownership = new Map();
  for (const [start, entries] of Object.entries(defs)) {
    const fields = new Set();
    for (const entry of entries) {
      const key = `${entry.addressEnd}:${entry.bitHigh}:${entry.bitLow}`;
      assert.ok(!fields.has(key), `duplicate field at ${start}`);
      fields.add(key);
      // MOV deliberately provides a whole-byte editor alongside its bit editors.
      if (Number(start) === 0xce && entry.bitLow === undefined) continue;
      for (let address = Number(start); address <= entry.addressEnd; address++) {
        const mask = entry.bitLow === undefined ? 0xff : ((1 << (entry.bitHigh - entry.bitLow + 1)) - 1) << entry.bitLow;
        assert.equal((ownership.get(address) ?? 0) & mask, 0, `overlap at ${address.toString(16)}`);
        ownership.set(address, (ownership.get(address) ?? 0) | mask);
      }
    }
  }
});

}

test('struck-out workbook items and value rules stay disabled without removing active fields', () => {
  const defs = parameters.parseBmDefText(readFileSync('src-tauri/resources/FILE-BM.002.txt', 'utf8'));
  for (let address = 0x77; address <= 0x7d; address++) assert.equal(defs[address], undefined);
  for (const address of [0x112, 0x113, 0x114]) assert.equal(defs[address], undefined);
  const bytes = Array(0x200).fill(0);
  bytes[0x4a] = 3;
  bytes[0x3e] = 1;
  bytes[0x7e] = 1;
  const rows = parameters.createFileBmParameterRows(bytes, defs);
  for (const address of [0x4a, 0x3e, 0x7e]) {
    assert.equal(rows.find(row => row.address === address).isUndefined, true);
  }
  assert.ok(rows.some(row => row.addressLabel === '00A0<7-4>'));
  assert.ok(rows.some(row => row.address === 0x110 && row.editTarget.entry.addressEnd === 0x11f));
  assert.ok(rows.some(row => row.addressLabel === '00C2<2>'));
  assert.equal(rows.length, 212);
});

test('receipt auto print uses only 00AA and paper feed accepts the revised 0–9 range', async t => {
  const { ui, calls } = await view(t);
  assert.equal(ui.rows.value.some(row => row.address === 0x9a), false);
  const receipt = ui.rows.value.find(row => row.address === 0xaa);
  assert.equal(receipt.meaning, '有');
  await ui.onEditFileBmRow(receipt);
  ui.bmDraft.value = '255';
  await ui.saveBmEdit();
  assert.equal(ui.rows.value.find(row => row.address === 0xaa).meaning, '無');
  assert.equal(calls.at(-1)[1].address, 0xaa);
  await ui.onEditFileBmRow(ui.rows.value.find(row => row.address === 0xb0));
  ui.bmDraft.value = '10';
  const before = calls.length;
  await ui.saveBmEdit();
  assert.match(ui.bmEditError.value, /範囲/);
  assert.equal(calls.length, before);
  ui.bmDraft.value = '9';
  await ui.saveBmEdit();
  assert.equal(ui.bmEdit.value, null);
  assert.equal(ui.rows.value.find(row => row.address === 0xb0).valueText, '09');
});

test('mobile discount rates use bounded binary hex and keep disabled sentinels', async t => {
  const { ui, calls } = await view(t);
  for (let address = 0x16b; address <= 0x16f; address++) {
    for (const [draft, meaning] of [['0A', '10'], ['64', '100'], ['FF', '無効'], ['00', '無効']]) {
      await ui.onEditFileBmRow(ui.rows.value.find(row => row.address === address));
      assert.deepEqual(ui.bmEditOptions.value, []);
      ui.bmDraft.value = draft;
      await ui.saveBmEdit();
      assert.equal(ui.bmEditError.value, '');
      assert.equal(ui.bmEdit.value, null);
      assert.equal(ui.rows.value.find(row => row.address === address).meaning, meaning);
    }
  }
  await ui.onEditFileBmRow(ui.rows.value.find(row => row.address === 0x16b));
  const before = calls.length;
  ui.bmDraft.value = '65';
  await ui.saveBmEdit();
  assert.match(ui.bmEditError.value, /範囲/);
  assert.equal(calls.length, before);
});

test('receipt counts allow intermediate BCD counts and company size matches the sheet', async t => {
  const { ui } = await view(t, { [0xc5]: 1 });
  assert.match(ui.rows.value.find(row => row.address === 0xc5).meaning, /^2\/3 /);
  for (const draft of ['17', '98', '99', 'FF']) {
    await ui.onEditFileBmRow(ui.rows.value.find(row => row.address === 0x17b));
    assert.deepEqual(ui.bmEditOptions.value, []);
    ui.bmDraft.value = draft;
    await ui.saveBmEdit();
    assert.equal(ui.bmEdit.value, null);
    const row = ui.rows.value.find(row => row.address === 0x17b);
    assert.equal(row.valueText, draft);
    if (draft === 'FF') assert.equal(row.meaning, '従来通り');
  }
  await ui.onEditFileBmRow(ui.rows.value.find(row => row.address === 0x17b));
  ui.bmDraft.value = '00';
  await ui.saveBmEdit();
  assert.match(ui.bmEditError.value, /範囲/);
});

test('twenty voice intervals end at 0094 and leave the ten reserved bytes untouched', () => {
  const defs = parameters.parseBmDefText(readFileSync('src-tauri/resources/FILE-BM.002.txt', 'utf8'));
  const rows = parameters.createFileBmParameterRows(Array(0x200).fill(0), defs);
  const voices = rows.filter(row => row.address >= 0x81 && row.address <= 0x9e);
  assert.equal(voices.length, 20);
  for (let i = 0; i < voices.length; i++) {
    assert.equal(voices[i].address, 0x81 + i);
    assert.match(voices[i].label, new RegExp(`^音声番号${i}\\(`));
    assert.equal(voices[i].valueKind, 'bcd');
    assert.equal(voices[i].meaning, '繰返し再生なし');
  }
  assert.match(voices[1].label, /カードふたが開いています/);
  assert.match(voices[19].label, /メーターを確認して下さい/);
  for (let address = 0x95; address <= 0x9e; address++) assert.equal(defs[address], undefined);
  const truncated = parameters.createFileBmParameterRows(Array(0x94).fill(0), defs);
  assert.equal(truncated.filter(row => row.address >= 0x81 && row.address <= 0x94).length, 19);
});

test('ETC cancellation applies only to FF and preserves other current byte values', async t => {
  const defs = parameters.parseBmDefText(readFileSync('src-tauri/resources/FILE-BM.002.txt', 'utf8'));
  for (let value = 0; value <= 0xff; value++) {
    const bytes = Array(0x4d).fill(0);
    bytes[0x4c] = value;
    const row = parameters.createFileBmParameterRows(bytes, defs).find(row => row.address === 0x4c);
    assert.equal(row.meaning, value === 0xff ? 'ETCを取り消す(東京無線の動作)' : 'ETCを取り消さない');
    assert.equal(row.isUndefined, false);
  }
  const { ui, calls } = await view(t, { [0x4c]: 0x10 });
  for (const draft of ['16', '255', '0']) {
    await ui.onEditFileBmRow(ui.rows.value.find(row => row.address === 0x4c));
    assert.ok(ui.bmEditOptions.value.some(([value]) => value === ui.bmDraft.value));
    ui.bmDraft.value = draft;
    await ui.saveBmEdit();
    assert.equal(ui.bmEditError.value, '');
    assert.equal(ui.bmEdit.value, null);
    assert.equal(calls.at(-1)[1].address, 0x4c);
    assert.equal(calls.at(-1)[1].replacement[0], Number(draft));
  }
});
