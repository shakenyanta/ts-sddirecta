// Render the built app in Chromium with mocked IPC. Never access an SD card.
// Usage: node scripts/verify-panel-scroll.mjs [path-to-chrome-or-edge] [--ff] [--write] [--update] [--format] [--history] [--history-reset] [--report] [--lite] [--recovery]
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, extname } from 'node:path';
import { spawn } from 'node:child_process';

const browser = process.argv.slice(2).find(arg => !arg.startsWith('--')) || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const verifyFf = process.argv.includes('--ff');
const verifyWrite = process.argv.includes('--write');
const verifyUpdate = process.argv.includes('--update');
const verifyFormat = process.argv.includes('--format');
const verifyUnassigned = process.argv.includes('--unassigned');
const verifyLite = process.argv.includes('--lite');
const verifyRecovery = process.argv.includes('--recovery');
const verifyHistory = process.argv.includes('--history');
const verifyHistoryReset = process.argv.includes('--history-reset');
const verifyReport = process.argv.includes('--report');
const verifyReportManagement = process.argv.includes('--report-management');
const reportManagementEnabled = verifyReportManagement && !verifyLite && !process.argv.includes('--no-report-management');
const root = resolve('dist');
const csv = await readFile('config/sdDirectaxs.csv', 'utf8');
const bootstrap = `
localStorage.setItem('sddirecta-selected-drive', 'H:');
if (${verifyHistoryReset} && !sessionStorage.getItem('history-reset-done')) localStorage.setItem('sddirecta-drop-history-v1', '{broken history');
const recoveryCases = ['write', 'read', 'ff', 'format', 'prepare', 'failed', 'done', 'race'];
const recoveryIndex = Number(sessionStorage.getItem('recovery-index') || 0);
const recoveryCase = recoveryCases[recoveryIndex];
const recoveryKind = ['prepare', 'failed', 'done', 'race'].includes(recoveryCase) ? 'write' : recoveryCase;
let sdCalls = 0, restoredCalls = 0, readyCalls = 0, dismissCalls = 0;
const savedProgress = { run_id: 'surviving-run', filename: 'FILE-00.001', index: 1, total: 2,
  completed: 0, stage: recoveryKind === 'format' ? 'format_volume' : 'write',
  processed_bytes: 256, total_bytes: 1024, elapsed_ms: 300, file_ms: 100, error: null };
const terminalProgress = { ...savedProgress, stage: 'done', completed: 2, index: 2,
  processed_bytes: 1024, elapsed_ms: 600 };
const savedSession = { run_id: savedProgress.run_id, kind: recoveryKind, running: !['failed', 'done'].includes(recoveryCase),
  preparation: recoveryCase === 'prepare', simple_test: true, revision: 1,
  progress: recoveryCase === 'prepare' ? null : recoveryCase === 'done' ? terminalProgress : savedProgress,
  operation: null, result: recoveryCase === 'done' ? terminalProgress : null,
  error: recoveryCase === 'failed' ? 'Simulated worker failure' : null, milestones: [] };
const finishedSession = { ...savedSession, running: false, revision: 3,
  progress: recoveryCase === 'prepare' ? null : terminalProgress,
  result: recoveryKind === 'format' ? { drive: 'H:', file_system: 'FAT32', capacity: 512000000, label: 'RECOVERED' }
    : recoveryCase === 'prepare' ? { entries: [] } : terminalProgress };
const callbacks = new Map(); const listeners = new Map(); let next = 1;
let updateChecks = 0; let updateInstalls = 0;
const historyResolutions = [];
let historyResolveDelay = 0;
const copiedHistoryPaths = [];
let historyClipboardFails = false;
let reportingFolder = localStorage.getItem('mock-report-folder') || ${JSON.stringify(String.raw`\\130.2.1.173\disk\保存ファイル\ソフト開発資料\ツール\ts-sddirecta`)};
let monitorInterval = Number(localStorage.getItem('mock-monitor-interval') || 1);
let scanCalls = 0, readCalls = 0, scanFails = false;
let reportPoll;
if (${verifyReportManagement}) {
  const originalSetTimeout = window.setTimeout.bind(window);
  window.setTimeout = (fn, ms, ...args) => {
    if ([60000, 600000, 3600000, 86400000].includes(ms)) reportPoll = () => fn(...args);
    return originalSetTimeout(fn, ms, ...args);
  };
}
const managedReports = [
  { key: 'new-bug', pc: '開発PC01', category: 'bug', created_at: '2026/12/10 14:30:00', read: false },
  { key: 'new-request', pc: '開発PC02', category: 'request', created_at: '2026/12/10 13:15:00', read: false },
  { key: 'old-other', pc: '開発PC03', category: 'other', created_at: '2026/12/09 10:00:00', read: true }
];
let reportCaptures = 0, reportPending = 0, reportSubmissions = [], captureBeforeDialog = true, captureAfterMenuClosed = true;
let finishReportSubmission;
if (${verifyHistory}) Object.defineProperty(navigator, 'clipboard', { value: {
  async writeText(text) {
    if (historyClipboardFails) throw Error('Mock clipboard denied');
    copiedHistoryPaths.push(text);
  }
}, configurable: true });
window.__TAURI_INTERNALS__ = {
  metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
  transformCallback(fn) { const id = next++; callbacks.set(id, fn); return id; },
  async invoke(command, args = {}) {
    if (command === 'get_report_management_access') return { enabled: ${reportManagementEnabled}, warning: null };
    if (command === 'scan_reports') { scanCalls++; if (scanFails) throw Error('Mock share offline'); return structuredClone(managedReports); }
    if (command === 'set_report_read') { readCalls++; managedReports.find(row => row.key === args.key).read = args.read; return; }
    if (command === 'get_reporting_status') return { folder: reportingFolder, pending: reportPending, local_folder: 'mock-local-reports', monitor_interval_minutes: monitorInterval };
    if (command === 'set_reporting_folder') { reportingFolder = args.folder; localStorage.setItem('mock-report-folder', args.folder); if (args.monitorIntervalMinutes !== undefined) { monitorInterval = args.monitorIntervalMinutes; localStorage.setItem('mock-monitor-interval', monitorInterval); } return; }
    if (command === 'record_support_error' || command === 'discard_report_capture' || command === 'open_local_reports') return;
    if (command === 'capture_report_preview') {
      captureBeforeDialog &&= !document.querySelector('.report-dialog').open;
      captureAfterMenuClosed &&= !document.querySelector('.menu-dropdown');
      reportCaptures++;
      return { token: 'capture-' + reportCaptures, captured: reportCaptures !== 2, error: reportCaptures !== 2 ? null : 'Mock capture failure' };
    }
    if (command === 'submit_bug_report') {
      reportSubmissions.push(args); reportPending = reportSubmissions.length === 1 ? 1 : 0;
      if (reportSubmissions.length === 1) await new Promise(resolve => { finishReportSubmission = resolve; });
      return { id: 'mock-report', sent: reportPending === 0, local_path: 'mock-local-report', destination: reportingFolder, error: reportPending ? 'Mock offline' : null };
    }
    if (command === 'retry_bug_reports') { reportPending = 0; return [{ id: 'mock-report', sent: true, destination: reportingFolder, local_path: 'mock-local-report' }]; }
    if (command === 'get_sd_session') {
      if (!${verifyRecovery}) return null;
      if (recoveryCase === 'race') {
        setTimeout(() => listeners.get('sd-session-finished')?.({ payload: finishedSession }), 5);
        await new Promise(resolve => setTimeout(resolve, 30));
      }
      return structuredClone(savedSession);
    }
    if (command === 'webview_ready') { readyCalls++; return; }
    if (command === 'sd_session_restored') { restoredCalls++; return; }
    if (command === 'dismiss_sd_session') { dismissCalls++; return; }
    if (${verifyRecovery} && /^(run_sd_|prepare_sd_)/.test(command)) { sdCalls++; throw Error('SD operation replayed'); }
    if (command === 'get_edition') return { edition: ${JSON.stringify(verifyLite ? 'lite' : 'pro')}, development: true, warning: null };
    if (command === 'plugin:app|name') return 'ts-sddirecta';
    if (command === 'plugin:app|version') return '0.1.0';
    if (command === 'check_portable_update') {
      updateChecks++;
      return { status: 'available', current_version: '0.1.0', version: '0.2.0', notes: 'Test update' };
    }
    if (command === 'install_portable_update') {
      updateInstalls++;
      throw Error('Simulated signature failure');
    }
    if (command === 'plugin:event|listen') { listeners.set(args.event, callbacks.get(args.handler)); return next++; }
    if (command.startsWith('plugin:event|')) return next++;
    if (command === 'prepare_sd_write' && ${verifyReport}) throw Error('Mock SD preparation failure');
    if (command === 'prepare_sd_write') return { run_id: args.runId, drive: args.drive, directory: args.directory,
      capacity: 512 * 1024 * 1024, total_bytes: 512,
      entries: [{ filename: 'FILE-00.001', address: 0, size: 512, file_size: 512 }] };
    if (command === 'discard_sd_write') return;
    if (command === 'prepare_sd_format') return { run_id: args.runId, drive: args.drive, file_system: 'FAT', target: { capacity: 512 * 1024 * 1024 } };
    if (command === 'discard_sd_format') return;
    if (command === 'run_sd_format') {
      setTimeout(() => listeners.get('sd-progress')?.({ payload: { run_id: args.runId, stage: 'format_volume', filename: 'クイックフォーマットしています' } }), 20);
      return new Promise(resolve => setTimeout(() => resolve({ drive: 'H:', file_system: 'FAT', capacity: 500 * 1024 * 1024, label: args.label }), 600));
    }
    if (command === 'run_sd_write') return new Promise(resolve => setTimeout(() => resolve({
      run_id: args.runId, filename: '', index: 1, total: 1, completed: 1, stage: 'done',
      processed_bytes: 1536, total_bytes: 1536, elapsed_ms: 600, file_ms: 0, error: null,
    }), 600));
    if (command === 'run_sd_ff_initialize') {
      const event = { run_id: args.runId, filename: 'FILE-00.001', index: 1, total: 2, completed: 0,
        stage: 'write', processed_bytes: 32768, total_bytes: 99840, elapsed_ms: 20, file_ms: 10, error: null };
      setTimeout(() => listeners.get('sd-progress')?.({ payload: event }), 20);
      return new Promise(resolve => setTimeout(() => resolve({ ...event, stage: 'done', filename: '',
        index: 2, completed: 2, processed_bytes: 99840, elapsed_ms: 600 }), 600));
    }
    if (command === 'get_executable_directory') return ${JSON.stringify('C:\\source\\repos\\electron3\\ts-sddirecta\\src-tauri\\target\\debug')};
    if (command === 'resolve_drop_directory') {
      historyResolutions.push([...args.paths]);
      if (historyResolveDelay) await new Promise(resolve => setTimeout(resolve, historyResolveDelay));
      return args.paths[0];
    }
    if (command === 'sd_admin_status') return 'ready';
    if (command === 'get_drives') return [{ drive: 'E:', type: 'Removable', size: 0 }, ${verifyUnassigned
      ? "{ drive: 'PhysicalDrive1', label: '?:', type: 'Removable', size: 497549312 }"
      : "{ drive: 'H:', type: 'Removable', size: 512 * 1024 * 1024 }"}];
    if (command === 'check_startup_csv') return true;
    if (command === 'read_startup_csv') return { contents: ${JSON.stringify(csv)}, source_folder: 'test CSV' };
    if (command === 'find_dictionary_files') return { files: ${JSON.stringify(verifyWrite || verifyReport ? ['FILE-00.001'] : [])}, from_input: false, input_exists: true,
      warning_files: Array.from({length: 45}, (_, i) => ${JSON.stringify('input\\IM.')} + String(i + 1).padStart(3, '0')) };
    throw Error('Unexpected mock IPC: ' + command);
  }
};
window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
window.addEventListener('unhandledrejection', event => {
  document.body.dataset.panelAudit = JSON.stringify([{ error: String(event.reason?.stack || event.reason) }]);
});
const delay = ms => new Promise(r => setTimeout(r, ms));
const currentSourcePath = () => document.querySelector('.open-folder').title.split(String.fromCharCode(10)).pop();
const render = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
window.addEventListener('load', async () => {
  await delay(${verifyRecovery ? 600 : 2400});
  const panel = document.querySelector('.text-messages');
  const results = [];
  if (${verifyReportManagement}) {
    try {
      const audit = {};
      const openSettings = async () => {
        document.querySelector('.history-settings summary').click(); await render();
        [...document.querySelectorAll('.history-settings-menu button')].find(b => b.textContent.includes('ログフォルダ設定')).click(); await render();
        return document.querySelector('.log-folder-dialog');
      };
      if (!${reportManagementEnabled}) {
        audit.hidden = !document.querySelector('#option-tab-reports') && !document.querySelector('#option-panel-reports') && scanCalls === 0;
        if (!${verifyLite}) {
          const settings = await openSettings();
          audit.settingHidden = !settings.querySelector('#report-monitor-interval');
          settings.querySelector('button[type=button]').click();
        }
      } else {
        audit.initialScan = scanCalls === 1;
        audit.unreadBadge = document.querySelector('.report-badge')?.textContent === '2';
        const badgeBounds = document.querySelector('.report-badge').getBoundingClientRect();
        audit.badgeRound = badgeBounds.width === badgeBounds.height;
        const reportTab = document.querySelector('#option-tab-reports');
        audit.tabPosition = reportTab.previousElementSibling?.id === 'option-tab-output' && reportTab.textContent.trim().startsWith('報告');
        reportTab.click(); await render();
        const list = document.querySelector('#option-panel-reports');
        audit.gridOnly = !list.querySelector('dialog, h2, .report-list-back') && !document.querySelector('.report-list-button');
        const gridBounds = list.querySelector('.report-list-scroll').getBoundingClientRect();
        const optionBounds = document.querySelector('#panel_option').getBoundingClientRect();
        audit.insideRightPanel = gridBounds.left >= optionBounds.left && gridBounds.right <= optionBounds.right && gridBounds.bottom <= optionBounds.bottom;
        audit.savedSelection = localStorage.getItem('sddirecta-option-tab-v1') === 'reports';
        audit.columns = [...list.querySelectorAll('th')].map(th => th.textContent).join(',') === 'PC名,報告タイプ,日時,未読／既読';
        audit.rows = list.querySelectorAll('tbody tr').length === 3 && list.textContent.includes('不具合') && list.textContent.includes('要望') && list.textContent.includes('その他');
        audit.openDoesNotMarkRead = readCalls === 0 && document.querySelector('.report-badge').textContent === '2';
        list.querySelector('tbody button').click(); await delay(50); await render();
        audit.markRead = readCalls === 1 && document.querySelector('.report-badge').textContent === '1';
        const scansBeforeSwitch = scanCalls;
        document.querySelector('#option-tab-history').click(); await render();
        scanFails = true;
        reportPoll(); await delay(50); await render();
        reportTab.click(); await render();
        audit.monitorSurvivesTabSwitch = scanCalls === scansBeforeSwitch + 1 && list.querySelectorAll('tbody tr').length === 3;
        audit.offlineRetainsRows = list.querySelectorAll('tbody tr').length === 3 && document.querySelector('.report-badge').textContent === '1' && list.textContent.includes('Mock share offline');
        scanFails = false;
        reportPoll(); await delay(50); await render();
        audit.recovered = !list.querySelector('.report-list-error') && list.querySelectorAll('tbody tr').length === 3;
        document.querySelector('#option-tab-output').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })); await render();
        audit.keyboardNavigation = reportTab.getAttribute('aria-selected') === 'true' && document.activeElement === reportTab;
        document.querySelector('#option-tab-files').click(); await render();
        let settings = await openSettings();
        let select = settings.querySelector('#report-monitor-interval');
        audit.options = [...select.options].map(o => o.textContent).join(',') === '1分,10分,1時間,1日' && select.value === '1';
        select.value = '60'; select.dispatchEvent(new Event('change', { bubbles: true })); await render();
        settings.querySelector('button[type=button]').click(); await render();
        settings = await openSettings(); select = settings.querySelector('#report-monitor-interval');
        audit.cancelled = select.value === '1' && monitorInterval === 1;
        for (const value of ['10', '60', '1440', '1']) {
          select.value = value; select.dispatchEvent(new Event('change', { bubbles: true })); await render();
          settings.querySelector('button[type=submit]').click(); await delay(50); await render();
          if (monitorInterval !== Number(value)) throw Error('Interval was not saved: ' + value);
          settings = await openSettings(); select = settings.querySelector('#report-monitor-interval');
          if (select.value !== value) throw Error('Interval was not restored: ' + value);
        }
        audit.savedAllIntervals = true;
        audit.fits = settings.getBoundingClientRect().right <= innerWidth && settings.getBoundingClientRect().bottom <= innerHeight;
        // Keep the final settings dialog open for a screenshot from DevTools.
      }
      document.body.dataset.panelAudit = JSON.stringify([{ reportManagement: audit }]);
    } catch (error) { document.body.dataset.panelAudit = JSON.stringify([{ error: String(error.stack || error) }]); }
    return;
  }
  if (${verifyReport}) {
    try {
      const audit = {};
      const button = document.querySelector('.report-button');
      document.querySelector('.menu-toggle').click(); await render();
      if (${verifyLite}) {
        audit.liteHidden = !button && !document.querySelector('.menu-report-button') && reportCaptures === 0 && reportSubmissions.length === 0;
      } else {
        audit.headerReportRemoved = !button;
        const menuReport = document.querySelector('.menu-report-button');
        const openFromMenu = async () => {
          document.querySelector('.menu-toggle').click(); await render();
          document.querySelector('.menu-report-button').click(); await delay(100); await render();
        };
        audit.menuOrder = menuReport?.previousElementSibling?.textContent === 'ログ表示';
        menuReport.click(); await delay(100); await render();
        const dialog = document.querySelector('.report-dialog');
        const centered = () => {
          const box = dialog.getBoundingClientRect();
          return Math.abs(box.left + box.width / 2 - innerWidth / 2) <= 1
            && Math.abs(box.top + box.height / 2 - innerHeight / 2) <= 1;
        };
        audit.inputCentered = centered();
        audit.menuClosedBeforeCapture = captureAfterMenuClosed && !document.querySelector('.menu-dropdown');
        audit.noImageControls = dialog.open && !dialog.querySelector('img, [type=checkbox]') && !dialog.textContent.includes('アプリ画面を添付する') && captureBeforeDialog;
        audit.noLocalFolderButton = ![...dialog.querySelectorAll('button')].some(b => b.textContent === 'PC内の保存先');
        audit.noAttachmentSummary = !dialog.textContent.includes('診断ログ・操作ログ・画面のメッセージ・アプリとWindowsの情報を添付します。') && !dialog.querySelector('.report-folder');
        const bounds = dialog.getBoundingClientRect();
        audit.fits = bounds.left >= 0 && bounds.right <= innerWidth && bounds.top >= 0 && bounds.bottom <= innerHeight;
        const describe = text => { const input = dialog.querySelector('textarea'); input.value = text; input.dispatchEvent(new Event('input', { bubbles: true })); };
        audit.reportTitle = dialog.querySelector('h2').textContent === '報告';
        audit.categoryDefault = dialog.querySelectorAll('[type=radio]').length === 3 && dialog.querySelector('[value=bug]').checked;
        for (const category of ['request', 'other']) {
          dialog.querySelector('[value=' + category + ']').click(); await render();
          audit[category + 'Required'] = dialog.querySelector('textarea').required && dialog.textContent.includes('内容（必須）');
          describe('　 '); await render();
          dialog.querySelector('[type=submit]').click(); await render();
          audit[category + 'BlankBlocked'] = reportSubmissions.length === 0 && dialog.textContent.includes('内容を入力');
        }
        dialog.querySelector('[value=bug]').click(); describe(''); await render();
        audit.emptyDescriptionEnabled = !dialog.querySelector('textarea').required && !dialog.querySelector('[type="submit"]').disabled;
        dialog.querySelector('[type="submit"]').click(); await render();
        const sendingBounds = dialog.getBoundingClientRect();
        audit.sendingSizeUnchanged = sendingBounds.width === bounds.width && sendingBounds.height === bounds.height && centered();
        audit.sendingMessage = dialog.querySelector('.report-progress')?.textContent === '転送しています';
        finishReportSubmission(); await delay(100); await render();
        audit.savedOffline = dialog.textContent.includes('PC内に未送信として保存しました') && dialog.textContent.includes('mock-local-report');
        audit.offlineCentered = centered();
        audit.noLocalFolderButtonOffline = ![...dialog.querySelectorAll('button')].some(b => b.textContent === 'PC内の保存先');
        audit.automaticAttachment = !('includeImage' in reportSubmissions[0]) && reportSubmissions[0].token === 'capture-1';
        audit.emptyDescriptionSent = reportSubmissions[0].description === '' && reportSubmissions[0].category === 'bug';
        [...dialog.querySelectorAll('button')].find(b => b.textContent.includes('未送信を再送')).click(); await delay(100); await render();
        const simpleSuccess = () => dialog.querySelector('#bug-report-success')?.textContent === '送信しました'
          && !dialog.querySelector('h2') && dialog.querySelectorAll('p').length === 1
          && dialog.querySelectorAll('button').length === 1 && dialog.querySelector('.report-ok')?.textContent === 'OK'
          && document.activeElement === dialog.querySelector('.report-ok')
          && dialog.getBoundingClientRect().width <= 340;
        audit.retry = simpleSuccess() && reportPending === 0;
        audit.successCentered = centered();
        dialog.querySelector('.report-ok').click(); await render();
        await openFromMenu();
        audit.captureFailure = dialog.open && !dialog.querySelector('.report-preview') && dialog.textContent.includes('Mock capture failure');
        audit.captureFailureDisabled = dialog.querySelector('[type="submit"]').disabled;
        dialog.querySelector('form').dispatchEvent(new Event('submit', { cancelable: true })); await render();
        audit.captureFailureBlocked = reportSubmissions.length === 1 && dialog.textContent.includes('報告画面を開き直してください');
        dialog.dispatchEvent(new Event('cancel', { cancelable: true })); await render();
        await openFromMenu();
        dialog.querySelector('[value=request]').click(); await render();
        describe('不具合の報告'); await render();
        dialog.querySelector('[type="submit"]').click(); await delay(100); await render();
        audit.freshCaptureSent = reportSubmissions[1].token === 'capture-3' && reportSubmissions[1].category === 'request' && !('includeImage' in reportSubmissions[1]) && simpleSuccess();
        dialog.querySelector('.report-ok').click(); await render();
        await openFromMenu();
        const before = reportSubmissions.length;
        dialog.dispatchEvent(new Event('cancel', { cancelable: true })); await render();
        audit.cancelled = !dialog.open && reportSubmissions.length === before;
        document.querySelector('.sd-write-button').click(); await delay(150); await render();
        const sdDialog = document.querySelector('.write-dialog');
        const reportFailure = sdDialog.querySelector('.report-sd-button');
        if (!sdDialog.open || !reportFailure) throw Error('SD failure report button missing');
        reportFailure.click(); await delay(100); await render();
        audit.sdFailureReport = sdDialog.open && dialog.open && captureBeforeDialog && dialog.querySelector('[value=bug]').checked;
        dialog.dispatchEvent(new Event('cancel', { cancelable: true })); await render();
        audit.returnsToSdFailure = sdDialog.open && !dialog.open;
        sdDialog.querySelector('.close-write').click();
      }
      document.body.dataset.panelAudit = JSON.stringify([{ report: audit }]);
    } catch (error) { document.body.dataset.panelAudit = JSON.stringify([{ error: String(error.stack || error) }]); }
    return;
  }
  if (${verifyHistoryReset}) {
    const key = 'sddirecta-drop-history-v1';
    const button = document.querySelector('.history-reset');
    if (sessionStorage.getItem('history-reset-done')) {
      const audit = JSON.parse(sessionStorage.getItem('history-reset-done'));
      audit.restored = !button && !document.querySelector('.history-storage-error');
      document.body.dataset.panelAudit = JSON.stringify([{ historyReset: audit }]);
      return;
    }
    const footer = document.querySelector('.panel_footer');
    const audit = { inFooter: footer.contains(button), warning: footer.textContent.includes('履歴を復元できませんでした') };
    button.click(); await render();
    const dialog = document.querySelector('[aria-labelledby="history-reset-title"]');
    const cancel = dialog.querySelector('[autofocus]');
    audit.confirmation = dialog.open && dialog.textContent.includes('お気に入り') && dialog.textContent.includes('元のファイル');
    audit.cancelFocused = document.activeElement === cancel;
    audit.fits = dialog.getBoundingClientRect().right <= innerWidth && dialog.getBoundingClientRect().bottom <= innerHeight;
    cancel.click(); await render();
    audit.cancelled = !dialog.open && localStorage.getItem(key) === '{broken history';
    button.click(); await render();
    dialog.dispatchEvent(new Event('cancel', { cancelable: true })); await render();
    audit.escCancelled = !dialog.open && localStorage.getItem(key) === '{broken history';
    button.click(); await render();
    dialog.querySelector('.history-clear-confirm').click(); await render();
    audit.reset = !dialog.open && !document.querySelector('.history-reset') && !document.querySelector('.history-storage-error')
      && JSON.parse(localStorage.getItem(key)).entries.length === 0;
    const backups = Object.keys(localStorage).filter(name => name.startsWith(key + '-backup-'));
    audit.backup = backups.length === 1 && localStorage.getItem(backups[0]) === '{broken history';
    sessionStorage.setItem('history-reset-done', JSON.stringify(audit));
    location.reload();
    return;
  }
  if (${verifyRecovery}) {
    try {
      const dialog = document.querySelector('.write-dialog');
      const close = dialog.querySelector('.close-write');
      const initialBusy = dialog.open && close.disabled;
      const expectedBusy = !['failed', 'done', 'race'].includes(recoveryCase);
      if (expectedBusy) {
        close.click(); await render();
        if (!dialog.open) throw Error('running dialog could close');
        listeners.get('sd-session-finished')?.({ payload: finishedSession });
        await delay(150); await render();
      }
      const text = dialog.textContent;
      const terminalShown = recoveryCase === 'failed' ? text.includes('Simulated worker failure')
        : recoveryCase === 'prepare' ? text.includes('SD操作は開始していません')
        : recoveryKind === 'format' ? text.includes('RECOVERED') && text.includes('FAT32')
        : text.includes('書込完了') || text.includes('読込完了') || text.includes('FF初期化完了');
      const finished = dialog.open && !close.disabled;
      close.click(); await render();
      const audit = { recovery: { case: recoveryCase, lockedCorrectly: initialBusy === expectedBusy,
        terminalShown, finished, noReplay: sdCalls === 0, restored: restoredCalls > 0,
        ready: readyCalls > 0, dismissed: dismissCalls === 1 && !dialog.open } };
      const audits = JSON.parse(sessionStorage.getItem('recovery-audits') || '[]');
      audits.push(audit);
      if (recoveryIndex + 1 < recoveryCases.length) {
        sessionStorage.setItem('recovery-index', String(recoveryIndex + 1));
        sessionStorage.setItem('recovery-audits', JSON.stringify(audits));
        location.reload();
      } else document.body.dataset.panelAudit = JSON.stringify(audits);
    } catch (error) { document.body.dataset.panelAudit = JSON.stringify([{ error: String(error.stack || error) }]); }
    return;
  }
  if (${verifyHistory}) {
    const historyTab = document.getElementById('option-tab-history');
    historyTab.click(); await render();
    const historyPanel = document.getElementById('option-panel-history');
    const table = historyPanel.querySelector('.history-recent table');
    const allRows = () => [...historyPanel.querySelectorAll('tbody tr')];
    const clearedAudit = sessionStorage.getItem('history-clear-audit');
    if (clearedAudit) {
      const audit = JSON.parse(clearedAudit);
      audit.results[0].history.clearRestored = allRows().length === 1
        && historyPanel.querySelectorAll('.history-favorites tbody tr').length === 1
        && historyPanel.querySelector('.history-clear').disabled
        && localStorage.getItem('sddirecta-drop-history-v1') === audit.saved;
      document.body.dataset.panelAudit = JSON.stringify(audit.results);
      return;
    }
    const deletedAudit = sessionStorage.getItem('history-delete-audit');
    if (deletedAudit) {
      const audit = JSON.parse(deletedAudit);
      audit.results[0].history.deletionRestored = allRows().length === 65
        && localStorage.getItem('sddirecta-drop-history-v1') === audit.saved
        && historyPanel.querySelectorAll('.history-favorites tbody tr').length === 1;
      const h = audit.results[0].history;
      const saved = localStorage.getItem('sddirecta-drop-history-v1');
      const clear = historyPanel.querySelector('.history-clear');
      clear.click(); await render();
      const dialog = document.querySelector('dialog[aria-labelledby="history-clear-title"]');
      h.clearConfirmation = dialog.open && dialog.textContent.includes('保護されていない履歴をすべて削除しますか？')
        && dialog.textContent.includes('元のファイルやフォルダーは削除されません');
      h.clearCancelFocused = document.activeElement.textContent === 'キャンセル';
      dialog.querySelector('button[autofocus]').click(); await render();
      h.clearCancelled = !dialog.open && allRows().length === 65 && localStorage.getItem('sddirecta-drop-history-v1') === saved;
      clear.click(); await render();
      dialog.dispatchEvent(new Event('cancel', { cancelable: true })); await render();
      h.clearEscCancelled = !dialog.open && allRows().length === 65;
      const source = currentSourcePath();
      const files = document.getElementById('option-panel-files').textContent;
      clear.click(); await render();
      dialog.querySelector('.history-clear-confirm').click(); await render();
      h.clearConfirmed = !dialog.open && allRows().length === 1 && table.querySelectorAll('tbody tr').length === 0;
      h.clearPreservesView = currentSourcePath() === source
        && document.getElementById('option-panel-files').textContent === files && historyResolutions.length === 0;
      h.clearFavoritesOnlyDisabled = clear.disabled;
      sessionStorage.setItem('history-clear-audit', JSON.stringify({ results: audit.results,
        saved: localStorage.getItem('sddirecta-drop-history-v1') }));
      location.reload();
      return;
    }
    const previousAudit = sessionStorage.getItem('history-reload-audit');
    if (previousAudit) {
      const audit = JSON.parse(previousAudit);
      const saved = localStorage.getItem('sddirecta-drop-history-v1');
      const rows = allRows().map(row => ({
        time: row.querySelector('time').textContent,
        paths: [...row.querySelectorAll('.history-path')].map(path => path.title),
      }));
      audit.results[0].history.restored = JSON.stringify(rows) === JSON.stringify(audit.rows);
      audit.results[0].history.savedUnchanged = saved === audit.saved;
      audit.results[0].history.warningAbsent = !document.querySelector('.panel_footer [role="alert"]');
      const h = audit.results[0].history;
      h.favoriteRestored = historyPanel.querySelector('.history-favorites .history-favorite').getAttribute('aria-pressed') === 'true';
      const originalPaths = JSON.parse(saved).entries[0].paths;
      const copyButtons = [...historyPanel.querySelectorAll('.history-favorites .history-copy')];
      for (const button of copyButtons) { button.click(); await render(); }
      copyButtons[1].dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      h.individualPathCopy = JSON.stringify(copiedHistoryPaths) === JSON.stringify(originalPaths);
      h.rulesRestored = historyPanel.querySelector('.history-rules-summary').textContent.includes('[案件]')
        && [...historyPanel.querySelectorAll('.history-path')].some(path => path.textContent.trim() === '[案件] FILE-BA.001');
      h.copyWithoutReplay = historyResolutions.length === 0 && historyTab.getAttribute('aria-selected') === 'true'
        && localStorage.getItem('sddirecta-drop-history-v1') === saved;
      h.copyNotice = document.querySelector('.panel_footer').textContent.includes('フルパスをコピーしました');
      historyClipboardFails = true;
      copyButtons[0].click(); await render();
      h.copyFailureShown = document.querySelector('.panel_footer').textContent.includes('フルパスをコピーできませんでした')
        && panel.textContent.includes('Mock clipboard denied');
      historyClipboardFails = false;
      const target = [...historyPanel.querySelectorAll('.history-favorites .history-path')].at(-1);
      target.click(); await render();
      h.singleSelectOnly = historyResolutions.length === 0 && target.closest('tr').classList.contains('history-selected')
        && historyTab.getAttribute('aria-selected') === 'true';
      historyResolveDelay = 100;
      target.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      await render();
      h.busyDisabled = [...historyPanel.querySelectorAll('.history-path')].every(button => button.disabled);
      await delay(150); await render();
      h.doubleClickReplay = historyResolutions.length === 1
        && document.getElementById('option-tab-files').getAttribute('aria-selected') === 'true'
        && currentSourcePath() === originalPaths[0];
      historyTab.click(); await render(); target.focus();
      target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', repeat: true, bubbles: true }));
      h.repeatIgnored = historyResolutions.length === 1;
      target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      await delay(150); await render();
      h.enterReplay = historyResolutions.length === 2
        && document.getElementById('option-tab-files').getAttribute('aria-selected') === 'true';
      h.allPathsReplayed = historyResolutions.every(paths => JSON.stringify(paths) === JSON.stringify(originalPaths));
      h.replayUnchanged = localStorage.getItem('sddirecta-drop-history-v1') === saved
        && allRows().length === audit.rows.length;
      h.historyLog = panel.textContent.includes('履歴から再読込') && !panel.textContent.includes('ドラッグ＆ドロップ');
      historyTab.click(); await render();
      const upper = historyPanel.querySelector('.history-favorites');
      const lowerList = historyPanel.querySelector('.history-recent .history-list');
      const upperTop = upper.getBoundingClientRect().top;
      lowerList.scrollTop = lowerList.scrollHeight; await render();
      h.favoritesPinned = Math.abs(upper.getBoundingClientRect().top - upperTop) < 1;
      for (const button of [...table.querySelectorAll('.history-favorite')]) button.click();
      await render();
      document.getElementById('panel_option').style.height = '230px'; await render();
      const upperList = upper.querySelector('.history-list');
      upperList.scrollTop = upperList.scrollHeight; await render();
      h.allFavorites = upper.querySelectorAll('tbody tr').length === 66
        && table.querySelectorAll('tbody tr').length === 0 && !!historyPanel.querySelector('.history-recent [role="status"]');
      h.favoriteScrolls = upperList.scrollHeight > upperList.clientHeight && upperList.scrollTop > 0;
      h.lowerUsable = lowerList.clientHeight >= 24 && upper.getBoundingClientRect().height <= 161
        && upper.getBoundingClientRect().height <= historyPanel.getBoundingClientRect().height * .4 + 1;
      h.favoriteOrder = upper.querySelector('tbody .history-path').title === 'C:/案件 64';
      for (const button of [...upper.querySelectorAll('.history-favorite')]) button.click();
      await render();
      h.allNormal = upper.querySelectorAll('tbody tr').length === 0 && table.querySelectorAll('tbody tr').length === 66
        && !!upper.querySelector('[role="status"]');
      table.querySelector('.history-favorite').click(); await render();
      const protectedDelete = upper.querySelector('.history-delete');
      const protectedSaved = localStorage.getItem('sddirecta-drop-history-v1');
      protectedDelete.click(); await render();
      h.favoriteDeleteProtected = protectedDelete.disabled && allRows().length === 66
        && localStorage.getItem('sddirecta-drop-history-v1') === protectedSaved;
      const currentSource = currentSourcePath();
      const currentFiles = document.getElementById('option-panel-files').textContent;
      const resolutionsBeforeDelete = historyResolutions.length;
      [...table.querySelectorAll('.history-delete')].at(-1).click(); await render();
      h.singleDelete = allRows().length === 65 && table.querySelectorAll('tbody tr').length === 64;
      h.deletePreservesView = currentSourcePath() === currentSource
        && document.getElementById('option-panel-files').textContent === currentFiles
        && historyTab.getAttribute('aria-selected') === 'true' && historyResolutions.length === resolutionsBeforeDelete;
      sessionStorage.setItem('history-delete-audit', JSON.stringify({ results: audit.results,
        saved: localStorage.getItem('sddirecta-drop-history-v1') }));
      location.reload();
      return;
    }
    const headings = [...table.querySelectorAll('th')].map(cell => cell.textContent);
    const emptyVisible = historyPanel.querySelectorAll('[role="status"]').length === 2;
    const clearEmptyDisabled = historyPanel.querySelector('.history-clear').disabled;
    const paths = [
      'C:/' + '日本語の長いフォルダー名/'.repeat(15) + 'FILE-AA.001',
      ${JSON.stringify(String.raw`\\130.2.1.173\disk\保存ファイル\案件 A\FILE-BA.001`)},
      ${JSON.stringify(String.raw`C:\Users\SYSTEM-PC7\source\ts02\input`)},
    ];
    const drop = values => listeners.get('tauri://drag-drop')({ payload: { paths: values, position: { x: 0, y: 0 } } });
    const originalNow = Date.now;
    const timestamp = new Date(2026, 10, 11, 14, 32, 8).getTime();
    Date.now = () => timestamp;
    drop(paths); await delay(50); historyTab.click(); await render();
    const singleRow = table.querySelectorAll('tbody tr').length === 1;
    const time = table.querySelector('time').textContent;
    const originalPaths = [...table.querySelectorAll('.history-path')].map(path => path.title);
    const multiplePaths = JSON.stringify(originalPaths) === JSON.stringify(paths);
    const displayedPaths = [...table.querySelectorAll('.history-path')].map(path => path.textContent.trim());
    const relativePath = displayedPaths[1] === ${JSON.stringify(String.raw`[共有] 案件 A\FILE-BA.001`)};
    const localPath = displayedPaths[2] === ${JSON.stringify(String.raw`[ローカル] source\ts02\input`)};
    const outsideFullPath = displayedPaths[0] === paths[0];
    const baseFolderVisible = historyPanel.querySelector('.history-rules-summary').textContent.includes(${JSON.stringify(String.raw`\\130.2.1.173\disk\保存ファイル`)});
    const settingsButton = historyPanel.querySelector('.history-path-settings button');
    settingsButton.click(); await render();
    const settingsDialog = document.querySelector('.history-path-dialog');
    const settingsBounds = settingsDialog.getBoundingClientRect();
    const rulesDialogFits = settingsBounds.left >= 0 && settingsBounds.right <= innerWidth
      && settingsBounds.top >= 0 && settingsBounds.bottom <= innerHeight
      && settingsDialog.scrollWidth <= settingsDialog.clientWidth;
    const setInput = (input, value) => { input.value = value; input.dispatchEvent(new Event('input', { bubbles: true })); };
    setInput(settingsDialog.querySelector('input'), '取り消し'); await render();
    settingsDialog.querySelector('.history-clear-actions button').click(); await render();
    const rulesCancelled = !settingsDialog.open && historyPanel.querySelector('.history-rules-summary').textContent.includes('[共有]');
    settingsButton.click(); await render();
    settingsDialog.querySelector('.history-rule-add').click(); await render();
    settingsDialog.querySelector('[type="submit"]').click(); await render();
    const invalidRuleRejected = settingsDialog.open && !!settingsDialog.querySelector('[role="alert"]');
    const newRule = [...settingsDialog.querySelectorAll('.history-rule-editor')].at(-1);
    setInput(newRule.querySelectorAll('input')[0], '案件');
    setInput(newRule.querySelectorAll('input')[1], ${JSON.stringify(String.raw`\\130.2.1.173\disk\保存ファイル\案件 A`)}); await render();
    settingsDialog.querySelector('[type="submit"]').click(); await render();
    const rulesSaved = !settingsDialog.open && JSON.parse(localStorage.getItem('sddirecta-history-path-rules-v1')).rules.length === 3
      && [...table.querySelectorAll('.history-path')][1].textContent.trim() === '[案件] FILE-BA.001';
    settingsButton.click(); await render();
    [...settingsDialog.querySelectorAll('.history-rule-editor')].at(-1).querySelector('button').click(); await render();
    const draftRuleDeleted = settingsDialog.querySelectorAll('.history-rule-editor').length === 2;
    settingsDialog.dispatchEvent(new Event('cancel', { cancelable: true })); await render();
    const emptyHidden = !historyPanel.querySelector('.history-recent [role="status"]');
    for (let i = 0; i < 65; i++) drop(['C:/案件 ' + i]);
    Date.now = originalNow;
    await delay(100); historyTab.click(); await render();
    const newestFirst = table.querySelector('tbody .history-path').title === 'C:/案件 64';
    const rowCount = table.querySelectorAll('tbody tr').length;
    const scroller = historyPanel.querySelector('.history-recent .history-list');
    scroller.scrollTop = scroller.scrollHeight; await render();
    const headerFixed = Math.abs(table.querySelector('th').getBoundingClientRect().top - scroller.getBoundingClientRect().top) < 2;
    const scrolls = scroller.scrollHeight > scroller.clientHeight && scroller.scrollTop > 0;
    document.getElementById('panel_option').style.width = '400px'; await render();
    const prefix = table.querySelector('.history-path-prefix');
    const longPath = prefix.parentElement;
    const suffix = longPath.querySelector('.history-path-suffix');
    const middleClipped = prefix.scrollWidth > prefix.clientWidth && getComputedStyle(prefix).textOverflow === 'ellipsis';
    const tailVisible = suffix.textContent.endsWith('FILE-AA.001');
    const fits = longPath.getBoundingClientRect().right <= scroller.getBoundingClientRect().right + 1;
    document.getElementById('panel_option').style.width = '280px'; await render();
    scroller.scrollLeft = scroller.scrollWidth; await render();
    const horizontalScrolls = scroller.scrollWidth > scroller.clientWidth && scroller.scrollLeft > 0;
    historyTab.click(); document.getElementById('option-tab-files').click(); historyTab.click(); await render();
    results.push({ history: { headings, emptyVisible, clearEmptyDisabled, emptyHidden, singleRow, time, multiplePaths, relativePath, localPath, outsideFullPath, baseFolderVisible,
      rulesDialogFits, rulesCancelled, invalidRuleRejected, rulesSaved, draftRuleDeleted,
      newestFirst, rowCount, headerFixed, scrolls, middleClipped, tailVisible, fits, horizontalScrolls,
      retained: table.querySelectorAll('tbody tr').length === rowCount } });
    const h = results[0].history;
    let favorite = [...table.querySelectorAll('.history-favorite')].at(-1);
    const resolutionCount = historyResolutions.length;
    favorite.click(); await render();
    favorite = historyPanel.querySelector('.history-favorites .history-favorite');
    h.favoriteRegistered = favorite.textContent === '★' && favorite.getAttribute('aria-pressed') === 'true';
    favorite.click(); await render();
    favorite = [...table.querySelectorAll('.history-favorite')].at(-1);
    h.favoriteRemoved = favorite.textContent === '☆' && favorite.getAttribute('aria-pressed') === 'false';
    favorite.click(); await render();
    h.favoriteIsolated = historyResolutions.length === resolutionCount
      && historyTab.getAttribute('aria-selected') === 'true'
      && table.querySelector('tbody .history-path').title === 'C:/案件 64'
      && JSON.parse(localStorage.getItem('sddirecta-drop-history-v1')).entries.filter(entry => entry.favorite).length === 1;
    h.groupsSeparated = historyPanel.querySelectorAll('.history-favorites tbody tr').length === 1
      && table.querySelectorAll('tbody tr').length === 65 && allRows().length === 66;
    sessionStorage.setItem('history-reload-audit', JSON.stringify({ results,
      saved: localStorage.getItem('sddirecta-drop-history-v1'),
      rows: allRows().map(row => ({
        time: row.querySelector('time').textContent,
        paths: [...row.querySelectorAll('.history-path')].map(path => path.title),
      })),
    }));
    location.reload();
    return;
  }
  const folderPanel = document.querySelector('.panel_sd');
  const folderList = folderPanel.querySelector('.path-list');
  const folderRows = () => folderList.querySelectorAll('.path-row');
  const initialRows = folderRows().length;
  const currentPath = currentSourcePath();
  const rootToggle = folderPanel.querySelector('.folder-toggle');
  rootToggle.click(); await render();
  const collapsed = folderRows().length === 1 && rootToggle.getAttribute('aria-expanded') === 'false';
  rootToggle.click(); await render();
  const expanded = folderRows().length === initialRows && rootToggle.getAttribute('aria-expanded') === 'true';
  const folderAudit = { collapsed, expanded, initialRows,
    heading: document.querySelector('.map-heading').firstChild.textContent.trim(),
    count: document.querySelector('.map-count').textContent,
    pathPreserved: currentSourcePath() === currentPath,
    currentVisible: !!folderPanel.querySelector('.path-current[aria-current="location"]') };
  for (const [width, height] of [[1000, 600], [800, 600], [640, 640], [1001, 599.5]]) {
    const outer = document.querySelector('.panel-outer');
    outer.style.width = width + 'px'; outer.style.height = height + 'px';
    await delay(150);
    await render();
    panel.scrollTop = panel.scrollHeight;
    const top = panel.scrollTop;
    const before = { scroll: panel.scrollHeight, client: panel.clientHeight, rows: document.querySelector('.panel-base').style.gridTemplateRows };
    outer.style.height = (height - 5) + 'px';
    await delay(750); // Includes periodic drive/admin refresh and ResizeObserver.
    await render();
    const bottom = panel.getBoundingClientRect().bottom;
    const lastBottom = panel.lastElementChild.getBoundingClientRect().bottom;
    const header = document.querySelector('.text-header').getBoundingClientRect();
    const parent = panel.parentElement;
    folderList.scrollTop = folderList.scrollHeight;
    const folderHeader = folderPanel.querySelector('.sd-path-header').getBoundingClientRect();
    const folderBounds = folderPanel.getBoundingClientRect();
    results.push({ width, height, top, after: panel.scrollTop, before, scroll: panel.scrollHeight, client: panel.clientHeight,
      folderAudit, folderHeaderFixed: folderHeader.top >= folderBounds.top && folderHeader.bottom <= folderBounds.bottom,
      rows: document.querySelector('.panel-base').style.gridTemplateRows, lastBottom, bottom,
      atBottom: Math.abs(panel.scrollHeight - panel.clientHeight - panel.scrollTop) <= 1,
      lastVisible: lastBottom <= bottom && lastBottom > panel.getBoundingClientRect().top,
      headerVisible: header.top >= parent.getBoundingClientRect().top,
      parentScroll: parent.scrollTop, parentOverflow: getComputedStyle(parent).overflowY });
    panel.scrollTop = Math.floor(top / 2);
    const manual = panel.scrollTop;
    outer.style.height = height + 'px';
    await delay(750);
    await render();
    results.at(-1).manualStable = Math.abs(manual - panel.scrollTop) <= 1;
  }
  if (${verifyFormat}) {
    document.querySelector('[aria-controls="sd-actions"]').click(); await render();
    const buttons = [...document.querySelectorAll('.menu-operation-buttons button')];
    const button = buttons.find(b => b.textContent === 'フォーマット');
    const belowFf = button?.previousElementSibling?.textContent === '全エリアSD FF初期化';
    const enabledWithoutFiles = button && !button.disabled;
    button?.click(); await delay(150); await render();
    const dialog = document.querySelector('.write-dialog');
    const confirmed = dialog.open && dialog.querySelector('h2').textContent === 'フォーマット確認';
    if (${verifyUnassigned} && !dialog.textContent.includes('?:')) throw Error('Unassigned SD was not selected');
    const warning = dialog.textContent.includes('既存データは保持されません');
    const input = dialog.querySelector('input'); input.value = 'TEST'; input.dispatchEvent(new Event('input', { bubbles: true }));
    await render();
    const start = [...dialog.querySelectorAll('button')].find(b => b.textContent === 'フォーマット開始');
    start.click(); await delay(100); await render();
    const busy = [...dialog.querySelectorAll('.close-write')].every(b => b.disabled);
    const indeterminate = !dialog.querySelector('progress').hasAttribute('value');
    await delay(800); await render();
    const rect = dialog.getBoundingClientRect();
    const last = dialog.querySelector('.write-actions').getBoundingClientRect();
    results.push({ format: { belowFf, enabledWithoutFiles, confirmed, warning, busy, indeterminate,
      title: dialog.querySelector('h2').textContent, percent: dialog.querySelector('progress').value,
      count: dialog.querySelector('.write-count')?.textContent, highlighted: !!dialog.querySelector('.log-done'),
      detail: dialog.querySelector('.write-detail').textContent.trim(),
      log: dialog.querySelector('.write-log').textContent, fits: last.bottom <= rect.bottom,
      actionCount: [...document.querySelectorAll('.text-messages p')].filter(p => p.textContent === '「フォーマット」ボタン押下').length } });
  }
  if (${verifyFf}) {
    document.querySelector('[aria-controls="sd-actions"]').click();
    await render();
    const button = [...document.querySelectorAll('.menu-operation-buttons button')]
      .find(b => b.textContent.includes('FF') && b.textContent.startsWith('\u5168'));
    const enabledWithoutFiles = button && !button.disabled;
    button?.click();
    await delay(100); await render();
    const dialog = document.querySelector('.write-dialog');
    const busy = dialog.open && dialog.querySelector('.close-write').disabled;
    const activeTitle = dialog.querySelector('h2').textContent;
    await delay(800); await render();
    results.push({ ff: { enabledWithoutFiles, busy, activeTitle, title: dialog.querySelector('h2').textContent,
      percent: dialog.querySelector('progress').value, count: dialog.querySelector('.write-count').textContent,
      log: dialog.querySelector('.write-log').textContent,
      actionLogged: document.querySelector('.text-messages').textContent.includes('\u300c\u5168\u30a8\u30ea\u30a2SD FF\u521d\u671f\u5316\u300d\u30dc\u30bf\u30f3\u62bc\u4e0b'),
      outputButton: !!dialog.querySelector('.open-output'), canClose: !dialog.querySelector('.close-write').disabled } });
  }
  if (${verifyWrite}) {
    const dialog = document.querySelector('.write-dialog');
    if (dialog.open) dialog.querySelector('.close-write').click();
    await render();
    const initialLogs = [...document.querySelectorAll('.text-messages .message-body')].map(p => p.textContent);
    const button = document.querySelector('.sd-write-button');
    const enabled = !button.disabled;
    button.click();
    await delay(100); await render();
    const busy = dialog.open && button.disabled;
    button.click(); // Disabled clicks must not duplicate the operation/log.
    await delay(800); await render();
    dialog.querySelector('.close-write').click();
    await render();
    const logs = [...document.querySelectorAll('.text-messages .message-body')].map(p => p.textContent);
    const press = '\u300c\u0053\u0044\u66f8\u8fbc\u300d\u30dc\u30bf\u30f3\u62bc\u4e0b';
    const prepare = '\u0053\u0044\u66f8\u8fbc\u306e\u6e96\u5099\u3092\u958b\u59cb\u3057\u307e\u3059';
    results.push({ write: { enabled, busy, pressCount: logs.filter(m => m === press).length,
      historyPreserved: JSON.stringify(logs) === JSON.stringify([...initialLogs, press]),
      pressFollowsWarning: logs.at(-1) === press && logs.slice(0, -1).some(message => message.includes('\u8b66\u544a')),
      preparationInPopup: dialog.querySelector('.write-log').textContent.includes(prepare),
      closed: !dialog.open, title: dialog.querySelector('h2').textContent } });
  }
  if (${verifyUpdate}) {
    const writeDialog = document.querySelector('.write-dialog');
    if (writeDialog.open) writeDialog.querySelector('.close-write').click();
    const openMenuItem = async label => {
      document.querySelector('[aria-controls="sd-actions"]').click(); await render();
      [...document.querySelectorAll('.menu-dropdown button')].find(b => b.textContent === label).click();
      await delay(100); await render();
    };
    const startupCheckCount = updateChecks;
    await openMenuItem('バージョン情報');
    const info = document.querySelector('.app-info-dialog');
    const versionShown = info.open && info.textContent.includes('0.1.0');
    const versionCheckCount = updateChecks;
    info.querySelector('button[type="submit"]').click(); await render();
    await openMenuItem('アップデート確認');
    const confirmation = info.open && info.textContent.includes('実行しますか？');
    const no = [...info.querySelectorAll('button')].find(b => b.textContent === 'No');
    const noFocused = document.activeElement === no;
    no.click(); await render();
    const noInstalls = updateInstalls;
    await openMenuItem('アップデート確認');
    [...info.querySelectorAll('button')].find(b => b.textContent === 'YES').click();
    await delay(100); await render();
    const failureVisible = info.open && info.textContent.includes('Simulated signature failure');
    const closeEnabled = !info.querySelector('button[type="submit"]').disabled;
    results.push({ update: { startupCheckCount, versionCheckCount, versionShown, confirmation, noFocused,
      noInstalls, yesInstalls: updateInstalls, failureVisible, closeEnabled } });
  }
  document.body.dataset.panelAudit = JSON.stringify(results);
});`;

const server = createServer(async (req, res) => {
  try {
    const pathname = new URL(req.url, 'http://localhost').pathname;
    const file = pathname === '/' ? join(root, 'index.html') : resolve(root, '.' + pathname);
    if (!file.startsWith(root + '/') && !file.startsWith(root + '\\')) {
      res.writeHead(403).end(); return;
    }
    let contents = await readFile(file);
    if (extname(file) === '.html') contents = contents.toString().replace('<head>', `<head><script>${bootstrap}</script>`);
    res.setHeader('Content-Type', ({ '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png' })[extname(file)] || 'application/octet-stream');
    res.end(contents);
  } catch { res.writeHead(404).end(); }
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const profile = await mkdtemp(join(tmpdir(), 'sddirect-panel-browser-'));
const url = `http://127.0.0.1:${server.address().port}/`;
const child = spawn(browser, [
  '--headless', '--disable-gpu', '--no-first-run', '--disable-background-networking',
  '--no-default-browser-check', '--disable-background-timer-throttling',
  '--disable-renderer-backgrounding', `--user-data-dir=${profile}`, '--remote-debugging-port=0', url,
], { windowsHide: true, stdio: 'ignore' });
let socket;
const delay = ms => new Promise(r => setTimeout(r, ms));
try {
  let port;
  for (let i = 0; i < 100 && !port; i++) {
    try { port = (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]; }
    catch { await delay(100); }
  }
  assert.ok(port, 'Browser did not start');
  let target;
  for (let i = 0; i < 100 && !target; i++) {
    const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    target = targets.find(t => t.type === 'page' && t.url.startsWith(url));
    if (!target) await delay(100);
  }
  assert.ok(target, 'Browser did not load the test app');
  socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  let sequence = 0;
  const pending = new Map();
  socket.onmessage = event => {
    const response = JSON.parse(event.data);
    if (response.id) { pending.get(response.id)?.(response); pending.delete(response.id); }
  };
  const devtools = (method, params) => new Promise(resolve => {
    const id = ++sequence;
    pending.set(id, resolve);
    socket.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = expression => devtools('Runtime.evaluate', { expression, returnByValue: true });
  let encoded;
  for (let i = 0; i < 120 && !encoded; i++) {
    const response = await evaluate('document.body.dataset.panelAudit');
    encoded = response.result?.result?.value;
    if (!encoded) await delay(250);
  }
  assert.ok(encoded, 'Browser did not finish the panel audit');
  const results = JSON.parse(encoded);
  console.log(JSON.stringify(results, null, 2));
  if (reportManagementEnabled) {
    await mkdir('dist_test', { recursive: true });
    const capture = async name => {
      const shot = await devtools('Page.captureScreenshot', { format: 'png' });
      assert.ok(shot.result?.data, 'Screenshot failed');
      await writeFile(join('dist_test', name), Buffer.from(shot.result.data, 'base64'));
    };
    await capture('report-management-settings.png');
    await evaluate("document.querySelector('.log-folder-dialog').close(); document.querySelector('#option-tab-reports').click()");
    await delay(100);
    await capture('report-management-list.png');
    await evaluate("document.querySelector('#option-tab-files').click()");
    await delay(100);
    await capture('report-management-main.png');
  }
  for (const result of results) {
    assert.equal(result.error, undefined, result.error);
    if (result.reportManagement) {
      for (const [key, value] of Object.entries(result.reportManagement)) assert.equal(value, true, key);
      continue;
    }
    if (result.report) {
      for (const [key, value] of Object.entries(result.report)) assert.equal(value, true, key);
      continue;
    }
    if (result.historyReset) {
      for (const [key, value] of Object.entries(result.historyReset)) assert.equal(value, true, key);
      continue;
    }
    if (result.recovery) {
      for (const key of ['lockedCorrectly', 'terminalShown', 'finished', 'noReplay', 'restored', 'ready', 'dismissed']) {
        assert.equal(result.recovery[key], true, result.recovery.case + ': ' + key);
      }
      continue;
    }
    if (result.history) {
      const h = result.history;
      assert.deepEqual(h.headings, ['', '日時', '保存先パス', '削除']);
      assert.equal(h.time, '2026/11/11 14:32:08');
      assert.equal(h.rowCount, 66);
      for (const key of ['relativePath', 'localPath', 'outsideFullPath', 'baseFolderVisible', 'rulesDialogFits', 'rulesCancelled', 'invalidRuleRejected', 'rulesSaved', 'draftRuleDeleted', 'rulesRestored', 'emptyVisible', 'emptyHidden', 'singleRow', 'multiplePaths', 'newestFirst',
        'headerFixed', 'scrolls', 'middleClipped', 'tailVisible', 'fits', 'horizontalScrolls', 'retained',
        'restored', 'savedUnchanged', 'warningAbsent', 'singleSelectOnly', 'busyDisabled', 'doubleClickReplay',
        'repeatIgnored', 'enterReplay', 'allPathsReplayed', 'replayUnchanged', 'historyLog',
        'individualPathCopy', 'copyWithoutReplay', 'copyNotice', 'copyFailureShown',
        'favoriteRegistered', 'favoriteRemoved', 'favoriteIsolated', 'favoriteRestored', 'groupsSeparated',
        'favoritesPinned', 'allFavorites', 'favoriteScrolls', 'lowerUsable', 'favoriteOrder', 'allNormal',
        'favoriteDeleteProtected', 'singleDelete', 'deletePreservesView', 'deletionRestored',
        'clearEmptyDisabled', 'clearConfirmation', 'clearCancelFocused', 'clearCancelled', 'clearEscCancelled',
        'clearConfirmed', 'clearPreservesView', 'clearFavoritesOnlyDisabled', 'clearRestored']) assert.equal(h[key], true, key);
      continue;
    }
    if (result.format) {
      const f = result.format;
      assert.ok(f.belowFf && f.enabledWithoutFiles && f.confirmed && f.warning && f.busy && f.indeterminate && f.fits, JSON.stringify(f));
      assert.equal(f.title, 'フォーマット完了');
      assert.equal(f.percent, 100);
      assert.equal(f.count, '1/1 (100%)');
      assert.equal(f.highlighted, true);
      assert.equal(f.detail, '完了');
      assert.equal(f.actionCount, 1);
      assert.match(f.log, /テストファイルの書込/);
      continue;
    }
    if (result.update) {
      const update = result.update;
      assert.equal(update.startupCheckCount, 0);
      assert.equal(update.versionCheckCount, 0);
      assert.equal(update.noInstalls, 0);
      assert.equal(update.yesInstalls, 1);
      assert.ok(update.versionShown && update.confirmation && update.noFocused && update.failureVisible && update.closeEnabled,
        JSON.stringify(update));
      continue;
    }
    if (result.write) {
      assert.ok(result.write.enabled && result.write.busy && result.write.closed && result.write.historyPreserved
        && result.write.pressFollowsWarning && result.write.preparationInPopup,
        JSON.stringify(result.write));
      assert.equal(result.write.pressCount, 1);
      assert.equal(result.write.title, '書込完了');
      continue;
    }
    if (result.ff) {
      const ff = result.ff;
      assert.ok(ff.enabledWithoutFiles && ff.busy && ff.actionLogged && ff.canClose, JSON.stringify(ff));
      assert.equal(ff.outputButton, false);
      assert.equal(ff.percent, 100);
      assert.match(ff.count, /2\/2/);
      assert.match(ff.activeTitle, /FF初期化中/);
      assert.equal(ff.title, 'FF初期化完了');
      assert.match(ff.log, /先頭32KiBも対象/);
      continue;
    }
    assert.ok(result.atBottom && result.lastVisible && result.headerVisible && result.manualStable,
      JSON.stringify(result));
    assert.ok(result.folderAudit.collapsed && result.folderAudit.expanded && result.folderAudit.pathPreserved
      && result.folderAudit.currentVisible && result.folderHeaderFixed, JSON.stringify(result.folderAudit));
    assert.ok(result.folderAudit.initialRows > 1);
    assert.equal(result.folderAudit.heading, 'SD MAP');
    assert.match(result.folderAudit.count, /^\d+件$/);
    assert.equal(result.parentScroll, 0);
    assert.equal(result.parentOverflow, 'hidden');
    // The menu may wrap after the first frame. A changed viewport must still
    // keep its last row visible; an unchanged viewport must keep its position.
    if (result.before.client === result.client) {
      assert.ok(Math.abs(result.top - result.after) <= 1, JSON.stringify(result));
    }
  }
} finally { socket?.close(); child.kill(); server.close(); }
