<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch, watchEffect } from 'vue';
import { invoke } from '@tauri-apps/api/core';
import { formatFileTimestamp } from '../utils/fileTimestamp';
import { useGridColumnResize } from '../utils/gridColumnResize';
import MainUpdateEditor from './MainUpdateEditor.vue';

interface GridFile {
    filename: string; description: string; individualInfo: string; modifiedAt?: number | null; size?: number | null; csvSize?: number;
    startAddress?: string; endAddress?: string;
    updateNo?: string; updateVer?: string; condition?: string; carType?: string;
    icon?: string;
}
const props = defineProps<{ files: GridFile[]; otherFiles?: GridFile[]; otherFilesLoading?: boolean; otherFilesError?: string;
    directory: string; disabled?: boolean; variant?: 'files' | 'output'; uncheckedFiles?: ReadonlySet<string> }>();
const emit = defineEmits<{ fileCheckChanged: [filename: string, checked: boolean]; openReceipt: []; openBmParameter: [filename: string]; openFile: [filename: string]; openOtherFile: [filename: string]; splitFiveMFile: [filename: string]; analyzeDailyReport: [filename: string]; mainUpdateSaved: [directory: string, message: string] }>();
const mainUpdateEditor = ref<InstanceType<typeof MainUpdateEditor> | null>(null);
function canEditMainUpdate(file: GridFile, column: string) {
    const value = column === '車種' ? file.carType : column === '条件' ? file.condition : column === '更新Ver' ? file.updateVer : undefined;
    return props.variant !== 'output' && /^TS-MAIN[0-9]*\.HEX$/i.test(file.filename)
        && (column === '更新Ver' ? /^\d{6}_\d{2}$/.test(value ?? '') : value?.length === 2);
}
function editMainUpdate(event: MouseEvent, column: string, file: GridFile) {
    if (!canEditMainUpdate(file, column) || props.disabled) return;
    event.preventDefault();
    hideImPreview();
    const value = column === '更新Ver' ? file.updateVer : column === '条件' ? file.condition : file.carType;
    void mainUpdateEditor.value?.open(file.filename, value!, event,
        column === '更新Ver' ? 'version' : column === '条件' ? 'condition' : 'car_type');
}

function isDailyReport(file: GridFile): boolean {
    return props.variant === 'output' && file.description === '自動日報2データ';
}

function detailsTitle(file: GridFile): string {
    if (isDailyReport(file)) return '日報解析を表示';
    return file.filename === 'FILE-BQ.001' ? 'レシートを表示' : '詳細を表示';
}

function openDetails(file: GridFile) {
    if (props.disabled) return;
    if (isDailyReport(file)) emit('analyzeDailyReport', file.filename);
    else if (file.filename === 'FILE-BQ.001') emit('openReceipt');
    else emit('openBmParameter', file.filename);
}

function formatFileSize(bytes: number): string {
    const units = ['バイト', 'KB', 'MB', 'GB', 'TB', 'PB', 'EB'];
    let value = bytes;
    let unit = 0;
    while (value >= 1024 && unit < units.length - 1) {
        value /= 1024;
        unit++;
    }
    return `${value.toLocaleString('ja-JP', { maximumFractionDigits: 2 })}${units[unit]}`;
}

function filenameTooltip(file: GridFile): string {
    return [file.filename, file.size == null ? '' : `サイズ: ${formatFileSize(file.size)}`,
        file.modifiedAt == null ? '' : `更新日時: ${formatFileTimestamp(file.modifiedAt)}`].filter(Boolean).join('\n');
}

function descriptionTooltip(file: typeof props.files[number]): string | undefined {
    const size = file.size == null ? '' : formatFileSize(file.size);
    const mismatch = file.size != null && file.csvSize != null && file.size !== file.csvSize;
    const csvSize = mismatch ? formatFileSize(file.csvSize!) : '';
    const showBytes = mismatch && size === csvSize;
    const exactBytes = (bytes: number) => ` (${bytes.toLocaleString('ja-JP')}バイト)`;
    return [
        [file.startAddress, file.endAddress].filter(Boolean).join(','),
        size + (showBytes ? exactBytes(file.size!) : ''),
        mismatch ? `[CSV: ${csvSize}${showBytes ? exactBytes(file.csvSize!) : ''}]` : '',
    ].filter(Boolean).join(' ') || undefined;
}
const selectedRow = ref<number | null>(null);
watch(() => props.variant !== 'output' ? props.files.map(file => file.filename).join('\0') : props.files,
    () => { selectedRow.value = null; });
watch(() => props.directory, () => { selectedRow.value = null; });
watch(() => props.otherFiles?.map(file => file.filename).join('\0'), () => { selectedRow.value = null; });

const imPreview = ref<{ x: number; y: number; error: string } | null>(null);
const imCanvas = ref<HTMLCanvasElement | null>(null);
let hoverTimer: ReturnType<typeof setTimeout> | undefined;
let hoverRequest = 0;
const isImFile = (filename: string) => /^IM(?:\.[^./\\:]+)?$/i.test(filename);

function hideImPreview() {
    clearTimeout(hoverTimer);
    hoverRequest++;
    imPreview.value = null;
}

function hoverCell(event: MouseEvent, column: string, filename: string) {
    hideImPreview();
    if (column !== '個別情報' || !isImFile(filename) || props.disabled || !props.directory) return;
    const request = hoverRequest;
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
    const x = Math.max(8, Math.min(rect.left, window.innerWidth - 402));
    const y = rect.bottom + 208 <= window.innerHeight ? rect.bottom + 6 : Math.max(8, rect.top - 206);
    hoverTimer = setTimeout(async () => {
        try {
            const bytes = await invoke<number[]>('read_im_preview', { directory: props.directory, filename });
            if (request !== hoverRequest) return;
            imPreview.value = { x, y, error: '' };
            await nextTick();
            if (request !== hoverRequest) return;
            const context = imCanvas.value?.getContext('2d');
            if (!context) throw new Error('IM画像を描画できませんでした');
            const image = context.createImageData(384, 192);
            for (let pixel = 0; pixel < 384 * 192; pixel++) {
                const color = (bytes[pixel >> 3] & (0x80 >> (pixel % 8))) !== 0 ? 0 : 255;
                image.data.set([color, color, color, 255], pixel * 4);
            }
            context.putImageData(image, 0, 0);
        } catch (error) {
            if (request === hoverRequest) imPreview.value = { x, y, error: String(error) };
        }
    }, 350);
}

watch(() => [props.files, props.directory, props.disabled], hideImPreview);
onBeforeUnmount(hideImPreview);

function selectFile(index: number) {
    if (!props.disabled) selectedRow.value = index;
}

function openFile(index: number) {
    if (props.disabled) return;
    selectedRow.value = index;
    emit('openFile', props.files[index].filename);
}
const grid = ref<HTMLElement | null>(null);
const filenameWidth = ref(68);
const { resizedWidths, resizing, startResize, resizeColumn, stopResize } = useGridColumnResize();

onMounted(() => {
    const context = document.createElement('canvas').getContext('2d');
    if (!context || !grid.value) return;
    context.font = getComputedStyle(grid.value).font;

    watchEffect(() => {
        let width = 68;
        for (const file of [...props.files, ...(props.otherFiles ?? [])]) {
            // 左右の余白6pxと罫線1pxも含め、端数を切り上げる。
            width = Math.max(width, Math.ceil(context.measureText(file.filename).width) + 7 + (props.variant !== 'output' ? 20 : 0));
        }
        filenameWidth.value = width;
    });
});

const columns = computed(() => [
    ...(props.variant !== 'output' ? [{ label: 'check', width: 40 }] : []),
    { label: 'No', width: 24 },
    { label: 'ファイル名', width: filenameWidth.value },
    { label: '説明' },
    { label: '個別情報', width: 168 },
    ...(props.variant === 'output' ? [
        { label: '詳細', width: 186 },
    ] : [
        { label: '更新No', width: 48 },
        { label: '更新Ver', width: 68 },
        { label: '条件', width: 30 },
        { label: '車種', width: 40 },
    ]),
].map((column, index) => ({ ...column, width: resizedWidths.value?.[index] ?? column.width })));
// 説明列に最低80pxを残し、収まらない場合は横スクロールする。
const tableMinWidth = computed(() => Math.max(520,
    columns.value.reduce((width, column) => width + (column.width ?? 80), 0),
));
const contentStyle = computed(() => resizedWidths.value
    ? { width: `${resizedWidths.value.reduce((sum, width) => sum + width, 0)}px` }
    : { minWidth: `${tableMinWidth.value}px` });
// 表と余白の縦罫線は、同じ列定義から幅を決める。
const backgroundColumns = computed(() => columns.value
    .map(column => column.width ? `${column.width}px` : 'minmax(0, 1fr)').join(' '));
</script>

<template>
    <div ref="grid" class="option-grid" :class="{ resizing }">
        <div class="grid-scroll" @scroll="hideImPreview">
        <div class="grid-content" :style="contentStyle">
        <table aria-label="ファイル情報" :class="{ 'has-check': variant !== 'output' }">
            <colgroup>
                <col v-for="column in columns" :key="column.label" :style="{ width: column.width ? `${column.width}px` : undefined }">
            </colgroup>
            <thead>
                <tr>
                    <th v-for="(column, index) in columns" :key="column.label" scope="col">
                        <div class="header-content"><span>{{ column.label }}</span></div>
                        <span class="column-resizer" aria-hidden="true" :title="`${column.label}の列幅を調整`"
                            @pointerdown.stop="startResize($event, index)"
                            @pointermove="resizeColumn"
                            @pointerup="stopResize"
                            @pointercancel="stopResize"
                            @lostpointercapture="stopResize"></span>
                    </th>
                </tr>
            </thead>
            <tbody>
                <tr v-for="(file, index) in files" :key="index">
                    <td v-for="column in columns" :key="column.label"
                        :class="{ 'filename-cell': column.label === 'ファイル名', 'selected-cell': column.label === 'ファイル名' && selectedRow === index }"
                        @mouseenter="hoverCell($event, column.label, file.filename)"
                        @mouseleave="hideImPreview"
                        @contextmenu="editMainUpdate($event, column.label, file)"
                        @click="column.label === 'ファイル名' && selectFile(index)"
                        @dblclick="column.label === 'ファイル名' && openFile(index)"
                        :title="column.label === '個別情報' ? (isImFile(file.filename) ? undefined : file.individualInfo || undefined) : column.label === '説明' ? descriptionTooltip(file) : column.label === 'ファイル名' ? filenameTooltip(file) : undefined">
                        <input v-if="column.label === 'check'" :checked="!uncheckedFiles?.has(file.filename)" type="checkbox" class="row-check"
                            @change="emit('fileCheckChanged', file.filename, ($event.target as HTMLInputElement).checked)"
                            :disabled="disabled" :aria-label="`${index + 1}行目 ${file.filename}のcheck`">
                        <template v-else-if="column.label === 'No'">{{ index + 1 }}</template>
                        <template v-else-if="column.label === 'ファイル名'">
                            <span v-if="variant !== 'output'" class="file-with-icon">
                                <img v-if="file.icon" class="file-icon" :src="file.icon" alt="" draggable="false">
                                <svg v-else class="file-icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M3 1.5h6l4 4v9H3Z" fill="#fff" stroke="#94a3b8"/><path d="M9 1.5v4h4" fill="none" stroke="#94a3b8"/></svg>
                                <span>{{ file.filename }}</span>
                            </span>
                            <template v-else>{{ file.filename }}</template>
                        </template>
                        <template v-else-if="column.label === '説明'">{{ file.description }}</template>
                        <template v-else-if="column.label === '個別情報'">
                            <span v-if="file.filename === 'FILE-BQ.001' || file.filename === 'FILE-BM.001' || file.filename === 'FILE-BM.002' || isDailyReport(file)" class="individual-info-with-details">
                                <span v-if="file.filename !== 'FILE-BQ.001'" class="individual-info-text">{{ file.individualInfo }}</span>
                                <button type="button" class="details-button" :disabled="disabled"
                                    :title="detailsTitle(file)"
                                    :aria-label="detailsTitle(file)"
                                    @click.stop="openDetails(file)">
                                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"
                                        stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                        <path d="M3 5h15M3 10h8M3 15h5" />
                                        <circle cx="16" cy="16" r="4" />
                                        <path d="m19 19 3 3" />
                                    </svg>
                                </button>
                            </span>
                            <template v-else>{{ file.individualInfo }}</template>
                        </template>
                        <template v-else-if="column.label === '更新No'">{{ file.updateNo }}</template>
                        <template v-else-if="column.label === '更新Ver' || column.label === '条件' || column.label === '車種'">
                            <span v-if="canEditMainUpdate(file, column.label)" class="editable-car-type" :title="`右クリックで${column.label}設定を変更`">{{ column.label === '更新Ver' ? file.updateVer : column.label === '条件' ? file.condition : file.carType }}<span class="car-type-arrow" aria-hidden="true">▾</span></span>
                            <template v-else>{{ column.label === '更新Ver' ? file.updateVer : column.label === '条件' ? file.condition : file.carType }}</template>
                        </template>
                    </td>
                </tr>
            </tbody>
            <tbody v-if="otherFiles !== undefined" class="other-files" :aria-busy="otherFilesLoading">
                <tr class="other-files-heading"><td :colspan="columns.length">その他のファイル（選択フォルダー直下）</td></tr>
                <tr v-if="otherFilesLoading"><td :colspan="columns.length" role="status">ファイルを読み込んでいます…</td></tr>
                <tr v-else-if="otherFilesError"><td :colspan="columns.length" role="alert">{{ otherFilesError }}</td></tr>
                <tr v-else-if="!otherFiles.length"><td :colspan="columns.length" role="status">その他のファイルはありません。</td></tr>
                <tr v-for="(file, index) in otherFiles" :key="file.filename">
                    <td v-if="variant !== 'output'"></td>
                    <td></td>
                    <td class="filename-cell" :class="{ 'selected-cell': selectedRow === files.length + index }" :title="filenameTooltip(file)"
                        @click="!otherFilesLoading && selectFile(files.length + index)"
                        @dblclick="!disabled && !otherFilesLoading && emit('openOtherFile', file.filename)">
                        <span class="file-with-icon">
                            <img v-if="file.icon" class="file-icon" :src="file.icon" alt="" draggable="false">
                            <svg v-else class="file-icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M3 1.5h6l4 4v9H3Z" fill="#fff" stroke="#94a3b8"/><path d="M9 1.5v4h4" fill="none" stroke="#94a3b8"/></svg>
                            <span>{{ file.filename }}</span>
                        </span>
                    </td>
                    <td>
                        <span v-if="file.description === '5Mファイル'" class="individual-info-with-details">
                            <span class="five-m-description">{{ file.description }}</span>
                            <button type="button" class="details-button" :disabled="disabled || otherFilesLoading"
                                title="5Mファイルを分解" aria-label="5Mファイルを分解"
                                @click.stop="emit('splitFiveMFile', file.filename)">
                                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                                    <rect x="9" y="2" width="6" height="5" rx="1" />
                                    <path d="M12 7v5M4 16v-4h16v4M12 12v4" />
                                    <rect x="1" y="16" width="6" height="6" rx="1" /><rect x="9" y="16" width="6" height="6" rx="1" /><rect x="17" y="16" width="6" height="6" rx="1" />
                                </svg>
                            </button>
                        </span>
                        <template v-else>{{ file.description }}</template>
                    </td>
                    <td :title="file.individualInfo || undefined">{{ file.individualInfo }}</td>
                    <td :colspan="columns.length - (variant !== 'output' ? 5 : 4)"></td>
                </tr>
            </tbody>
        </table>
        <div class="grid-background" aria-hidden="true"
            :class="{ 'starts-even': files.length % 2 === 1 }"
            :style="{ gridTemplateColumns: backgroundColumns }">
            <div v-for="column in columns" :key="column.label"></div>
        </div>
        </div>
        </div>
    </div>
    <Teleport to="body">
        <div v-if="imPreview" class="im-preview" role="tooltip" :style="{ left: `${imPreview.x}px`, top: `${imPreview.y}px` }">
            <span v-if="imPreview.error">{{ imPreview.error }}</span>
            <canvas v-else ref="imCanvas" width="384" height="192" role="img" aria-label="IM社名の先頭ビットマップ"></canvas>
        </div>
    </Teleport>
    <MainUpdateEditor ref="mainUpdateEditor" :directory="directory" :files="files.map(file => file.filename)" :disabled="disabled"
        @saved="(folder, message) => emit('mainUpdateSaved', folder, message)" />
</template>

<style scoped src="../styles/fileGrid.css"></style>

<style scoped>
.row-check { width: 13px; height: 13px; margin: 0; vertical-align: middle; accent-color: #2875d9; }
.has-check tbody td:nth-child(2) { text-align: center; }
.has-check tbody td:nth-child(3), .has-check tbody td:nth-child(4) { text-align: left; }
.file-with-icon { display: flex; align-items: center; gap: 4px; min-width: 0; }
.file-icon { width: 16px; height: 16px; flex-shrink: 0; object-fit: contain; }
.file-with-icon > span { overflow: hidden; text-overflow: ellipsis; }
.im-preview {
    position: fixed;
    z-index: 1000;
    pointer-events: none;
    padding: 5px;
    max-width: calc(100vw - 16px);
    background: white;
    color: #334155;
    border: 1px solid #cbd5e1;
    border-radius: 4px;
    box-shadow: 0 3px 12px #0003;
    font-size: 12px;
}
.im-preview canvas { display: block; max-width: 100%; height: auto; }

.filename-cell { user-select: none; }
.editable-car-type { display: flex; align-items: center; justify-content: flex-end; cursor: context-menu; }
.car-type-arrow { margin-left: 2px; visibility: hidden; }
.editable-car-type:hover .car-type-arrow { visibility: visible; }
.other-files-heading td { background: #edf4fd; color: #255b9f; border-top: 1px solid #cbd5e1; }
.individual-info-with-details { display: flex; align-items: center; justify-content: flex-end; gap: 3px; min-width: 0; }
.individual-info-text { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.five-m-description { flex: 1; min-width: 0; text-align: left; overflow: hidden; text-overflow: ellipsis; }
.details-button {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    width: 20px;
    height: 16px;
    padding: 0;
    border: 0;
    border-radius: 3px;
    background: transparent;
    color: #255b9f;
    cursor: pointer;
}
.details-button svg { width: 16px; height: 16px; }
.details-button:hover:not(:disabled) { background: #dbeafe; }
.details-button:focus-visible { outline: 1px solid #60a5fa; outline-offset: -1px; }
.details-button:disabled { opacity: .45; cursor: default; }
tbody td.selected-cell {
    background: #dbeafe;
    box-shadow: inset 0 0 0 1px #60a5fa;
    color: #1e40af;
}
</style>
