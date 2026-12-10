const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { test } = require('node:test');
const ts = require('typescript');
const bindings = {};
new Function('exports', ts.transpileModule(readFileSync('src/utils/dropHistoryState.ts', 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText)(bindings);
const { parseDropHistoryState, collectDropHistoryDiagnostics } = bindings;
const entry = { id: '00000000-0000-4000-8000-000000000001', droppedAt: 1794375128000,
  paths: ['C:\\案件 A\\FILE-AA.001', '\\\\server\\share\\FILE-BA.001'] };

test('history schema accepts empty history and preserves complete original records', () => {
  for (const entries of [[], [entry]]) {
    const state = { version: 1, entries };
    assert.deepEqual(parseDropHistoryState(JSON.stringify(state)), state);
  }
});

test('history schema rejects unsupported versions, duplicate IDs and invalid dates or paths', () => {
  for (const state of [null, {}, { version: 2, entries: [] }, { version: 1, entries: {} },
    { version: 1, entries: [entry, entry] }]) {
    assert.throws(() => parseDropHistoryState(JSON.stringify(state)));
  }
  for (const change of [{ id: 'bad' }, { droppedAt: null }, { droppedAt: -1 },
    { droppedAt: 8640000000000001 }, { droppedAt: 1.5 }, { paths: [] },
    { paths: [''] }, { paths: ['bad\0path'] }, { paths: [123] }, { paths: 'C:\\file' }]) {
    assert.throws(() => parseDropHistoryState(JSON.stringify({ version: 1, entries: [{ ...entry, ...change }] })));
  }
  assert.throws(() => parseDropHistoryState('{broken'));
});

test('history schema accepts legacy and boolean favorite states but rejects malformed favorites', () => {
  for (const favorite of [undefined, false, true]) {
    const state = { version: 1, entries: [{ ...entry, ...(favorite === undefined ? {} : { favorite }) }] };
    const parsed = parseDropHistoryState(JSON.stringify(state));
    assert.deepEqual(parsed, state);
    assert.equal(!!parsed.entries[0].favorite, favorite === true);
  }
  for (const favorite of [null, 0, 1, 'true', {}, []]) {
    assert.throws(() => parseDropHistoryState(JSON.stringify({ version: 1, entries: [{ ...entry, favorite }] })));
  }
});

test('history validation identifies record, field and reason without including stored values', () => {
  const second = { ...entry, id: '00000000-0000-4000-8000-000000000002' };
  for (const [change, reason] of [
    [{ id: 'private-invalid-id' }, 'idがUUID形式ではありません'],
    [{ id: entry.id }, 'idが前の履歴と重複しています'],
    [{ droppedAt: 1.5 }, 'droppedAtが安全な整数ではありません'],
    [{ droppedAt: -1 }, 'droppedAtが日時の有効範囲外です'],
    [{ favorite: 'private-invalid-favorite' }, 'favoriteが真偽値ではありません'],
    [{ paths: null }, 'pathsが配列ではありません'],
    [{ paths: [] }, 'pathsが空です'],
    [{ paths: ['C:\\private-path', 123] }, 'pathsの2番目が文字列ではありません'],
    [{ paths: ['C:\\private-path', ''] }, 'pathsの2番目が空です'],
    [{ paths: ['C:\\private-path', 'x'.repeat(32769)] }, 'pathsの2番目が32768文字を超えています'],
    [{ paths: ['C:\\private-path', 'private\0path'] }, 'pathsの2番目にNUL文字が含まれています'],
  ]) {
    assert.throws(() => parseDropHistoryState(JSON.stringify({ version: 1, entries: [entry, { ...second, ...change }] })),
      { message: `履歴2件目: ${reason}` });
  }
  for (const invalid of [null, [], 'private-record']) {
    assert.throws(() => parseDropHistoryState(JSON.stringify({ version: 1, entries: [entry, invalid] })),
      { message: '履歴2件目: レコードがオブジェクトではありません' });
  }
  assert.throws(() => parseDropHistoryState('{private-json'), { message: '履歴のJSON形式が不正です' });
  assert.throws(() => parseDropHistoryState('{"version":2}'), { message: '履歴のversionが1ではありません' });
  assert.throws(() => parseDropHistoryState('{"version":1,"entries":{}}'), { message: '履歴のentriesが配列ではありません' });
});

test('history diagnostics distinguish missing, valid, invalid and unreadable storage without exposing records', () => {
  for (const entries of [[], [entry]]) {
    assert.deepEqual(collectDropHistoryDiagnostics(() => JSON.stringify({ version: 1, entries })),
      { status: 'valid', version: 1, entry_count: entries.length, error: null });
  }
  assert.deepEqual(collectDropHistoryDiagnostics(() => null),
    { status: 'missing', version: null, entry_count: null, error: null });
  assert.deepEqual(collectDropHistoryDiagnostics(() => { throw Error('private-path'); }),
    { status: 'unavailable', version: null, entry_count: null, error: '履歴の保存領域を読み取れません' });
  for (const raw of ['{private-json', JSON.stringify({ version: 'private-version', entries: [entry] }),
    JSON.stringify({ version: 2, entries: [] }), JSON.stringify({ version: 1, entries: {} }),
    JSON.stringify({ version: 1, entries: [entry, { ...entry, paths: [] }] })]) {
    const diagnostic = collectDropHistoryDiagnostics(() => raw);
    assert.equal(diagnostic.status, 'invalid');
    assert.throws(() => parseDropHistoryState(raw), { message: diagnostic.error });
    assert.equal(JSON.stringify(diagnostic).includes('private'), false);
    assert.equal(JSON.stringify(diagnostic).includes(entry.id), false);
    assert.deepEqual(Object.keys(diagnostic), ['status', 'version', 'entry_count', 'error']);
  }
});
