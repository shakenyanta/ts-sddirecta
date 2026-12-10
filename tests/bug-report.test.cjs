const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { test } = require('node:test');
const ts = require('typescript');

function reportView(invoke, readHistory = () => null) {
  const source = readFileSync('src/components/BugReport.vue', 'utf8').match(/<script setup lang="ts">([\s\S]*?)<\/script>/)[1].replace(/^import .*;\r?$/gm, '');
  const notices = [];
  let unmount;
  const props = { disabled: false, folder: 'C:\\shared', messages: '14:30 エラー' };
  const history = {};
  new Function('exports', ts.transpileModule(readFileSync('src/utils/dropHistoryState.ts', 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText)(history);
  const bindings = { invoke, collectDropHistoryDiagnostics: () => history.collectDropHistoryDiagnostics(readHistory), defineProps: () => props, defineEmits: () => (...args) => notices.push(args), defineExpose: () => {},
    ref: value => ({ value }), nextTick: async () => {}, onMounted: () => {}, onUnmounted: fn => { unmount = fn; } };
  const js = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;
  const api = new Function(...Object.keys(bindings), js + '\nreturn {dialog,preview,description,category,capturing,sending,pending,error,result,retryNotice,open,close,send,retry};')(...Object.values(bindings));
  api.dialog.value = { open: false, showModal() { this.open = true; }, close() { this.open = false; }, querySelector() { return null; } };
  return { ...api, props, notices, unmount: () => unmount() };
}

test('report captures before opening and submits with no image exclusion option', async () => {
  const calls = [];
  let ui;
  ui = reportView(async (command, args) => {
    calls.push({ command, args });
    if (command === 'capture_report_preview') {
      assert.equal(ui.dialog.value.open, false);
      return { token: 'capture-id', captured: true, error: null };
    }
    if (command === 'get_reporting_status') return { pending: 0 };
    if (command === 'submit_bug_report') return { id: 'report-id', sent: true, local_path: 'local', destination: 'shared' };
  });
  await ui.open();
  assert.equal(ui.dialog.value.open, true);
  assert.equal(ui.preview.value.captured, true);
  ui.description.value = '症状と操作手順';
  await ui.send();
  const submission = calls.find(c => c.command === 'submit_bug_report');
  assert.deepEqual(submission.args, { token: 'capture-id', description: '症状と操作手順', screenMessages: '14:30 エラー', category: 'bug',
    historyDiagnostics: { status: 'missing', version: null, entry_count: null, error: null } });
  assert.equal(ui.result.value.sent, true);
  ui.close();
  assert.equal(ui.dialog.value.open, false);
});

test('empty or whitespace-only descriptions can be submitted with the collected evidence', async () => {
  for (const description of ['', '   ']) {
    let submitted;
    const ui = reportView(async (command, args) => {
      if (command === 'capture_report_preview') return { token: 'id', captured: true, error: null };
      if (command === 'get_reporting_status') return { pending: 0 };
      if (command === 'submit_bug_report') { submitted = args; return { id: 'report', sent: true }; }
    });
    await ui.open(); ui.description.value = description;
    await ui.send();
    assert.equal(submitted.description, description);
    assert.equal('includeImage' in submitted, false);
    assert.equal(submitted.screenMessages, '14:30 エラー');
    assert.equal(ui.result.value.sent, true);
  }
});

test('report attaches only history diagnostics captured when opening, including read failures', async () => {
  for (const unreadable of [false, true]) {
    let submitted;
    let raw = JSON.stringify({ version: 1, entries: [{
      id: '00000000-0000-4000-8000-000000000001', droppedAt: 1000, paths: ['private\0path'],
    }] });
    const ui = reportView(async (command, args) => {
      if (command === 'capture_report_preview') return { token: 'id', captured: true, error: null };
      if (command === 'get_reporting_status') return { pending: 0 };
      if (command === 'submit_bug_report') { submitted = args; return { id: 'report', sent: true }; }
    }, () => { if (unreadable) throw Error('private storage error'); return raw; });
    await ui.open();
    raw = null;
    await ui.send();
    assert.deepEqual(submitted.historyDiagnostics, unreadable
      ? { status: 'unavailable', version: null, entry_count: null, error: '履歴の保存領域を読み取れません' }
      : { status: 'invalid', version: 1, entry_count: 1, error: '履歴1件目: pathsの1番目にNUL文字が含まれています' });
    assert.equal(JSON.stringify(submitted.historyDiagnostics).includes('private'), false);
  }
});

test('request and other reports require content and preserve category when submitting', async () => {
  for (const category of ['request', 'other']) {
    const submissions = [];
    const ui = reportView(async (command, args) => {
      if (command === 'capture_report_preview') return { token: 'id', captured: true, error: null };
      if (command === 'get_reporting_status') return { pending: 0 };
      if (command === 'submit_bug_report') { submissions.push(args); return { id: 'report', sent: true }; }
    });
    await ui.open();
    assert.equal(ui.category.value, 'bug');
    ui.category.value = category;
    for (const content of ['', '  \n\t　']) {
      ui.description.value = content;
      await ui.send();
      assert.equal(submissions.length, 0);
      assert.match(ui.error.value, /内容を入力/);
      assert.equal(ui.sending.value, false);
    }
    ui.description.value = '改善してほしい内容';
    await ui.send();
    assert.equal(submissions.length, 1);
    assert.equal(submissions[0].category, category);
    ui.close();
    await ui.open();
    assert.equal(ui.category.value, 'bug');
    assert.equal(ui.description.value, '');
  }
});

test('failed transfer retains the report and its captured image for retry', async () => {
  let sent = false;
  const ui = reportView(async command => {
    if (command === 'capture_report_preview') return { token: 'id', captured: true, error: null };
    if (command === 'get_reporting_status') return { pending: sent ? 0 : 1 };
    if (command === 'submit_bug_report') return { id: 'report', sent: false, local_path: 'local', error: 'offline' };
    if (command === 'retry_bug_reports') { sent = true; return [{ id: 'report', sent: true, destination: 'shared' }]; }
  });
  await ui.open();
  ui.description.value = '不具合の報告';
  await ui.send();
  assert.equal(ui.result.value.local_path, 'local');
  assert.equal(ui.pending.value, 1);
  await ui.retry();
  assert.equal(ui.result.value.sent, true);
  assert.equal(ui.pending.value, 0);
});

test('cancel never submits, busy controls prevent duplicate sends, and local failures preserve the draft', async () => {
  let submissions = 0, release;
  const waiting = new Promise(resolve => { release = resolve; });
  const ui = reportView(async command => {
    if (command === 'capture_report_preview') return { token: 'id', captured: true, error: null };
    if (command === 'get_reporting_status') return { pending: 0 };
    if (command === 'submit_bug_report') { submissions++; await waiting; throw Error('local disk full'); }
  });
  await ui.open(); ui.close();
  assert.equal(submissions, 0);
  await ui.open(); ui.description.value = '説明を保持';
  const sending = ui.send();
  await ui.send(); ui.close();
  assert.equal(submissions, 1); assert.equal(ui.dialog.value.open, true);
  release(); await sending;
  assert.match(ui.error.value, /local disk full/);
  assert.equal(ui.description.value, '説明を保持');
  assert.equal(ui.preview.value.token, 'id');
});


test('failed capture prevents submission even when send is called directly', async () => {
  let submissions = 0;
  const ui = reportView(async command => {
    if (command === 'capture_report_preview') return { token: 'failed', captured: false, error: 'capture failed' };
    if (command === 'get_reporting_status') return { pending: 0 };
    if (command === 'submit_bug_report') submissions++;
  });
  await ui.open();
  ui.description.value = '症状と操作手順';
  await ui.send();
  assert.equal(submissions, 0);
  assert.equal(ui.result.value, null);
  assert.equal(ui.dialog.value.open, true);
  ui.close();
  assert.equal(ui.preview.value, null);
});
