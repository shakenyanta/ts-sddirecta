<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { invoke } from '@tauri-apps/api/core';

const props = defineProps<{ folder: string; intervalMinutes: number; disabled?: boolean }>();
interface ReportRow { key: string; pc: string; category: string; created_at: string; read: boolean }
const rows = ref<ReportRow[]>([]);
const unread = computed(() => rows.value.filter(row => !row.read).length);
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
defineExpose({ unread, error });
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
            <p v-if="error" class="report-list-error" role="alert">{{ error }}</p>
            <div class="report-list-scroll option-grid grid-scroll">
                <div class="grid-content">
                <table>
                    <thead><tr><th scope="col">PC名</th><th scope="col">報告タイプ</th><th scope="col">日時</th><th scope="col">未読／既読</th></tr></thead>
                    <tbody>
                        <tr v-for="row in rows" :key="row.key">
                            <td>{{ row.pc }}</td><td>{{ categories[row.category] ?? row.category }}</td><td>{{ row.created_at }}</td>
                            <td><button type="button" :class="{ 'report-unread': !row.read }" :disabled="busy || disabled" :title="row.read ? '未読にする' : '既読にする'" @click="toggleRead(row)">{{ row.read ? '既読' : '未読' }}</button></td>
                        </tr>
                        <tr v-if="!rows.length"><td colspan="4">{{ checked ? '報告はありません。' : '報告をまだ取得できていません。' }}</td></tr>
                    </tbody>
                </table>
                <div class="grid-background" aria-hidden="true" :class="{ 'starts-even': (rows.length || 1) % 2 === 1 }" style="grid-template-columns: repeat(4, minmax(0, 1fr))">
                    <div v-for="column in 4" :key="column"></div>
                </div>
                </div>
            </div>
    </div>
</template>

<style scoped src="../styles/fileGrid.css"></style>

<style scoped>
.report-monitor { display: flex; flex-direction: column; width: 100%; height: 100%; min-width: 0; min-height: 0; }
button { padding: 5px 10px; border: 1px solid #b8c9df; border-radius: 4px; background: white; color: #253b55; font: inherit; cursor: pointer; }
button:disabled { opacity: .55; cursor: default; }
.report-list-error { flex-shrink: 0; max-height: 25%; overflow: auto; overflow-wrap: anywhere; margin: 4px 6px; color: #a23e10; font-size: 12px; }
.report-list-scroll { flex: 1; min-height: 0; min-width: 0; height: auto; padding: 0; overflow: auto; box-sizing: border-box; }
.report-list-scroll th, .report-list-scroll td { text-align: left; }
.report-list-scroll button { height: 16px; box-sizing: border-box; padding: 0 6px; font: inherit; line-height: 14px; vertical-align: middle; }
.report-list-scroll .report-unread { background: #e5f5e9; color: #176b35; border-color: #78b98b; }
.report-list-scroll .report-unread:hover:not(:disabled) { background: #d3edda; }
</style>
