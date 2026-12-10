const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { test } = require('node:test');
const ts = require('typescript');

function monitorView(invoke) {
  const source = readFileSync('src/components/ReportMonitor.vue', 'utf8').match(/<script setup lang="ts">([\s\S]*?)<\/script>/)[1].replace(/^import .*;\r?$/gm, '');
  const timers = new Map();
  let sequence = 0, mount, unmount, changed;
  const props = { folder: 'C:\\shared', intervalMinutes: 1, disabled: false };
  const bindings = {
    invoke, defineProps: () => props, defineExpose: () => {}, ref: value => ({ value }),
    computed: getter => ({ get value() { return getter(); } }),
    onMounted: fn => { mount = fn; }, onUnmounted: fn => { unmount = fn; },
    watch: (_, fn) => { changed = fn; },
    setTimeout: (fn, ms) => { const id = ++sequence; timers.set(id, { fn, ms }); return id; },
    clearTimeout: id => timers.delete(id),
  };
  const js = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;
  const api = new Function(...Object.keys(bindings), js + '\nreturn {rows, unread, busy, error, checked, refresh, toggleRead};')(...Object.values(bindings));
  return { ...api, props, timers, mount: () => mount(), unmount: () => unmount(),
    change: (folder, interval) => {
      const previous = [props.folder, props.intervalMinutes];
      props.folder = folder; props.intervalMinutes = interval;
      changed([folder, interval], previous);
    },
  };
}
const flush = () => new Promise(resolve => setImmediate(resolve));
const row = () => ({ key: 'report-id', pc: 'PC01', category: 'bug', created_at: '2026/12/10 12:00:00', read: false });

test('monitor starts immediately and reschedules each interval without overlapping requests', async () => {
  let calls = 0, complete;
  const ui = monitorView(async () => { calls++; return new Promise(resolve => { complete = resolve; }); });
  ui.mount();
  assert.equal(calls, 1);
  await ui.refresh();
  assert.equal(calls, 1);
  complete([row()]); await flush();
  assert.equal(ui.unread.value, 1);
  assert.deepEqual([...ui.timers.values()].map(t => t.ms), [60_000]);
  for (const interval of [10, 60, 1440]) {
    ui.change(ui.props.folder, interval);
    assert.deepEqual([...ui.timers.values()].map(t => t.ms), [interval * 60_000]);
  }
  const scheduled = [...ui.timers.values()][0]; ui.timers.clear(); scheduled.fn();
  assert.equal(calls, 2);
  const waiting = [...ui.timers.values()].find(t => t.ms === 8000); waiting.fn();
  assert.match(ui.error.value, /時間がかかっています/);
  assert.equal(ui.unread.value, 1);
  await ui.refresh(); assert.equal(calls, 2);
  ui.unmount(); complete([]); await flush();
  assert.equal(ui.unread.value, 1);
  assert.equal(ui.timers.size, 0);
});

test('scan failure retains rows, recovers, and only marks read after a successful local save', async () => {
  let offline = false, saveFails = true;
  const ui = monitorView(async command => {
    if (command === 'scan_reports') { if (offline) throw Error('offline'); return [row()]; }
    if (saveFails) throw Error('disk full');
  });
  ui.mount(); await flush();
  offline = true; await ui.refresh();
  assert.equal(ui.unread.value, 1); assert.match(ui.error.value, /offline/);
  offline = false; await ui.refresh(); assert.equal(ui.error.value, '');
  await ui.toggleRead(ui.rows.value[0]);
  assert.equal(ui.unread.value, 1); assert.match(ui.error.value, /disk full/);
  saveFails = false; await ui.toggleRead(ui.rows.value[0]);
  assert.equal(ui.unread.value, 0);
  await ui.toggleRead(ui.rows.value[0]); assert.equal(ui.unread.value, 1);
  ui.unmount();
});

test('changing the share discards an in-flight result and refreshes the new share', async () => {
  let calls = 0, complete;
  const ui = monitorView(async () => {
    calls++;
    if (calls === 1) return new Promise(resolve => { complete = resolve; });
    return [];
  });
  ui.mount();
  ui.change('C:\\other-share', 10);
  assert.equal(calls, 1);
  complete([row()]); await flush();
  assert.equal(calls, 2); assert.equal(ui.unread.value, 0);
  assert.deepEqual([...ui.timers.values()].map(t => t.ms), [600_000]);
  ui.unmount();
});
