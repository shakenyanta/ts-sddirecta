const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { test } = require('node:test');
const ts = require('typescript');

function transpile(source) {
  return ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;
}

function utility(path) {
  const exports = {};
  new Function('require', 'exports', transpile(readFileSync(path, 'utf8')))(require, exports);
  return exports;
}

class PasteTarget {
  constructor(editable = false) { this.isContentEditable = editable; }
  closest() { return this.formControl ? this : null; }
}

// Exercise the actual view setup with IPC/lifecycle boundaries replaced; no WebView or SD access.
function view(invoke, clock = performance, DateClass = Date, storage, optionPanel = true, clipboardWrite, initializeEdition = async () => {}, reportManagement = false, reactive = false) {
  const source = readFileSync('src/pages/HomeView.vue', 'utf8').match(/<script setup lang="ts">([\s\S]*?)<\/script>/)[1]
    .replace(/^import .*;\r?$/gm, '');
  let mount, unmount, listener, timer, copied, unlistened = false;
  const supportErrors = [];
  const dropReceipts = [];
  const eventListeners = new Map();
  const keyListeners = new Set();
  const pasteListeners = new Set();
  const document = { querySelector: () => null };
  const bindings = {
    initializeEdition,
    initializeReportManagement: async () => null,
    localStorage: storage ?? { getItem: () => null, setItem: () => {} },
    performance: clock,
    Date: DateClass,
    crypto: require('node:crypto').webcrypto,
    features: { get value() { const enabled = typeof optionPanel === 'function' ? optionPanel() : optionPanel; return { optionPanel: enabled, mapDetails: enabled, supportReports: enabled, reportManagement: enabled && reportManagement }; } },
    ref: reactive ? require('vue').ref : value => ({ value }),
    computed: reactive ? require('vue').computed : get => ({ get value() { return get(); } }),
    watch: reactive ? require('vue').watch : () => {},
    nextTick: reactive ? require('vue').nextTick : async () => {},
    onMounted: fn => { mount = fn; },
    onUnmounted: fn => { unmount = fn; },
    getCurrentWebview: () => ({ onDragDropEvent: async fn => { listener = fn; return () => { unlistened = true; }; } }),
    invoke: (command, args) => {
      if (command === 'get_reporting_status') return Promise.resolve({ folder: storage?.getItem('__reporting-folder') ?? String.raw`\\130.2.1.173\disk\保存ファイル\ソフト開発資料\ツール\ts-sddirecta`, pending: 0, local_folder: '' });
      if (command === 'set_reporting_folder') { storage?.setItem('__reporting-folder', args.folder); return Promise.resolve(); }
      if (command === 'record_support_error') { supportErrors.push(args.message); return Promise.resolve(); }
      if (command === 'record_drop_receipt') { dropReceipts.push(args); return Promise.resolve(); }
      if (command === 'get_sd_session') return Promise.resolve(null);
      if (['sd_session_restored', 'dismiss_sd_session'].includes(command)) return Promise.resolve();
      return invoke(command, args);
    },
    reportWebviewReady: async () => {},
    navigator: { clipboard: { writeText: clipboardWrite ?? (async text => { copied = text; }) } },
    HTMLElement: PasteTarget,
    document,
    listen: async (name, fn) => { eventListeners.set(name, fn); return () => eventListeners.delete(name); },
    window: {
      addEventListener: (name, fn) => { if (name === 'keydown') keyListeners.add(fn); if (name === 'paste') pasteListeners.add(fn); },
      removeEventListener: (name, fn) => { if (name === 'keydown') keyListeners.delete(fn); if (name === 'paste') pasteListeners.delete(fn); },
    },
    setInterval: fn => { timer = fn; return 1; },
    clearInterval: () => { timer = undefined; },
    ...utility('src/utils/sdDirectCsv.ts'),
    ...utility('src/utils/sourceAccess.ts'),
    ...utility('src/utils/executablePath.ts'),
    ...utility('src/utils/folderTreeState.ts'),
    ...utility('src/utils/dropHistoryState.ts'),
    ...utility('src/utils/historyPath.ts'),
    ...utility('src/utils/fileTimestamp.ts'),
    ...utility('src/utils/fileIconCache.ts'),
    ...utility('src/utils/fiveMFile.ts'),
    ...utility('src/utils/sdWrite.ts'),
    createLogScroller: getPanel => utility('src/utils/logScroll.ts').createLogScroller(getPanel, {
      request: () => 1, cancel: () => {}, reducedMotion: () => false,
    }),
  };
  const api = new Function(...Object.keys(bindings), transpile(source) + `
    return { resize, sdHeightRatio, menuHeight, resizeOptions, baseWidthRatio, appendMessage, initializeSource, refreshMatchedFiles, sourceDirectory, displayedDirectory, openFolder, openGridFile,
      selectFolder, selectedFolder, folderNodes, visibleFolders, toggleFolder, pathList, saveFolderState, restoreFolderState, dropHistory, historyRows, historyGroups, historyStorageError,
      selectRegisteredFolder, selectHistory, reopenHistory, selectedHistoryId, historyBusy, activeOptionTab, copyHistoryPath, toggleHistoryFavorite, deleteHistory,
      historyClearDialog, requestHistoryClear, cancelHistoryClear, confirmHistoryClear,
      logFolder, logFolderDraft, logFolderDialog, logFolderError, editLogFolder, cancelLogFolder, saveLogFolder,
      historyStorageBlocked, historyResetDialog, historyResetError, requestHistoryReset, cancelHistoryReset, confirmHistoryReset,
      historyPathRules, historyPathDraft, fixedHistoryPathDraft, historyPathDialog, historyPathError, displayHistoryPath, editHistoryPathRules, cancelHistoryPathRules, saveHistoryPathRules, restoreHistoryPathRules, closing,
      selectOptionTab, refreshOutputFiles, outputFiles, outputDirectory, outputError, outputLoading,
      generalFiles, directoryFilesLoading, directoryFilesError, refreshDirectoryFiles,
      optionTabs, registeredFolderTabs, registeredFiles, registeredFilesLoading, registeredFilesError, refreshRegisteredFiles, onRefreshKey,
      sdDirectDictionary, sdloadingDictionary, sdAddressRange, requiredSdCapacity, matchedFiles, writeFiles, optionFiles, canSdWrite, allFileCount, initializing, messages, pathError, uncheckedFiles, checkedWriteFiles, onFileCheckChanged,
      onSdWrite, onSdRead, onSplitFiveMFile, onSdFfInitialize, onSdFormat, startSdFormat, formatPlan, formatLabel, formatSimpleTest, formatStep, formatLabelValid, writeStage, canSdRead, popupTitle, statusLabel, closeWriteDialog, copyWriteLog, openDiagnosticLog, failureDetails, writeDialogOpen, writeLog, writing, pendingPlan, progress, percent, currentRun, transientNotice, operationStatus, operationDetail };
  `)(...Object.values(bindings));
  // Tests that call handlers without mounting model an already connected, idle view.
  api.writing.value = false;
  return { ...api, supportErrors, dropReceipts, mount: () => { api.writing.value = true; return mount(); }, unmount: () => unmount(),
    document,
    paste: (text, target = new PasteTarget(), defaultPrevented = false) => {
      const event = { target, defaultPrevented, clipboardData: { getData: type => type === 'text/plain' ? text : '' },
        preventDefault() { this.defaultPrevented = true; } };
      for (const fn of pasteListeners) fn(event);
      return event.defaultPrevented;
    },
    get dropReady() { return !!listener; },
    drop: paths => listener({ payload: { type: 'drop', paths } }),
    event: (name, payload) => eventListeners.get(name)?.({ payload }),
    key: (key, repeat = false) => {
      let prevented = false;
      for (const fn of keyListeners) fn({ key, repeat, preventDefault: () => { prevented = true; }, stopImmediatePropagation: () => {} });
      return prevented;
    },
    get hasTimer() { return !!timer; },
    tick: () => timer?.(), get unlistened() { return unlistened; }, get copied() { return copied; } };
}

// Compare log content independently of its display timestamp.
test('card capacity requirement uses the inclusive CSV end address and clears without a map', () => {
  const ui = view(async () => {});
  assert.equal(ui.requiredSdCapacity.value, 0);
  const { parseSdDirectCsv } = utility('src/utils/sdDirectCsv.ts');
  ui.sdAddressRange.value = parseSdDirectCsv('A,MAIN,078B0000,07BAFFFF\nE').addressRange;
  assert.equal(ui.requiredSdCapacity.value, 129695744);
  ui.sdAddressRange.value = parseSdDirectCsv('A,PARAM,0,1FF\nE').addressRange;
  assert.equal(ui.requiredSdCapacity.value, 512);
  ui.sdAddressRange.value = null;
  assert.equal(ui.requiredSdCapacity.value, 0);
});

function panelContents(ui) {
  return ui.messages.value.map(({ text, warning }) => warning ? { text, warning } : text);
}

function folderTabView(invoke, optionPanel = true) {
  const settings = JSON.stringify({ version: 1, rules: [
    { label: 'Apps', folder: 'C:\\app shortcuts', placement: 'tab' },
    { label: 'Tools', folder: 'C:\\tools', placement: 'tab' },
    { label: 'Menu', folder: 'C:\\menu', placement: 'menu' },
  ] });
  const ui = view(invoke, undefined, undefined, { getItem: () => settings, setItem() {} }, optionPanel,
    undefined, undefined, false, true);
  ui.restoreHistoryPathRules();
  return ui;
}

const settleFolderTab = () => new Promise(resolve => setImmediate(resolve));
const folderEntry = filename => ({ filename, metadata: { size: 1, modified_at: 1 } });

test('folder tabs list and open their own files while preserving explorer and SD state', async () => {
  const calls = [];
  const ui = folderTabView(async (command, args) => {
    calls.push([command, args]);
    if (command === 'list_directory_files') return [folderEntry('app.lnk')];
    if (command === 'list_file_icons') return { 'app.lnk': 'icon' };
  });
  ui.sourceDirectory.value = 'D:\\source';
  ui.selectedFolder.value = 'D:\\source\\selected';
  ui.folderNodes.value.set('D:\\source', { expanded: true });
  const beforeTree = JSON.stringify([...ui.folderNodes.value]);
  const beforeFiles = JSON.stringify(ui.writeFiles.value);
  assert.deepEqual(ui.optionTabs.value.slice(-2).map(tab => tab.label), ['Apps', 'Tools']);
  const tab = ui.registeredFolderTabs.value[0];
  assert.ok(!/\s/.test(tab.id));
  await ui.selectOptionTab(tab.id);
  await settleFolderTab();
  assert.equal(ui.registeredFiles.value[0].filename, 'app.lnk');
  assert.equal(ui.registeredFiles.value[0].icon, 'icon');
  await ui.openGridFile('app.lnk', false, false, true);
  assert.deepEqual(calls.find(([name]) => name === 'open_grid_file')[1], { directory: 'C:\\app shortcuts', filename: 'app.lnk' });
  assert.equal(ui.sourceDirectory.value, 'D:\\source');
  assert.equal(ui.selectedFolder.value, 'D:\\source\\selected');
  assert.equal(JSON.stringify([...ui.folderNodes.value]), beforeTree);
  assert.equal(JSON.stringify(ui.writeFiles.value), beforeFiles);
  await ui.selectOptionTab(tab.id);
  assert.equal(calls.filter(([name]) => name === 'list_directory_files').length, 2);
  ui.onRefreshKey({ key: 'F5', preventDefault() {} });
  await settleFolderTab();
  assert.equal(calls.filter(([name]) => name === 'list_directory_files').length, 3);
  assert.equal(ui.selectedFolder.value, 'D:\\source\\selected');
  assert.equal(JSON.stringify([...ui.folderNodes.value]), beforeTree);
});

test('folder tab switching discards late results and displays failures without changing source', async () => {
  let completeFirst;
  const ui = folderTabView(async (command, args) => {
    if (command === 'list_directory_files') {
      if (args.directory === 'C:\\app shortcuts') return new Promise(resolve => { completeFirst = resolve; });
      throw new Error('unavailable');
    }
  });
  ui.sourceDirectory.value = 'D:\\source';
  await ui.selectOptionTab(ui.registeredFolderTabs.value[0].id);
  await ui.selectOptionTab(ui.registeredFolderTabs.value[1].id);
  await settleFolderTab();
  completeFirst([folderEntry('old.lnk')]);
  await settleFolderTab();
  assert.equal(ui.registeredFiles.value.length, 0);
  assert.match(ui.registeredFilesError.value, /unavailable/);
  assert.equal(ui.registeredFilesLoading.value, false);
  assert.equal(ui.sourceDirectory.value, 'D:\\source');
  ui.fixedHistoryPathDraft.value = ui.historyPathRules.value.slice(0, 4).map(rule => ({ ...rule }));
  ui.historyPathDraft.value = [];
  ui.historyPathDialog.value = { open: true, close() {} };
  ui.saveHistoryPathRules();
  await settleFolderTab();
  assert.equal(ui.activeOptionTab.value, 'files');
});

test('lite edition never requests registered folder files', async () => {
  const calls = [];
  const ui = folderTabView(async command => { calls.push(command); }, false);
  await ui.selectOptionTab(ui.registeredFolderTabs.value[0].id);
  await settleFolderTab();
  assert.deepEqual(calls, []);
});

function outputMatch(files = ['FILE-BM.001']) {
  return { files, file_metadata: { 'FILE-BM.001': { size: 512, modified_at: 2000 } },
    individual_infos: { 'FILE-BM.001': { value: 'first', bm_parameter2: 'second' } },
    file_updates: { files: { 'FILE-BM.001': [
      { update_no: '01', update_ver: '123456_78', condition: '00', car_type: '01' },
      { update_no: '02', update_ver: '234567_89', condition: '01', car_type: '02' },
    ] }, warnings: [] }, warning_files: [], from_input: false, input_exists: false };
}

test('output tab uses exe/output and current CSV without replacing source or write targets', async () => {
  const calls = [];
  const ui = view(async (command, args) => {
    calls.push([command, args]);
    if (command === 'get_executable_directory') return 'C:\\app\\';
    if (command === 'find_output_files') return outputMatch();
    if (command === 'open_grid_file') return;
    throw new Error(command);
  });
  ui.sourceDirectory.value = 'D:\\selected';
  ui.sdDirectDictionary.value = utility('src/utils/sdDirectCsv.ts').parseSdDirectCsv('R,FILE-BM.001,0,1FF\nE').dictionary;
  await ui.selectOptionTab('output');
  assert.equal(ui.outputDirectory.value, 'C:\\app\\output');
  assert.deepEqual(calls[1], ['find_output_files', { filenames: ['FILE-BM.001'] }]);
  assert.deepEqual(ui.outputFiles.value.map(row => [row.individualInfo, row.updateNo, row.size, row.csvSize]),
    [['first', '01', 512, 512], ['second', '02', 512, 512]]);
  assert.equal(ui.sourceDirectory.value, 'D:\\selected');
  assert.equal(ui.writeFiles.value.length, 0);
  await ui.openGridFile('FILE-BM.001', true);
  assert.deepEqual(calls.at(-1), ['open_grid_file', { directory: 'C:\\app\\output', filename: 'FILE-BM.001' }]);
  await ui.openGridFile('unlisted', true);
  assert.equal(calls.length, 3);
});

test('output hides only multiple FILE-BC warnings while source warnings remain visible', async () => {
  const duplicate = 'FILE-BCが複数あります: FILE-BC.001, FILE-BC.002, FILE-BC.003';
  const result = outputMatch();
  result.file_updates.warnings = [duplicate, 'FILE-AAがありません', 'FILE-BAが複数あります: FILE-BA.001, FILE-BA.002', 'FILE-BCの読込に失敗しました'];
  result.warning_files = ['FILE-BC.txt'];
  const ui = view(backend({
    get_executable_directory: () => 'C:\\app',
    find_output_files: () => result,
    read_startup_csv: () => 'A,FILE-BM.001,0,1FF\nE',
    find_dictionary_files: () => ({ ...outputMatch(), file_updates: { files: {}, warnings: [duplicate] } }),
  }));
  await ui.initializeSource();
  assert.ok(panelContents(ui).some(message => message.text?.includes(duplicate) && message.warning));
  ui.messages.value = [];
  await ui.selectOptionTab('output');
  assert.deepEqual(panelContents(ui), [
    { text: 'output：拡張子エラー：FILE-BC.txt', warning: true },
    ...result.file_updates.warnings.slice(1).map(text => ({ text: `output：${text}`, warning: true })),
  ]);
  assert.deepEqual(ui.outputFiles.value.map(row => row.updateNo), ['01', '02']);
});

test('output reload clears missing files and errors, and only the latest request is displayed', async () => {
  const pending = [];
  const ui = view(async command => {
    if (command === 'get_executable_directory') return 'C:\\app';
    if (command === 'find_output_files') return new Promise((resolve, reject) => pending.push({ resolve, reject }));
    throw new Error(command);
  });
  ui.sdDirectDictionary.value = utility('src/utils/sdDirectCsv.ts').parseSdDirectCsv('A,FILE-BM.001,0,1FF\nE').dictionary;
  const first = ui.selectOptionTab('output');
  await Promise.resolve(); await Promise.resolve();
  const second = ui.selectOptionTab('output');
  await Promise.resolve(); await Promise.resolve();
  pending[1].resolve(outputMatch()); await second;
  pending[0].resolve(outputMatch([])); await first;
  assert.equal(ui.outputFiles.value.length, 2);
  const failed = ui.refreshOutputFiles();
  assert.equal(ui.outputFiles.value.length, 0);
  await Promise.resolve(); await Promise.resolve();
  pending[2].reject(new Error('access denied')); await failed;
  assert.match(ui.outputError.value, /access denied/);
  assert.equal(ui.outputLoading.value, false);
  const missing = ui.refreshOutputFiles();
  await Promise.resolve(); await Promise.resolve();
  pending[3].resolve(outputMatch([])); await missing;
  assert.equal(ui.outputError.value, '');
  assert.equal(ui.outputFiles.value.length, 0);
});

test('lite, SD activity and disposed views do not read output', async () => {
  const ui = view(async command => { throw new Error(`Unexpected: ${command}`); }, undefined, undefined, undefined, false);
  await ui.selectOptionTab('output');
  assert.equal(ui.outputError.value, '');
  const pro = view(async command => { throw new Error(`Unexpected: ${command}`); });
  pro.writing.value = true;
  await pro.refreshOutputFiles();
  assert.equal(pro.outputError.value, '');
  pro.writing.value = false;
  pro.unmount();
  await pro.refreshOutputFiles();
  assert.equal(pro.outputError.value, '');
});

test('output refreshes after F5 and successful or partially failed SD reads', async () => {
  for (const fail of [false, true]) {
    let scans = 0;
    const ui = view(backend({
      read_startup_csv: () => 'A,FILE-BM.001,0,1FF\nE',
      find_output_files: () => { scans++; return outputMatch(); },
      run_sd_read: args => {
        if (fail) throw new Error('partial read');
        return { run_id: args.runId, filename: '', index: 1, total: 1, completed: 1,
          stage: 'done', processed_bytes: 512, total_bytes: 512, elapsed_ms: 10, file_ms: 10, error: null };
      },
    }));
    await ui.mount();
    await ui.selectOptionTab('output');
    assert.equal(scans, 1);
    ui.key('F5');
    await until(() => scans === 2 && !ui.outputLoading.value);
    assert.equal(ui.outputFiles.value.length, 2);
    await ui.onSdRead('E:');
    assert.equal(scans, 3);
    assert.equal(ui.writeStage.value, fail ? 'failed' : 'done');
    assert.equal(ui.outputFiles.value.length, 2);
    ui.unmount();
  }
});

test('option divider adjusts the width ratio, keeps both panels visible and stops on capture loss', () => {
  const ui = view(async () => {});
  assert.equal(ui.baseWidthRatio.value, 1 / 3);
  const listeners = new Map();
  let captured;
  const target = {
    parentElement: { clientWidth: 901 }, offsetWidth: 1,
    setPointerCapture: id => { captured = id; },
    addEventListener: (name, handler) => listeners.set(name, handler),
    removeEventListener: name => listeners.delete(name),
  };
  ui.resizeOptions({ currentTarget: target, clientX: 300, pointerId: 1 });
  assert.equal(captured, 1);
  listeners.get('pointermove')({ clientX: 450 });
  assert.equal(ui.baseWidthRatio.value, 0.5);
  listeners.get('pointermove')({ clientX: -1000 });
  assert.equal(ui.baseWidthRatio.value, 280 / 900);
  listeners.get('pointermove')({ clientX: 2000 });
  assert.equal(ui.baseWidthRatio.value, 820 / 900);
  listeners.get('lostpointercapture')();
  assert.equal(listeners.size, 0);
  ui.baseWidthRatio.value = 1 / 3;
  target.parentElement.clientWidth = 301;
  ui.resizeOptions({ currentTarget: target, clientX: 100, pointerId: 2 });
  listeners.get('pointermove')({ clientX: -1000 });
  assert.equal(ui.baseWidthRatio.value, 1 / 3);
  listeners.get('lostpointercapture')();
});

test('vertical dividers start at 4:3 and preserve menu and text bounds while dragging', () => {
  const ui = view(async () => {});
  assert.equal(ui.sdHeightRatio.value, 4 / 7);
  const listeners = new Map();
  const target = {
    parentElement: { querySelector: selector => ({ offsetHeight: selector === '.panel_sd' ? 240 : 180 }) },
    setPointerCapture: () => {},
    addEventListener: (name, handler) => listeners.set(name, handler),
    removeEventListener: name => listeners.delete(name),
  };
  ui.resize({ currentTarget: target, clientY: 0, pointerId: 1 }, 2);
  listeners.get('pointermove')({ clientY: 60 });
  assert.equal(ui.sdHeightRatio.value, 300 / 420);
  listeners.get('pointermove')({ clientY: 1000 });
  assert.equal(ui.sdHeightRatio.value, (420 - 66) / 420);
  listeners.get('pointermove')({ clientY: -1000 });
  assert.equal(ui.sdHeightRatio.value, 0);
  listeners.get('lostpointercapture')();
  assert.equal(listeners.size, 0);

  ui.resize({ currentTarget: target, clientY: 0, pointerId: 2 }, 1);
  listeners.get('pointermove')({ clientY: 60 });
  assert.equal(ui.menuHeight.value, 108);
  assert.equal(ui.sdHeightRatio.value, 180 / 360);
  listeners.get('pointermove')({ clientY: -1000 });
  assert.equal(ui.menuHeight.value, 48);
  assert.equal(ui.sdHeightRatio.value, 240 / 420);
  listeners.get('lostpointercapture')();
});

test('menu divider avoids an invalid ratio when no text height remains', () => {
  const ui = view(async () => {});
  const listeners = new Map();
  const target = {
    parentElement: { querySelector: selector => ({ offsetHeight: selector === '.panel_sd' ? 40 : 0 }) },
    setPointerCapture: () => {},
    addEventListener: (name, handler) => listeners.set(name, handler),
    removeEventListener: name => listeners.delete(name),
  };
  ui.resize({ currentTarget: target, clientY: 0, pointerId: 1 }, 1);
  listeners.get('pointermove')({ clientY: 100 });
  assert.equal(ui.sdHeightRatio.value, 0);
  listeners.get('lostpointercapture')();
});

test('panel logs retain their local HH:MM timestamp and warning status', async () => {
  let now = new Date(2026, 9, 29, 1, 2);
  class LogDate extends Date {
    constructor() { super(now.getTime()); }
  }
  const ui = view(async () => {}, performance, LogDate);
  await ui.appendMessage('通常ログ', { text: '警告ログ', warning: true });
  now = new Date(2026, 9, 29, 11, 42);
  await ui.appendMessage('次のログ');
  assert.deepEqual(ui.messages.value, [
    { text: '通常ログ', time: '01:02' },
    { text: '警告ログ', warning: true, time: '01:02' },
    { text: '次のログ', time: '11:42' },
  ]);
  ui.messages.value = [];
  await ui.appendMessage('クリア後');
  assert.deepEqual(ui.messages.value, [{ text: 'クリア後', time: '11:42' }]);
});

const csv = 'A,FILE-AA.001,00000000,000001FF';

function savedTree() {
  return { version: 1, root: 'C:\\', selected: 'C:\\parent\\child', scrollTop: 17,
    nodes: [
      { path: 'C:\\', children: ['C:\\parent'], expanded: true },
      { path: 'C:\\parent', children: ['C:\\parent\\child', 'C:\\parent\\closed', 'C:\\parent\\deleted'], expanded: true },
      { path: 'C:\\parent\\child', children: [], expanded: false },
      { path: 'C:\\parent\\closed', children: ['C:\\parent\\closed\\cached'], expanded: false },
      { path: 'C:\\parent\\closed\\cached', children: [], expanded: false },
      { path: 'C:\\parent\\deleted', children: [], expanded: true },
    ].map(node => ({ ...node, childrenListed: true })), matches: [['c:\\parent\\closed', true], ['c:\\parent\\deleted', true]] };
}

function treeStorage(state = savedTree()) {
  let raw = JSON.stringify(state);
  return { getItem: key => key === 'sddirecta-drop-history-v1' ? null : raw,
    setItem: (key, value) => { if (key !== 'sddirecta-drop-history-v1') raw = value; } };
}

test('path-only ancestors retain identical rows and scroll after restart without listing siblings', async () => {
  const storage = treeStorage(), listings = [];
  const api = backend({
    resolve_saved_folder: ({ directory }) => directory,
    find_dictionary_files: () => ({ files: ['FILE-AA.001'], from_input: false }),
    list_child_folders: ({ directory }) => { listings.push(directory); return ['parent', 'sibling']; },
  });
  const first = view(api, performance, Date, storage);
  await first.initializeSource(['C:\\parent\\child']);
  first.pathList.value = { scrollTop: 17 };
  const rows = first.visibleFolders.value.map(({ node }) => node.path);
  first.saveFolderState();
  assert.ok(JSON.parse(storage.getItem()).nodes.every(node => node.childrenListed === false));
  first.unmount();
  for (let restart = 0; restart < 2; restart++) {
    const ui = view(api, performance, Date, storage);
    ui.pathList.value = { scrollTop: 0 };
    await ui.mount();
    assert.deepEqual(ui.visibleFolders.value.map(({ node }) => node.path), rows);
    assert.deepEqual(listings, []);
    assert.equal(ui.selectedFolder.value, 'C:\\parent\\child');
    assert.equal(ui.pathList.value.scrollTop, 17);
    assert.equal(ui.visibleFolders.value.find(({ node }) => node.name === 'child').hasMatches, true);
    ui.unmount();
  }
  const ui = view(api, performance, Date, storage);
  await ui.mount();
  await ui.toggleFolder('C:\\');
  await ui.toggleFolder('C:\\');
  assert.deepEqual(listings, ['C:\\']);
  assert.ok(ui.visibleFolders.value.some(({ node }) => node.name === 'sibling'));
  ui.unmount();
});

test('listed descendants refresh through path-only ancestors, and failed refreshes remain eligible next restart', async () => {
  const state = savedTree();
  state.nodes[0].childrenListed = false;
  const storage = treeStorage(state), listings = [];
  const api = backend({
    resolve_saved_folder: ({ directory }) => directory,
    list_child_folders: ({ directory }) => {
      listings.push(directory);
      if (directory === 'C:\\parent') throw new Error('access denied');
      return [];
    },
    find_dictionary_files: () => ({ files: [], from_input: false }),
  });
  for (let restart = 0; restart < 2; restart++) {
    const ui = view(api, performance, Date, storage);
    await ui.mount();
    ui.saveFolderState();
    assert.equal(JSON.parse(storage.getItem()).nodes.find(node => node.path === 'C:\\parent').childrenListed, true);
    ui.unmount();
  }
  assert.equal(listings.filter(path => path === 'C:\\parent').length, 2);
  assert.ok(!listings.includes('C:\\'));
});

test('older saved trees preserve their rows without inferring listing history', async () => {
  const state = savedTree();
  state.nodes.forEach(node => { delete node.childrenListed; });
  let listings = 0;
  const ui = view(backend({
    resolve_saved_folder: ({ directory }) => directory,
    list_child_folders: () => { listings++; return []; },
    find_dictionary_files: () => ({ files: [], from_input: false }),
  }), performance, Date, treeStorage(state));
  await ui.mount();
  assert.equal(listings, 0);
  assert.ok(ui.visibleFolders.value.some(({ node }) => node.name === 'closed'));
  assert.ok([...ui.folderNodes.value.values()].every(node => node.childrenListed === false));
  ui.unmount();
});

test('a deleted selection under path-only ancestors is pruned without enumerating siblings', async () => {
  const state = savedTree();
  state.nodes.forEach(node => { node.childrenListed = false; });
  let listings = 0;
  const ui = view(backend({
    resolve_saved_folder: () => 'C:\\parent',
    list_child_folders: () => { listings++; return []; },
    find_dictionary_files: () => ({ files: [], from_input: false }),
  }), performance, Date, treeStorage(state));
  await ui.mount();
  assert.equal(ui.selectedFolder.value, 'C:\\parent');
  assert.equal(listings, 0);
  assert.ok(!ui.folderNodes.value.has('C:\\parent\\child'));
  assert.ok(!ui.folderNodes.value.get('C:\\parent').children.includes('C:\\parent\\child'));
  assert.ok(ui.folderNodes.value.has('C:\\parent\\closed'));
  ui.unmount();
});

test('saved folder tree restores selection, scroll and markers, refreshes only open branches and persists changes', async () => {
  const storage = treeStorage(), listings = [], matches = [];
  const api = backend({
    resolve_saved_folder: ({ directory }) => directory,
    list_child_folders: ({ directory }) => {
      listings.push(directory);
      if (directory === 'C:\\') return ['parent'];
      if (directory === 'C:\\parent') return ['child', 'closed', 'added'];
      throw new Error('closed branches must not be enumerated');
    },
    find_dictionary_files: ({ directory }) => { matches.push(directory); return { files: ['FILE-AA.001'], from_input: false }; },
  });
  const ui = view(api, performance, Date, storage);
  ui.pathList.value = { scrollTop: 0 };
  await ui.mount();
  assert.equal(ui.selectedFolder.value, 'C:\\parent\\child');
  assert.equal(ui.pathList.value.scrollTop, 17);
  assert.deepEqual(listings, ['C:\\', 'C:\\parent']);
  assert.deepEqual(matches, ['C:\\parent\\child']);
  assert.equal(ui.visibleFolders.value.find(row => row.node.name === 'closed').hasMatches, true);
  assert.ok(ui.visibleFolders.value.some(row => row.node.name === 'added' && row.hasMatches === undefined));
  assert.ok(!ui.visibleFolders.value.some(row => row.node.name === 'deleted'));
  assert.ok(ui.folderNodes.value.has('C:\\parent\\closed\\cached'));
  ui.saveFolderState();
  const saved = utility('src/utils/folderTreeState.ts').parseFolderTreeState(storage.getItem());
  assert.equal(saved.scrollTop, 17);
  assert.ok(!saved.matches.some(([path]) => path.includes('deleted')));
  ui.unmount();
  const again = view(api, performance, Date, storage);
  again.pathList.value = { scrollTop: 0 };
  await again.mount();
  assert.equal(again.selectedFolder.value, 'C:\\parent\\child');
  assert.equal(again.pathList.value.scrollTop, 17);
  again.unmount();
});

test('saved folder tree falls back to its parent on deletion but retains cached branches on access failure', async () => {
  for (const inaccessible of [false, true]) {
    const ui = view(backend({
      resolve_saved_folder: () => { if (inaccessible) throw new Error('access denied'); return 'C:\\parent'; },
      list_child_folders: ({ directory }) => {
        if (inaccessible) throw new Error('access denied');
        return directory === 'C:\\' ? ['parent'] : ['closed'];
      },
      find_dictionary_files: () => ({ files: [], from_input: false }),
    }), performance, Date, treeStorage());
    await ui.mount();
    assert.equal(ui.selectedFolder.value, inaccessible ? 'C:\\parent\\child' : 'C:\\parent');
    assert.equal(ui.folderNodes.value.has('C:\\parent\\child'), inaccessible);
    if (inaccessible) assert.ok(panelContents(ui).some(message => typeof message === 'object' && /前回の階層を保持/.test(message.text)));
    ui.unmount();
  }
});

test('corrupt or unavailable folder storage falls back to normal startup without blocking use', async () => {
  for (const storage of [
    { getItem: () => '{broken', setItem: () => {} },
    { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); } },
    treeStorage({ ...savedTree(), version: 99 }),
  ]) {
    const ui = view(backend(), performance, Date, storage);
    await ui.mount();
    assert.equal(ui.sourceDirectory.value, 'C:\\app');
    assert.equal(ui.initializing.value, false);
    ui.unmount();
  }
});

test('a drop during saved-folder validation wins over restoration', async () => {
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  const ui = view(backend({ resolve_saved_folder: () => pending }), performance, Date, treeStorage());
  const restoring = ui.restoreFolderState();
  await ui.initializeSource(['C:\\drop']);
  release('C:\\parent\\child');
  await restoring;
  assert.equal(ui.sourceDirectory.value, 'C:\\drop');
  assert.equal(ui.selectedFolder.value, 'C:\\drop\\input');
  ui.unmount();
});

test('saved selection without an existing ancestor uses the exe directory', async () => {
  const ui = view(backend({ resolve_saved_folder: () => null }), performance, Date, treeStorage());
  await ui.mount();
  assert.equal(ui.sourceDirectory.value, 'C:\\app');
  assert.equal(ui.initializing.value, false);
  ui.unmount();
});

test('saved tree validation rejects cycles, orphan nodes, traversal and invalid marker data', () => {
  const { parseFolderTreeState } = utility('src/utils/folderTreeState.ts');
  assert.deepEqual(parseFolderTreeState(JSON.stringify(savedTree())), savedTree());
  const mutations = [
    state => { state.nodes[1].children.push('C:\\'); },
    state => { state.nodes.push({ path: 'C:\\orphan', children: [], expanded: true }); },
    state => { state.nodes[1].children.push('C:\\parent\\..'); },
    state => { state.selected = 'C:\\missing'; },
    state => { state.matches[0][1] = 'yes'; },
    state => { state.scrollTop = -1; },
    state => { state.nodes[0].childrenListed = 'yes'; },
  ];
  for (const mutate of mutations) {
    const state = savedTree(); mutate(state);
    assert.throws(() => parseFolderTreeState(JSON.stringify(state)));
  }
});

test('folder match markers retain successful results across rebuilds and errors without extra scans', async () => {
  let files = ['FILE-AA.001'], fail = false, scans = 0, hasCsv = true;
  const ui = view(backend({
    check_startup_csv: () => hasCsv,
    find_dictionary_files: () => {
      scans++;
      if (fail) throw new Error('unavailable');
      return { files, from_input: false };
    },
  }));
  const status = name => ui.visibleFolders.value.find(({ node }) => node.name === name)?.hasMatches;
  await ui.initializeSource(['C:\\parent\\child']);
  assert.equal(status('child'), true);
  assert.equal(status('parent'), undefined);
  files = [];
  await ui.refreshMatchedFiles();
  assert.equal(status('child'), false);
  files = ['FILE-AA.001'];
  await ui.refreshMatchedFiles();
  fail = true;
  await ui.refreshMatchedFiles();
  assert.equal(status('child'), true);
  await ui.initializeSource(['c:/parent/child/']);
  assert.equal(status('child'), true);
  assert.equal(scans, 5);
  hasCsv = false;
  await ui.initializeSource(['C:\\parent\\child']);
  assert.equal(status('child'), false);
  assert.equal(scans, 5);
});

test('folder click lists immediate children, preserves open branches, and updates the filtered grid', async () => {
  const calls = [];
  const ui = view(backend({
    list_child_folders: ({ directory }) => {
      calls.push(directory);
      return directory === 'C:\\parent' ? ['child', 'sibling'] : ['nested'];
    },
    find_dictionary_files: ({ directory }) => ({ files: ['FILE-AA.001'], from_input: true,
      individual_infos: { 'FILE-AA.001': { value: directory, bm_parameter2: '' } } }),
  }));
  await ui.initializeSource(['C:\\parent\\child']);
  ui.pathList.value = { scrollTop: 7, scrollHeight: 100 };
  await ui.selectFolder('C:\\parent');
  assert.equal(ui.sourceDirectory.value, 'C:\\parent');
  assert.equal(ui.displayedDirectory.value, 'C:\\parent\\input');
  assert.equal(ui.writeFiles.value[0].individualInfo, 'C:\\parent');
  assert.equal(ui.pathList.value.scrollTop, 7);
  assert.ok(ui.visibleFolders.value.some(({ node }) => node.name === 'sibling'));
  await ui.selectFolder('C:\\parent\\child');
  await ui.selectFolder('C:\\parent');
  assert.ok(ui.visibleFolders.value.some(({ node }) => node.name === 'nested'));
  assert.deepEqual(calls, ['C:\\parent', 'C:\\parent\\child']);
  await ui.toggleFolder('C:\\parent');
  assert.deepEqual(ui.visibleFolders.value.map(({ node }) => node.name), ['C:\\', 'parent']);
  assert.equal(ui.sourceDirectory.value, 'C:\\parent');
  await ui.toggleFolder('C:\\parent');
  assert.ok(ui.visibleFolders.value.some(({ node }) => node.name === 'nested'));
  await ui.initializeSource(['C:\\new']);
  assert.deepEqual(ui.visibleFolders.value.map(({ node }) => node.name), ['C:\\', 'new', 'input']);
});

test('arrow expansion refreshes only immediate folders in both editions and preserves cached rows on failure', async () => {
  for (const pro of [true, false]) {
    const calls = [];
    let names = ['child', 'removed'], fail = false;
    const ui = view(backend({ list_child_folders: ({ directory }) => {
      calls.push(directory);
      if (fail) throw new Error('access denied');
      return directory === 'C:\\parent' ? names : ['nested'];
    } }), performance, Date, undefined, pro);
    await ui.initializeSource(['C:\\parent']);
    await ui.selectFolder('C:\\parent');
    await ui.toggleFolder('C:\\parent\\child');
    const child = ui.folderNodes.value.get('C:\\parent\\child');
    const grid = ui.writeFiles.value;
    calls.length = 0;
    await ui.toggleFolder('C:\\parent');
    assert.deepEqual(calls, []);
    names = ['child', 'added'];
    await ui.toggleFolder('C:\\parent');
    assert.deepEqual(calls, ['C:\\parent']);
    assert.deepEqual(ui.folderNodes.value.get('C:\\parent').children,
      ['C:\\parent\\child', 'C:\\parent\\added']);
    assert.equal(ui.folderNodes.value.has('C:\\parent\\removed'), false);
    assert.equal(ui.folderNodes.value.get('C:\\parent\\child'), child);
    assert.equal(child.expanded, true);
    assert.ok(ui.visibleFolders.value.some(({ node }) => node.name === 'nested'));
    assert.equal(ui.selectedFolder.value, 'C:\\parent');
    assert.deepEqual(ui.writeFiles.value, grid);
    fail = true;
    await ui.toggleFolder('C:\\parent');
    await ui.toggleFolder('C:\\parent');
    assert.deepEqual(ui.folderNodes.value.get('C:\\parent').children,
      ['C:\\parent\\child', 'C:\\parent\\added']);
    assert.ok(ui.messages.value.some(m => m.warning && /access denied/.test(m.text)));
    fail = false;
    names = [];
    await ui.toggleFolder('C:\\parent');
    await ui.toggleFolder('C:\\parent');
    assert.deepEqual(ui.folderNodes.value.get('C:\\parent').children, []);
    assert.equal(ui.folderNodes.value.has('C:\\parent\\child\\nested'), false);
    assert.deepEqual(calls, ['C:\\parent', 'C:\\parent', 'C:\\parent']);
    ui.unmount();
  }
});

test('folder list failure permits retry and does not prevent grid reload; stale results are ignored', async () => {
  let fail = true, release;
  const ui = view(backend({ list_child_folders: () => {
    if (fail) throw new Error('access denied');
    return new Promise(resolve => { release = resolve; });
  } }));
  await ui.initializeSource(['C:\\parent\\child']);
  await ui.selectFolder('C:\\parent');
  assert.equal(ui.sourceDirectory.value, 'C:\\parent');
  assert.equal(ui.writeFiles.value.length, 1);
  assert.ok(ui.messages.value.some(m => m.warning && /access denied/.test(m.text)));
  fail = false;
  const loading = ui.selectFolder('C:\\parent');
  assert.equal(ui.folderNodes.value.get('C:\\parent').loading, true);
  await ui.initializeSource(['C:\\new']);
  release(['late']);
  await loading;
  assert.ok(!ui.visibleFolders.value.some(({ node }) => node.name === 'late'));
});

test('folder selection clears stale grid on missing CSV and is blocked while busy', async () => {
  const ui = view(backend({ check_startup_csv: ({ directory }) => directory !== 'C:\\parent' }));
  await ui.initializeSource(['C:\\parent\\child']);
  const selected = ui.selectedFolder.value;
  for (const busy of [ui.initializing, ui.writing]) {
    busy.value = true;
    await ui.selectFolder('C:\\parent');
    assert.equal(ui.selectedFolder.value, selected);
    busy.value = false;
  }
  await ui.selectFolder('C:\\missing');
  assert.equal(ui.selectedFolder.value, selected);
  await ui.selectFolder('C:\\parent');
  assert.deepEqual(ui.writeFiles.value, []);
  assert.equal(ui.canSdWrite.value, false);
  assert.equal(ui.selectedFolder.value, 'C:\\parent');
});

test('file timestamps use local time with seconds and leave unavailable dates blank', () => {
  const { formatFileTimestamp } = utility('src/utils/fileTimestamp.ts');
  assert.equal(formatFileTimestamp(new Date(2026, 10, 2, 9, 4, 5).getTime()), '2026/11/02 09:04:05');
  for (const invalid of [null, undefined, NaN, Infinity, 9e20]) assert.equal(formatFileTimestamp(invalid), '');
  assert.notEqual(formatFileTimestamp(0), '');
});

test('grid opens only listed files in the displayed folder and reports launch failures', async () => {
  const calls = [];
  let fail = false;
  const ui = view(backend({
    find_dictionary_files: () => ({ files: ['FILE-AA.001'], from_input: true, input_exists: true }),
    open_grid_file: args => { calls.push(args); if (fail) throw new Error('関連付けがありません'); },
  }));
  await ui.initializeSource();
  await ui.openGridFile('FILE-AA.001');
  assert.deepEqual(calls, [{ directory: ui.displayedDirectory.value, filename: 'FILE-AA.001' }]);
  assert.match(calls[0].directory, /\\input$/);
  await ui.openGridFile('missing.001');
  ui.writing.value = true;
  await ui.openGridFile('FILE-AA.001');
  ui.writing.value = false;
  assert.equal(calls.length, 1);
  fail = true;
  await ui.openGridFile('FILE-AA.001');
  assert.match(panelContents(ui).at(-1), /ファイルを開けませんでした: FILE-AA\.001:.*関連付けがありません/);
});

test('grid timestamps refresh without a filename change and clear on source or lookup failure', async () => {
  let timestamp = 1700000000000;
  let size = 1234;
  let fail = false;
  const ui = view(backend({
    find_dictionary_files: () => {
      if (fail) throw new Error('lookup failed');
      return { files: ['FILE-AA.001'], file_metadata: { 'FILE-AA.001': { modified_at: timestamp, size } }, from_input: true, input_exists: true };
    },
    resolve_drop_directory: () => { throw new Error('source unavailable'); },
  }));
  await ui.initializeSource();
  assert.deepEqual(ui.writeFiles.value, [{ filename: 'FILE-AA.001', description: '', startAddress: '00000000', endAddress: '000001FF', individualInfo: '', modifiedAt: timestamp, size, csvSize: 512 }]);
  timestamp += 60000;
  size = 0;
  await ui.refreshMatchedFiles();
  assert.equal(ui.writeFiles.value[0].modifiedAt, timestamp);
  assert.equal(ui.writeFiles.value[0].size, 0);
  timestamp = null;
  await ui.refreshMatchedFiles();
  assert.equal(ui.writeFiles.value[0].modifiedAt, null);
  assert.equal(ui.allFileCount.value, 1);
  fail = true;
  await ui.refreshMatchedFiles();
  assert.deepEqual(ui.writeFiles.value, []);
  fail = false;
  await ui.initializeSource();
  await ui.initializeSource(['C:\\missing']);
  assert.deepEqual(ui.writeFiles.value, []);
});

test('individual info refreshes with file contents and clears on failure or source switch', async () => {
  let individualInfo = '00 01 02 03 04 05 06 07';
  let fail = false;
  const ui = view(backend({
    find_dictionary_files: () => {
      if (fail) throw new Error('lookup failed');
      return { files: ['FILE-AA.001'], individual_infos: { 'FILE-AA.001': { value: individualInfo, bm_parameter2: '' } }, from_input: true, input_exists: true };
    },
    resolve_drop_directory: () => { throw new Error('source unavailable'); },
  }));
  await ui.initializeSource();
  assert.equal(ui.writeFiles.value[0].individualInfo, individualInfo);
  individualInfo = 'FF FF FF FF FF FF FF FF';
  await ui.refreshMatchedFiles();
  assert.equal(ui.writeFiles.value[0].individualInfo, individualInfo);
  individualInfo = '';
  await ui.refreshMatchedFiles();
  assert.equal(ui.writeFiles.value[0].individualInfo, '');
  fail = true;
  await ui.refreshMatchedFiles();
  assert.deepEqual(ui.writeFiles.value, []);
  fail = false;
  await ui.initializeSource();
  await ui.initializeSource(['C:\\missing']);
  assert.deepEqual(ui.writeFiles.value, []);
});

test('folder hierarchy resolves drive, UNC and extended paths at each level', () => {
  const { folderPathAt } = utility('src/utils/executablePath.ts');
  for (const [path, expected] of [
    ['C:\\日本語 folder\\input', ['C:\\', 'C:\\日本語 folder', 'C:\\日本語 folder\\input']],
    ['\\\\server\\share\\folder', ['\\\\server\\share', '\\\\server\\share\\folder']],
    ['\\\\?\\C:\\folder', ['C:\\', 'C:\\folder']],
    ['\\\\?\\UNC\\server\\share\\folder', ['\\\\server\\share', '\\\\server\\share\\folder']],
    ['/tmp/folder', ['/', '/tmp', '/tmp/folder']],
  ]) {
    expected.forEach((directory, index) => assert.equal(folderPathAt(path, index), directory));
    assert.equal(folderPathAt(path, expected.length), '');
    assert.equal(folderPathAt(path, -1), '');
  }
});

test('opening a hierarchy folder uses its full path and reports failures', async () => {
  const calls = [];
  const ui = view(backend({ open_folder: args => {
    calls.push(args.directory);
    if (calls.length === 2) throw new Error('access denied');
  } }));
  ui.sourceDirectory.value = 'C:\\日本語 folder\\input';
  await ui.openFolder('C:\\日本語 folder');
  await ui.openFolder('C:\\日本語 folder\\input');
  await ui.openFolder('');
  assert.deepEqual(calls, ['C:\\日本語 folder', 'C:\\日本語 folder\\input']);
  assert.match(panelContents(ui).at(-1), /フォルダーを開けませんでした:.*access denied/);
  assert.equal(ui.sourceDirectory.value, 'C:\\日本語 folder\\input');
});

test('format uses the selected drive without CSV and never runs before confirmation', async () => {
  const calls = [];
  let now = 0;
  let release;
  const waiting = new Promise(resolve => { release = resolve; });
  const ui = view(backend({
    read_startup_csv: () => { throw new Error('CSV missing'); },
    prepare_sd_format: args => { calls.push(['prepare', args]); return { run_id: args.runId, drive: args.drive, file_system: 'FAT', target: { capacity: 512 * 1024 ** 2 } }; },
    run_sd_format: args => { calls.push(['run', args]); return waiting; },
    discard_sd_format: () => {},
  }), { now: () => now });
  await ui.mount();
  await ui.onSdFormat('H:');
  assert.equal(ui.popupTitle.value, 'SDフォーマット');
  assert.equal(ui.writing.value, false);
  assert.equal(calls.length, 1);
  assert.equal(calls[0][1].drive, 'H:');
  ui.formatLabel.value = 'bad;label';
  await ui.startSdFormat();
  assert.equal(calls.length, 1);
  ui.formatLabel.value = 'TEST';
  const task = ui.startSdFormat();
  assert.equal(ui.writing.value, true);
  ui.closeWriteDialog();
  assert.equal(ui.writeDialogOpen.value, true);
  assert.equal(ui.formatStep.value, 1);
  assert.equal(ui.statusLabel.value, 'フォーマット準備中');
  assert.equal(ui.writeLog.value.at(-1), '1/5 フォーマット準備中 0ms');
  now = 230;
  ui.tick();
  assert.equal(ui.writeLog.value.at(-1), '1/5 フォーマット準備中 230ms');
  for (const [stage, filename, step] of [
    ['format_partition', 'パーティション作成', 2],
    ['format_volume', 'フォーマット実行', 3],
    ['format_verify', 'フォーマット確認', 4],
    ['format_finalize', 'フォーマット完了', 5],
  ]) {
    ui.event('sd-progress', { run_id: 'old', stage, filename });
    assert.equal(ui.formatStep.value, step - 1);
    ui.event('sd-progress', { run_id: ui.currentRun.value, stage, filename });
    now = 500;
    ui.tick();
    assert.equal(ui.writeLog.value[2], '1/5 フォーマット準備中 230ms');
    assert.ok(!ui.writeLog.value.includes(`${step}/5 ${filename} ${step * 17}ms`));
    const done = { run_id: ui.currentRun.value, stage: stage + '_done', filename, file_ms: step * 17 };
    ui.event('sd-progress', { ...done, run_id: 'old' });
    assert.ok(!ui.writeLog.value.includes(`${step}/5 ${filename} ${step * 17}ms`));
    ui.event('sd-progress', done);
    ui.event('sd-progress', done);
    assert.equal(ui.formatStep.value, Math.min(step, 4));
    assert.equal(ui.writeLog.value.filter(m => m === `${step}/5 ${filename} ${step * 17}ms`).length, 1);
  }
  assert.equal(ui.statusLabel.value, 'フォーマット完了処理中');
  assert.equal(calls[1][1].label, 'TEST');
  assert.equal(calls[1][1].simpleTest, false);
  release({ drive: 'J:', file_system: 'FAT16', capacity: 500 * 1024 ** 2, label: 'TEST' });
  await task;
  assert.equal(ui.popupTitle.value, 'SDフォーマット');
  assert.equal(ui.writing.value, false);
  assert.equal(ui.hasTimer, false);
  assert.equal(ui.formatStep.value, 5);
  assert.ok(ui.writeLog.value.includes('5/5 フォーマット完了 85ms'));
  assert.match(ui.writeLog.value.at(-1), /^フォーマット完了 5\/5 \d+\.\d{2}秒$/);
  assert.equal(ui.progress.value, null);
  assert.ok(ui.writeLog.value.every(m => typeof m !== 'string' || !m.includes('テストファイル')));
  ui.unmount();
});

test('format simple test is opt-in and resets for the next format', async () => {
  const calls = [];
  let ui;
  ui = view(backend({
    prepare_sd_format: args => ({ run_id: args.runId, drive: args.drive, file_system: 'FAT', target: { capacity: 512 * 1024 ** 2 } }),
    run_sd_format: args => {
      calls.push(args);
      for (const [stage, filename, file_ms] of [
        ['format_partition', 'パーティション作成', 14],
        ['format_volume', 'フォーマット実行', 35],
        ['format_verify', 'フォーマット確認', 21],
        ['format_finalize', 'フォーマット完了', 502],
        ['format_test', 'FAT簡易テスト', 550],
      ]) {
        ui.event('sd-progress', { run_id: args.runId, stage, filename });
        ui.event('sd-progress', { run_id: args.runId, stage: stage + '_done', filename, file_ms });
        assert.ok(ui.formatStep.value < 6);
      }
      return { drive: 'H:', file_system: 'FAT16', capacity: 500 * 1024 ** 2, label: '' };
    },
    discard_sd_format: () => {},
  }));
  await ui.mount();
  await ui.onSdFormat('H:');
  assert.equal(ui.formatSimpleTest.value, false);
  assert.equal(ui.formatStep.value, 0);
  ui.formatSimpleTest.value = true;
  await ui.startSdFormat();
  assert.equal(calls[0].simpleTest, true);
  assert.match(ui.writeLog.value[2], /^1\/6 フォーマット準備中 \d+ms$/);
  assert.deepEqual(ui.writeLog.value.slice(3, 8), [
    '2/6 パーティション作成 14ms', '3/6 フォーマット実行 35ms',
    '4/6 フォーマット確認 21ms', '5/6 フォーマット完了 502ms', '6/6 FAT簡易テスト 550ms',
  ]);
  assert.equal(ui.formatStep.value, 6);
  assert.match(ui.writeLog.value.at(-1), /^フォーマット完了 6\/6 \d+\.\d{2}秒$/);
  ui.closeWriteDialog();
  await ui.onSdFormat('H:');
  assert.equal(ui.formatSimpleTest.value, false);
  ui.unmount();
});

test('format cancellation discards the plan and does not invoke formatting', async () => {
  const calls = [];
  const ui = view(backend({
    prepare_sd_format: args => ({ run_id: args.runId, drive: args.drive, file_system: 'FAT32', target: { capacity: 8 * 1024 ** 3 } }),
    discard_sd_format: () => { calls.push('discard'); },
    run_sd_format: () => { calls.push('run'); },
  }));
  await ui.mount();
  await ui.onSdFormat('H:');
  ui.closeWriteDialog();
  assert.equal(ui.writeDialogOpen.value, false);
  assert.deepEqual(calls, ['discard']);
  ui.unmount();
});

test('format errors retain a failed popup, and stale progress is ignored', async () => {
  const ui = view(backend({
    prepare_sd_format: args => ({ run_id: args.runId, drive: args.drive, file_system: 'FAT', target: { capacity: 512 * 1024 ** 2 } }),
    run_sd_format: () => { throw new Error('readback failed'); },
  }));
  await ui.mount();
  await ui.onSdFormat('H:');
  await ui.startSdFormat();
  ui.event('sd-progress', { run_id: 'old', stage: 'done', filename: 'stale' });
  assert.equal(ui.popupTitle.value, 'フォーマット失敗');
  assert.equal(ui.writing.value, false);
  assert.equal(ui.writeDialogOpen.value, true);
  assert.ok(ui.writeLog.value.some(m => typeof m !== 'string' && m.text.includes('readback failed')));
  assert.ok(!ui.writeLog.value.some(m => typeof m === 'string' && m.startsWith('全件完了')));
  assert.ok(!ui.writeLog.value.some(m => typeof m === 'string' && m.includes('5/5')));
  ui.unmount();
});

test('blocked operation details stay visible and final verification failure never reports success', async () => {
  let ui, release, runId;
  const waiting = new Promise(resolve => { release = resolve; });
  ui = view(backend({
    prepare_sd_write: args => ({ run_id: args.runId, drive: 'H:', total_bytes: 1024, entries: ['first', 'second'].map(filename => ({ filename, size: 512, file_size: 512 })) }),
    run_sd_write: args => { runId = args.runId; return waiting; },
    discard_sd_write: () => {},
  }));
  await ui.mount();
  const task = ui.onSdWrite('H:');
  await until(() => !!runId);
  const status = { run_id: runId, operation_id: 'worker-1', detail: 'H:を開いています', operation_ms: 7000, waiting: true };
  ui.event('sd-operation', { ...status, run_id: 'stale' });
  assert.equal(ui.operationStatus.value, null);
  ui.event('sd-operation', status);
  assert.match(ui.operationDetail.value, /H:を開いています.*デバイス応答待ち・7秒経過/);
  const progress = { run_id: runId, filename: 'first', index: 1, total: 2, completed: 0, stage: 'final_verify', processed_bytes: 2048, total_bytes: 3072, elapsed_ms: 7100, file_ms: 0, error: null };
  ui.event('sd-progress', progress);
  assert.equal(ui.percent.value, 66);
  assert.equal(ui.operationStatus.value, null);
  ui.event('sd-progress', { ...progress, stage: 'final_failed', error: '照合不一致' });
  ui.event('sd-operation', status);
  assert.equal(ui.operationStatus.value, null);
  release({ ...progress, stage: 'done', processed_bytes: 3072 });
  await task;
  assert.notEqual(ui.percent.value, 100);
  const logs = ui.writeLog.value.map(m => typeof m === 'string' ? m : m.text);
  assert.ok(logs.some(m => m.includes('最終照合失敗')));
  assert.ok(logs.includes('最終照合未完了: first, second'));
  assert.ok(logs.every(m => !m.startsWith('全件完了')));
  ui.unmount();
});
test('extension warnings retain actual filenames, stay separate from write matches, and report warning changes', async () => {
  let files = ['FILE-AA.001'];
  let warning_files = ['FILE-AA.bin', 'input\\FILE-AA.002'];
  const ui = view(backend({ find_dictionary_files: () => ({ files, warning_files, from_input: false, input_exists: true }) }));
  await ui.initializeSource();
  const warnings = () => panelContents(ui).filter(message => typeof message !== 'string');
  assert.deepEqual(warnings(), [
    { text: '警告：拡張子エラー：FILE-AA.bin', warning: true },
    { text: '警告：拡張子エラー：FILE-AA.002', warning: true },
  ]);
  assert.deepEqual([...ui.sdloadingDictionary.value.keys()], ['FILE-AA.001']);
  await ui.refreshMatchedFiles();
  assert.equal(warnings().length, 2);
  warning_files = ['FILE-AA.txt'];
  await ui.refreshMatchedFiles();
  assert.match(warnings().at(-1).text, /FILE-AA\.txt$/);
  files = [];
  await ui.refreshMatchedFiles();
  assert.equal(ui.canSdWrite.value, false);
  assert.deepEqual(ui.matchedFiles.value, []);
  assert.equal(warnings().length, 3);
});

test('CSV completion log includes the source folder and preserves the dictionary count', async () => {
  for (const source_folder of ['EXEフォルダ', 'configフォルダ', '対象フォルダ', '内蔵CSV']) {
    const ui = view(backend({ read_startup_csv: () => ({ contents: csv, source_folder }) }));
    await ui.initializeSource();
    const index = panelContents(ui).indexOf(`sdDirectaxs.csv読込完了 (${source_folder})`);
    assert.ok(index >= 0);
    assert.equal(panelContents(ui)[index + 1], 'dictionary作成：1件');
  }
});

test('matched dictionary retains only matching keys and their ranges and resets on empty results or errors', async () => {
  let files = ['FILE-AA.001'];
  let fail = false;
  const ui = view(backend({
    read_startup_csv: () => csv + '\nW,FILE-AB.001,00000200,000003FF\nE\nA,IGNORED.001,0,FF',
    find_dictionary_files: () => {
      if (fail) throw new Error('cannot list folder');
      return { files, from_input: false, input_exists: false };
    },
  }));
  await ui.initializeSource();
  assert.equal(ui.sdDirectDictionary.value.size, 2);
  assert.deepEqual([...ui.sdloadingDictionary.value], [
    ['FILE-AA.001', { accessFlag: 'A', startAddress: '00000000', endAddress: '000001FF', description: '' }],
  ]);
  assert.notEqual(ui.sdloadingDictionary.value.get('FILE-AA.001'), ui.sdDirectDictionary.value.get('FILE-AA.001'));
  files = ['FILE-AB.001'];
  await ui.refreshMatchedFiles();
  assert.deepEqual([...ui.sdloadingDictionary.value], [
    ['FILE-AB.001', { accessFlag: 'W', startAddress: '00000200', endAddress: '000003FF', description: '' }],
  ]);
  files = [];
  await ui.refreshMatchedFiles();
  assert.equal(ui.sdloadingDictionary.value.size, 0);
  assert.equal(ui.sdDirectDictionary.value.size, 2);
  assert.equal(ui.canSdWrite.value, false);
  files = ['FILE-AA.001'];
  await ui.refreshMatchedFiles();
  fail = true;
  await ui.refreshMatchedFiles();
  assert.equal(ui.sdloadingDictionary.value.size, 0);
  assert.equal(ui.sdDirectDictionary.value.size, 2);
  assert.equal(ui.canSdWrite.value, false);
});

test('all-area write remains available with only R/N/0 matches and keeps selected and total counts separate', async () => {
  const flags = ['A', 'R', 'W', 'N', '0'];
  let files = ['FILE-R.001', 'FILE-N.001', 'FILE-0.001'];
  const ui = view(backend({
    read_startup_csv: () => flags.map(flag => `${flag},FILE-${flag}.001,00000000,000001FF`).join('\n')
      + '\nE\nA,IGNORED.001,0,FFFFFFFF',
    find_dictionary_files: ({ filenames }) => {
      assert.deepEqual(filenames, flags.map(flag => `FILE-${flag}.001`));
      return { files, from_input: false, input_exists: false };
    },
  }));
  await ui.initializeSource();
  assert.deepEqual([...ui.sdloadingDictionary.value.values()].map(area => area.accessFlag), ['R', 'N', '0']);
  assert.equal(ui.allFileCount.value, 3);
  assert.equal(ui.canSdWrite.value, true);
  assert.equal(ui.sdDirectDictionary.value.size, 5);
  assert.deepEqual(ui.sdAddressRange.value, { startAddress: '0x00000000', endAddress: '0x000001FF' });
  assert.ok(panelContents(ui).includes('dictionary作成：5件'));
  files = flags.map(flag => `FILE-${flag}.001`);
  await ui.refreshMatchedFiles();
  assert.equal(ui.allFileCount.value, 5);
  files = [];
  await ui.refreshMatchedFiles();
  assert.equal(ui.sdloadingDictionary.value.size, 0);
  assert.deepEqual([...ui.sdDirectDictionary.value.values()].map(area => area.accessFlag), flags);
  assert.equal(ui.allFileCount.value, 0);
  assert.equal(ui.canSdWrite.value, false);
});

test('CSV builds the dictionary and numeric hexadecimal bounds in one pass', () => {
  const { parseSdDirectCsv } = utility('src/utils/sdDirectCsv.ts');
  const parsed = parseSdDirectCsv([
    'A,HIGH.001,0x100,0x07baffff',
    'A,LOW.001,0,ff',
    'A,MIDDLE.001,F,1000',
    'E,EEEEEEEEEEEE,EEEEEEEE EEEEEEEE,',
    'A,IGNORED.001,0,FFFFFFFF',
  ].join('\n'));
  assert.equal(parsed.dictionary.size, 3);
  assert.deepEqual(parsed.dictionary.get('HIGH.001'), { accessFlag: 'A', startAddress: '0x100', endAddress: '0x07baffff', description: '' });
  assert.deepEqual(parsed.addressRange, { startAddress: '0x00000000', endAddress: '0x07BAFFFF' });
  assert.equal(parseSdDirectCsv('').addressRange, null);
  assert.throws(() => parseSdDirectCsv('A,BAD.001,invalid,FF'), /16進数/);
});

test('embedded CSV is valid UTF-8 and preserves descriptions and added areas through the grid data', async () => {
  const csv = new TextDecoder('utf-8', { fatal: true }).decode(readFileSync('config/sdDirectaxs.csv'));
  const { parseSdDirectCsv } = utility('src/utils/sdDirectCsv.ts');
  const parsed = parseSdDirectCsv(csv);
  assert.equal(parsed.dictionary.size, 109);
  assert.equal(parsed.dictionary.get('FILE-AA.001').description, 'ローディング回数制限');
  assert.equal(parsed.dictionary.get('FILE-AB.014').description, 'デジタコ14日目');
  assert.equal(parsed.dictionary.get('FILE-BW.002').endAddress, '02583DFF');
  const ui = view(backend({
    read_startup_csv: () => csv,
    find_dictionary_files: () => ({ files: ['FILE-AA.001', 'FILE-AB.014'], from_input: false, input_exists: false }),
  }));
  await ui.initializeSource();
  assert.deepEqual(ui.writeFiles.value, [
    { filename: 'FILE-AA.001', description: 'ローディング回数制限', startAddress: '00008000', endAddress: '000083FF', individualInfo: '', modifiedAt: null, size: null, csvSize: 1024 },
    { filename: 'FILE-AB.014', description: 'デジタコ14日目', startAddress: '02244E00', endAddress: '0229C5FF', individualInfo: '', modifiedAt: null, size: null, csvSize: 358400 },
  ]);
});

test('built-in CSV descriptions and areas remain consistent across input selection and F5', async () => {
  const contents = readFileSync('config/sdDirectaxs.csv', 'utf8');
  const expected = utility('src/utils/sdDirectCsv.ts').parseSdDirectCsv(contents);
  for (const optionPanel of [true, false]) {
    const ui = view(backend({
      read_startup_csv: () => contents,
      find_dictionary_files: () => ({ files: ['TS-DISP.HEX'], from_input: false, input_exists: false }),
    }), undefined, undefined, undefined, optionPanel);
    await ui.mount();
    await ui.initializeSource(['C:\\parent\\input']);
    assert.deepEqual(ui.sdDirectDictionary.value, expected.dictionary);
    assert.deepEqual(ui.sdAddressRange.value, expected.addressRange);
    assert.equal(ui.writeFiles.value[0].description, expected.dictionary.get('TS-DISP.HEX').description);
    ui.key('F5');
    await until(() => !ui.initializing.value);
    assert.deepEqual(ui.sdDirectDictionary.value, expected.dictionary);
    ui.unmount();
  }
});

test('grid filename selection persists on open and icon updates, resets on refresh and respects busy state', async () => {
  const source = readFileSync('src/components/OptionGrid.vue', 'utf8').match(/<script setup lang="ts">([\s\S]*?)<\/script>/)[1]
    .replace(/^import .*;\r?$/gm, '');
  const props = require('vue').reactive({ files: [{ filename: 'FILE-AA.001' }, { filename: 'FILE-BM.001' }], disabled: false });
  const events = [];
  const bindings = {
    ...require('vue'),
    useGridColumnResize: utility('src/utils/gridColumnResize.ts').useGridColumnResize,
    defineProps: () => props,
    defineEmits: () => (...args) => events.push(args),
    onMounted: () => {},
  };
  const grid = new Function(...Object.keys(bindings), transpile(source) + '\nreturn { selectFile, openFile, selectedRow };')(...Object.values(bindings));
  grid.selectFile(1);
  assert.equal(grid.selectedRow.value, 1);
  assert.deepEqual(events, []);
  grid.openFile(1);
  assert.equal(grid.selectedRow.value, 1);
  assert.deepEqual(events, [['openFile', 'FILE-BM.001']]);
  props.disabled = true;
  grid.selectFile(0);
  grid.openFile(0);
  assert.equal(grid.selectedRow.value, 1);
  assert.equal(events.length, 1);
  props.files = props.files.map(file => ({ ...file, icon: 'data:image/png;base64,icon' }));
  await require('vue').nextTick();
  assert.equal(grid.selectedRow.value, 1);
  props.files = [{ filename: 'NEW.001' }];
  await require('vue').nextTick();
  assert.equal(grid.selectedRow.value, null);
});

test('grid renders escaped descriptions, tooltips and more than 23 matching files', async () => {
  const { parse, compileScript } = require('@vue/compiler-sfc');
  const { createSSRApp } = require('vue');
  const { renderToString } = require('@vue/server-renderer');
  const { descriptor } = parse(readFileSync('src/components/OptionGrid.vue', 'utf8'));
  const script = compileScript(descriptor, { id: 'grid-test', inlineTemplate: true });
  const exports = {};
  new Function('require', 'exports', transpile(script.content))(name => name === './MainUpdateEditor.vue' ? { default: { render: () => null } } : name === '../utils/gridColumnResize' ? utility('src/utils/gridColumnResize.ts') : name === '../utils/fileTimestamp' ? utility('src/utils/fileTimestamp.ts') : name === '../utils/sdWrite' ? utility('src/utils/sdWrite.ts') : require(name), exports);
  const files = Array.from({ length: 24 }, (_, i) => ({
    filename: `FILE-${i}.001`, individualInfo: i === 23 ? '260122_00 ABCD' : '', modifiedAt: null, size: i === 23 ? 1234 : i === 0 ? 0 : i === 2 ? 512 : i === 3 ? 1024 : null, csvSize: i === 23 || i === 3 ? 512 : i === 0 ? 0 : 512, description: i === 23 ? '日本語 <説明>' : '',
    ...(i === 23 ? { startAddress: '00000000', endAddress: '000001FF', modifiedAt: new Date(2026, 10, 18, 10, 30, 0).getTime() } : {}),
  }));
  const html = await renderToString(createSSRApp(exports.default, { files }));
  assert.deepEqual([...html.matchAll(/<th\b[^>]*>.*?<span>(.*?)<\/span>.*?<\/th>/g)].map(match => match[1]),
    ['check', 'No', 'ファイル名', '説明', '個別情報', '更新No', '更新Ver', '条件', '車種']);
  assert.equal((html.match(/<input\b(?=[^>]*type="checkbox")(?=[^>]*\schecked(?:\s|>|=))[^>]*>/g) || []).length, files.length);
  const selectionHtml = await renderToString(createSSRApp(exports.default, {
    directory: '', files: [files[0], files[0], files[1]], uncheckedFiles: new Set([files[0].filename]),
  }));
  const checkboxes = [...selectionHtml.matchAll(/<input\b[^>]*type="checkbox"[^>]*>/g)].map(match => match[0]);
  assert.equal(checkboxes.length, 3);
  assert.doesNotMatch(checkboxes[0], /\schecked(?:\s|>|=)/);
  assert.doesNotMatch(checkboxes[1], /\schecked(?:\s|>|=)/);
  assert.match(checkboxes[2], /\schecked(?:\s|>|=)/);
  const lastRow = html.replace(/<!--[\s\S]*?-->/g, '').match(/<tr>[^]*?<\/tr>/g).at(-1);
  const cells = [...lastRow.matchAll(/<td\b[^>]*>(.*?)<\/td>/g)].map(match => match[1]);
  assert.equal(cells.length, 9);
  assert.equal(cells[3], '日本語 &lt;説明&gt;');
  assert.equal(cells[5], '');
  assert.match(html, /title="260122_00 ABCD"/);
  assert.match(html.replace(/<!--[\s\S]*?-->/g, ''), />260122_00 ABCD<\/td>/);
  assert.match(html.replace(/<!--[\s\S]*?-->/g, ''), />日本語 &lt;説明&gt;<\/td>/);
  assert.match(html, /title="FILE-23\.001\nサイズ: 1.21KB\n更新日時: 2026\/11\/18 10:30:00"/);
  assert.match(lastRow, /title="00000000,000001FF 1.21KB \[CSV: 512バイト\]">日本語 &lt;説明&gt;/);
  assert.match(html, /title="FILE-0\.001\nサイズ: 0バイト"/);
  assert.match(html, /title="0バイト"/);
  assert.match(html, /title="FILE-1\.001"/);
  assert.match(html, /title="512バイト"/);
  assert.match(html, /title="1KB \[CSV: 512バイト\]"/);
  for (const variant of ['files', 'output']) {
    const sizeCases = [
      [0, 0, '0バイト'],
      [1023, 1023, '1,023バイト'],
      [1024, 1024, '1KB'],
      [1536, 1536, '1.5KB'],
      [8192, 16384, '8KB [CSV: 16KB]'],
      [16 * 1024 ** 2, 16 * 1024 ** 2, '16MB'],
      [1024 ** 3, 1024 ** 3, '1GB'],
      [8192, 8193, '8KB (8,192バイト) [CSV: 8KB (8,193バイト)]'],
      [8193, 8192, '8KB (8,193バイト) [CSV: 8KB (8,192バイト)]'],
      [8192, undefined, '8KB'],
      [null, 16384, undefined],
    ];
    const sizeHtml = await renderToString(createSSRApp(exports.default, { variant, directory: '', files:
      sizeCases.map(([size, csvSize], index) => ({ filename: `size-${index}`, description: '容量', individualInfo: '', size, csvSize })),
    }));
    const sizeRows = sizeHtml.replace(/<!--[\s\S]*?-->/g, '').match(/<tr>[^]*?<\/tr>/g).slice(1);
    if (variant === 'output') assert.doesNotMatch(sizeHtml, /type="checkbox"|<span>check<\/span>/);
    sizeCases.forEach(([, , expected], index) => {
      const descriptionCell = [...sizeRows[index].matchAll(/<td\b([^>]*)>.*?<\/td>/g)][variant === 'output' ? 2 : 3];
      const title = descriptionCell[1].match(/title="([^"]*)"/)?.[1];
      assert.equal(title, expected, `${variant}: size case ${index}`);
    });
    const missingHtml = await renderToString(createSSRApp(exports.default, { variant, files: [
      { filename: 'missing.001', description: '未取得', individualInfo: '', startAddress: '00000000', endAddress: '000003FF', csvSize: 1024 },
      { filename: 'unknown.001', description: '情報なし', individualInfo: '' },
    ] })).then(html => html.replace(/<!--[\s\S]*?-->/g, ''));
    assert.match(missingHtml, /title="00000000,000003FF">未取得/);
    assert.match(missingHtml, /<td class="">情報なし<\/td>/);
    assert.doesNotMatch(missingHtml, /CSV:|バイト|undefined|null/);
  }
  assert.equal((html.match(/<tr>/g) || []).length, 25);
  // 少数・空の一覧でも、装飾のための空行をスクロール対象にしない。
  for (const count of [0, 3, 4]) {
    const compactHtml = await renderToString(createSSRApp(exports.default, { files: files.slice(0, count) }));
    assert.equal((compactHtml.match(/<tr>/g) || []).length, count + 1);
    assert.equal((compactHtml.match(/<input\b(?=[^>]*type="checkbox")(?=[^>]*\schecked(?:\s|>|=))[^>]*>/g) || []).length, count);
    assert.match(compactHtml, /class="grid-background[^\"]*" aria-hidden="true"/);
  }
});

test('grid expands each BM file without changing write count and clears updates on F5/source errors', async () => {
  let valid = true;
  let format = '0A[CBフォーマット]';
  const files = ['FILE-BM.001', 'FILE-BM.003', 'FILE-BC.001'];
  const records = [
    { update_no: '01', update_ver: '230619_00', condition: '00', car_type: '01' },
    { update_no: '02', update_ver: '230112_00', condition: '01', car_type: 'XX' },
  ];
  const ui = view(backend({
    read_startup_csv: () => files.map(name => `A,${name},0,FF,CSV説明`).join('\n'),
    find_dictionary_files: () => ({ files, from_input: true, input_exists: true,
      individual_infos: {
        'FILE-BM.001': { value: '03 06 07 04 07 00 00 0D', bm_parameter2: format },
        'FILE-BM.003': { value: '00 01 02 03 04 05 06 07', bm_parameter2: '00[Nフォーマット]' },
      },
      file_updates: { files: valid ? { 'FILE-BM.001': records, 'FILE-BM.003': records } : {},
        warnings: valid ? ['FILE-AAがありません', 'FILE-BAが複数あります: FILE-BA.001, FILE-BA.002'] : ['FILE-BCの読込に失敗しました'] } }),
    resolve_drop_directory: () => { throw new Error('対象なし'); },
  }));
  await ui.mount();
  assert.equal(ui.allFileCount.value, 3);
  assert.equal(ui.writeFiles.value.length, 3);
  assert.equal(ui.optionFiles.value.length, 5);
  assert.deepEqual(ui.optionFiles.value.map(row => row.updateNo ?? ''), ['01', '02', '01', '02', '']);
  assert.deepEqual(ui.optionFiles.value.slice(0, 2).map(row => row.description), ['パラメータ1', 'パラメータ2']);
  assert.deepEqual(ui.optionFiles.value.slice(0, 4).map(row => row.individualInfo),
    ['03 06 07 04 07 00 00 0D', '0A[CBフォーマット]', '00 01 02 03 04 05 06 07', '00[Nフォーマット]']);
  assert.equal(ui.optionFiles.value[1].updateVer, '230112_00');
  assert.equal(ui.optionFiles.value[1].condition, '01');
  assert.equal(ui.optionFiles.value[1].carType, 'XX');
  assert.equal(ui.optionFiles.value[4].description, 'CSV説明');
  assert.ok(ui.messages.value.some(m => m.warning && m.text.includes('FILE-AAがありません')));
  assert.ok(ui.messages.value.some(m => m.warning && m.text.includes('FILE-BAが複数')));
  format = '';
  ui.key('F5');
  await until(() => !ui.initializing.value);
  assert.equal(ui.optionFiles.value[1].individualInfo, '');
  assert.equal(ui.optionFiles.value[0].individualInfo, '03 06 07 04 07 00 00 0D');
  valid = false;
  ui.key('F5');
  await until(() => !ui.initializing.value);
  assert.equal(ui.optionFiles.value.length, 3);
  assert.ok(ui.optionFiles.value.every(row => !row.updateVer));
  assert.ok(ui.messages.value.some(m => m.warning && m.text.includes('読込に失敗')));
  await ui.initializeSource(['invalid']);
  assert.deepEqual(ui.optionFiles.value, []);
  ui.unmount();
});

test('grid renders update number, version, condition and car type in separate cells', async () => {
  const { parse, compileScript } = require('@vue/compiler-sfc');
  const { createSSRApp } = require('vue');
  const { renderToString } = require('@vue/server-renderer');
  const { descriptor } = parse(readFileSync('src/components/OptionGrid.vue', 'utf8'));
  const script = compileScript(descriptor, { id: 'update-grid-test', inlineTemplate: true });
  const exports = {};
  new Function('require', 'exports', transpile(script.content))(name => name === './MainUpdateEditor.vue' ? { default: { render: () => null } } : name === '../utils/gridColumnResize' ? utility('src/utils/gridColumnResize.ts') : name === '../utils/fileTimestamp' ? utility('src/utils/fileTimestamp.ts') : name === '../utils/sdWrite' ? utility('src/utils/sdWrite.ts') : require(name), exports);
  const html = (await renderToString(createSSRApp(exports.default, { files: [{ filename: 'FILE-BM.003', description: 'パラメータ2', individualInfo: '', updateNo: '02', updateVer: '230112_00', condition: '00', carType: '01' }] }))).replace(/<!--[\s\S]*?-->/g, '');
  const cells = [...html.matchAll(/<td\b[^>]*>(.*?)<\/td>/g)].map(match => match[1]);
  assert.deepEqual(cells.map(cell => cell.replace(/<[^>]*>/g, '')), ['', '1', 'FILE-BM.003', 'パラメータ2', '', '02', '230112_00', '00', '01']);
});

test('CSV preserves every access flag and includes non-A areas in the bounds', () => {
  const { parseSdDirectCsv } = utility('src/utils/sdDirectCsv.ts');
  const flags = ['A', 'R', 'W', 'N', '0', 'X'];
  const parsed = parseSdDirectCsv([
    '',
    ...flags.map((flag, index) => ` ${flag} , FILE-${flag}.001 , ${index === 0 ? '10' : '00'} , ${index === 4 ? 'FFFF' : 'FF'} `),
    '   ',
    'E',
    'A,AFTER-END.001,0,FFFFFFFF',
    'W,incomplete',
  ].join('\r\n'));
  assert.deepEqual([...parsed.dictionary.values()].map(area => area.accessFlag), flags);
  assert.equal(parsed.dictionary.size, flags.length);
  assert.deepEqual(parsed.addressRange, { startAddress: '0x00000000', endAddress: '0x0000FFFF' });
  assert.deepEqual(parseSdDirectCsv('E\nA,IGNORED.001,0,FF'), { dictionary: new Map(), addressRange: null });
  for (const flag of flags) {
    assert.throws(() => parseSdDirectCsv(`${flag},incomplete`), /ファイル名・開始アドレス・終了アドレス/);
    assert.throws(() => parseSdDirectCsv(`${flag},BAD.001,invalid,FF`), /16進数/);
  }
});

function backend(overrides = {}) {
  return async (command, args) => {
    if (overrides[command]) {
      const result = await overrides[command](args);
      if (command === 'find_dictionary_files') return { warning_files: [], ...result };
      return command === 'read_startup_csv' && typeof result === 'string'
        ? { contents: result, source_folder: 'EXEフォルダ' } : result;
    }
    switch (command) {
      case 'get_executable_directory': return 'C:\\app';
      case 'resolve_drop_directory': return args.paths[0];
      case 'list_child_folders': return [];
      case 'list_directory_files': return [];
      case 'list_file_icons': return {};
      case 'check_startup_csv': return true;
      case 'read_startup_csv': return { contents: csv, source_folder: 'EXEフォルダ' };
      case 'find_dictionary_files': return { files: ['FILE-AA.001'], warning_files: [], from_input: true, input_exists: true };
      default: throw new Error(command);
    }
  };
}

test('pasted quoted folder, file and UNC paths use the drop loader and history in both editions', async () => {
  for (const optionPanel of [true, false]) {
    const paths = ['C:\\案件 A', 'C:\\案件 A\\FILE-AA.001', '\\\\server\\share\\案件 A'];
    const resolved = [];
    const ui = view(backend({ resolve_drop_directory: ({ paths }) => {
      resolved.push(paths);
      return paths[0].endsWith('FILE-AA.001') ? 'C:\\案件 A' : paths[0];
    } }), performance, Date, undefined, optionPanel);
    await ui.mount();
    for (const path of paths) {
      assert.equal(ui.paste(`  "${path}"\r\n`), true);
      await until(() => !ui.initializing.value);
      assert.deepEqual(resolved.at(-1), [path]);
      assert.deepEqual(ui.dropHistory.value.at(-1).paths, [path]);
      assert.equal(ui.sourceDirectory.value, path.endsWith('FILE-AA.001') ? 'C:\\案件 A' : path);
    }
    assert.ok(panelContents(ui).includes('パスを貼り付けて読込'));
    ui.unmount();
    assert.equal(ui.paste('C:\\after-unmount'), false);
    assert.equal(ui.dropHistory.value.length, paths.length);
  }
});

test('paste preserves text editing, dialogs, busy operations and invalid text without changing the source', async () => {
  const ui = view(backend());
  await ui.mount();
  const original = ui.sourceDirectory.value;
  const control = new PasteTarget();
  control.formControl = true;
  for (const target of [control, new PasteTarget(true)]) assert.equal(ui.paste('C:\\ignored', target), false);
  ui.paste('C:\\ignored', undefined, true);
  ui.document.querySelector = () => ({});
  assert.equal(ui.paste('C:\\ignored'), false);
  ui.document.querySelector = () => null;
  for (const state of [ui.initializing, ui.writing, ui.closing]) {
    state.value = true;
    assert.equal(ui.paste('C:\\blocked'), true);
    state.value = false;
  }
  for (const text of ['', 'ordinary text', 'relative\\folder', 'C:relative', 'C:\\one\nC:\\two', '"C:\\unclosed']) ui.paste(text);
  assert.equal(ui.sourceDirectory.value, original);
  assert.deepEqual(ui.dropHistory.value, []);
  ui.unmount();
});

test('unreachable pasted paths report the existing access error and remain in history', async () => {
  const ui = view(backend({ resolve_drop_directory: () => { throw Error('アクセスできません'); } }));
  await ui.mount();
  ui.paste('C:\\missing');
  await until(() => !ui.initializing.value);
  assert.match(ui.pathError.value, /アクセスできません/);
  assert.deepEqual(ui.dropHistory.value[0].paths, ['C:\\missing']);
  ui.unmount();
});

test('drop history records each accepted operation in both editions with original paths and distinct IDs', async () => {
  const timestamp = 1794375128000;
  class FixedDate extends Date { static now() { return timestamp; } }
  for (const optionPanel of [true, false]) {
    const ui = view(backend(), performance, FixedDate, undefined, optionPanel);
    await ui.mount();
    assert.deepEqual(ui.dropHistory.value, []);
    const paths = ['C:\\案件 A\\FILE-AA.001', 'C:\\案件 A\\FILE-BA.001'];
    ui.drop(paths);
    assert.deepEqual(ui.dropHistory.value[0].paths, paths);
    paths[0] = 'C:\\changed';
    assert.equal(ui.dropHistory.value[0].paths[0], 'C:\\案件 A\\FILE-AA.001');
    ui.drop(['C:\\folder']);
    ui.drop(['C:\\folder']);
    assert.equal(ui.dropHistory.value.length, 3);
    assert.equal(new Set(ui.dropHistory.value.map(entry => entry.id)).size, 3);
    assert.ok(ui.dropHistory.value.every(entry => /^[0-9a-f-]{36}$/.test(entry.id) && entry.droppedAt === timestamp));
    assert.deepEqual(ui.dropHistory.value.slice(1).map(entry => entry.paths), [['C:\\folder'], ['C:\\folder']]);
    await until(() => !ui.initializing.value);
    assert.equal(ui.sourceDirectory.value, 'C:\\folder');
    ui.unmount();
  }
});

test('empty drops leave history, saved data and current source unchanged in both editions', async () => {
  for (const pro of [true, false]) {
    const storage = historyStorage();
    const ui = view(backend(), performance, Date, storage, pro);
    await ui.mount();
    ui.drop(['C:\\folder']);
    await until(() => !ui.initializing.value);
    const saved = storage.getItem('sddirecta-drop-history-v1');
    ui.activeOptionTab.value = 'history';
    ui.drop([]);
    assert.equal(ui.dropHistory.value.length, 1);
    assert.equal(storage.getItem('sddirecta-drop-history-v1'), saved);
    assert.equal(ui.sourceDirectory.value, 'C:\\folder');
    assert.equal(ui.activeOptionTab.value, 'history');
    assert.equal(ui.initializing.value, false);
    assert.match(ui.transientNotice.value, /パスを取得できません/);
    assert.ok(ui.messages.value.some(message => message.warning && message.text.includes('もう一度ドロップ')));
    assert.equal(ui.dropReceipts.at(-1).status, 'empty');
    ui.unmount();
    const next = view(backend(), performance, Date, storage, pro);
    await next.mount();
    assert.equal(next.historyStorageError.value, '');
    assert.equal(next.dropHistory.value.length, 1);
    next.unmount();
  }
});

test('history rows sort newest first and break timestamp ties by receipt order without mutating records', () => {
  const ui = view(backend());
  assert.deepEqual(ui.historyRows.value, []);
  ui.dropHistory.value = [
    { id: 'a', droppedAt: 2000, paths: ['C:\\first'] },
    { id: 'b', droppedAt: 1000, paths: ['C:\\older'] },
    { id: 'c', droppedAt: 2000, paths: ['C:\\latest', 'C:\\second'] },
  ];
  assert.deepEqual(ui.historyRows.value.map(entry => entry.id), ['c', 'a', 'b']);
  assert.deepEqual(ui.dropHistory.value.map(entry => entry.id), ['a', 'b', 'c']);
  assert.deepEqual(ui.historyRows.value[0].paths, ['C:\\latest', 'C:\\second']);
});

test('drop history retains accepted operations when path resolution or CSV loading fails', async () => {
  for (const command of ['resolve_drop_directory', 'read_startup_csv']) {
    const ui = view(backend({ [command]: () => { throw new Error('unavailable'); } }));
    await ui.mount();
    ui.drop(['C:\\missing']);
    await until(() => !ui.initializing.value);
    assert.equal(ui.dropHistory.value.length, 1);
    assert.deepEqual(ui.dropHistory.value[0].paths, ['C:\\missing']);
    assert.ok(ui.messages.value.some(message => message.text.includes('unavailable')));
    ui.unmount();
  }
});

test('drop history excludes startup restoration, refresh and folder selection', async () => {
  const ui = view(backend({ resolve_saved_folder: ({ directory }) => directory }), performance, Date, treeStorage());
  await ui.mount();
  assert.equal(ui.selectedFolder.value, 'C:\\parent\\child');
  assert.deepEqual(ui.dropHistory.value, []);
  ui.drop(['C:\\selected']);
  await until(() => !ui.initializing.value);
  const recorded = structuredClone(ui.dropHistory.value);
  ui.key('F5');
  await until(() => !ui.initializing.value);
  await ui.selectFolder('C:\\selected');
  assert.deepEqual(ui.dropHistory.value, recorded);
  ui.unmount();
});

test('drop history excludes drops blocked by SD work, shutdown or a disposed view', async () => {
  const ui = view(backend());
  await ui.mount();
  ui.writing.value = true;
  ui.drop(['C:\\blocked-write']);
  ui.writing.value = false;
  assert.deepEqual(ui.dropHistory.value, []);
  assert.equal(ui.sourceDirectory.value, 'C:\\app');
  ui.event('sd-shutdown-started', 'waiting');
  ui.drop(['C:\\blocked-shutdown']);
  assert.deepEqual(ui.dropHistory.value, []);
  assert.equal(ui.sourceDirectory.value, 'C:\\app');
  ui.unmount();
  ui.drop(['C:\\disposed']);
  assert.deepEqual(ui.dropHistory.value, []);
  assert.deepEqual(ui.dropReceipts.map(receipt => receipt.status), ['ready', 'sd_busy', 'closing', 'disposed']);
});

test('registered folder selection loads files and rejects selection while busy or disposed', async () => {
  const resolved = [];
  const folder = String.raw`C:\registered`;
  const ui = view(backend({ resolve_drop_directory: ({ paths }) => { resolved.push(paths); return folder; } }));
  await ui.mount();
  ui.activeOptionTab.value = 'history';
  await ui.selectRegisteredFolder(folder);
  assert.equal(ui.sourceDirectory.value, folder);
  assert.equal(ui.activeOptionTab.value, 'files');
  assert.deepEqual(resolved, [[folder]]);
  assert.ok(panelContents(ui).includes('登録フォルダーを選択'));
  assert.ok(!panelContents(ui).includes('ドラッグ＆ドロップ'));
  for (const state of [ui.writing, ui.initializing, ui.closing]) {
    state.value = true;
    await ui.selectRegisteredFolder('C:\\blocked');
    state.value = false;
  }
  ui.unmount();
  await ui.selectRegisteredFolder('C:\\disposed');
  assert.equal(resolved.length, 1);
});

test('only registered folder selection lists immediate children, including without CSV and with input fallback', async () => {
  const folder = String.raw`\\server\share\各社設定`;
  for (const exists of [true, false]) {
    const listings = [];
    const ui = view(backend({
      check_startup_csv: () => exists,
      list_child_folders: ({ directory }) => { listings.push(directory); return ['input', '01.会社', '02.会社']; },
    }));
    await ui.selectRegisteredFolder(folder);
    assert.deepEqual(listings, [folder]);
    assert.equal(ui.sourceDirectory.value, folder);
    assert.equal(ui.folderNodes.value.get(folder).expanded, true);
    assert.equal(ui.folderNodes.value.get(folder).childrenListed, true);
    assert.ok(ui.visibleFolders.value.some(({ node }) => node.path === folder + '\\01.会社'));
    assert.equal(ui.folderNodes.value.get(folder + '\\01.会社').expanded, false);
    assert.equal(ui.folderNodes.value.get(folder + '\\01.会社').loaded, false);
    for (const source of ['drop', 'paste', 'history']) {
      await ui.initializeSource([folder], undefined, false, source);
      assert.equal(ui.folderNodes.value.get(folder).childrenListed, false);
    }
    await ui.initializeSource(undefined, folder);
    assert.equal(ui.folderNodes.value.get(folder).childrenListed, false);
    assert.deepEqual(listings, [folder]);
    ui.unmount();
  }
});

test('registered folder child listing failure keeps loaded files and can be retried with the arrow', async () => {
  let fail = true;
  const folder = 'C:\\registered';
  const ui = view(backend({
    find_dictionary_files: () => ({ files: ['FILE-AA.001'], from_input: false }),
    list_child_folders: () => { if (fail) throw new Error('access denied'); return ['child']; },
  }));
  await ui.selectRegisteredFolder(folder);
  assert.equal(ui.writeFiles.value.length, 1);
  assert.equal(ui.folderNodes.value.get(folder).expanded, true);
  assert.ok(ui.messages.value.some(m => m.warning && m.text.includes('子フォルダー一覧を取得できませんでした')));
  fail = false;
  await ui.toggleFolder(folder);
  await ui.toggleFolder(folder);
  assert.ok(ui.visibleFolders.value.some(({ node }) => node.path === folder + '\\child'));
  ui.unmount();
});

test('superseded registered folder selection does not expand the newer source', async () => {
  let resolve;
  const listings = [];
  const ui = view(backend({
    resolve_drop_directory: () => new Promise(done => { resolve = done; }),
    list_child_folders: ({ directory }) => { listings.push(directory); return ['child']; },
  }));
  const selection = ui.selectRegisteredFolder('C:\\old');
  await ui.initializeSource(undefined, 'C:\\new');
  resolve('C:\\old');
  await selection;
  assert.equal(ui.sourceDirectory.value, 'C:\\new');
  assert.deepEqual(listings, []);
  ui.unmount();
});

test('unfiltered registered folders display direct files independently of TS matches and input fallback', async () => {
  const calls = [];
  const ui = view(backend({
    list_directory_files: args => {
      calls.push(args);
      return [{ filename: 'readme.txt', metadata: { size: 12, modified_at: 2000 } },
        { filename: 'no-extension', metadata: { size: 0, modified_at: null } }];
    },
    open_grid_file: args => { calls.push(args); },
  }));
  await ui.mount();
  const rule = ui.historyPathRules.value.find(rule => rule.label === '共有');
  await ui.selectRegisteredFolder(rule.folder);
  assert.equal(ui.activeOptionTab.value, 'files');
  assert.deepEqual(calls.at(-1), { directory: rule.folder });
  assert.equal(ui.displayedDirectory.value, rule.folder + '\\input');
  assert.deepEqual(ui.generalFiles.value.map(file => file.filename), ['readme.txt', 'no-extension']);
  assert.equal(ui.generalFiles.value[0].size, 12);
  assert.equal(ui.generalFiles.value[1].modifiedAt, null);
  assert.deepEqual(ui.writeFiles.value.map(file => file.filename), ['FILE-AA.001']);
  await ui.openGridFile('readme.txt', false, true);
  assert.deepEqual(calls.at(-1), { directory: rule.folder, filename: 'readme.txt' });
  await ui.openGridFile('not-listed.txt', false, true);
  assert.equal(calls.filter(call => call.filename).length, 1);
  const fixed = ui.historyPathRules.value[0];
  await ui.selectRegisteredFolder(fixed.folder);
  assert.equal(ui.activeOptionTab.value, 'files');
  assert.deepEqual(ui.generalFiles.value.map(file => file.filename), ['readme.txt', 'no-extension']);
  ui.unmount();
});

test('merged listing excludes displayed TS files only in the same directory and always lists the selected root', async () => {
  let fromInput = false;
  const directories = [];
  const ui = view(backend({
    find_dictionary_files: () => ({ files: ['FILE-AA.001'], from_input: fromInput }),
    list_directory_files: ({ directory }) => {
      directories.push(directory);
      return ['file-aa.001', 'notes.txt'].map(filename => ({ filename, metadata: { size: 0, modified_at: null } }));
    },
  }));
  await ui.mount();
  assert.deepEqual(ui.generalFiles.value.map(file => file.filename), ['notes.txt']);
  fromInput = true;
  await ui.initializeSource(undefined, 'D:\\selected');
  assert.equal(ui.displayedDirectory.value, 'D:\\selected\\input');
  assert.deepEqual(ui.generalFiles.value.map(file => file.filename), ['file-aa.001', 'notes.txt']);
  assert.deepEqual(directories, ['C:\\app', 'D:\\selected']);
  ui.unmount();
});

test('merged grid renders other files below TS rows with metadata only in filename tooltips', async () => {
  const { parse, compileScript } = require('@vue/compiler-sfc');
  const { createSSRApp } = require('vue');
  const { renderToString } = require('@vue/server-renderer');
  const { descriptor } = parse(readFileSync('src/components/OptionGrid.vue', 'utf8'));
  const script = compileScript(descriptor, { id: 'merged-grid-test', inlineTemplate: true });
  const exports = {};
  new Function('require', 'exports', transpile(script.content))(name => name === './MainUpdateEditor.vue' ? { default: { render: () => null } } : name === '../utils/gridColumnResize'
    ? utility('src/utils/gridColumnResize.ts') : name === '../utils/fileTimestamp' ? utility('src/utils/fileTimestamp.ts') : require(name), exports);
  const html = (await renderToString(createSSRApp(exports.default, {
    directory: 'C:\\selected', files: [{ filename: 'FILE-AA.001', description: 'TS', individualInfo: '' }],
    otherFiles: [{ filename: 'notes.txt', description: '', individualInfo: '', size: 1024,
      modifiedAt: new Date(2026, 10, 18, 10, 30, 0).getTime() },
      { filename: '2026121006192811-00007480-00003835.dat', ...utility('src/utils/fiveMFile.ts').fiveMFileInfo('2026121006192811-00007480-00003835.dat') }],
  }))).replace(/<!--[\s\S]*?-->/g, '');
  assert.ok(html.indexOf('FILE-AA.001') < html.indexOf('その他のファイル'));
  assert.ok(html.indexOf('その他のファイル') < html.indexOf('notes.txt'));
  assert.match(html, /title="notes\.txt\nサイズ: 1KB\n更新日時: 2026\/11\/18 10:30:00"/);
  const rows = html.match(/<tr[^>]*>[^]*?<\/tr>/g);
  const notesRow = rows.find(row => row.includes('notes.txt'));
  assert.deepEqual([...notesRow.matchAll(/<td\b[^>]*>([^]*?)<\/td>/g)].map(match => match[1].replace(/<[^>]*>/g, '').trim()), ['', '', 'notes.txt', '', '', '']);
  assert.doesNotMatch(notesRow, /type="checkbox"/);
  const fiveMRow = rows.at(-1);
  assert.match(fiveMRow, /class="five-m-description">5Mファイル<\/span>/);
  assert.match(fiveMRow, /aria-label="5Mファイルを分解"/);
  assert.match(fiveMRow, /26-12-10 06:19:28\.11 7480号\(3835\)/);
  assert.doesNotMatch(html, /<span>(サイズ|更新日時)<\/span>/);
});

test('general file listing handles errors, empty directories, reloads and stale replies', async () => {
  let resolve;
  let fail = true;
  const ui = view(backend({ list_directory_files: () => {
    if (fail) throw Error('access denied');
    return new Promise(done => { resolve = done; });
  } }));
  await ui.mount();
  await ui.selectOptionTab('files');
  assert.match(ui.directoryFilesError.value, /access denied/);
  assert.equal(ui.directoryFilesLoading.value, false);
  assert.deepEqual(ui.generalFiles.value, []);
  fail = false;
  const pending = ui.refreshDirectoryFiles();
  assert.equal(ui.directoryFilesLoading.value, true);
  ui.activeOptionTab.value = 'history';
  await ui.initializeSource(undefined, 'D:\\new');
  resolve([{ filename: 'stale.txt', metadata: { size: 1, modified_at: null } }]);
  await pending;
  assert.deepEqual(ui.generalFiles.value, []);
  const empty = ui.selectOptionTab('files');
  resolve([]);
  await empty;
  assert.equal(ui.directoryFilesError.value, '');
  assert.equal(ui.directoryFilesLoading.value, false);
  assert.deepEqual(ui.generalFiles.value, []);
  ui.unmount();
});

test('general file listing does not execute for lite, busy or disposed views', async () => {
  let calls = 0;
  const makeView = optionPanel => view(backend({ list_directory_files: () => { calls++; return []; } }), performance, Date, undefined, optionPanel);
  const lite = makeView(false);
  await lite.mount();
  await lite.selectOptionTab('files');
  lite.unmount();
  const pro = makeView(true);
  await pro.mount();
  calls = 0;
  for (const state of [pro.initializing, pro.writing, pro.closing]) {
    state.value = true;
    await pro.refreshDirectoryFiles();
    state.value = false;
  }
  pro.unmount();
  await pro.refreshDirectoryFiles();
  assert.equal(calls, 0);
});

test('file icons load after the listing in bounded batches and do not replace file information', async () => {
  const batches = [];
  let finishFirst;
  const ui = view(backend({
    list_directory_files: () => Array.from({ length: 65 }, (_, i) => ({ filename: `${i}.exe`, metadata: { size: i, modified_at: null } })),
    list_file_icons: ({ filenames }) => {
      if (filenames[0] === 'FILE-AA.001') return {};
      batches.push(filenames);
      if (batches.length === 1) return new Promise(done => { finishFirst = done; });
      return Object.fromEntries(filenames.map(name => [name, 'data:image/png;base64,icon']));
    },
  }));
  await ui.mount();
  assert.equal(ui.directoryFilesLoading.value, false);
  assert.equal(ui.generalFiles.value.length, 65);
  assert.equal(ui.generalFiles.value[0].icon, undefined);
  finishFirst({ '0.exe': 'data:image/png;base64,first' });
  await until(() => !!ui.generalFiles.value[64].icon);
  assert.deepEqual(batches.map(batch => batch.length), [8, 8, 8, 8, 8, 8, 8, 8, 1]);
  assert.equal(ui.generalFiles.value[0].icon, 'data:image/png;base64,first');
  assert.equal(ui.generalFiles.value[1].icon, undefined);
  assert.equal(ui.generalFiles.value[64].size, 64);
  ui.unmount();
});

test('TS rows share icons from the actual matched folder without reloading unchanged matches', async () => {
  for (const fromInput of [true, false]) {
    const calls = [];
    const ui = view(backend({
      read_startup_csv: () => 'A,FILE-BM.001,0,1FF\nE',
      find_dictionary_files: () => ({ ...outputMatch(), from_input: fromInput }),
      list_file_icons: args => { calls.push(args); return { 'FILE-BM.001': 'data:image/png;base64,bm' }; },
    }));
    await ui.mount();
    await until(() => !!ui.optionFiles.value[0]?.icon);
    assert.equal(ui.optionFiles.value.length, 2);
    assert.ok(ui.optionFiles.value.every(file => file.icon === 'data:image/png;base64,bm'));
    assert.deepEqual(calls, [{ directory: fromInput ? 'C:\\app\\input' : 'C:\\app', filenames: ['FILE-BM.001'] }]);
    await ui.refreshMatchedFiles();
    assert.equal(calls.length, 1);
    ui.unmount();
  }
});

test('TS icon replies are discarded after folder changes and lite does not request icons', async () => {
  let finish;
  const ui = view(backend({ list_file_icons: () => new Promise(done => { finish = done; }) }));
  await ui.mount();
  const old = finish;
  await ui.initializeSource(undefined, 'D:\\new');
  old({ 'FILE-AA.001': 'data:image/png;base64,old' });
  finish({ 'FILE-AA.001': 'data:image/png;base64,new' });
  await until(() => ui.optionFiles.value[0]?.icon === 'data:image/png;base64,new');
  ui.unmount();
  let calls = 0;
  const lite = view(backend({ list_file_icons: () => { calls++; return {}; } }), performance, Date, undefined, false);
  await lite.mount();
  assert.equal(calls, 0);
  lite.unmount();
});

test('merged lists reuse cached icons and retrieve changed metadata again', async () => {
  let calls = 0;
  let size = 512;
  let modified = 2000;
  const ui = view(backend({
    read_startup_csv: () => 'A,FILE-BM.001,0,1FF\nE',
    find_dictionary_files: () => ({ ...outputMatch(), from_input: false,
      file_metadata: { 'FILE-BM.001': { size, modified_at: modified } } }),
    list_directory_files: () => [{ filename: 'FILE-BM.001', metadata: { size, modified_at: modified } }],
    list_file_icons: () => { calls++; return { 'FILE-BM.001': `data:image/png;base64,${calls}` }; },
  }));
  await ui.mount();
  await until(() => !!ui.optionFiles.value[0]?.icon);
  assert.equal(calls, 1);
  await ui.selectOptionTab('files');
  assert.deepEqual(ui.generalFiles.value, []);
  await ui.selectOptionTab('files');
  await ui.initializeSource(undefined, 'C:\\app');
  assert.equal(calls, 1);
  assert.equal(ui.optionFiles.value[0].icon, 'data:image/png;base64,1');
  size = 1024;
  await ui.refreshMatchedFiles();
  await until(() => ui.optionFiles.value[0]?.icon === 'data:image/png;base64,2');
  await ui.selectOptionTab('files');
  assert.deepEqual(ui.generalFiles.value, []);
  assert.equal(calls, 2);
  modified = 3000;
  await ui.selectOptionTab('files');
  await ui.refreshMatchedFiles();
  await until(() => ui.optionFiles.value[0]?.icon === 'data:image/png;base64,3');
  assert.equal(calls, 3);
  ui.unmount();
});

test('late icon replies cannot update a newly selected folder and icon errors preserve files', async () => {
  let finishIcons;
  let fail = false;
  const ui = view(backend({
    list_directory_files: () => [{ filename: 'same.exe', metadata: { size: 4, modified_at: null } }],
    list_file_icons: ({ filenames }) => {
      if (filenames[0] === 'FILE-AA.001') return {};
      if (fail) throw Error('icon unavailable');
      return new Promise(done => { finishIcons = done; });
    },
  }));
  await ui.mount();
  await ui.selectOptionTab('files');
  const oldReply = finishIcons;
  ui.activeOptionTab.value = 'files';
  await ui.initializeSource(undefined, 'D:\\new');
  fail = true;
  await ui.selectOptionTab('files');
  oldReply({ 'same.exe': 'data:image/png;base64,stale' });
  await until(() => panelContents(ui).some(line => line.warning && line.text.includes('icon unavailable')));
  assert.equal(ui.generalFiles.value.length, 1);
  assert.equal(ui.generalFiles.value[0].icon, undefined);
  assert.equal(ui.directoryFilesError.value, '');
  ui.unmount();
});

test('history replay uses all original paths and current file information without modifying saved history', async () => {
  const storage = historyStorage();
  const resolvedPaths = [];
  let updated = false;
  const ui = view(backend({
    resolve_drop_directory: ({ paths }) => { resolvedPaths.push(paths); return 'C:\\案件 A'; },
    find_dictionary_files: () => ({ files: ['FILE-AA.001'], from_input: true, input_exists: true,
      file_metadata: { 'FILE-AA.001': { size: updated ? 20 : 10, modified_at: updated ? 2000 : 1000 } },
      individual_infos: { 'FILE-AA.001': { value: updated ? 'new' : 'old' } } }),
  }), performance, Date, storage);
  await ui.mount();
  const paths = ['C:\\案件 A\\FILE-AA.001', 'C:\\案件 A\\FILE-BA.001'];
  ui.drop(paths);
  await until(() => !ui.initializing.value);
  const entry = structuredClone(ui.dropHistory.value[0]);
  const saved = storage.getItem('sddirecta-drop-history-v1');
  ui.activeOptionTab.value = 'history';
  ui.selectHistory(entry.id);
  assert.equal(ui.selectedHistoryId.value, entry.id);
  assert.equal(resolvedPaths.length, 1);
  assert.equal(ui.activeOptionTab.value, 'history');
  updated = true;
  await ui.reopenHistory(entry.id);
  assert.equal(ui.activeOptionTab.value, 'files');
  assert.equal(ui.sourceDirectory.value, 'C:\\案件 A');
  assert.equal(ui.displayedDirectory.value, 'C:\\案件 A\\input');
  assert.deepEqual(resolvedPaths, [paths, paths]);
  assert.equal(ui.writeFiles.value[0].size, 20);
  assert.equal(ui.writeFiles.value[0].modifiedAt, 2000);
  assert.equal(ui.writeFiles.value[0].individualInfo, 'new');
  assert.deepEqual(ui.dropHistory.value, [entry]);
  assert.equal(storage.getItem('sddirecta-drop-history-v1'), saved);
  assert.ok(panelContents(ui).includes('履歴から再読込'));
  assert.ok(!panelContents(ui).includes('ドラッグ＆ドロップ'));
  ui.unmount();
});

test('history replay retains records and reports unavailable paths, CSV and matching failures', async () => {
  for (const overrides of [
    { resolve_drop_directory: () => { throw new Error('path missing'); } },
    { resolve_drop_directory: () => { throw new Error('network unavailable or access denied'); } },
    { check_startup_csv: () => false },
    { read_startup_csv: () => { throw new Error('CSV unavailable'); } },
    { find_dictionary_files: () => { throw new Error('matching failed'); } },
    { find_dictionary_files: () => ({ files: [], from_input: false }) },
  ]) {
    const storage = historyStorage();
    const entry = { id: '00000000-0000-4000-8000-000000000001', droppedAt: 1000, paths: ['C:\\missing'] };
    storage.setItem('sddirecta-drop-history-v1', JSON.stringify({ version: 1, entries: [entry] }));
    const ui = view(backend(overrides), performance, Date, storage);
    await ui.mount();
    const saved = storage.getItem('sddirecta-drop-history-v1');
    await ui.reopenHistory(entry.id);
    assert.deepEqual(ui.dropHistory.value, [entry]);
    assert.equal(storage.getItem('sddirecta-drop-history-v1'), saved);
    assert.equal(ui.canSdWrite.value, false);
    assert.equal(ui.initializing.value, false);
    assert.match(ui.messages.value.map(message => message.text).join('\n'),
      /path missing|network unavailable|sdDirectaxs.csv無し|CSV unavailable|matching failed|書き込み対象ファイルはありません/);
    ui.unmount();
  }
});

test('transient source access retries once in both editions and keeps a single history entry', async () => {
  for (const pro of [true, false]) {
    let calls = 0;
    const ui = view(backend({ resolve_drop_directory: ({ paths, timeoutMs }) => {
      calls++;
      assert.ok(timeoutMs > 0 && timeoutMs <= 2000);
      if (calls === 1) throw { message: '一時的な共有違反', retryable: true };
      return paths[0];
    } }), performance, Date, undefined, pro);
    await ui.mount();
    ui.drop(['C:\\folder']);
    assert.equal(ui.initializing.value, true);
    await new Promise(resolve => setTimeout(resolve, 250));
    await until(() => !ui.initializing.value);
    assert.equal(calls, 2);
    assert.equal(ui.sourceDirectory.value, 'C:\\folder');
    assert.equal(ui.dropHistory.value.length, 1);
    assert.ok(ui.messages.value.some(message => message.text.includes('再試行')));
    assert.equal(ui.dropReceipts.at(-1).status, 'accepted');
    ui.unmount();
  }
});

test('a newer source prevents the previous pending retry from running', async () => {
  const paths = [];
  const ui = view(backend({ resolve_drop_directory: args => {
    paths.push(args.paths[0]);
    if (args.paths[0] === 'C:\\old') throw { message: 'temporary', retryable: true };
    return args.paths[0];
  } }));
  await ui.mount();
  ui.drop(['C:\\old']);
  await until(() => ui.messages.value.some(message => message.text.includes('再試行')));
  ui.drop(['C:\\new']);
  await until(() => !ui.initializing.value);
  await new Promise(resolve => setTimeout(resolve, 250));
  assert.deepEqual(paths, ['C:\\old', 'C:\\new']);
  assert.equal(ui.sourceDirectory.value, 'C:\\new');
  assert.equal(ui.pathError.value, '');
  assert.equal(ui.dropReceipts.at(-1).reading, true);
  ui.unmount();
});

test('access timeout unlocks both editions, retains history and allows manual retry', async () => {
  for (const optionPanel of [true, false]) {
    let failed = true;
    const calls = [];
    const service = backend({ resolve_drop_directory: ({ paths }) => {
      if (failed) throw '2秒以内にフォルダーへのアクセスを確認できませんでした（タイムアウト）';
      return paths[0];
    } });
    const ui = view(async (command, args) => {
      calls.push(command);
      return service(command, args);
    }, performance, Date, undefined, optionPanel);
    await ui.mount();
    calls.length = 0;
    const paths = ['\\\\server\\share\\folder'];
    ui.drop(paths);
    await until(() => !ui.initializing.value);
    assert.deepEqual(calls, ['resolve_drop_directory']);
    assert.match(ui.pathError.value, /2秒.*タイムアウト/);
    assert.ok(ui.pathError.value.includes(paths[0]));
    assert.ok(ui.messages.value.some(message => message.warning && message.text.includes('タイムアウト')));
    assert.equal(ui.sourceDirectory.value, '');
    assert.equal(ui.canSdWrite.value, false);
    assert.equal(ui.historyBusy.value, false);
    const entry = structuredClone(ui.dropHistory.value[0]);
    await ui.reopenHistory(entry.id);
    assert.deepEqual(ui.dropHistory.value, [entry]);
    assert.equal(ui.initializing.value, false);
    failed = false;
    await ui.reopenHistory(entry.id);
    assert.equal(ui.pathError.value, '');
    assert.equal(ui.sourceDirectory.value, paths[0]);
    assert.deepEqual(ui.dropHistory.value, [entry]);
    ui.unmount();
  }
});

test('registered folder access failure skips follow-up listings and permits another selection', async () => {
  const calls = [];
  const service = backend({ resolve_drop_directory: () => { throw 'アクセス権限がありません'; } });
  const ui = view(async (command, args) => { calls.push(command); return service(command, args); });
  const folder = ui.historyPathRules.value[0].folder;
  await ui.selectRegisteredFolder(folder);
  assert.deepEqual(calls, ['resolve_drop_directory']);
  assert.equal(ui.initializing.value, false);
  assert.ok(ui.pathError.value.includes(folder));
  assert.match(ui.pathError.value, /アクセス権限/);
  ui.unmount();
});

test('history selection and replay respect loading, SD work, shutdown, missing rows and disposal', async () => {
  let calls = 0;
  const ui = view(backend({ resolve_drop_directory: () => { calls++; return 'C:\\folder'; } }));
  await ui.mount();
  const entry = { id: 'history-row', droppedAt: 1000, paths: ['C:\\folder'] };
  ui.dropHistory.value = [entry];
  ui.activeOptionTab.value = 'history';
  for (const busy of [ui.initializing, ui.writing]) {
    busy.value = true;
    assert.equal(ui.historyBusy.value, true);
    ui.selectHistory(entry.id);
    await ui.reopenHistory(entry.id);
    assert.equal(ui.selectedHistoryId.value, null);
    assert.equal(ui.activeOptionTab.value, 'history');
    busy.value = false;
  }
  await ui.reopenHistory('removed-row');
  ui.event('sd-shutdown-started', 'waiting');
  await ui.reopenHistory(entry.id);
  ui.unmount();
  await ui.reopenHistory(entry.id);
  assert.equal(calls, 0);
  assert.equal(ui.sourceDirectory.value, 'C:\\app');
});

test('a new drop takes priority over an older history replay still resolving its paths', async () => {
  let release;
  const waiting = new Promise(resolve => { release = resolve; });
  const ui = view(backend({ resolve_drop_directory: async ({ paths }) => {
    if (paths[0] === 'C:\\old') { await waiting; return 'C:\\old'; }
    return paths[0];
  } }));
  await ui.mount();
  const entry = { id: 'old-history-row', droppedAt: 1000, paths: ['C:\\old'] };
  ui.dropHistory.value = [entry];
  const replay = ui.reopenHistory(entry.id);
  assert.equal(ui.initializing.value, true);
  ui.drop(['C:\\new']);
  await until(() => !ui.initializing.value);
  release();
  await replay;
  assert.equal(ui.sourceDirectory.value, 'C:\\new');
  assert.deepEqual(ui.dropHistory.value[0], entry);
  assert.equal(ui.dropHistory.value.length, 2);
  ui.unmount();
});

test('history copy uses the full individual path without replaying or changing saved history, even during SD work', async () => {
  const storage = historyStorage();
  let resolutions = 0;
  const ui = view(backend({ resolve_drop_directory: () => { resolutions++; return 'C:\\案件 A'; } }), performance, Date, storage);
  await ui.mount();
  const paths = ['C:\\' + '長い案件名 '.repeat(40) + '\\FILE-AA.001', '\\\\server\\share\\案件 B\\FILE-BA.001'];
  ui.drop(paths);
  await until(() => !ui.initializing.value);
  ui.activeOptionTab.value = 'history';
  const entries = structuredClone(ui.dropHistory.value);
  const saved = storage.getItem('sddirecta-drop-history-v1');
  const source = ui.sourceDirectory.value;
  for (const index of [0, 1]) {
    ui.writing.value = true;
    await ui.copyHistoryPath(entries[0].id, index);
    assert.equal(ui.copied, paths[index]);
    assert.equal(ui.transientNotice.value, 'フルパスをコピーしました');
    ui.writing.value = false;
  }
  assert.equal(resolutions, 1);
  assert.equal(ui.activeOptionTab.value, 'history');
  assert.equal(ui.selectedHistoryId.value, null);
  assert.equal(ui.sourceDirectory.value, source);
  assert.deepEqual(ui.dropHistory.value, entries);
  assert.equal(storage.getItem('sddirecta-drop-history-v1'), saved);
  ui.unmount();
});

test('history copy reports clipboard failures without changing the current source or history', async () => {
  const ui = view(backend(), performance, Date, undefined, true, async () => { throw new Error('Clipboard denied'); });
  await ui.mount();
  ui.dropHistory.value = [{ id: 'copy-row', droppedAt: 1000, paths: ['C:\\file'] }];
  await ui.copyHistoryPath('copy-row', 0);
  assert.equal(ui.transientNotice.value, 'フルパスをコピーできませんでした');
  assert.ok(ui.messages.value.some(message => message.warning && message.text.includes('Clipboard denied')));
  assert.equal(ui.sourceDirectory.value, 'C:\\app');
  assert.equal(ui.dropHistory.value.length, 1);
  ui.unmount();
});

test('history copy ignores missing paths and callbacks after disposal', async () => {
  let writes = 0, release;
  const waiting = new Promise(resolve => { release = resolve; });
  const ui = view(backend(), performance, Date, undefined, true, async () => { writes++; await waiting; });
  await ui.mount();
  ui.dropHistory.value = [{ id: 'copy-row', droppedAt: 1000, paths: ['C:\\file'] }];
  await ui.copyHistoryPath('missing-row', 0);
  await ui.copyHistoryPath('copy-row', 1);
  assert.equal(writes, 0);
  const copying = ui.copyHistoryPath('copy-row', 0);
  ui.unmount();
  release();
  await copying;
  await ui.copyHistoryPath('copy-row', 0);
  assert.equal(writes, 1);
  assert.equal(ui.transientNotice.value, '');
});

test('favorite toggles only the chosen history ID and survives restarts and edition changes', async () => {
  const storage = historyStorage();
  const ui = view(backend(), performance, Date, storage);
  await ui.mount();
  ui.drop(['C:\\same']);
  ui.drop(['C:\\same']);
  await until(() => !ui.initializing.value);
  const before = structuredClone(ui.dropHistory.value);
  const order = ui.historyRows.value.map(entry => entry.id);
  ui.activeOptionTab.value = 'history';
  ui.writing.value = true;
  ui.toggleHistoryFavorite(before[0].id);
  ui.writing.value = false;
  assert.deepEqual(ui.dropHistory.value, [{ ...before[0], favorite: true }, before[1]]);
  assert.deepEqual(ui.historyRows.value.map(entry => entry.id), order);
  assert.equal(ui.activeOptionTab.value, 'history');
  assert.equal(ui.selectedHistoryId.value, null);
  const entries = structuredClone(ui.dropHistory.value);
  ui.unmount();
  const next = view(backend(), performance, Date, storage, false);
  await next.mount();
  assert.deepEqual(next.dropHistory.value, entries);
  next.toggleHistoryFavorite(before[0].id);
  assert.equal(next.dropHistory.value[0].favorite, false);
  assert.deepEqual(JSON.parse(storage.getItem('sddirecta-drop-history-v1')).entries,
    [{ ...before[0], favorite: false }, before[1]]);
  next.unmount();
  const last = view(backend(), performance, Date, storage);
  await last.mount();
  assert.equal(last.dropHistory.value[0].favorite, false);
  last.unmount();
});

test('favorite save failures retain prior data and retry all changes without altering source or timestamps', async () => {
  const storage = historyStorage();
  const write = storage.setItem;
  let fail = false;
  storage.setItem = (key, value) => {
    if (key === 'sddirecta-drop-history-v1' && fail) throw Error('quota');
    write(key, value);
  };
  const ui = view(backend(), performance, Date, storage);
  await ui.mount();
  ui.drop(['C:\\folder']);
  await until(() => !ui.initializing.value);
  const entry = structuredClone(ui.dropHistory.value[0]);
  const saved = storage.getItem('sddirecta-drop-history-v1');
  fail = true;
  ui.toggleHistoryFavorite(entry.id);
  assert.equal(ui.dropHistory.value[0].favorite, true);
  assert.equal(storage.getItem('sddirecta-drop-history-v1'), saved);
  assert.match(ui.historyStorageError.value, /今回の変更/);
  assert.equal(ui.sourceDirectory.value, 'C:\\folder');
  fail = false;
  ui.toggleHistoryFavorite(entry.id);
  assert.equal(ui.historyStorageError.value, '');
  assert.deepEqual(JSON.parse(storage.getItem('sddirecta-drop-history-v1')).entries, [{ ...entry, favorite: false }]);
  ui.event('sd-shutdown-started', 'waiting');
  ui.toggleHistoryFavorite(entry.id);
  assert.equal(ui.dropHistory.value[0].favorite, false);
  ui.unmount();
  ui.toggleHistoryFavorite(entry.id);
  ui.toggleHistoryFavorite('missing');
  assert.equal(ui.dropHistory.value[0].favorite, false);
});

test('history groups partition one collection without duplicates and move favorites in timestamp order', () => {
  const ui = view(backend());
  assert.deepEqual(ui.historyGroups.value.map(group => group.entries), [[], []]);
  const entries = [
    { id: 'older', droppedAt: 1000, paths: ['C:\\older'], favorite: true },
    { id: 'newer', droppedAt: 2000, paths: ['C:\\newer'] },
    { id: 'latest', droppedAt: 2000, paths: ['C:\\latest'], favorite: true },
  ];
  ui.dropHistory.value = entries;
  const ids = () => ui.historyGroups.value.map(group => group.entries.map(entry => entry.id));
  assert.deepEqual(ids(), [['latest', 'older'], ['newer']]);
  ui.toggleHistoryFavorite('newer');
  assert.deepEqual(ids(), [['latest', 'newer', 'older'], []]);
  ui.toggleHistoryFavorite('latest');
  assert.deepEqual(ids(), [['newer', 'older'], ['latest']]);
  assert.equal(new Set(ids().flat()).size, entries.length);
  assert.deepEqual(entries.map(entry => entry.id), ['older', 'newer', 'latest']);
  assert.equal(ui.historyGroups.value[0].entries[1], entries[0]);
  ui.unmount();
});

test('favorites and normal history both replay original paths without changing their groups', async () => {
  const ui = view(backend());
  await ui.mount();
  ui.dropHistory.value = [
    { id: 'favorite', droppedAt: 1000, paths: ['C:\\favorite'], favorite: true },
    { id: 'normal', droppedAt: 2000, paths: ['C:\\normal'] },
  ];
  for (const group of ui.historyGroups.value) {
    await ui.reopenHistory(group.entries[0].id);
    assert.equal(ui.sourceDirectory.value, group.entries[0].paths[0]);
  }
  assert.deepEqual(ui.historyGroups.value.map(group => group.entries.map(entry => entry.id)), [['favorite'], ['normal']]);
  ui.unmount();
});

test('history deletion removes only the chosen ID, preserves favorites and current file information, and persists across restart', async () => {
  const storage = historyStorage();
  const ui = view(backend(), performance, Date, storage);
  await ui.mount();
  for (let i = 0; i < 3; i++) ui.drop(['C:\\same']);
  await until(() => !ui.initializing.value);
  const [protectedEntry, retainedEntry, removedEntry] = structuredClone(ui.dropHistory.value);
  ui.toggleHistoryFavorite(protectedEntry.id);
  const before = storage.getItem('sddirecta-drop-history-v1');
  ui.deleteHistory(protectedEntry.id);
  ui.deleteHistory('missing');
  assert.equal(storage.getItem('sddirecta-drop-history-v1'), before);
  ui.selectHistory(removedEntry.id);
  ui.activeOptionTab.value = 'history';
  const source = ui.sourceDirectory.value, files = ui.writeFiles.value, matched = ui.matchedFiles.value;
  ui.writing.value = true;
  ui.deleteHistory(removedEntry.id);
  ui.writing.value = false;
  const expected = [{ ...protectedEntry, favorite: true }, retainedEntry];
  assert.deepEqual(ui.dropHistory.value, expected);
  assert.equal(ui.selectedHistoryId.value, null);
  assert.equal(ui.activeOptionTab.value, 'history');
  assert.equal(ui.sourceDirectory.value, source);
  assert.deepEqual(ui.writeFiles.value, files);
  assert.deepEqual(ui.matchedFiles.value, matched);
  assert.deepEqual(JSON.parse(storage.getItem('sddirecta-drop-history-v1')).entries, expected);
  ui.unmount();
  const next = view(backend(), performance, Date, storage, false);
  await next.mount();
  assert.deepEqual(next.dropHistory.value, expected);
  next.toggleHistoryFavorite(protectedEntry.id);
  next.deleteHistory(protectedEntry.id);
  next.deleteHistory(retainedEntry.id);
  assert.deepEqual(next.dropHistory.value, []);
  next.unmount();
  const last = view(backend(), performance, Date, storage);
  await last.mount();
  assert.deepEqual(last.dropHistory.value, []);
  last.unmount();
});

test('history deletion keeps earlier saved data on failure and retries without disturbing another selected row', async () => {
  const storage = historyStorage();
  const write = storage.setItem;
  let fail = false;
  storage.setItem = (key, value) => {
    if (key === 'sddirecta-drop-history-v1' && fail) throw Error('storage denied');
    write(key, value);
  };
  const ui = view(backend(), performance, Date, storage);
  await ui.mount();
  ui.drop(['C:\\first']);
  ui.drop(['C:\\second']);
  await until(() => !ui.initializing.value);
  const [first, second] = ui.dropHistory.value;
  ui.selectHistory(second.id);
  const saved = storage.getItem('sddirecta-drop-history-v1');
  fail = true;
  ui.deleteHistory(first.id);
  assert.equal(ui.selectedHistoryId.value, second.id);
  assert.equal(storage.getItem('sddirecta-drop-history-v1'), saved);
  assert.match(ui.historyStorageError.value, /保存できません/);
  assert.deepEqual(ui.dropHistory.value.map(entry => entry.id), [second.id]);
  fail = false;
  ui.toggleHistoryFavorite(second.id);
  assert.equal(ui.historyStorageError.value, '');
  assert.equal(JSON.parse(storage.getItem('sddirecta-drop-history-v1')).entries.length, 1);
  ui.unmount();
});

test('history deletion is refused during shutdown and after view disposal', async () => {
  const ui = view(backend());
  await ui.mount();
  ui.dropHistory.value = [{ id: 'row', droppedAt: 1000, paths: ['C:\\file'] }];
  ui.event('sd-shutdown-started', 'waiting');
  ui.deleteHistory('row');
  assert.equal(ui.dropHistory.value.length, 1);
  ui.unmount();
  ui.deleteHistory('row');
  assert.equal(ui.dropHistory.value.length, 1);
});

function mockHistoryClearDialog(ui) {
  const dialog = { open: false, opens: 0,
    showModal() { this.open = true; this.opens++; }, close() { this.open = false; } };
  ui.historyClearDialog.value = dialog;
  return dialog;
}

test('history clear confirms deletion of ordinary entries, preserves favorites and current view, and persists across restart', async () => {
  const storage = historyStorage();
  const ui = view(backend(), performance, Date, storage);
  const dialog = mockHistoryClearDialog(ui);
  await ui.mount();
  for (let i = 0; i < 3; i++) ui.drop(['C:\\same']);
  await until(() => !ui.initializing.value);
  const [favorite, ordinary] = ui.dropHistory.value;
  ui.toggleHistoryFavorite(favorite.id);
  ui.selectHistory(ordinary.id);
  ui.activeOptionTab.value = 'history';
  const before = structuredClone(ui.dropHistory.value);
  const saved = storage.getItem('sddirecta-drop-history-v1');
  const source = ui.sourceDirectory.value, files = ui.writeFiles.value;
  ui.requestHistoryClear();
  ui.requestHistoryClear();
  assert.equal(dialog.opens, 1);
  assert.deepEqual(ui.dropHistory.value, before);
  ui.cancelHistoryClear();
  ui.confirmHistoryClear();
  assert.equal(storage.getItem('sddirecta-drop-history-v1'), saved);
  ui.writing.value = true;
  ui.requestHistoryClear();
  ui.confirmHistoryClear();
  ui.writing.value = false;
  assert.equal(dialog.open, false);
  assert.deepEqual(ui.dropHistory.value, [before[0]]);
  assert.equal(ui.selectedHistoryId.value, null);
  assert.equal(ui.activeOptionTab.value, 'history');
  assert.equal(ui.sourceDirectory.value, source);
  assert.deepEqual(ui.writeFiles.value, files);
  ui.unmount();
  const next = view(backend(), performance, Date, storage, false);
  await next.mount();
  assert.deepEqual(next.dropHistory.value, [before[0]]);
  next.unmount();
});

test('history clear keeps new drops and newly protected rows received while confirmation is open', async () => {
  const ui = view(backend());
  const dialog = mockHistoryClearDialog(ui);
  await ui.mount();
  ui.drop(['C:\\first']);
  ui.drop(['C:\\second']);
  await until(() => !ui.initializing.value);
  const [first] = ui.dropHistory.value;
  ui.requestHistoryClear();
  ui.toggleHistoryFavorite(first.id);
  ui.selectHistory(first.id);
  ui.drop(['C:\\new']);
  await until(() => !ui.initializing.value);
  ui.confirmHistoryClear();
  assert.equal(dialog.open, false);
  assert.deepEqual(ui.dropHistory.value.map(entry => entry.paths[0]), ['C:\\first', 'C:\\new']);
  assert.equal(ui.selectedHistoryId.value, first.id);
  assert.equal(ui.sourceDirectory.value, 'C:\\new');
  ui.unmount();
});

test('history clear skips empty or favorite-only lists and refuses shutdown and disposal', async () => {
  const ui = view(backend());
  const dialog = mockHistoryClearDialog(ui);
  await ui.mount();
  ui.requestHistoryClear();
  assert.equal(dialog.opens, 0);
  ui.drop(['C:\\favorite']);
  await until(() => !ui.initializing.value);
  const id = ui.dropHistory.value[0].id;
  ui.toggleHistoryFavorite(id);
  ui.requestHistoryClear();
  assert.equal(dialog.opens, 0);
  ui.toggleHistoryFavorite(id);
  ui.requestHistoryClear();
  ui.event('sd-shutdown-started', 'waiting');
  ui.confirmHistoryClear();
  assert.equal(dialog.open, false);
  ui.requestHistoryClear();
  ui.unmount();
  ui.requestHistoryClear();
  ui.confirmHistoryClear();
  assert.equal(ui.dropHistory.value.length, 1);
});

test('history clear preserves previous storage on failure and can save an empty history on retry', async () => {
  const storage = historyStorage();
  const write = storage.setItem;
  let fail = false;
  storage.setItem = (key, value) => {
    if (key === 'sddirecta-drop-history-v1' && fail) throw Error('quota');
    write(key, value);
  };
  const ui = view(backend(), performance, Date, storage);
  mockHistoryClearDialog(ui);
  await ui.mount();
  ui.drop(['C:\\ordinary']);
  await until(() => !ui.initializing.value);
  const saved = storage.getItem('sddirecta-drop-history-v1');
  ui.requestHistoryClear();
  fail = true;
  ui.confirmHistoryClear();
  assert.deepEqual(ui.dropHistory.value, []);
  assert.equal(storage.getItem('sddirecta-drop-history-v1'), saved);
  assert.match(ui.historyStorageError.value, /保存できません/);
  fail = false;
  ui.drop(['C:\\retry']);
  await until(() => !ui.initializing.value);
  ui.requestHistoryClear();
  ui.confirmHistoryClear();
  assert.deepEqual(JSON.parse(storage.getItem('sddirecta-drop-history-v1')).entries, []);
  assert.equal(ui.historyStorageError.value, '');
  ui.unmount();
  const next = view(backend(), performance, Date, storage);
  await next.mount();
  assert.deepEqual(next.dropHistory.value, []);
  next.unmount();
});

test('only pro forwards visible errors to the operation log, and normal messages are omitted', async () => {
  for (const pro of [true, false]) {
    const ui = view(backend(), performance, Date, historyStorage(), pro);
    await ui.appendMessage('フォルダーを選択しました', 'フォルダー選択：エラー確認用', 'エラー: 読込に失敗しました', { text: '履歴を保存できません', warning: true });
    assert.deepEqual(ui.supportErrors, pro ? ['エラー: 読込に失敗しました', '履歴を保存できません'] : []);
  }
});

test('log folder settings default to the shared folder and save, cancel and restore independently', async () => {
  const storage = historyStorage();
  const ui = view(backend(), performance, Date, storage);
  await ui.mount();
  assert.equal(ui.logFolder.value, String.raw`\\130.2.1.173\disk\保存ファイル\ソフト開発資料\ツール\ts-sddirecta`);
  ui.logFolderDialog.value = { open: false, showModal() { this.open = true; }, close() { this.open = false; } };
  ui.editLogFolder();
  assert.equal(ui.logFolderDraft.value, ui.logFolder.value);
  ui.logFolderDraft.value = 'C:\\cancelled';
  ui.cancelLogFolder();
  assert.equal(storage.getItem('sddirecta-log-folder-v1'), null);
  ui.editLogFolder();
  assert.equal(ui.logFolderDraft.value, ui.logFolder.value);
  ui.logFolderDraft.value = '  C:\\reports  ';
  await ui.saveLogFolder();
  assert.equal(ui.logFolderDialog.value.open, false);
  assert.equal(storage.getItem('__reporting-folder'), 'C:\\reports');
  ui.unmount();
  const next = view(backend(), performance, Date, storage);
  await next.mount();
  assert.equal(next.logFolder.value, 'C:\\reports');
  next.unmount();
});

test('log folder settings preserve the previous value on invalid input or storage failure', async () => {
  const storage = historyStorage();
  storage.setItem('sddirecta-log-folder-v1', 'C:\\existing');
  const ui = view(backend(), performance, Date, storage);
  await ui.mount();
  ui.logFolderDialog.value = { open: false, showModal() { this.open = true; }, close() { this.open = false; } };
  ui.editLogFolder();
  ui.logFolderDraft.value = '   ';
  await ui.saveLogFolder();
  assert.match(ui.logFolderError.value, /有効なログフォルダ/);
  assert.equal(ui.logFolderDialog.value.open, true);
  ui.logFolderDraft.value = 'C:\\new';
  storage.setItem = () => { throw Error('Write denied'); };
  await ui.saveLogFolder();
  assert.match(ui.logFolderError.value, /Write denied/);
  assert.equal(ui.logFolder.value, 'C:\\existing');
  assert.equal(storage.getItem('__reporting-folder'), 'C:\\existing');
  ui.unmount();
  storage.getItem = () => { throw Error('Read denied'); };
  const next = view(backend(), performance, Date, storage);
  await next.mount();
  assert.equal(next.logFolder.value, String.raw`\\130.2.1.173\disk\保存ファイル\ソフト開発資料\ツール\ts-sddirecta`);
  next.unmount();
});

function historyStorage() {
  const values = new Map();
  return { values, getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), removeItem: key => values.delete(key) };
}

test('fixed path rules survive empty saves, missing storage and legacy overrides', () => {
  const { fixedHistoryPathRules: fixed, historyPathRulesStorageKey: key } = utility('src/utils/historyPath.ts');
  const storage = historyStorage();
  storage.setItem(key, JSON.stringify({ version: 1, rules: [
    { label: '旧設定', folder: fixed[0].folder, color: 'red' },
    { label: '作業', folder: 'C:\\work', color: 'yellow' },
  ] }));
  const ui = view(backend(), performance, Date, storage);
  ui.restoreHistoryPathRules();
  assert.deepEqual(ui.historyPathRules.value.slice(0, 4), fixed);
  assert.equal(ui.historyPathRules.value.length, 5);
  const dialog = { open: false, showModal() { this.open = true; }, close() { this.open = false; } };
  ui.historyPathDialog.value = dialog;
  ui.editHistoryPathRules();
  assert.deepEqual(ui.historyPathDraft.value, [{ label: '作業', folder: 'C:\\work', color: 'yellow' }]);
  ui.historyPathDraft.value = [];
  ui.saveHistoryPathRules();
  assert.deepEqual(ui.historyPathRules.value, fixed);
  assert.deepEqual(JSON.parse(storage.getItem(key)).rules, []);
  const next = view(backend(), performance, Date, storage);
  next.restoreHistoryPathRules();
  assert.deepEqual(next.historyPathRules.value, fixed);
  storage.values.delete(key);
  const fresh = view(backend(), performance, Date, storage);
  fresh.restoreHistoryPathRules();
  assert.deepEqual(fresh.historyPathRules.value.slice(0, 4), fixed);
});

test('path rules edit as a draft, save separately and restore without changing history', async () => {
  const storage = historyStorage();
  const ui = view(backend(), performance, Date, storage);
  const dialog = { open: false, showModal() { this.open = true; }, close() { this.open = false; } };
  ui.historyPathDialog.value = dialog;
  ui.dropHistory.value = [{ id: 'untouched', droppedAt: 1, paths: ['C:\\work\\file'] }];
  const history = structuredClone(ui.dropHistory.value);
  ui.editHistoryPathRules();
  ui.historyPathDraft.value[0].label = '取り消し';
  ui.fixedHistoryPathDraft.value[0].placement = 'tab';
  ui.cancelHistoryPathRules();
  assert.equal(ui.historyPathRules.value[4].label, '共有');
  assert.equal(ui.historyPathRules.value[0].placement, undefined);
  assert.equal(storage.values.size, 0);
  ui.editHistoryPathRules();
  ui.historyPathDraft.value = [{ label: '作業', folder: 'C:\\work', placement: 'tab' }];
  ui.fixedHistoryPathDraft.value[0].placement = 'tab';
  ui.saveHistoryPathRules();
  assert.equal(dialog.open, false);
  assert.equal(ui.historyPathRules.value[0].placement, 'tab');
  assert.equal(ui.historyPathRules.value[4].placement, 'tab');
  assert.deepEqual(ui.displayHistoryPath('C:\\work\\file'), { label: '作業', path: 'file' });
  assert.deepEqual(ui.dropHistory.value, history);
  assert.equal(storage.values.size, 1);
  const next = view(backend(), performance, Date, storage);
  next.restoreHistoryPathRules();
  assert.deepEqual(next.historyPathRules.value, ui.historyPathRules.value);
  ui.editHistoryPathRules();
  ui.historyPathDraft.value = [];
  ui.fixedHistoryPathDraft.value[0].placement = 'menu';
  ui.saveHistoryPathRules();
  next.restoreHistoryPathRules();
  assert.equal(next.historyPathRules.value[0].placement ?? 'menu', 'menu');
  assert.deepEqual(next.displayHistoryPath('C:\\work\\file'), { label: '', path: 'C:\\work\\file' });
});

test('saving path settings skips blank rows but rejects partially filled rows', () => {
  const storage = historyStorage();
  const ui = view(backend(), performance, Date, storage);
  const dialog = { open: false, showModal() { this.open = true; }, close() { this.open = false; } };
  ui.historyPathDialog.value = dialog;
  const before = structuredClone(ui.historyPathRules.value);
  ui.editHistoryPathRules();
  ui.historyPathDraft.value.push({ label: '', folder: '' }, { label: '  ', folder: '  ', color: 'red' });
  ui.saveHistoryPathRules();
  assert.equal(dialog.open, false);
  assert.equal(ui.historyPathError.value, '');
  assert.deepEqual(ui.historyPathRules.value, before);
  const next = view(backend(), performance, Date, storage);
  next.restoreHistoryPathRules();
  assert.deepEqual(next.historyPathRules.value, before);
  for (const partial of [{ label: '作業', folder: '' }, { label: '', folder: 'C:\\work' }]) {
    ui.editHistoryPathRules();
    ui.historyPathDraft.value.push(partial);
    ui.saveHistoryPathRules();
    assert.equal(dialog.open, true);
    assert.ok(ui.historyPathError.value);
    assert.deepEqual(ui.historyPathRules.value, before);
    ui.cancelHistoryPathRules();
  }
  ui.editHistoryPathRules();
  ui.historyPathDraft.value = [{ label: '', folder: '' }];
  ui.saveHistoryPathRules();
  assert.equal(dialog.open, false);
  assert.deepEqual(ui.historyPathRules.value, utility('src/utils/historyPath.ts').fixedHistoryPathRules);
});

test('invalid and failed path settings saves retain applied rules and corrupt restoration preserves storage', () => {
  const storage = historyStorage();
  const ui = view(backend(), performance, Date, storage);
  const dialog = { open: false, showModal() { this.open = true; }, close() { this.open = false; } };
  ui.historyPathDialog.value = dialog;
  const before = structuredClone(ui.historyPathRules.value);
  ui.editHistoryPathRules();
  ui.historyPathDraft.value = [{ label: '不正', folder: 'relative' }];
  ui.saveHistoryPathRules();
  assert.equal(dialog.open, true);
  assert.ok(ui.historyPathError.value);
  assert.equal(storage.values.size, 0);
  ui.historyPathDraft.value = [{ label: '作業', folder: 'C:\\work' }];
  storage.setItem = () => { throw Error('quota'); };
  ui.saveHistoryPathRules();
  assert.match(ui.historyPathError.value, /quota/);
  assert.deepEqual(ui.historyPathRules.value, before);
  ui.closing.value = true;
  ui.saveHistoryPathRules();
  assert.deepEqual(ui.historyPathRules.value, before);
  const key = 'sddirecta-history-path-rules-v1';
  storage.values.set(key, '{broken');
  ui.restoreHistoryPathRules();
  assert.match(ui.historyPathError.value, /復元/);
  assert.equal(storage.getItem(key), '{broken');
  assert.deepEqual(ui.historyPathRules.value, before);
});

test('history survives restart and edition changes with IDs, timestamps, paths and ordering intact', async () => {
  const storage = historyStorage();
  const key = 'sddirecta-drop-history-v1';
  const first = view(backend(), performance, Date, storage, false);
  await first.mount();
  assert.equal(storage.values.has(key), false);
  first.drop(['C:\\案件 A\\FILE-AA.001', 'C:\\案件 A\\FILE-BA.001']);
  first.drop(['C:\\folder']);
  first.drop(['C:\\folder']);
  const entries = structuredClone(first.dropHistory.value);
  // Saved immediately, even while the last source is still loading.
  assert.deepEqual(JSON.parse(storage.getItem(key)), { version: 1, entries });
  await until(() => !first.initializing.value);
  first.unmount();
  for (const optionPanel of [true, false]) {
    const next = view(backend(), performance, Date, storage, optionPanel);
    await next.mount();
    assert.deepEqual(next.dropHistory.value, entries);
    assert.deepEqual(next.historyRows.value.map(entry => entry.id), [...entries].reverse().map(entry => entry.id));
    next.unmount();
  }
});

test('history is restored before a drop received during startup and never overwrites that new drop', async () => {
  const storage = historyStorage();
  const old = { id: '00000000-0000-4000-8000-000000000001', droppedAt: 1000, paths: ['C:\\old'] };
  storage.setItem('sddirecta-drop-history-v1', JSON.stringify({ version: 1, entries: [old] }));
  let release;
  const waiting = new Promise(resolve => { release = resolve; });
  const ui = view(backend({ resolve_drop_directory: async ({ paths }) => { await waiting; return paths[0]; } }), performance, Date, storage);
  const mounting = ui.mount();
  await until(() => ui.dropReady);
  assert.equal(ui.dropHistory.value.length, 1);
  ui.drop(['C:\\new']);
  assert.deepEqual(ui.dropHistory.value.map(entry => entry.paths), [['C:\\old'], ['C:\\new']]);
  assert.equal(JSON.parse(storage.getItem('sddirecta-drop-history-v1')).entries.length, 2);
  release();
  await mounting;
  await until(() => !ui.initializing.value);
  assert.equal(ui.sourceDirectory.value, 'C:\\new');
  ui.unmount();
});

test('invalid or unreadable saved history is preserved while current drops still load', async () => {
  for (const raw of ['{broken', JSON.stringify({ version: 2, entries: [] }), 'read-failure']) {
    const storage = historyStorage();
    const key = 'sddirecta-drop-history-v1';
    storage.setItem(key, raw);
    const originalGet = storage.getItem;
    if (raw === 'read-failure') storage.getItem = name => {
      if (name === key) throw new Error('Access denied');
      return originalGet(name);
    };
    const ui = view(backend(), performance, Date, storage);
    await ui.mount();
    assert.match(ui.historyStorageError.value, /元データを保護/);
    ui.drop(['C:\\new']);
    await until(() => !ui.initializing.value);
    assert.equal(ui.sourceDirectory.value, 'C:\\new');
    assert.equal(ui.dropHistory.value.length, 1);
    assert.equal(storage.values.get(key), raw);
    ui.unmount();
  }
});

test('history restore reports precise validation errors and preserves original data in both editions', async () => {
  for (const pro of [true, false]) {
    const storage = historyStorage();
    const key = 'sddirecta-drop-history-v1';
    const raw = JSON.stringify({ version: 1, entries: [{
      id: '00000000-0000-4000-8000-000000000001', droppedAt: 1000, paths: [],
    }] });
    storage.setItem(key, raw);
    const ui = view(backend(), performance, Date, storage, pro);
    await ui.mount();
    assert.match(ui.historyStorageError.value, /履歴1件目: pathsが空です/);
    assert.equal(ui.historyStorageBlocked.value, true);
    if (pro) assert.ok(ui.supportErrors.some(message => message.includes('履歴1件目: pathsが空です')));
    else assert.deepEqual(ui.supportErrors, []);
    ui.drop(['C:\\new']);
    await until(() => !ui.initializing.value);
    assert.equal(storage.getItem(key), raw);
    assert.equal(ui.dropHistory.value.length, 1);
    ui.unmount();
  }
});

test('history reset backs up original data, clears all history and resumes persistence in both editions', async () => {
  for (const pro of [true, false]) {
    const storage = historyStorage();
    const key = 'sddirecta-drop-history-v1', raw = '{broken original history';
    storage.setItem(key, raw);
    const ui = view(backend(), performance, Date, storage, pro);
    await ui.mount();
    ui.drop(['C:\\current']);
    await until(() => !ui.initializing.value);
    ui.toggleHistoryFavorite(ui.dropHistory.value[0].id);
    ui.selectHistory(ui.dropHistory.value[0].id);
    const source = ui.sourceDirectory.value, files = ui.writeFiles.value;
    ui.historyResetDialog.value = { open: false, showModal() { this.open = true; }, close() { this.open = false; } };
    ui.requestHistoryReset();
    ui.cancelHistoryReset();
    assert.equal(storage.getItem(key), raw);
    assert.equal(ui.dropHistory.value.length, 1);
    assert.equal(ui.historyStorageBlocked.value, true);
    ui.confirmHistoryReset(); // A closed dialog must not authorize reset.
    assert.equal(storage.getItem(key), raw);
    ui.requestHistoryReset();
    ui.confirmHistoryReset();
    assert.equal(ui.historyResetDialog.value.open, false);
    assert.equal(ui.historyStorageError.value, '');
    assert.equal(ui.historyStorageBlocked.value, false);
    assert.deepEqual(ui.dropHistory.value, []);
    assert.equal(ui.selectedHistoryId.value, null);
    assert.equal(ui.sourceDirectory.value, source);
    assert.deepEqual(ui.writeFiles.value, files);
    assert.deepEqual(JSON.parse(storage.getItem(key)), { version: 1, entries: [] });
    const backups = [...storage.values].filter(([name]) => name.startsWith(`${key}-backup-`));
    assert.equal(backups.length, 1);
    assert.equal(backups[0][1], raw);
    ui.drop(['C:\\after-reset']);
    await until(() => !ui.initializing.value);
    assert.equal(JSON.parse(storage.getItem(key)).entries.length, 1);
    ui.unmount();
    const next = view(backend(), performance, Date, storage, pro);
    await next.mount();
    assert.equal(next.historyStorageError.value, '');
    assert.deepEqual(next.dropHistory.value[0].paths, ['C:\\after-reset']);
    next.unmount();
  }
});

test('failed history reset preserves the original data and memory and allows retry', async () => {
  for (const failure of ['read', 'backup', 'reset']) {
    const storage = historyStorage(), key = 'sddirecta-drop-history-v1', raw = '{broken';
    storage.setItem(key, raw);
    const ui = view(backend(), performance, Date, storage);
    await ui.mount();
    ui.drop(['C:\\current']);
    await until(() => !ui.initializing.value);
    const entries = structuredClone(ui.dropHistory.value);
    const read = storage.getItem, write = storage.setItem;
    storage.getItem = name => { if (failure === 'read' && name === key) throw Error('Read denied'); return read(name); };
    storage.setItem = (name, value) => {
      if (failure === 'backup' && name.startsWith(`${key}-backup-`) || failure === 'reset' && name === key) throw Error('Write denied');
      write(name, value);
    };
    ui.historyResetDialog.value = { open: false, showModal() { this.open = true; }, close() { this.open = false; } };
    ui.requestHistoryReset();
    ui.confirmHistoryReset();
    assert.equal(ui.historyResetDialog.value.open, true);
    assert.match(ui.historyResetError.value, /初期化できませんでした/);
    assert.equal(ui.historyStorageBlocked.value, true);
    assert.equal(storage.values.get(key), raw);
    assert.deepEqual(ui.dropHistory.value, entries);
    const previousBackups = [...storage.values].filter(([name]) => name.startsWith(`${key}-backup-`));
    storage.getItem = read;
    storage.setItem = write;
    ui.confirmHistoryReset();
    assert.equal(ui.historyStorageBlocked.value, false);
    assert.equal(ui.historyResetError.value, '');
    for (const [name, value] of previousBackups) assert.equal(storage.getItem(name), value);
    ui.unmount();
  }
});

test('history reset is restricted to restoration errors and idle active views', async () => {
  const storage = historyStorage(), key = 'sddirecta-drop-history-v1';
  storage.setItem(key, '{broken');
  const ui = view(backend(), performance, Date, storage);
  await ui.mount();
  ui.historyResetDialog.value = { open: false, showModal() { this.open = true; }, close() { this.open = false; } };
  for (const busy of [ui.writing, ui.initializing, ui.closing]) {
    busy.value = true;
    ui.requestHistoryReset();
    assert.equal(ui.historyResetDialog.value.open, false);
    busy.value = false;
    ui.requestHistoryReset();
    busy.value = true;
    ui.confirmHistoryReset();
    assert.equal(storage.getItem(key), '{broken');
    busy.value = false;
    ui.cancelHistoryReset();
  }
  ui.historyStorageBlocked.value = false;
  ui.requestHistoryReset();
  assert.equal(ui.historyResetDialog.value.open, false);
  ui.historyStorageBlocked.value = true;
  ui.requestHistoryReset();
  ui.unmount();
  ui.confirmHistoryReset();
  assert.equal(storage.getItem(key), '{broken');
});

test('history save failure preserves earlier data and retries the complete history on the next drop', async () => {
  const storage = historyStorage();
  const key = 'sddirecta-drop-history-v1';
  const write = storage.setItem;
  let fail = false;
  storage.setItem = (name, value) => {
    if (name === key && fail) throw new Error('QuotaExceededError');
    write(name, value);
  };
  const ui = view(backend(), performance, Date, storage);
  await ui.mount();
  ui.drop(['C:\\saved']);
  const saved = storage.getItem(key);
  fail = true;
  ui.drop(['C:\\not-saved-yet']);
  assert.equal(storage.getItem(key), saved);
  assert.match(ui.historyStorageError.value, /保存できません/);
  await until(() => !ui.initializing.value);
  assert.equal(ui.sourceDirectory.value, 'C:\\not-saved-yet');
  fail = false;
  ui.drop(['C:\\retry']);
  assert.equal(ui.historyStorageError.value, '');
  assert.equal(JSON.parse(storage.getItem(key)).entries.length, 3);
  await until(() => !ui.initializing.value);
  ui.unmount();
});

test('all-area read works without PC matches, shows export progress and locks changes until completion', async () => {
  let args, release;
  const waiting = new Promise(resolve => { release = resolve; });
  const ui = view(backend({
    find_dictionary_files: () => ({ files: [], from_input: false, input_exists: false }),
    run_sd_read: value => { args = value; return waiting; },
  }));
  await ui.mount();
  await ui.initializeSource(['C:\\chosen']);
  assert.equal(ui.canSdWrite.value, false);
  assert.equal(ui.canSdRead.value, true);
  const task = ui.onSdRead('E:');
  await until(() => !!args);
  assert.equal(args.directory, 'C:\\chosen');
  assert.equal(args.drive, 'E:');
  assert.equal(ui.writeDialogOpen.value, true);
  assert.equal(ui.canSdRead.value, false);
  assert.ok(ui.writeLog.value.includes('保存先: C:\\app\\output'));
  ui.closeWriteDialog();
  assert.equal(ui.writeDialogOpen.value, true);
  ui.drop(['C:\\different']);
  assert.equal(ui.sourceDirectory.value, 'C:\\chosen');
  ui.key('F5');
  const event = { run_id: args.runId, filename: 'one', index: 1, total: 2, completed: 0,
    stage: 'read', processed_bytes: 512, total_bytes: 1024, elapsed_ms: 30, file_ms: 20, error: null };
  ui.event('sd-progress', { ...event, run_id: 'stale' });
  assert.equal(ui.percent.value, 0);
  ui.event('sd-progress', event);
  assert.equal(ui.percent.value, 50);
  release({ ...event, filename: '', index: 2, completed: 2, stage: 'done', processed_bytes: 1024 });
  await task;
  assert.equal(ui.percent.value, 100);
  assert.equal(ui.popupTitle.value, '読込完了');
  assert.equal(ui.writing.value, false);
  assert.equal(ui.hasTimer, false);
  assert.equal(ui.writeDialogOpen.value, true);
  assert.ok(ui.writeLog.value.some(m => typeof m === 'string' && m.startsWith('全件完了 2/2')));
  ui.closeWriteDialog();
  assert.equal(ui.writeDialogOpen.value, false);
  ui.unmount();
});

test('5M split reads the selected root DAT without SD access and displays partial-file warnings', async () => {
  const filename = '2026121006192811-00007480-00003835.dat';
  let args, release;
  const waiting = new Promise(resolve => { release = resolve; });
  const ui = view(backend({
    find_dictionary_files: () => ({ files: [], from_input: true, input_exists: true }),
    list_directory_files: () => [{ filename, metadata: { size: 1200, modified_at: 1 } }],
    split_five_m_file: value => { args = value; return waiting; },
    run_sd_read: () => { throw new Error('must not read SD'); },
  }));
  await ui.mount();
  await ui.initializeSource(['C:\\five-m']);
  assert.equal(ui.generalFiles.value[0].individualInfo, '26-12-10 06:19:28.11 7480号(3835)');
  const task = ui.onSplitFiveMFile(filename);
  await until(() => !!args);
  assert.equal(args.directory, 'C:\\five-m');
  assert.equal(args.filename, filename);
  assert.equal(ui.writing.value, true);
  await ui.onSplitFiveMFile(filename); // A repeated request must not start another operation.
  const warnings = ['FILE-AB.001: DATサイズ不足（176 / 1024バイト、部分保存）', 'FILE-AC.001: DATサイズ不足（0 / 1024バイト、未作成）'];
  release({ progress: { run_id: args.runId, filename: '', index: 3, total: 3, completed: 2,
    stage: 'done', processed_bytes: 1200, total_bytes: 1200, elapsed_ms: 10, file_ms: 0, error: null }, warnings });
  await task;
  assert.equal(ui.writing.value, false);
  assert.equal(ui.popupTitle.value, '分解完了（サイズ不足あり）');
  assert.deepEqual(ui.writeLog.value.filter(m => typeof m !== 'string' && m.warning).map(m => m.text), warnings);
  ui.closeWriteDialog();
  ui.unmount();
});

test('read failure retains saved count and partial-file warning without claiming completion', async () => {
  let ui;
  ui = view(backend({ run_sd_read: args => {
    ui.event('sd-progress', { run_id: args.runId, filename: 'failed.bin', index: 2, total: 3,
      completed: 1, stage: 'failed', processed_bytes: 600, total_bytes: 1536,
      elapsed_ms: 30, file_ms: 20, error: 'SD読込サイズが不足しています' });
    throw new Error('SD読込サイズが不足しています');
  } }));
  await ui.mount();
  await ui.onSdRead('E:');
  assert.equal(ui.popupTitle.value, '読込失敗');
  assert.notEqual(ui.percent.value, 100);
  assert.equal(ui.writeDialogOpen.value, true);
  assert.equal(ui.hasTimer, false);
  const logs = ui.writeLog.value.map(m => typeof m === 'string' ? m : m.text);
  assert.ok(logs.includes('保存完了 1/3'));
  assert.ok(logs.some(m => /failed.bin: 不完全/.test(m)));
  assert.ok(logs.every(m => !/全件完了|最終照合|書込を停止/.test(m)));
  ui.unmount();
});

test('FF initialization runs without input matches, blocks changes and finishes only on final verification', async () => {
  let args, release;
  const waiting = new Promise(resolve => { release = resolve; });
  const ui = view(backend({
    find_dictionary_files: () => ({ files: [], from_input: false, input_exists: false }),
    run_sd_ff_initialize: value => { args = value; return waiting; },
  }));
  await ui.mount();
  assert.equal(ui.canSdWrite.value, false);
  assert.equal(ui.canSdRead.value, true);
  const task = ui.onSdFfInitialize('H:');
  await until(() => !!args);
  assert.equal(args.directory, 'C:\\app');
  assert.equal(args.drive, 'H:');
  assert.equal(ui.writeDialogOpen.value, true);
  assert.equal(ui.writing.value, true);
  assert.equal(ui.canSdRead.value, false);
  ui.closeWriteDialog();
  assert.equal(ui.writeDialogOpen.value, true);
  ui.drop(['C:\\different']);
  assert.equal(ui.sourceDirectory.value, 'C:\\app');
  assert.equal(ui.key('F5'), true);
  const event = { run_id: args.runId, filename: '', index: 0, total: 2, completed: 0,
    stage: 'prepare', processed_bytes: 0, total_bytes: 1536, elapsed_ms: 1, file_ms: 0, error: null };
  ui.event('sd-progress', event);
  ui.event('sd-progress', { ...event, run_id: 'stale', stage: 'done', completed: 2 });
  assert.equal(ui.percent.value, 0);
  ui.event('sd-progress', { ...event, stage: 'write', filename: 'FILE-00.001', index: 1, processed_bytes: 256 });
  assert.equal(ui.statusLabel.value, 'FF初期化中');
  ui.event('sd-progress', { ...event, stage: 'file_done', filename: 'FILE-00.001', index: 1, processed_bytes: 512 });
  assert.equal(ui.progress.value.completed, 0);
  assert.notEqual(ui.percent.value, 100);
  ui.event('sd-progress', { ...event, stage: 'final_verify', filename: 'last', index: 2, completed: 1, processed_bytes: 1280 });
  assert.equal(ui.statusLabel.value, '最終照合中');
  release({ ...event, stage: 'done', index: 2, completed: 2, processed_bytes: 1536 });
  await task;
  assert.equal(ui.percent.value, 100);
  assert.equal(ui.popupTitle.value, 'FF初期化完了');
  assert.equal(ui.writing.value, false);
  assert.equal(ui.hasTimer, false);
  assert.equal(ui.writeDialogOpen.value, true);
  const logs = ui.writeLog.value.map(m => typeof m === 'string' ? m : m.text);
  assert.ok(logs.some(m => m.includes('先頭32KiBも対象')));
  assert.ok(logs.some(m => m.includes('初期化対象: 2領域')));
  assert.ok(logs.some(m => m.startsWith('全件完了 2/2')));
  ui.unmount();
});

test('FF final verification failure retains results, incomplete count and never reports completion', async () => {
  let ui;
  ui = view(backend({ run_sd_ff_initialize: args => {
    ui.event('sd-progress', { run_id: args.runId, filename: 'bad', index: 2, total: 3,
      completed: 1, stage: 'final_failed', processed_bytes: 3584, total_bytes: 4608,
      elapsed_ms: 100, file_ms: 20, error: '照合不一致: アドレス 0x8000' });
    throw new Error('照合不一致: アドレス 0x8000');
  } }));
  await ui.mount();
  await ui.onSdFfInitialize('H:');
  assert.equal(ui.popupTitle.value, 'FF初期化失敗');
  assert.notEqual(ui.percent.value, 100);
  assert.equal(ui.hasTimer, false);
  assert.equal(ui.writeDialogOpen.value, true);
  const logs = ui.writeLog.value.map(m => typeof m === 'string' ? m : m.text);
  assert.ok(logs.includes('最終照合成功 1/3'));
  assert.ok(logs.includes('最終照合未完了: 2領域'));
  assert.ok(logs.every(m => !m.startsWith('全件完了')));
  ui.unmount();
});

test('FF preparation errors keep the failed popup and stop the elapsed timer', async () => {
  const ui = view(backend({ run_sd_ff_initialize: () => { throw new Error('CSVの終端Eがありません'); } }));
  await ui.mount();
  await ui.onSdFfInitialize('H:');
  assert.equal(ui.popupTitle.value, 'FF初期化失敗');
  assert.equal(ui.writing.value, false);
  assert.equal(ui.hasTimer, false);
  assert.ok(ui.writeLog.value.some(m => typeof m === 'object' && m.text.includes('CSVの終端Eがありません')));
  ui.unmount();
});

test('startup and native drop share initialization and use the selected source for all IPC', async () => {
  const calls = [];
  const run = backend();
  const ui = view(async (command, args) => { calls.push([command, args]); return run(command, args); });
  await ui.mount();
  assert.deepEqual(ui.sdAddressRange.value, { startAddress: '0x00000000', endAddress: '0x000001FF' });
  assert.equal(ui.displayedDirectory.value, 'C:\\app\\input');
  ui.drop(['C:\\日本語 folder']);
  for (let i = 0; i < 10 && ui.initializing.value; i++) await new Promise(setImmediate);
  assert.equal(ui.displayedDirectory.value, 'C:\\日本語 folder\\input');
  assert.deepEqual(ui.matchedFiles.value, ['FILE-AA.001']);
  assert.equal(ui.sdDirectDictionary.value.size, 1);
  assert.equal(ui.canSdWrite.value, true);
  assert.deepEqual(ui.visibleFolders.value.map(({ node }) => node.name), ['C:\\', '日本語 folder', 'input']);
  for (const command of ['check_startup_csv', 'read_startup_csv', 'find_dictionary_files']) {
    assert.equal(calls.filter(call => call[0] === command).at(-1)[1].directory, 'C:\\日本語 folder');
  }
  ui.unmount();
  assert.equal(ui.unlistened, true);
});

test('missing or malformed CSV clears previous dictionary, matches, and write availability', async () => {
  const ui = view(backend({
    check_startup_csv: ({ directory }) => directory !== 'C:\\missing',
    read_startup_csv: ({ directory }) => directory === 'C:\\bad' ? 'A,incomplete' : csv,
  }));
  await ui.initializeSource(['C:\\valid']);
  assert.equal(ui.canSdWrite.value, true);
  await ui.initializeSource(['C:\\missing']);
  assert.equal(ui.sdAddressRange.value, null);
  assert.equal(ui.sdDirectDictionary.value.size, 0);
  assert.equal(ui.sdloadingDictionary.value.size, 0);
  assert.deepEqual(ui.matchedFiles.value, []);
  assert.equal(ui.canSdWrite.value, false);
  await ui.initializeSource(['C:\\valid']);
  await ui.initializeSource(['C:\\bad']);
  assert.equal(ui.sdAddressRange.value, null);
  assert.equal(ui.sdDirectDictionary.value.size, 0);
  assert.equal(ui.sdloadingDictionary.value.size, 0);
  assert.equal(ui.canSdWrite.value, false);
});

test('old CSV response cannot replace a newer dropped source', async () => {
  let release;
  const waiting = new Promise(resolve => { release = resolve; });
  const ui = view(backend({ read_startup_csv: ({ directory }) => directory === 'C:\\old' ? waiting : csv }));
  const old = ui.initializeSource(['C:\\old']);
  await new Promise(setImmediate);
  await ui.initializeSource(['C:\\new']);
  release('A,OLD.001,0,1');
  await old;
  assert.equal(ui.sourceDirectory.value, 'C:\\new');
  assert.deepEqual([...ui.sdDirectDictionary.value.keys()], ['FILE-AA.001']);
  assert.deepEqual(ui.sdAddressRange.value, { startAddress: '0x00000000', endAddress: '0x000001FF' });
  assert.equal(ui.initializing.value, false);
});

test('old matching response cannot replace matches or input state after switching source', async () => {
  let release, delay = false;
  const waiting = new Promise(resolve => { release = resolve; });
  const ui = view(backend({
    find_dictionary_files: ({ directory }) => directory === 'C:\\old' && delay ? waiting
      : { files: ['FILE-AA.001'], from_input: false, input_exists: false },
  }));
  await ui.initializeSource(['C:\\old']);
  delay = true;
  const old = ui.refreshMatchedFiles();
  await ui.initializeSource(['C:\\new']);
  release({ files: ['OLD.001'], from_input: true, input_exists: true });
  await old;
  assert.equal(ui.displayedDirectory.value, 'C:\\new');
  assert.deepEqual(ui.matchedFiles.value, ['FILE-AA.001']);
});

test('drop resolution failure clears old write state and reports the error', async () => {
  const ui = view(backend({ resolve_drop_directory: () => { throw new Error('different folders'); } }));
  await ui.initializeSource();
  assert.equal(ui.canSdWrite.value, true);
  await ui.initializeSource(['C:\\one', 'C:\\two']);
  assert.equal(ui.canSdWrite.value, false);
  assert.deepEqual(ui.matchedFiles.value, []);
  assert.match(ui.pathError.value, /different folders/);
});

test('F5 reloads CSV and matches in the selected source without a polling timer or page reload', async () => {
  let updated = false;
  const calls = [];
  const run = backend({
    read_startup_csv: () => updated ? 'A,NEW.001,0,1' : csv,
    find_dictionary_files: () => ({ files: [updated ? 'NEW.001' : 'FILE-AA.001'], from_input: true, input_exists: true }),
  });
  const ui = view(async (command, args) => { calls.push([command, args]); return run(command, args); });
  await ui.mount();
  ui.drop(['C:\\selected']);
  for (let i = 0; i < 10 && ui.initializing.value; i++) await new Promise(setImmediate);
  assert.equal(ui.displayedDirectory.value, 'C:\\selected\\input');
  assert.equal(ui.hasTimer, false);
  const before = calls.length;
  updated = true;
  assert.equal(ui.key('F5'), true);
  assert.equal(ui.canSdWrite.value, false);
  for (let i = 0; i < 10 && ui.initializing.value; i++) await new Promise(setImmediate);
  assert.equal(ui.sourceDirectory.value, 'C:\\selected');
  assert.equal(ui.displayedDirectory.value, 'C:\\selected\\input');
  assert.deepEqual([...ui.sdDirectDictionary.value.keys()], ['NEW.001']);
  assert.deepEqual(ui.sdAddressRange.value, { startAddress: '0x00000000', endAddress: '0x00000001' });
  assert.deepEqual(ui.matchedFiles.value, ['NEW.001']);
  assert.equal(ui.canSdWrite.value, true);
  assert.deepEqual(calls.slice(before).map(([command]) => command), ['check_startup_csv', 'read_startup_csv', 'find_dictionary_files', 'list_file_icons', 'list_directory_files']);
  for (const [command, args] of calls.slice(before)) assert.equal(args.directory, command === 'list_file_icons' ? 'C:\\selected\\input' : 'C:\\selected');
  ui.unmount();
  assert.equal(ui.key('F5'), false);
});

test('F5 prevents default reload while busy and ignores key repeats', async () => {
  let release, delay = false, reads = 0;
  const waiting = new Promise(resolve => { release = resolve; });
  const ui = view(backend({ read_startup_csv: () => { reads++; return delay ? waiting : csv; } }));
  await ui.mount();
  assert.equal(ui.key('F4'), false);
  assert.equal(ui.key('F5', true), true);
  assert.equal(reads, 1);
  delay = true;
  assert.equal(ui.key('F5'), true);
  await new Promise(setImmediate);
  assert.equal(ui.key('F5'), true);
  assert.equal(reads, 2);
  release(csv);
  for (let i = 0; i < 10 && ui.initializing.value; i++) await new Promise(setImmediate);
  assert.equal(ui.sourceDirectory.value, 'C:\\app');
  ui.unmount();
});

async function until(check) {
  for (let i = 0; i < 30 && !check(); i++) await new Promise(setImmediate);
  assert.ok(check(), 'expected state was not reached');
}

test('write selection sends only checked filenames, preserves refreshes, and blocks empty selection', async () => {
  let files = ['FILE-AA.001', 'FILE-AB.001'];
  let prepared;
  let runs = 0;
  const ui = view(backend({
    read_startup_csv: () => 'A,FILE-AA.001,0,1FF\nR,FILE-AB.001,200,3FF',
    find_dictionary_files: () => ({ files, from_input: false, input_exists: false,
      file_updates: { files: { 'FILE-AA.001': [
        { update_no: '01' }, { update_no: '02' },
      ] }, warnings: [] } }),
    prepare_sd_write: args => { prepared = args; return { run_id: args.runId, entries: args.selectedFiles.map(filename => ({ filename, size: 512, file_size: 512 })), total_bytes: 512, drive: args.drive }; },
    run_sd_write: args => { runs++; return { run_id: args.runId, stage: 'done', total: 1, completed: 1, elapsed_ms: 1 }; },
    discard_sd_write: () => {},
  }));
  await ui.mount();
  assert.equal(ui.optionFiles.value.length, 3);
  assert.deepEqual(ui.checkedWriteFiles.value.map(file => file.filename), files);
  ui.onFileCheckChanged('FILE-AA.001', false);
  assert.deepEqual(ui.checkedWriteFiles.value.map(file => file.filename), ['FILE-AB.001']);
  await ui.refreshMatchedFiles();
  assert.deepEqual(ui.checkedWriteFiles.value.map(file => file.filename), ['FILE-AB.001']);
  await ui.onSdWrite('E:');
  assert.deepEqual(prepared.selectedFiles, ['FILE-AB.001']);
  assert.equal(runs, 1);
  assert.deepEqual(ui.writeLog.value.slice(0, 2), ['書込対象: 1件 / スキップ: 1件', 'スキップ（未チェック）: FILE-AA.001']);
  assert.equal(ui.writeLog.value.filter(message => typeof message === 'string' && message.startsWith('スキップ（未チェック）: ')).length, 1);
  assert.equal(ui.writeLog.value.at(-1), '全件完了 1/1 0.00秒（スキップ1件）');
  await ui.copyWriteLog();
  assert.match(ui.copied, /スキップ（未チェック）: FILE-AA\.001/);
  assert.match(ui.copied, /全件完了 1\/1 0\.00秒（スキップ1件）/);
  ui.closeWriteDialog();
  ui.onFileCheckChanged('FILE-AB.001', false);
  prepared = undefined;
  await ui.onSdWrite('E:');
  assert.equal(prepared, undefined);
  assert.equal(runs, 1);
  assert.equal(ui.writeDialogOpen.value, false);
  assert.ok(panelContents(ui).some(message => typeof message === 'string' && message.includes('書込対象が選択されていません')));
  ui.writing.value = true;
  ui.onFileCheckChanged('FILE-AA.001', true);
  assert.equal(ui.checkedWriteFiles.value.length, 0);
  ui.writing.value = false;
  files = ['FILE-AA.001'];
  await ui.refreshMatchedFiles();
  assert.deepEqual(ui.checkedWriteFiles.value.map(file => file.filename), files);
  ui.onFileCheckChanged('FILE-AA.001', false);
  await ui.initializeSource(['C:\\other']);
  assert.deepEqual(ui.checkedWriteFiles.value.map(file => file.filename), files);
  await ui.onSdWrite('E:');
  assert.equal(ui.writeLog.value[0], '書込対象: 1件 / スキップ: 0件');
  assert.equal(ui.writeLog.value.at(-1), '全件完了 1/1 0.00秒');
  assert.ok(!ui.writeLog.value.some(message => typeof message === 'string' && message.startsWith('スキップ（未チェック）: ')));
  ui.unmount();
});

test('write workflow opens progress immediately, blocks target changes, rejects stale events, and retains results', async () => {
  let ui, runArgs, release;
  const waiting = new Promise(resolve => { release = resolve; });
  const entry = { filename: 'FILE-AA.001', address: 0, size: 512, file_size: 768 };
  const calls = [];
  ui = view(backend({
    find_dictionary_files: () => ({ files: ['FILE-AA.001'], warning_files: ['input\\IM.016'], from_input: true, input_exists: true }),
    prepare_sd_write: args => ({ run_id: args.runId, drive: args.drive, directory: args.directory, capacity: 2048, total_bytes: 512, entries: [entry] }),
    run_sd_write: args => { runArgs = args; calls.push('run'); return waiting; },
    discard_sd_write: () => { calls.push('discard'); },
  }));
  await ui.mount();
  const initialMessages = [...panelContents(ui)];
  const task = ui.onSdWrite('E:');
  await until(() => !!runArgs);
  assert.equal(panelContents(ui).filter(m => m === '「SD書込」ボタン押下').length, 1);
  assert.deepEqual(panelContents(ui), [...initialMessages, '「SD書込」ボタン押下']);
  assert.equal(ui.writing.value, true);
  assert.equal(ui.canSdWrite.value, false);
  assert.equal(ui.writeDialogOpen.value, true);
  ui.closeWriteDialog();
  assert.equal(ui.writeDialogOpen.value, true);
  const source = ui.sourceDirectory.value;
  ui.drop(['C:\\other']);
  assert.equal(ui.sourceDirectory.value, source);
  assert.equal(ui.key('F5'), true);
  assert.match(ui.transientNotice.value, /再読込できません/);
  await ui.onSdWrite('E:');
  assert.deepEqual(calls, ['run']);
  assert.equal(panelContents(ui).filter(m => m === '「SD書込」ボタン押下').length, 1);
  const event = { run_id: runArgs.runId, filename: entry.filename, index: 1, total: 1, completed: 0, stage: 'verify', processed_bytes: 512, total_bytes: 1024, elapsed_ms: 100, file_ms: 100, error: null };
  ui.event('sd-progress', { ...event, run_id: 'stale', stage: 'done' });
  assert.equal(ui.progress.value, null);
  ui.event('sd-progress', event);
  assert.equal(ui.percent.value, 50);
  ui.event('sd-progress', { ...event, stage: 'file_done', completed: 1, processed_bytes: 1024, file_ms: 253 });
  assert.equal(ui.percent.value, 99);
  const done = { ...event, stage: 'done', filename: '', completed: 1, processed_bytes: 1024, elapsed_ms: 2540 };
  ui.event('sd-progress', done);
  release(done);
  await task;
  assert.equal(ui.writing.value, false);
  assert.equal(ui.percent.value, 100);
  assert.equal(ui.writeDialogOpen.value, true);
  assert.ok(ui.writeLog.value.some(m => typeof m === 'string' && m.startsWith('全件完了')));
  ui.closeWriteDialog();
  assert.equal(ui.writeDialogOpen.value, false);
  assert.equal(ui.canSdWrite.value, true);
  assert.equal(ui.hasTimer, false);
  assert.equal(ui.writeLog.value.filter(m => typeof m === 'string' && m.startsWith('全件完了')).length, 1);
  assert.ok(ui.writeLog.value.some(m => typeof m === 'object' && m.text === 'FILE-AA.001:[警告]容量オーバー'));
  assert.ok(ui.writeLog.value.some(m => typeof m === 'string' && m === '1/1 FILE-AA.001 253ms ✓'));
  assert.ok(ui.writeLog.value.some(m => typeof m === 'string' && m === '全件完了 1/1 2.54秒'));
  const textOf = m => typeof m === 'string' ? m : m.text;
  const panelLog = panelContents(ui).map(textOf);
  const popupLog = ui.writeLog.value.map(textOf);
  assert.deepEqual(panelContents(ui), [...initialMessages, '「SD書込」ボタン押下']);
  assert.ok(popupLog.includes('SD書込の準備を開始します'));
  assert.ok(panelLog.every(text => !text.includes('inputフォルダあり')));
  for (const pattern of [/sdDirectaxs.csv読込完了/, /dictionary作成/, /inputフォルダへ移動/, /警告：拡張子エラー/]) {
    assert.ok(panelLog.some(text => pattern.test(text)), `missing panel message: ${pattern}`);
    assert.ok(popupLog.every(text => !pattern.test(text)), `startup log duplicated in popup: ${pattern}`);
  }
  assert.ok(popupLog.includes('SD書込先: E: / 対象: 1件 / 512(0x200)バイト'));
  assert.ok(popupLog.every(text => !panelLog.includes(text)), 'popup log must not be duplicated in panel_text');
  ui.unmount();
});

test('empty plans and preparation failures keep a result popup without writing', async () => {
  for (const fail of [false, true]) {
    let ran = false;
    const ui = view(backend({
      prepare_sd_write: args => { if (fail) throw new Error('SD未接続'); return { run_id: args.runId, entries: [] }; },
      run_sd_write: () => { ran = true; }, discard_sd_write: () => {},
    }));
    await ui.mount();
    await ui.onSdWrite('E:');
    assert.equal(ran, false);
    assert.equal(ui.writing.value, false);
    assert.equal(ui.writeDialogOpen.value, true);
    assert.ok(panelContents(ui).every(m => typeof m === 'string' ? !/SD未接続|書込対象なし/.test(m) : !/SD未接続|書込対象なし/.test(m.text)));
    assert.ok(ui.writeLog.value.some(m => fail ? typeof m === 'object' && /SD未接続/.test(m.text) : typeof m === 'string' && /書込対象なし/.test(m)));
    ui.closeWriteDialog();
    assert.equal(ui.writeDialogOpen.value, false);
    ui.unmount();
  }
});

test('successive write clicks append after the existing warning without replaying or reordering logs', async () => {
  let csvReads = 0;
  let prepared = 0;
  let written = 0;
  const entry = { filename: 'FILE-AA.001', address: 0, size: 512, file_size: 512 };
  const ui = view(backend({
    read_startup_csv: () => { csvReads++; return csv; },
    find_dictionary_files: () => ({ files: ['FILE-AA.001'], warning_files: ['input\\IM.016'], from_input: false, input_exists: true }),
    prepare_sd_write: args => { prepared++; return { run_id: args.runId, drive: args.drive, total_bytes: 512, entries: [entry] }; },
    run_sd_write: args => { written++; return { run_id: args.runId, stage: 'done', filename: '', index: 1, total: 1,
      completed: 1, processed_bytes: 1536, total_bytes: 1536, elapsed_ms: 10, file_ms: 0, error: null }; },
    discard_sd_write: () => {},
  }));
  await ui.mount();
  const history = [...panelContents(ui)];
  assert.match(history.at(-1).text, /^警告：/);
  for (let attempt = 1; attempt <= 2; attempt++) {
    await ui.onSdWrite('H:');
    assert.equal(ui.popupTitle.value, '書込完了');
    assert.deepEqual(panelContents(ui), [...history, ...Array(attempt).fill('「SD書込」ボタン押下')]);
    ui.closeWriteDialog();
  }
  assert.equal(csvReads, 1, 'frontend startup logs must not be replayed for write preparation');
  assert.equal(prepared, 2, 'each write must still prepare a fresh backend plan');
  assert.equal(written, 2);
  ui.unmount();
});

test('failed verification preserves progress and identifies the failed and unexecuted files', async () => {
  let ui;
  ui = view(backend({
    prepare_sd_write: args => ({ run_id: args.runId, drive: 'E:', total_bytes: 1536, entries: ['a','b','c'].map(filename => ({ filename, size: 512, file_size: 512 })) }),
    run_sd_write: args => {
      ui.event('sd-progress', { run_id: args.runId, filename: 'b', index: 2, total: 3, completed: 1, stage: 'failed', processed_bytes: 1536, total_bytes: 3072, elapsed_ms: 1000, file_ms: 253, error: '照合不一致' });
      throw new Error('照合不一致');
    }, discard_sd_write: () => {},
  }));
  await ui.mount();
  const task = ui.onSdWrite('E:');
  await task;
  assert.equal(ui.writing.value, false);
  assert.equal(ui.percent.value, 50);
  assert.equal(ui.writeDialogOpen.value, true);
  assert.match(ui.failureDetails.value.message, /照合不一致/);
  assert.ok(ui.writeLog.value.some(m => typeof m === 'object' && /照合不一致/.test(m.text)));
  assert.equal(ui.hasTimer, false);
  assert.ok(ui.writeLog.value.some(m => typeof m === 'object' && /b: 一部だけ/.test(m.text)));
  assert.ok(ui.writeLog.value.includes('未実行: c'));
  assert.ok(panelContents(ui).every(m => typeof m === 'string' ? !/未実行|正常完了/.test(m) : !/照合不一致|一部だけ/.test(m.text)));
  ui.unmount();
});

test('failure guidance retains observed state, opens diagnostics and clears for a new operation', async () => {
  let failed = true;
  let opened = 0;
  let failOpen = false;
  let ui;
  const error = 'SD書込失敗: アクセスが拒否されました。 (os error 5)\nSDのロック: 取得済み（処理中に保持）\nマウント状態: 確認できません（Windowsエラー 21）';
  ui = view(backend({
    prepare_sd_write: args => ({ run_id: args.runId, drive: 'G:', total_bytes: 512, entries: [{ filename: 'a', size: 512, file_size: 512 }] }),
    run_sd_write: args => {
      if (failed) throw error;
      return { run_id: args.runId, filename: '', index: 1, total: 1, completed: 1, stage: 'done', processed_bytes: 1536, total_bytes: 1536 };
    },
    open_diagnostic_log: () => { if (failOpen) throw new Error('editor unavailable'); opened++; }, discard_sd_write: () => {},
  }));
  await ui.mount();
  await ui.onSdWrite('G:');
  assert.equal(ui.failureDetails.value.message, error);
  assert.match(ui.failureDetails.value.cause, /アクセスを拒否/);
  assert.match(ui.failureDetails.value.action, /USBごと抜き差し/);
  await ui.openDiagnosticLog();
  assert.equal(opened, 1);
  await ui.copyWriteLog();
  assert.ok(ui.copied.includes(error));
  assert.ok(ui.copied.includes(`原因候補: ${ui.failureDetails.value.cause}`));
  assert.ok(ui.copied.includes(`対処: ${ui.failureDetails.value.action}`));
  failOpen = true;
  await ui.openDiagnosticLog();
  assert.match(ui.transientNotice.value, /診断ログを開けませんでした/);
  assert.equal(ui.failureDetails.value.message, error);
  ui.closeWriteDialog();
  failed = false;
  await ui.onSdWrite('G:');
  assert.equal(ui.writeStage.value, 'done');
  assert.equal(ui.failureDetails.value, null);
  ui.unmount();
});

test('failure guidance does not interpret diagnostic query failures as the primary cause', () => {
  const { explainSdFailure } = utility('src/utils/sdWrite.ts');
  const completion = explainSdFailure('SD書込確定失敗: デバイスの準備ができていません。 (os error 21)');
  assert.match(completion.cause, /確定処理に失敗/);
  assert.doesNotMatch(completion.cause, /接続が失われた/);
  assert.match(explainSdFailure('入力ファイルがありません\n診断: (os error 19)').cause, /特定できません/);
  for (const [code, text] of [[19, /書き込み禁止/], [21, /接続/], [1167, /接続/], [32, /別の処理/], [1117, /転送/], [23, /転送/]]) {
    assert.match(explainSdFailure(`処理失敗 (os error ${code})`).cause, text);
  }
});

test('CSV capacity and overlap failures explain the cause and preserve write status', () => {
  const { explainSdFailure } = utility('src/utils/sdWrite.ts');
  const message = 'TS-MAIN3.HEX: SDカードの容量が不足しています\n不足容量: 1245184 バイト';
  const failure = explainSdFailure(message, true);
  assert.equal(failure.causeLabel, '原因');
  assert.match(failure.cause, /実容量を超え/);
  assert.match(failure.action, /交換/);
  assert.match(failure.note, /書込みは開始していません/);
  assert.doesNotMatch(explainSdFailure(message).note, /開始していません/);
  const overlap = explainSdFailure('FILE: CSVに定義された領域が直前の領域と重複しています', true);
  assert.match(overlap.action, /重複を修正/);
  assert.match(explainSdFailure('処理失敗\n診断: SDカードの容量が不足しています').cause, /特定できません/);
});

test('size comments distinguish truncation, padding, zero-byte fill, and exact size', () => {
  const { sizeComment, writePercent, formatByteCount } = utility('src/utils/sdWrite.ts');
  for (const [value, expected] of [[0, '0(0x0)'], [1235, '1,235(0x4d3)'], [5539840, '5,539,840(0x548800)'], [89694, '89,694(0x15e5e)']]) {
    assert.equal(formatByteCount(value), expected);
  }
  assert.equal(sizeComment({ filename: 'FILE-BT.001', file_size: 64301, size: 65536 }), 'FILE-BT.001:[注意]容量不足 → FF埋め');
  assert.equal(sizeComment({ filename: 'FILE-BR.001', file_size: 3783, size: 3072 }), 'FILE-BR.001:[警告]容量オーバー');
  assert.equal(sizeComment({ filename: 'empty', file_size: 0, size: 1024 }), 'empty:[注意]容量不足 → FF埋め');
  const entry = { filename: 'a', size: 1024 };
  assert.equal(sizeComment({ ...entry, file_size: 1536 }), 'a:[警告]容量オーバー');
  assert.equal(sizeComment({ ...entry, file_size: 512 }), 'a:[注意]容量不足 → FF埋め');
  assert.equal(sizeComment({ ...entry, file_size: 0 }), 'a:[注意]容量不足 → FF埋め');
  assert.equal(sizeComment({ ...entry, file_size: 1024 }), null);
  assert.equal(writePercent({ stage: 'verify', processed_bytes: 2048, total_bytes: 2048 }), 99);
  assert.equal(writePercent({ stage: 'done', processed_bytes: 2048, total_bytes: 2048 }), 100);
  assert.equal(writePercent({ stage: 'prepare', processed_bytes: 0, total_bytes: 0 }), 0);
});

test('shutdown waiting keeps target changes disabled and reports wait failures', async () => {
  const calls = [];
  const run = backend();
  const ui = view(async (command, args) => { calls.push(command); return run(command, args); });
  await ui.mount();
  assert.equal(ui.canSdWrite.value, true);
  const source = ui.sourceDirectory.value;
  const before = calls.length;
  ui.event('sd-shutdown-started');
  assert.equal(ui.canSdWrite.value, false);
  ui.drop(['C:\\other']);
  assert.equal(ui.key('F5'), true);
  await ui.onSdWrite('E:');
  assert.equal(ui.sourceDirectory.value, source);
  assert.equal(calls.length, before);
  assert.match(ui.transientNotice.value, /終了処理中/);
  ui.event('sd-shutdown-error', '終了確認失敗');
  assert.ok(panelContents(ui).some(m => typeof m === 'object' && /終了確認失敗/.test(m.text)));
  assert.equal(ui.canSdWrite.value, false);
  ui.unmount();
});


test('startup waits for edition resolution before restoring the selected tab', async () => {
  for (const pro of [true, false]) {
    let resolveEdition;
    let enabled = false;
    const pending = new Promise(resolve => { resolveEdition = resolve; });
    const storage = historyStorage();
    storage.setItem('sddirecta-option-tab-v1', 'file-info');
    const ui = view(backend({ list_directory_files: () => [] }), performance, Date, storage,
      () => enabled, undefined, async () => { await pending; enabled = pro; });
    const mounted = ui.mount();
    assert.equal(ui.activeOptionTab.value, 'files');
    resolveEdition();
    await mounted;
    assert.equal(ui.activeOptionTab.value, 'files');
    assert.equal(storage.getItem('sddirecta-option-tab-v1'), 'file-info');
    ui.unmount();
  }
});

test('selected option tab survives restart and reloads file listings on startup', async () => {
  const key = 'sddirecta-option-tab-v1';
  for (const tab of ['files', 'history', 'output']) {
    const storage = historyStorage();
    const invoke = backend({ list_directory_files: () => [], find_output_files: () => ({ files: [], warning_files: [] }) });
    const first = view(invoke, performance, Date, storage);
    await first.selectOptionTab(tab);
    assert.equal(storage.getItem(key), tab);
    const restarted = view(invoke, performance, Date, storage);
    await restarted.mount();
    assert.equal(restarted.activeOptionTab.value, tab);
    restarted.unmount();
  }
});

test('invalid or unreadable tab settings fall back safely and lite preserves the pro selection', async () => {
  const key = 'sddirecta-option-tab-v1';
  for (const saved of [null, 'unknown']) {
    const storage = historyStorage();
    if (saved) storage.setItem(key, saved);
    const ui = view(backend(), performance, Date, storage);
    await ui.mount();
    assert.equal(ui.activeOptionTab.value, 'files');
    ui.unmount();
  }
  const storage = historyStorage();
  storage.setItem(key, 'history');
  const lite = view(backend(), performance, Date, storage, false);
  await lite.mount();
  assert.equal(lite.activeOptionTab.value, 'files');
  await lite.selectOptionTab('files');
  assert.equal(storage.getItem(key), 'history');
  lite.unmount();
  const failing = view(backend(), performance, Date, {
    getItem: () => { throw Error('read denied'); },
    setItem: () => { throw Error('write denied'); },
  });
  await failing.mount();
  assert.equal(failing.activeOptionTab.value, 'files');
  await failing.selectOptionTab('history');
  assert.equal(failing.activeOptionTab.value, 'history');
  assert.ok(panelContents(failing).some(row => row.warning && row.text.includes('????????????')));
  failing.unmount();
});

test('report tab selection restores only while report management permission is available', async () => {
  const key = 'sddirecta-option-tab-v1';
  for (const permitted of [true, false]) {
    const storage = historyStorage();
    storage.setItem(key, 'reports');
    const ui = view(backend(), performance, Date, storage, true, undefined, undefined, permitted);
    await ui.mount();
    assert.equal(ui.activeOptionTab.value, permitted ? 'reports' : 'files');
    await ui.selectOptionTab('history');
    await ui.selectOptionTab('reports');
    assert.equal(ui.activeOptionTab.value, permitted ? 'reports' : 'history');
    assert.equal(storage.getItem(key), permitted ? 'reports' : 'history');
    ui.unmount();
  }
});
