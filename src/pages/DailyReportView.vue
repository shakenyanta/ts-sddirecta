<script setup lang="ts">
import { computed, onMounted, ref, shallowRef } from 'vue';
import { invoke } from '@tauri-apps/api/core';
import ArrowButton from '../components/ArrowButton.vue';
import DailyReportGrid from '../components/DailyReportGrid.vue';
import { features, initializeEdition } from '../editions';
import { dailyReportRows, parseDailyReport, type DailyReportResult, type DailyReportRow } from '../utils/dailyReport';
import { dailyReportMapRoute, type MapDatum } from '../utils/dailyReportMap';

const props = defineProps<{ filename: string }>();
const bytes = ref(new Uint8Array());
const report = ref<DailyReportResult>({ records: [], warnings: [], checksum: null });
const recordIndex = ref(0);
const stopIndex = ref(0);
const loading = ref(true);
const error = ref('');
const mapDatum = ref<MapDatum>('world');
const mapOpening = ref(false);
const mapError = ref('');
const datumLabel = computed(() => mapDatum.value === 'world' ? '世界測地系' : '日本測地系・簡易変換');
const record = computed(() => report.value.records[recordIndex.value]);
const mapState = computed(() => {
    if (!record.value) return { route: null, error: '' };
    try {
        return { route: dailyReportMapRoute(bytes.value, record.value, mapDatum.value), error: '' };
    } catch (reason) {
        return { route: null, error: `MAPを開けません：${reason instanceof Error ? reason.message : String(reason)}` };
    }
});
const mapNotice = computed(() => mapState.value.route?.unpositioned.length
    ? `未測位の地点を含みます：${mapState.value.route.unpositioned.join('・')}。MAPには記録された座標を使用します。` : '');
const rows = computed(() => dailyReportRows(bytes.value, record.value, stopIndex.value));
const recordLabels = computed(() => report.value.records.map((entry, index) => {
    const entryRows = dailyReportRows(bytes.value, entry);
    const fare = entryRows.find(row => row.name === '料金')!.content.replace(/^0+(?=.)/, '');
    const payment = entryRows.find(row => row.format === 'payment')!;
    return `${String(index + 1).padStart(4, '0')} ${fare}円 ${payment.content} ${payment.detail}`;
}));
const previousRows = shallowRef<DailyReportRow[]>([]);
const selectedRecordIndex = computed({
    get: () => recordIndex.value,
    set: (index: number) => changeRecord(index),
});

function syncMapDatum() {
    const content = rows.value.find(row => row.name === '測地系')?.content;
    mapDatum.value = content === '00' ? 'tokyo' : 'world';
}

function changeRecord(index: number) {
    if (loading.value || index === recordIndex.value || index < 0 || index >= report.value.records.length) return;
    previousRows.value = rows.value;
    mapError.value = '';
    recordIndex.value = index;
    stopIndex.value = 0;
    syncMapDatum();
}
function changeStop(index: number) {
    if (loading.value || !record.value || index === stopIndex.value || index < 0 || index > record.value.stopCount) return;
    previousRows.value = rows.value;
    stopIndex.value = index;
}

async function openMap() {
    const route = mapState.value.route;
    if (loading.value || mapOpening.value || !route || !features.value.optionPanel) return;
    mapOpening.value = true;
    mapError.value = '';
    try {
        await invoke('open_daily_report_map', { points: route.points });
    } catch (reason) {
        mapError.value = `MAPを開けませんでした：${String(reason)}`;
    } finally {
        mapOpening.value = false;
    }
}

onMounted(async () => {
    try {
        await initializeEdition();
        if (!features.value.optionPanel) throw new Error('日報解析はプロ版専用です。');
        if (!props.filename) throw new Error('解析するファイル名が指定されていません。');
        bytes.value = new Uint8Array(await invoke<number[]>('read_daily_report', { filename: props.filename }));
        report.value = parseDailyReport(bytes.value);
        syncMapDatum();
        if (!report.value.records.length) error.value = '表示できる営業データがありません。';
        if (report.value.warnings.length) {
            console.warn('日報解析', { filename: props.filename, warnings: report.value.warnings });
        }
    } catch (reason) {
        error.value = String(reason);
    } finally {
        loading.value = false;
    }
});
</script>

<template>
    <main class="daily-report">
        <header class="report-toolbar">
            <h1>CBフォーマット</h1>
            <div class="record-controls" aria-label="営業切替">
                <ArrowButton direction="up" label="前の営業を表示" :disabled="loading || recordIndex <= 0"
                    @click="changeRecord(recordIndex - 1)" />
                <ArrowButton direction="down" label="次の営業を表示" :disabled="loading || recordIndex >= report.records.length - 1"
                    @click="changeRecord(recordIndex + 1)" />
                <select v-model="selectedRecordIndex" class="record-select" aria-label="表示する営業を選択"
                    :disabled="loading || !report.records.length">
                    <option v-if="!report.records.length" :value="0">—</option>
                    <option v-for="(label, index) in recordLabels" :key="index" :value="index">{{ label }}</option>
                </select>
                <span class="record-count" aria-live="polite">/全{{ report.records.length }}営業</span>
            </div>
        </header>
        <div class="report-messages" :class="{ empty: !loading && !error && !report.warnings.length && !mapState.error && !mapNotice && !mapError }">
            <p v-if="loading" role="status">日報ファイルを読み込んでいます…</p>
            <p v-if="error" role="alert">{{ error }}</p>
            <p v-for="warning in report.warnings" :key="warning" role="alert">{{ warning }}</p>
            <p v-if="mapState.error" role="alert">{{ mapState.error }}</p>
            <p v-if="mapNotice" role="status">{{ mapNotice }}</p>
            <p v-if="mapError" role="alert">{{ mapError }}</p>
        </div>
        <DailyReportGrid :rows="rows" :previous-rows="previousRows" :stop-index="stopIndex" :stop-count="record?.stopCount ?? 0"
            :disabled="loading || !record" @change-stop="changeStop">
            <template #datum-detail>
                <div class="map-controls">
                    <select v-model="mapDatum" class="datum-select" aria-label="地図の測地系設定"
                        :disabled="mapOpening" @change="mapError = ''">
                        <option value="tokyo">00:日本測地系</option>
                        <option value="world">01:世界測地系</option>
                    </select>
                    <button type="button" class="map-button" :disabled="loading || mapOpening || !mapState.route"
                        :title="mapState.error || `乗車・全立寄・降車を地図で表示（${datumLabel}）`" @click="openMap">
                        <svg viewBox="0 0 20 20" aria-hidden="true">
                            <path d="m2 5 5-2 6 2 5-2v12l-5 2-6-2-5 2Zm5-2v12m6-4v6" />
                            <path d="M16 6c0 2-3 5-3 5s-3-3-3-5a3 3 0 0 1 6 0Z" /><circle cx="13" cy="6" r=".7" />
                        </svg>
                        {{ mapOpening ? 'MAP…' : 'MAP' }}
                    </button>
                </div>
            </template>
        </DailyReportGrid>
        <footer>
            <span aria-live="polite">表示：{{ stopIndex ? `立寄${stopIndex}` : '降車' }} ／ 立ち寄り {{ record?.stopCount ?? 0 }}件</span>
            <span v-if="report.checksum">チェックサム候補：{{ report.checksum }}（計算方式未確定）</span>
        </footer>
    </main>
</template>

<style scoped>
.daily-report { display: flex; flex-direction: column; height: 100%; padding: 10px; gap: 8px; background: #f7f9fc; color: #334155; font: 12px/1.5 'Yu Gothic UI', Meiryo, sans-serif; }
.report-toolbar { display: flex; align-items: center; flex-wrap: wrap; flex-shrink: 0; gap: 4px 12px; min-height: 28px; }
h1 { flex-shrink: 0; color: #246b45; font-size: 14px; font-weight: 600; }
.map-controls { display: flex; align-items: center; gap: 4px; }
.map-button { display: inline-flex; align-items: center; justify-content: center; height: 16px; padding: 0 4px; gap: 4px; border: 1px solid #b8cce5; border-radius: 4px; background: #edf4fd; color: #255b9f; font: inherit; cursor: pointer; }
.map-button svg { width: 13px; height: 13px; fill: none; stroke: currentColor; stroke-width: 1.3; stroke-linecap: round; stroke-linejoin: round; }
.map-button:hover:not(:disabled) { background: #dbeafe; }
.map-button:disabled { opacity: .35; cursor: default; }
.map-button:focus-visible, .datum-select:focus-visible { outline: 2px solid #2563eb; outline-offset: 1px; }
.datum-select { height: 16px; padding: 0 4px; border: 1px solid #b8cce5; border-radius: 4px; background: #fff; color: #255b9f; font: inherit; }
.datum-select:disabled { opacity: .35; }
.record-controls { display: flex; align-items: center; gap: 4px; margin-left: auto; flex-shrink: 0; }
.record-controls :deep(.arrow-button) { width: 24px; height: 22px; padding: 0; }
.record-controls :deep(.arrow-button svg) { width: 14px; height: 14px; }
.record-select { min-width: 100px; height: 22px; padding: 0 4px; border: 1px solid #b8cce5; border-radius: 4px; background: #fff; color: #255b9f; font: inherit; font-variant-numeric: tabular-nums; }
.record-select:focus-visible { outline: 2px solid #2563eb; outline-offset: 1px; }
.record-select:disabled { opacity: .35; }
.record-count { white-space: nowrap; font-variant-numeric: tabular-nums; }
.report-messages { flex-shrink: 0; max-height: 96px; overflow: auto; padding: 6px 8px; border: 1px solid #e7d5aa; border-radius: 4px; background: #fff8e8; color: #795821; }
.report-messages.empty { display: none; }
.daily-report > :deep(.report-grid) { flex: 1; min-height: 0; height: auto; }
footer { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 4px 16px; flex-shrink: 0; color: #52647c; font-size: 11px; }
</style>
