<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { invoke } from '@tauri-apps/api/core';

const props = defineProps<{ folder: string; intervalMinutes: number; disabled?: boolean }>();
interface ReportRow { key: string; pc: string; category: string; created_at: string; read: boolean }
const rows = ref<ReportRow[]>([]);
const unread = computed(() => rows.value.filter(row => !row.read).length);
const dialog = ref<HTMLDialogElement | null>(null);
const error = ref('');
const busy = ref(false);
const checked = ref(false);
const categories: Record<string, string> = { bug: '不具合', request: '要望', other: 'その他' };
let active = false;
let revision = 0;
let refreshPending = false;
let timer: ReturnType<typeof setTimeout> | undefined;
let timeout: ReturnType<typeof setTimeout> | undefined;

function schedule() {
    clearTimeout(timer);
    if (active) timer = setTimeout(() => void refresh(), props.intervalMinutes * 60_000);
}
function finished() {
    clearTimeout(timeout);
    busy.value = false;
    if (!active) return;
    if (refreshPending) { refreshPending = false; void refresh(); }
    else schedule();
}
async function refresh() {
    if (!active || busy.value) return;
    clearTimeout(timer);
    busy.value = true;
    const request = revision;
    timeout = setTimeout(() => {
        if (active && request === revision) error.value = '報告の確認に時間がかかっています。前回の結果を表示しています。';
    }, 8000);
    try {
        const result = await invoke<ReportRow[]>('scan_reports');
        if (!active || request !== revision) return;
        rows.value = result;
        checked.value = true;
        error.value = '';
    } catch (reason) {
        if (active && request === revision) error.value = `報告を確認できませんでした: ${String(reason)}`;
    } finally { finished(); }
}
async function toggleRead(row: ReportRow) {
    if (busy.value || props.disabled) return;
    busy.value = true;
    clearTimeout(timer);
    try {
        await invoke('set_report_read', { key: row.key, read: !row.read });
        if (active) row.read = !row.read;
    } catch (reason) {
        if (active) error.value = `既読状態を保存できませんでした: ${String(reason)}`;
    } finally { finished(); }
}
function open() { dialog.value?.showModal(); }
watch(() => [props.folder, props.intervalMinutes] as const, ([folder], [previousFolder]) => {
    clearTimeout(timer);
    if (folder !== previousFolder) {
        revision++;
        // Counts from another share must not be presented as the new share's counts.
        rows.value = [];
        checked.value = false;
        error.value = '';
        if (busy.value) refreshPending = true;
        else void refresh();
    } else if (!busy.value) schedule();
});
onMounted(() => { active = true; void refresh(); });
onUnmounted(() => { active = false; clearTimeout(timer); clearTimeout(timeout); });
</script>

<template>
    <div class="report-monitor">
        <button type="button" class="report-list-button" :disabled="disabled" @click="open">
            報告表示
            <span v-if="unread" class="report-badge" role="status" :aria-label="`未読${unread}件`">{{ unread > 99 ? '99+' : unread }}</span>
        </button>
        <span v-if="error" class="report-monitor-warning" role="status" :title="error">確認失敗</span>
        <span v-else-if="!checked" class="report-monitor-status">確認中…</span>
        <dialog ref="dialog" class="report-list-dialog" aria-labelledby="report-list-title">
            <div class="report-list-header">
                <button type="button" class="report-list-back" aria-label="メイン画面に戻る" title="戻る" autofocus @click="dialog?.close()">
                    <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 12H5m7-7-7 7 7 7" /></svg>
                </button>
                <h2 id="report-list-title">報告一覧</h2>
            </div>
            <p v-if="error" class="report-list-error" role="alert">{{ error }}</p>
            <div class="report-list-scroll option-grid grid-scroll">
                <div class="grid-content">
                <table>
                    <thead><tr><th scope="col">PC名</th><th scope="col">報告タイプ</th><th scope="col">日時</th><th scope="col">未読／既読</th></tr></thead>
                    <tbody>
                        <tr v-for="row in rows" :key="row.key">
                            <td>{{ row.pc }}</td><td>{{ categories[row.category] ?? row.category }}</td><td>{{ row.created_at }}</td>
                            <td><button type="button" :disabled="busy || disabled" :title="row.read ? '未読にする' : '既読にする'" @click="toggleRead(row)">{{ row.read ? '既読' : '未読' }}</button></td>
                        </tr>
                        <tr v-if="!rows.length"><td colspan="4">{{ checked ? '報告はありません。' : '報告をまだ取得できていません。' }}</td></tr>
                    </tbody>
                </table>
                <div class="grid-background" aria-hidden="true" :class="{ 'starts-even': (rows.length || 1) % 2 === 1 }" style="grid-template-columns: repeat(4, minmax(0, 1fr))">
                    <div v-for="column in 4" :key="column"></div>
                </div>
                </div>
            </div>
        </dialog>
    </div>
</template>

<style scoped src="../styles/fileGrid.css"></style>

<style scoped>
.report-monitor { display: flex; align-self: center; flex-shrink: 0; align-items: center; gap: 6px; padding: 0 4px; }
.report-list-button { display: inline-flex; align-items: center; gap: 4px; padding: 2px 6px; white-space: nowrap; font-size: 12px; line-height: 18px; }
button { padding: 5px 10px; border: 1px solid #b8c9df; border-radius: 4px; background: white; color: #253b55; font: inherit; cursor: pointer; }
button:disabled { opacity: .55; cursor: default; }
.report-badge { display: inline-flex; align-items: center; justify-content: center; width: 18px; height: 18px; flex: 0 0 18px; box-sizing: border-box; border-radius: 50%; background: #16883d; color: white; font-size: 10px; font-weight: 700; }
.report-monitor-warning, .report-list-error { color: #a23e10; }
.report-monitor-status, .report-monitor-warning { font-size: 12px; }
.report-list-dialog { position: fixed; inset: 0; margin: 0; width: 100vw; height: 100dvh; max-width: none; max-height: none; overflow: hidden; box-sizing: border-box; padding: 16px; border: 0; border-radius: 0; color: #253b55; }
.report-list-dialog[open] { display: flex; flex-direction: column; }
.report-list-dialog::backdrop { background: #0005; }
.report-list-header { display: flex; flex-shrink: 0; align-items: center; gap: 8px; margin-bottom: 12px; }
.report-list-back { display: inline-flex; flex-shrink: 0; align-items: center; justify-content: center; width: 32px; height: 32px; padding: 0; border: 0; background: transparent; }
.report-list-back:hover { background: #edf3fa; }
h2 { margin: 0; font-size: 16px; }
.report-list-error { flex-shrink: 0; max-height: 25%; overflow: auto; overflow-wrap: anywhere; }
.report-list-scroll { flex: 1; min-height: 0; min-width: 0; height: auto; padding: 0; overflow: auto; box-sizing: border-box; }
.report-list-scroll th, .report-list-scroll td { text-align: left; }
.report-list-scroll button { height: 16px; box-sizing: border-box; padding: 0 6px; font: inherit; line-height: 14px; vertical-align: middle; }
</style>
