const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { test } = require('node:test');
const ts = require('typescript');

function reportView(invoke) {
  const source = readFileSync('src/components/BugReport.vue', 'utf8').match(/<script setup lang="ts">([\s\S]*?)<\/script>/)[1].replace(/^import .*;\r?$/gm, '');
  const notices = [];
  let unmount;
  const props = { disabled: false, folder: 'C:\\shared', messages: '14:30 エラー' };
  const bindings = { invoke, defineProps: () => props, defineEmits: () => (...args) => notices.push(args), defineExpose: () => {},
    ref: value => ({ value }), nextTick: async () => {}, onMounted: () => {}, onUnmounted: fn => { unmount = fn; } };
  const js = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;
  const api = new Function(...Object.keys(bindings), js + '\nreturn {dialog,preview,description,includeImage,capturing,sending,pending,error,result,retryNotice,open,close,send,retry};')(...Object.values(bindings));
  api.dialog.value = { open: false, showModal() { this.open = true; }, close() { this.open = false; } };
  return { ...api, props, notices, unmount: () => unmount() };
}

test('report captures before opening, previews, excludes the image on request and submits once', async () => {
  const calls = [];
  let ui;
  ui = reportView(async (command, args) => {
    calls.push({ command, args });
    if (command === 'capture_report_preview') {
      assert.equal(ui.dialog.value.open, false);
      return { token: 'capture-id', image: 'data:image/png;base64,APP', error: null };
    }
    if (command === 'get_reporting_status') return { pending: 0 };
    if (command === 'submit_bug_report') return { id: 'report-id', sent: true, local_path: 'local', destination: 'shared' };
  });
  await ui.open();
  assert.equal(ui.dialog.value.open, true);
  assert.match(ui.preview.value.image, /APP/);
  ui.description.value = '症状と操作手順';
  ui.includeImage.value = false;
  await ui.send();
  const submission = calls.find(c => c.command === 'submit_bug_report');
  assert.deepEqual(submission.args, { token: 'capture-id', description: '症状と操作手順', includeImage: false, screenMessages: '14:30 エラー' });
  assert.equal(ui.result.value.sent, true);
  ui.close();
  assert.equal(ui.dialog.value.open, false);
});

test('failed capture still permits a text report and failed transfer retains the local result for retry', async () => {
  let sent = false;
  const ui = reportView(async command => {
    if (command === 'capture_report_preview') return { token: 'id', image: null, error: 'capture failed' };
    if (command === 'get_reporting_status') return { pending: sent ? 0 : 1 };
    if (command === 'submit_bug_report') return { id: 'report', sent: false, local_path: 'local', error: 'offline' };
    if (command === 'retry_bug_reports') { sent = true; return [{ id: 'report', sent: true, destination: 'shared' }]; }
  });
  await ui.open();
  assert.equal(ui.includeImage.value, false);
  ui.description.value = '画像なしで報告';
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
    if (command === 'capture_report_preview') return { token: 'id', image: null, error: 'capture failed' };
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
