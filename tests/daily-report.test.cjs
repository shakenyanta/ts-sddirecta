const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync } = require('node:fs');
const ts = require('typescript');
const vue = require('vue');

function load(path, imports = require) {
  const exports = {};
  const code = ts.transpileModule(readFileSync(path, 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  new Function('require', 'exports', code)(imports, exports);
  return exports;
}
const report = load('src/utils/dailyReport.ts');
const { parseDailyReport, dailyReportRows } = report;
const map = load('src/utils/dailyReportMap.ts', name => name === './dailyReport' ? report : require(name));

// Coordinates/dates deliberately distinguish boarding, each stop and alighting.
const point = n => Buffer.from([n, 0x35, 0x29, 0x25, 0x34, 0x40, n, 0x17, 0x11, 0x26, 0x08, n]);
function record(stops = 0) {
  const tail = Buffer.alloc(176, 0);
  tail[0] = 2; // 人数, immediately after the final alighting point.
  tail.set([0, 0, 0x12, 0x34], 1); // 料金
  tail[175] = 0x91; // last reserve byte must remain in the displayed reserve.
  return Buffer.concat([Buffer.from([0xce]), point(1),
    ...Array.from({ length: stops }, (_, i) => point(i + 2)), point(9), tail]);
}
function file(records, checksum = [0xfc, 0xe6], padding = 64) {
  return new Uint8Array(Buffer.concat([Buffer.from([0x0b, 0x12, 0x07]), ...records,
    Buffer.from(checksum), Buffer.alloc(padding, 0xff)]));
}

test('daily reports follow CE boundaries for 201/213/225/237 bytes with a variable checksum', () => {
  const bytes = file([record(0), record(1), record(2), record(3)], [0x42, 0x89]);
  const original = bytes.slice();
  const parsed = parseDailyReport(bytes);
  assert.deepEqual(parsed.records, [
    { offset: 3, length: 201, stopCount: 0 },
    { offset: 204, length: 213, stopCount: 1 },
    { offset: 417, length: 225, stopCount: 2 },
    { offset: 642, length: 237, stopCount: 3 },
  ]);
  assert.deepEqual(parsed.warnings, []);
  assert.equal(parsed.checksum, '4289');
  assert.deepEqual(bytes, original);
});

test('stop switching changes only the three alighting rows and keeps the rest aligned', () => {
  for (let count = 0; count <= 3; count++) {
    const bytes = file([record(count)]);
    const parsed = parseDailyReport(bytes);
    assert.equal(parsed.records[0].stopCount, count);
    const normal = dailyReportRows(bytes, parsed.records[0]);
    assert.equal(normal.length, 39);
    assert.equal(normal[0].content, 'CE');
    assert.equal(normal[1].content, '01352925');
    assert.equal(normal[4].content, '09352925');
    assert.equal(normal[3].detail, '2026年11月17日 08時01分');
    assert.equal(normal[6].detail, '2026年11月17日 08時09分');
    assert.equal(normal[7].content, '02');
    assert.equal(normal[8].content, '00001234');
    assert.equal(normal[38].content.length, 168);
    assert.ok(normal[38].content.endsWith('91'));
    for (let selected = 1; selected <= count; selected++) {
      const rows = dailyReportRows(bytes, parsed.records[0], selected);
      assert.deepEqual(rows.filter((_, i) => i < 4 || i > 6), normal.filter((_, i) => i < 4 || i > 6));
      assert.equal(rows[4].name, `立寄${selected}:経度`);
      assert.equal(rows[4].content, `0${selected + 1}352925`);
      assert.equal(rows[5].content, `34400${selected + 1}`);
      assert.equal(rows[6].content, `171126080${selected + 1}`);
      assert.equal(rows[6].detail, `2026年11月17日 08時0${selected + 1}分`);
    }
    assert.throws(() => dailyReportRows(bytes, parsed.records[0], count + 1), /表示位置/);
  }
});

test('passenger details show male and female counts with all stop counts', () => {
  for (const stops of [0, 1, 2, 3]) {
    for (const [raw, expected] of [
      ['00', '男0女0'], ['23', '男2女3'], ['10', '男1女0'],
      ['09', '男0女9'], ['99', '男9女9'], ['AF', '人数不正'],
    ]) {
      const entry = record(stops);
      entry[1 + (2 + stops) * 12] = parseInt(raw, 16);
      const bytes = file([entry]);
      const original = bytes.slice();
      const parsed = parseDailyReport(bytes);
      for (let selected = 0; selected <= stops; selected++) {
        const row = dailyReportRows(bytes, parsed.records[0], selected).find(row => row.name === '人数');
        assert.equal(row.content, raw);
        assert.equal(row.detail, expected);
      }
      assert.deepEqual(bytes, original);
    }
  }
});

test('currency details format only the requested fields and preserve raw contents across stops', () => {
  const indices = [8, 9, 10, 14, 16, 17, 18, 19, 20, 21, 22, 25, 26, 30];
  assert.deepEqual(report.dailyReportFields.flatMap((field, i) => field.format === 'currency' ? [i] : []), indices);
  for (const stops of [0, 1, 2, 3]) {
    for (const [digits, expected] of [
      ['000000', '0円'], ['000001', '1円'], ['000999', '999円'],
      ['001000', '1,000円'], ['002700', '2,700円'], ['999999', '999,999円'],
      ['00000A', '金額不正'],
    ]) {
      const entry = record(stops);
      const contents = new Map();
      for (const index of indices) {
        const field = report.dailyReportFields[index];
        const raw = digits.padStart(field.size * 2, '0');
        const offset = report.dailyReportFields.slice(0, index).reduce((sum, item) => sum + item.size, 0)
          + stops * report.dailyReportStopLength;
        entry.set(Buffer.from(raw, 'hex'), offset);
        contents.set(index, raw);
      }
      const bytes = file([entry]);
      const original = bytes.slice();
      const parsed = parseDailyReport(bytes);
      for (let selected = 0; selected <= stops; selected++) {
        const rows = dailyReportRows(bytes, parsed.records[0], selected);
        for (const index of indices) {
          assert.equal(rows[index].content, contents.get(index));
          assert.equal(rows[index].detail, expected, rows[index].name);
        }
        assert.ok(rows.filter(row => !row.format).every(row => row.detail === ''));
      }
      assert.deepEqual(bytes, original);
    }
  }
});

test('coordinate details decode boarding, alighting and stops without changing raw contents', () => {
  for (const status of ['1', '0']) {
    const entry = record(3);
    const longitude = `${status}1352925`;
    for (let pointIndex = 0; pointIndex < 5; pointIndex++) {
      entry.set(Buffer.from(longitude + '344015', 'hex'), 1 + pointIndex * 12);
    }
    const bytes = file([entry]);
    const original = bytes.slice();
    const parsed = parseDailyReport(bytes);
    for (const selected of [0, 1, 2, 3]) {
      const rows = dailyReportRows(bytes, parsed.records[0], selected);
      for (const index of [1, 4]) {
        assert.equal(rows[index].content, longitude);
        assert.equal(rows[index].detail, `135度29分25秒${status === '0' ? '(未測位)' : ''}`);
      }
      for (const index of [2, 5]) {
        assert.equal(rows[index].content, '344015');
        assert.equal(rows[index].detail, '34度40分15秒');
      }
    }
    assert.deepEqual(bytes, original);
  }
  for (const [longitude, latitude, expectedLongitude, expectedLatitude] of [
    ['10000000', '000000', '0度00分00秒', '0度00分00秒'],
    ['01352925', '344015', '135度29分25秒(未測位)', '34度40分15秒'],
    ['1135292A', '34401A', '座標不正', '座標不正'],
    ['FFFFFFFF', 'FFFFFF', '座標不正', '座標不正'],
    ['21352925', '344015', '座標不正', '34度40分15秒'],
  ]) {
    const entry = record();
    entry.set(Buffer.from(longitude + latitude, 'hex'), 1);
    const bytes = file([entry]);
    const rows = dailyReportRows(bytes, parseDailyReport(bytes).records[0]);
    assert.equal(rows[1].content, longitude);
    assert.equal(rows[1].detail, expectedLongitude);
    assert.equal(rows[2].content, latitude);
    assert.equal(rows[2].detail, expectedLatitude);
  }
});

test('date details validate BCD, calendar days and time without changing the raw contents', () => {
  for (const [raw, expected] of [
    ['1711260825', '2026年11月17日 08時25分'],
    ['2902242359', '2024年02月29日 23時59分'],
    ['0101000000', '2000年01月01日 00時00分'],
    ['3112992359', '2099年12月31日 23時59分'],
    ['2902251200', '日時不正'], ['3104261200', '日時不正'],
    ['0011260825', '日時不正'], ['1713260825', '日時不正'],
    ['1711262400', '日時不正'], ['1711260860', '日時不正'],
    ['1A11260825', '日時不正'], ['FFFFFFFFFF', '日時不正'], ['0000000000', '日時不正'],
  ]) {
    const entry = record();
    entry.set(Buffer.from(raw, 'hex'), 8);
    const bytes = file([entry]);
    const rows = dailyReportRows(bytes, parseDailyReport(bytes).records[0]);
    assert.equal(rows[3].detail, expected, raw);
    assert.equal(rows[3].content, raw);
    assert.ok(rows.filter(row => !row.format).every(row => row.detail === ''));
  }
  assert.ok(dailyReportRows(new Uint8Array()).every(row => row.detail === ''));
});

test('payment details use the confirmed hexadecimal codes and stay aligned with all stop counts', () => {
  for (const stops of [0, 1, 2, 3]) {
    for (const [code, expected] of [
      ['01', '現収'], ['09', '合計押無し'], ['11', '回送（メータ操作）'],
      ['19', '置換（メータ操作）'], ['20', '出庫'], ['21', '入庫'],
      ['27', '待機（メータ操作）'], ['28', '貸切（メータ操作）'],
      ['0A', '迎車キャンセル'], ['6F', '交通系IC（スイカ・パスモ）決済'],
      ['E4', 'ネット決済＋現金＋チケット'], ['FF', '未定義'],
    ]) {
      const entry = record(stops);
      // CE + 乗車/立寄/降車 + 人数1 + 料金4 + メータ外料金3 + 現金3。
      entry[36 + stops * 12] = parseInt(code, 16);
      const bytes = file([entry]);
      const parsed = parseDailyReport(bytes);
      for (let selected = 0; selected <= stops; selected++) {
        const rows = dailyReportRows(bytes, parsed.records[0], selected);
        assert.equal(rows[11].name, '■支払区分');
        assert.equal(rows[11].content, code);
        assert.equal(rows[11].detail, expected);
      }
    }
  }
});

test('CE inside ordinary data and checksum values are not used as arbitrary record separators', () => {
  const first = record(2);
  first[40] = 0xce;
  const bytes = file([first, record()], [0xfc, 0xff]);
  const parsed = parseDailyReport(bytes);
  assert.equal(parsed.records.length, 2);
  assert.equal(parsed.records[0].length, 225);
  assert.equal(parsed.checksum, 'FCFF');
  assert.deepEqual(parsed.warnings, []);
  assert.equal(parseDailyReport(file([record()], [0xce, 0x08])).checksum, 'CE08');
});

test('ambiguous boundaries, truncated records and an unknown footer stop without fabricating records', () => {
  const ambiguous = file([record(3), record()]);
  ambiguous[3 + 201] = 0xce;
  assert.equal(parseDailyReport(ambiguous).records.length, 0);
  assert.match(parseDailyReport(ambiguous).warnings[0], /複数/);
  const partial = file([record(), record().subarray(0, 80)]);
  assert.equal(parseDailyReport(partial).records.length, 1);
  assert.ok(parseDailyReport(partial).warnings.length);
  const unknownFooter = file([record()], [1, 2, 3, 4]);
  assert.equal(parseDailyReport(unknownFooter).records.length, 0);
  assert.match(parseDailyReport(unknownFooter).warnings[0], /確定できません/);
  assert.throws(() => parseDailyReport(new Uint8Array(2)), /短すぎ/);
  assert.throws(() => parseDailyReport(new Uint8Array(300)), /CEがありません/);
});

test('file end without a checksum is explicitly reported; grid contains only data fields', () => {
  const bytes = file([record(1)], [], 0);
  const parsed = parseDailyReport(bytes);
  assert.equal(parsed.records.length, 1);
  assert.equal(parsed.checksum, null);
  assert.match(parsed.warnings[0], /チェックサム領域がありません/);
  assert.equal(report.dailyReportBaseLength, 201);
  assert.ok(dailyReportRows(new Uint8Array()).every(row => row.content === ''));
});

function component(path, imports) {
  const { parse, compileScript } = require('@vue/compiler-sfc');
  const { descriptor } = parse(readFileSync(path, 'utf8'));
  const code = compileScript(descriptor, { id: path, inlineTemplate: true }).content;
  const exports = {};
  new Function('require', 'exports', ts.transpileModule(code, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText)(imports, exports);
  return exports.default;
}
const ArrowButton = component('src/components/ArrowButton.vue', require);
const gridResize = load('src/utils/gridColumnResize.ts');
const Grid = component('src/components/DailyReportGrid.vue', name =>
  name === './ArrowButton.vue' ? { default: ArrowButton } :
  name === '../utils/gridColumnResize' ? gridResize : require(name));

test('report grid keeps five columns and sequential numbers across stop changes', async () => {
  const { renderToString } = require('@vue/server-renderer');
  const bytes = file([record(3)]);
  const parsed = parseDailyReport(bytes);
  for (const stopIndex of [0, 1, 2, 3]) {
    const html = (await renderToString(vue.createSSRApp(Grid, {
      rows: dailyReportRows(bytes, parsed.records[0], stopIndex), stopIndex, stopCount: 3,
    }))).replace(/<!--[\s\S]*?-->/g, '');
    const rows = [...html.matchAll(/<tr\b[^>]*>(.*?)<\/tr>/g)].slice(1).map(match => match[1]);
    assert.equal(rows.length, 39);
    rows.forEach((row, i) => assert.ok(row.startsWith(`<td>${i + 1}</td>`)));
    assert.equal((html.match(/<th\b/g) || []).length, 5);
    rows.forEach((row, index) => {
      assert.equal((row.match(/<td\b/g) || []).length, 5);
      if (index === 3 || index === 6) assert.match(row, /2026年11月17日 08時0\d分<\/td>$/);
      else if (index === 7) assert.match(row, /男0女2<\/td>$/);
      else if (index === 8) assert.match(row, /1,234円<\/td>$/);
      else if (report.dailyReportFields[index].format === 'currency') assert.match(row, /0円<\/td>$/);
      else if (index === 11) assert.match(row, /カード決済<\/td>$/);
      else if ([1, 2, 4, 5].includes(index)) assert.match(row, /度\d{2}分\d{2}秒(?:\(未測位\))?<\/td>$/);
      else assert.match(row, /<td class=""><\/td>$/);
    });
    const buttons = [...html.matchAll(/<button\b[^>]*>/g)].map(match => match[0]);
    assert.equal(buttons.length, 2);
    assert.equal(buttons[0].includes('disabled'), stopIndex === 0);
    assert.equal(buttons[1].includes('disabled'), stopIndex === 3);
    assert.match(html, /aria-label="次の立寄を表示"/);
  }
});

function view(invoke, pro = true) {
  const source = readFileSync('src/pages/DailyReportView.vue', 'utf8')
    .match(/<script setup lang="ts">([\s\S]*?)<\/script>/)[1].replace(/^import .*;\r?$/gm, '');
  let mount;
  const bindings = { ...vue, ...report, ...map, invoke, initializeEdition: async () => {},
    features: vue.ref({ optionPanel: pro }), defineProps: () => ({ filename: 'FILE-AT.001' }),
    onMounted: fn => { mount = fn; }, console: { warn: () => {} },
  };
  const code = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const ui = new Function(...Object.keys(bindings), code + '\nreturn { report, rows, recordLabels, previousRows, selectedRecordIndex, loading, error, recordIndex, stopIndex, changeRecord, changeStop, mapDatum, mapState, mapNotice, mapError, mapOpening, openMap };')(...Object.values(bindings));
  return { ui, mount: () => mount() };
}

test('analysis view loads once, resets stops on sales navigation, and guards navigation bounds', async () => {
  const calls = [];
  const { ui, mount } = view(async (command, args) => {
    calls.push([command, args]);
    return Array.from(file([record(3), record()]));
  });
  ui.changeRecord(1);
  assert.equal(ui.recordIndex.value, 0);
  await mount();
  ui.changeStop(3);
  assert.equal(ui.rows.value[4].name, '立寄3:経度');
  ui.changeRecord(1);
  assert.equal(ui.stopIndex.value, 0);
  assert.equal(ui.rows.value[4].name, '降車:経度');
  ui.changeStop(1);
  assert.equal(ui.stopIndex.value, 0);
  ui.changeRecord(2);
  assert.equal(ui.recordIndex.value, 1);
  ui.changeRecord(0);
  ui.changeRecord(-1);
  assert.equal(ui.recordIndex.value, 0);
  assert.deepEqual(calls, [['read_daily_report', { filename: 'FILE-AT.001' }]]);
});

test('lite never reads reports, and read failures leave a blank grid with an error', async () => {
  let calls = 0;
  const lite = view(async () => { calls++; }, false);
  await lite.mount();
  assert.equal(calls, 0);
  assert.match(lite.ui.error.value, /プロ版専用/);
  const failed = view(async () => { throw new Error('missing file'); });
  await failed.mount();
  assert.match(failed.ui.error.value, /missing file/);
  assert.equal(failed.ui.loading.value, false);
  assert.ok(failed.ui.rows.value.every(row => !row.content));
});

test('navigation retains the immediately previous display and ignores invalid or unchanged targets', async () => {
  const { ui, mount } = view(async () => Array.from(file([record(3), record()])));
  await mount();
  assert.deepEqual(ui.previousRows.value, []);
  let before = ui.rows.value;
  for (const stop of [1, 2, 1, 0, 3]) {
    ui.changeStop(stop);
    assert.deepEqual(ui.previousRows.value, before);
    before = ui.rows.value;
  }
  ui.changeRecord(1);
  assert.deepEqual(ui.previousRows.value, before);
  const snapshot = ui.previousRows.value;
  ui.changeRecord(1);
  ui.changeRecord(2);
  ui.changeStop(1);
  ui.changeStop(0);
  assert.equal(ui.previousRows.value, snapshot);
  before = ui.rows.value;
  ui.changeRecord(0);
  assert.deepEqual(ui.previousRows.value, before);
});

test('grid highlights changed cells by field identity, including blank values and duplicate names', async () => {
  const { renderToString } = require('@vue/server-renderer');
  const bytes = file([record(2)]);
  const parsed = parseDailyReport(bytes);
  const previousRows = dailyReportRows(bytes, parsed.records[0]);
  const rows = dailyReportRows(bytes, parsed.records[0], 1);
  const render = async props => (await renderToString(vue.createSSRApp(Grid, {
    rows, stopIndex: 1, stopCount: 2, ...props,
  }))).replace(/<!--[\s\S]*?-->/g, '');
  assert.doesNotMatch(await render({}), /class="changed-cell"/);
  let html = await render({ previousRows });
  assert.equal((html.match(/class="changed-cell"/g) || []).length, 6);
  assert.ok(html.includes(`変更前：${previousRows[4].content}\n現在：${rows[4].content}`));
  // 重複する「その他1」の片方だけ変更し、表示順を入れ替えても識別する。
  rows[12] = { ...rows[12], content: 'ABCDEF', detail: '追加の詳細' };
  previousRows[13] = { ...previousRows[13], detail: '前の詳細' };
  html = await render({ rows: [...rows].reverse(), previousRows });
  assert.equal((html.match(/class="changed-cell"/g) || []).length, 9);
  assert.ok(html.includes('変更前：（空欄）\n現在：追加の詳細'));
  assert.ok(html.includes('変更前：前の詳細\n現在：（空欄）'));
  html = await render({ previousRows: rows });
  assert.doesNotMatch(html, /class="changed-cell"/);
});

test('sale options show zero-suppressed fares and payment details for every stop count, including unknown codes', async () => {
  const codes = [0x01, 0x6f, 0x02, 0xfe];
  const fares = ['00010110', '00000000', '12345678', '00000001'];
  const fareOffset = report.dailyReportFields.slice(0, 8).reduce((sum, field) => sum + field.size, 0);
  const paymentOffset = report.dailyReportFields.slice(0, 11).reduce((sum, field) => sum + field.size, 0);
  const entries = codes.map((code, stops) => {
    const entry = record(stops);
    entry.set(Buffer.from(fares[stops], 'hex'), fareOffset + stops * report.dailyReportStopLength);
    entry[paymentOffset + stops * report.dailyReportStopLength] = code;
    return entry;
  });
  const { ui, mount } = view(async () => Array.from(file(entries)));
  assert.deepEqual(ui.recordLabels.value, []);
  await mount();
  assert.deepEqual(ui.recordLabels.value, [
    '1 (10110) 01 現収', '2 (0) 6F 交通系IC（スイカ・パスモ）決済', '3 (12345678) 02 未収／チケット', '4 (1) FE 未定義',
  ]);
  ui.changeRecord(1);
  ui.changeStop(1);
  const payment = ui.rows.value.find(row => row.format === 'payment');
  assert.equal(ui.recordLabels.value[1], `2 (0) ${payment.content} ${payment.detail}`);
  assert.equal(ui.rows.value.find(row => row.name === '料金').content, '00000000');
  assert.equal(ui.selectedRecordIndex.value, 1);
});

test('selecting the 99th sale compares against the first sale and stays synchronized with arrows', async () => {
  const records = Array.from({ length: 100 }, () => record(1));
  records[98][25 + report.dailyReportStopLength] = 7; // 人数
  const paymentOffset = report.dailyReportFields.slice(0, 11).reduce((sum, field) => sum + field.size, 0);
  records[98][paymentOffset + report.dailyReportStopLength] = 1; // 支払区分：現収
  const { ui, mount } = view(async () => Array.from(file(records)));
  ui.selectedRecordIndex.value = 98;
  assert.equal(ui.recordIndex.value, 0); // 読込中は移動しない。
  await mount();
  const first = ui.rows.value;
  ui.selectedRecordIndex.value = 98;
  assert.equal(ui.recordIndex.value, 98);
  assert.equal(ui.stopIndex.value, 0);
  assert.deepEqual(ui.previousRows.value, first);
  assert.equal(ui.rows.value[7].content, '07');
  const { renderToString } = require('@vue/server-renderer');
  const html = await renderToString(vue.createSSRApp(Grid, {
    rows: ui.rows.value, previousRows: ui.previousRows.value, stopIndex: 0, stopCount: 1,
  }));
  assert.equal((html.match(/class="changed-cell"/g) || []).length, 4);
  assert.ok(html.includes('変更前：男0女2\n現在：男0女7'));
  assert.ok(html.includes('変更前：カード決済\n現在：現収'));
  const selected = ui.rows.value;
  ui.selectedRecordIndex.value = 98;
  assert.deepEqual(ui.previousRows.value, first); // 同じ番号では強調を保持。
  ui.changeRecord(99);
  assert.equal(ui.selectedRecordIndex.value, 99);
  assert.deepEqual(ui.previousRows.value, selected);
  ui.changeStop(1);
  const stop = ui.rows.value;
  ui.selectedRecordIndex.value = 0;
  assert.equal(ui.stopIndex.value, 0);
  assert.deepEqual(ui.previousRows.value, stop);
  const empty = view(async () => { throw new Error('missing'); });
  await empty.mount();
  empty.ui.selectedRecordIndex.value = 98;
  assert.equal(empty.ui.recordIndex.value, 0);
});

function mapRecord(stops = 0) {
  const entry = record(stops);
  for (let index = 0; index < stops + 2; index++) {
    entry.set(Buffer.from('11352925344015', 'hex'), 1 + index * 12);
    entry[7 + index * 12] += index;
  }
  return entry;
}

test('map routes include every stop in stored order and retain unpositioned coordinates', () => {
  for (let stops = 0; stops <= 3; stops++) {
    const entry = mapRecord(stops);
    entry[1] = 0x01;
    const bytes = file([entry]);
    const original = bytes.slice();
    const parsed = parseDailyReport(bytes);
    const route = map.dailyReportMapRoute(bytes, parsed.records[0], 'world');
    assert.equal(route.points.length, stops + 2);
    assert.deepEqual(route.unpositioned, ['乗車']);
    route.points.forEach((point, index) => {
      assert.ok(Math.abs(point.longitude - 135.49027777777778) < 1e-10);
      assert.ok(Math.abs(point.latitude - (34 + 40 / 60 + (15 + index) / 3600)) < 1e-10);
    });
    assert.deepEqual(bytes, original);
  }
});

test('Japanese datum uses the documented approximate conversion and rejects invalid coordinates', () => {
  const entry = mapRecord();
  entry.set(Buffer.from('11350000350000', 'hex'), 1);
  const bytes = file([entry]);
  const parsed = parseDailyReport(bytes);
  const route = map.dailyReportMapRoute(bytes, parsed.records[0], 'tokyo');
  assert.ok(Math.abs(route.points[0].latitude - 35.00321609) < 1e-10);
  assert.ok(Math.abs(route.points[0].longitude - 134.997217865) < 1e-10);
  assert.throws(() => map.dailyReportMapRoute(bytes, parsed.records[0], 'unknown'), /測地系/);
  for (const [longitude, latitude] of [
    ['FFFFFFFF', '344015'], ['21352925', '344015'], ['11356025', '344015'],
    ['11352960', '344015'], ['11800001', '344015'], ['11352925', '900001'],
    ['11352925', '346015'], ['11352925', '344060'], ['11352925', '34401A'],
  ]) {
    const invalid = mapRecord(3);
    invalid.set(Buffer.from(longitude + latitude, 'hex'), 1 + 2 * 12);
    const data = file([invalid]);
    assert.throws(() => map.dailyReportMapRoute(data, parseDailyReport(data).records[0], 'world'), /立寄2/);
  }
});

test('MAP opens the current sale on demand, preserves comparisons and reports failures', async () => {
  const calls = [];
  let fail = false;
  let complete;
  const { ui, mount } = view(async (command, args) => {
    if (command === 'read_daily_report') return Array.from(file([mapRecord(3), mapRecord()]));
    calls.push([command, args]);
    if (fail) throw new Error('browser unavailable');
    await new Promise(resolve => { complete = resolve; });
  });
  await ui.openMap();
  assert.equal(calls.length, 0);
  await mount();
  assert.equal(ui.mapDatum.value, 'tokyo');
  ui.changeStop(2);
  const previous = ui.previousRows.value;
  const opening = ui.openMap();
  assert.equal(ui.mapOpening.value, true);
  await ui.openMap();
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], 'open_daily_report_map');
  assert.equal(calls[0][1].points.length, 5);
  assert.equal(ui.previousRows.value, previous);
  complete();
  await opening;
  assert.equal(ui.mapOpening.value, false);
  ui.mapDatum.value = 'tokyo';
  ui.changeRecord(1);
  assert.equal(calls.length, 1); // 営業変更だけではブラウザーを開かない。
  assert.equal(ui.mapDatum.value, 'tokyo');
  fail = true;
  await ui.openMap();
  assert.equal(calls[1][1].points.length, 2);
  assert.match(ui.mapError.value, /browser unavailable/);
  assert.equal(ui.mapOpening.value, false);
  const invalid = view(async () => Array.from(file([record(3)])));
  await invalid.mount();
  assert.equal(invalid.ui.mapState.value.route, null);
  assert.match(invalid.ui.mapState.value.error, /範囲外/);
  await invalid.ui.openMap();
});


test('datum follows initial load and both sale navigation controls', async () => {
  function entry(code) {
    const data = mapRecord(1);
    const fieldIndex = report.dailyReportFields.findIndex(field => field.name === '\u6e2c\u5730\u7cfb');
    const offset = report.dailyReportFields.slice(0, fieldIndex).reduce((sum, field) => sum + field.size, 0);
    data[offset + report.dailyReportStopLength] = code;
    return data;
  }
  const calls = [];
  const { ui, mount } = view(async command => {
    calls.push(command);
    return Array.from(file([entry(0), entry(1), entry(0xff)]));
  });
  await mount();
  assert.equal(ui.mapDatum.value, 'tokyo');
  ui.mapDatum.value = 'world';
  ui.changeStop(1);
  assert.equal(ui.mapDatum.value, 'world');
  ui.changeRecord(1);
  assert.equal(ui.mapDatum.value, 'world');
  ui.changeRecord(0);
  assert.equal(ui.mapDatum.value, 'tokyo');
  ui.selectedRecordIndex.value = 1;
  assert.equal(ui.mapDatum.value, 'world');
  ui.selectedRecordIndex.value = 0;
  assert.equal(ui.mapDatum.value, 'tokyo');
  ui.selectedRecordIndex.value = 2;
  assert.equal(ui.mapDatum.value, 'world');
  assert.deepEqual(calls, ['read_daily_report']);
});
