<script setup lang="ts">
import { computed } from 'vue';
import ArrowButton from './ArrowButton.vue';
import { useGridColumnResize } from '../utils/gridColumnResize';
import type { DailyReportRow } from '../utils/dailyReport';

const props = defineProps<{
    rows: DailyReportRow[];
    previousRows?: DailyReportRow[];
    stopIndex: number;
    stopCount: number;
    disabled?: boolean;
}>();
const emit = defineEmits<{ changeStop: [index: number] }>();
const { resizedWidths, resizing, startResize, resizeColumn, stopResize } = useGridColumnResize();
const columns = computed(() => [
    { label: '項番', width: 40 },
    { label: '桁数', width: 40 },
    { label: '名称', width: 256 },
    { label: '内容', width: 200 },
    { label: '詳細', width: 200 },
].map((column, index) => ({ ...column, width: resizedWidths.value?.[index] ?? column.width })));
const tableWidth = computed(() => columns.value.reduce((sum, column) => sum + column.width, 0));
const displayRows = computed(() => {
    const previous = new Map(props.previousRows?.map(row => [row.fieldIndex, row]));
    return props.rows.map(row => {
        const before = previous.get(row.fieldIndex);
        return {
            ...row,
            previousContent: before && before.content !== row.content ? before.content : undefined,
            previousDetail: before && before.detail !== row.detail ? before.detail : undefined,
        };
    });
});
function cellTitle(value: string, previous: string | undefined) {
    return previous === undefined ? value || undefined
        : `変更前：${previous || '（空欄）'}\n現在：${value || '（空欄）'}`;
}
</script>

<template>
    <div class="option-grid report-grid" :class="{ resizing }" :style="{ maxWidth: `${tableWidth + 2}px` }">
        <div class="grid-scroll">
                <div class="grid-content" :style="{ width: `${tableWidth}px` }">
                    <table aria-label="日報解析">
                        <colgroup>
                            <col v-for="column in columns" :key="column.label" :style="{ width: `${column.width}px` }">
                        </colgroup>
                        <thead>
                            <tr>
                                <th v-for="(column, index) in columns" :key="column.label" scope="col">
                                    <div class="header-content">{{ column.label }}</div>
                                    <span class="column-resizer" aria-hidden="true" :title="`${column.label}の列幅を調整`"
                                        @pointerdown.stop="startResize($event, index)" @pointermove="resizeColumn"
                                        @pointerup="stopResize" @pointercancel="stopResize" @lostpointercapture="stopResize"></span>
                                </th>
                            </tr>
                        </thead>
                        <tbody>
                            <tr v-for="(row, index) in displayRows" :key="row.fieldIndex" :class="{ 'stop-row': index >= 4 && index <= 6 }">
                                <td>{{ index + 1 }}</td>
                                <td>{{ row.size }}</td>
                                <td :title="row.name">
                                    <div class="name-cell">
                                        <span class="field-name">{{ row.name }}</span>
                                        <div v-if="index === 4 && stopCount > 0" class="stop-controls" role="group" aria-label="立寄切替">
                                            <span class="stop-label">立寄り</span>
                                            <ArrowButton direction="up" :label="stopIndex === 1 ? '降車を表示' : '前の立寄を表示'"
                                                :disabled="disabled || stopIndex <= 0" @click="emit('changeStop', stopIndex - 1)" />
                                            <ArrowButton direction="down" label="次の立寄を表示" :disabled="disabled || stopIndex >= stopCount"
                                                @click="emit('changeStop', stopIndex + 1)" />
                                            <span class="stop-count">{{ stopIndex }} / {{ stopCount }}</span>
                                        </div>
                                    </div>
                                </td>
                                <td :class="{ 'changed-cell': row.previousContent !== undefined }"
                                    :title="cellTitle(row.content, row.previousContent)">{{ row.content }}</td>
                                <td :class="{ 'changed-cell': row.previousDetail !== undefined }"
                                    :title="cellTitle(row.detail, row.previousDetail)">
                                    <slot v-if="row.name === '測地系'" name="datum-detail">{{ row.detail }}</slot>
                                    <template v-else>{{ row.detail }}</template>
                                </td>
                            </tr>
                        </tbody>
                    </table>
                </div>
        </div>
    </div>
</template>

<style scoped src="../styles/fileGrid.css"></style>
<style scoped>
.report-grid { padding: 0; }
.grid-scroll { height: auto; max-height: 100%; border-color: #cee2d5; }
.grid-content { flex-shrink: 0; min-height: 0; }
th, td { border-right-color: #cee2d5; border-bottom-color: #cee2d5; }
th { background: #ddefe3; color: #246b45; }
tbody tr:nth-child(even) { background: #eff8f2; }
tbody tr:hover { background: #e2f1e7; }
tbody td.changed-cell { background: #fff0ad; box-shadow: inset 3px 0 #d49a00; }
.column-resizer:hover { background: #a7d3b5; }
tbody td:nth-child(2) { text-align: center; }
tbody td:nth-child(3), tbody td:nth-child(4), tbody td:nth-child(5) { text-align: left; }
tbody td:nth-child(4) { font-family: Consolas, monospace; }
.name-cell { display: flex; align-items: center; gap: 6px; }
.field-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.stop-controls { display: flex; align-items: center; flex-shrink: 0; gap: 4px; margin-left: auto; white-space: nowrap; color: #52647c; }
.stop-label { padding: 0 4px; border-radius: 3px; background: #dbeafe; color: #1e40af; font-weight: 700; }
.stop-controls :deep(.arrow-button) { width: 22px; height: 14px; padding: 0; }
.stop-controls :deep(.arrow-button svg) { width: 12px; height: 12px; }
.stop-count { font-variant-numeric: tabular-nums; }
.stop-row td:nth-child(3) { color: #255b9f; }
</style>
