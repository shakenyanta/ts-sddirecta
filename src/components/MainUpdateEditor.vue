<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import { invoke } from '@tauri-apps/api/core';

const props = defineProps<{ directory: string; files: string[]; disabled?: boolean }>();
const emit = defineEmits<{ saved: [directory: string, message: string] }>();
type UpdateField = 'car_type' | 'condition' | 'version';
const field = ref<UpdateField>('car_type');
const fieldLabel = computed(() => field.value === 'version' ? '更新Ver' : field.value === 'condition' ? '条件' : '車種');
const choices = computed(() => field.value === 'condition' ? [
    { value: '00', label: '00:強制' },
    { value: '01', label: '01:比較小' },
    { value: '02', label: '02:比較大' },
] : [
    { value: '9 ', label: '9:FOMMAT' },
    { value: '1 ', label: '1:RAMCLR' },
    { value: '  ', label: ':NONE' },
]);
interface Snapshot { source_filename: string; source_path: string; source: number[]; value: string }
const dialog = ref<HTMLDialogElement | null>(null);
const target = ref<{ filename: string; current: string; directory: string; files: string[] } | null>(null);
const snapshot = ref<Snapshot | null>(null);
const replacement = ref('');
const stage = ref<'menu' | 'version' | 'loading' | 'confirm'>('menu');
const error = ref('');
const saving = ref(false);
const position = ref({ left: '0px', top: '0px' });
let request = 0;
const versionDraft = ref({ year: 2000, month: 1, day: 1, tens: '0', ones: '0' });
const years = Array.from({ length: 100 }, (_, index) => 2000 + index);
const digits = Array.from({ length: 10 }, (_, index) => String(index));
const pad2 = (value: number) => String(value).padStart(2, '0');
const daysInMonth = (year: number, month: number) => new Date(year, month, 0).getDate();
const calendarDays = computed(() => {
    const { year, month } = versionDraft.value;
    const offset = new Date(year, month - 1, 1).getDay();
    const count = daysInMonth(year, month);
    return Array.from({ length: Math.ceil((offset + count) / 7) * 7 }, (_, index) => {
        const day = index - offset + 1;
        return day >= 1 && day <= count ? day : null;
    });
});

function clampVersionDay() {
    const draft = versionDraft.value;
    draft.day = Math.min(draft.day, daysInMonth(draft.year, draft.month));
}

function setVersionDraft(value: string): boolean {
    if (!/^\d{8}$/.test(value)) return false;
    const year = 2000 + Number(value.slice(0, 2));
    const month = Number(value.slice(2, 4));
    const day = Number(value.slice(4, 6));
    if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) return false;
    versionDraft.value = { year, month, day, tens: value[6], ones: value[7] };
    return true;
}

async function confirmVersion() {
    const draft = versionDraft.value;
    await choose(`${pad2(draft.year % 100)}${pad2(draft.month)}${pad2(draft.day)}${draft.tens}${draft.ones}`);
}

function close() {
    if (saving.value) return;
    request++;
    dialog.value?.close();
    target.value = null;
    snapshot.value = null;
    error.value = '';
}

async function open(filename: string, current: string, event: MouseEvent, updateField: UpdateField = 'car_type') {
    if (props.disabled || saving.value) return;
    close();
    field.value = updateField;
    const baseline = updateField === 'version' ? current.replace('_', '') : current;
    target.value = { filename, current: baseline, directory: props.directory, files: [...new Set(props.files)] };
    stage.value = updateField === 'version' ? 'version' : 'menu';
    if (updateField === 'version' && !setVersionDraft(baseline)) {
        stage.value = 'confirm';
        error.value = '更新Verの日付が不正です。キャンセルしてファイルを確認してください。';
    }
    position.value = {
        left: `${Math.max(8, Math.min(event.clientX, window.innerWidth - 156))}px`,
        top: `${Math.max(8, Math.min(event.clientY, window.innerHeight - 120))}px`,
    };
    await nextTick();
    if (target.value && !props.disabled) dialog.value?.showModal();
}

function label(value: string) {
    if (field.value === 'version') return `${value.slice(0, 6)}_${value.slice(6)}`;
    return choices.value.find(choice => choice.value === value)?.label ?? value.trim();
}

async function choose(value: string) {
    const edit = target.value;
    if (!edit || props.disabled) return;
    if (value === edit.current) { close(); return; }
    const currentRequest = ++request;
    replacement.value = value;
    stage.value = 'loading';
    try {
        const data = await invoke<Snapshot>('read_main_update', {
            directory: edit.directory, filename: edit.filename, files: edit.files, field: field.value,
        });
        if (request !== currentRequest) return;
        if (data.value !== edit.current) throw new Error('FILE-BCの値が変わっています。キャンセルして表示を更新してください。');
        snapshot.value = data;
        stage.value = 'confirm';
        await nextTick();
        dialog.value?.querySelector<HTMLButtonElement>('.cancel')?.focus();
    } catch (reason) {
        if (request === currentRequest) { error.value = String(reason); stage.value = 'confirm'; }
    }
}

async function save() {
    const edit = target.value;
    const data = snapshot.value;
    if (!edit || !data || saving.value || props.disabled || error.value) return;
    saving.value = true;
    try {
        await invoke('update_main_update', {
            directory: edit.directory, filename: edit.filename, files: edit.files,
            sourceFilename: data.source_filename, expectedSource: data.source, value: replacement.value, field: field.value,
        });
        emit('saved', edit.directory, `${data.source_filename}：${fieldLabel.value}設定を ${label(data.value)} → ${label(replacement.value)} に変更しました`);
        saving.value = false;
        close();
    } catch (reason) {
        error.value = String(reason);
    } finally {
        saving.value = false;
    }
}

watch(() => [props.directory, props.disabled], close);
defineExpose({ open });
</script>

<template>
    <Teleport to="body">
        <dialog ref="dialog" class="car-type-dialog" :class="{ 'car-type-menu': stage === 'menu', 'version-popup': stage === 'version' }"
            :style="stage === 'menu' ? position : undefined" :aria-label="`${fieldLabel}設定`"
            @cancel.prevent="close" @click="stage === 'menu' && $event.target === dialog && close()">
            <template v-if="stage === 'menu'">
                <button v-for="choice in choices" :key="choice.value" type="button"
                    :aria-pressed="target?.current === choice.value" @click="choose(choice.value)">
                    <span aria-hidden="true">{{ target?.current === choice.value ? '✓' : '' }}</span>{{ choice.label }}
                </button>
            </template>
            <template v-else-if="stage === 'version'">
                <div class="calendar-month">
                    <label><select v-model.number="versionDraft.year" aria-label="年" @change="clampVersionDay"><option v-for="year in years" :key="year" :value="year">{{ year }}</option></select> 年</label>
                    <label><select v-model.number="versionDraft.month" aria-label="月" @change="clampVersionDay"><option v-for="month in 12" :key="month" :value="month">{{ pad2(month) }}</option></select> 月</label>
                </div>
                <div class="calendar" role="group" aria-label="日付を選択">
                    <span v-for="weekday in ['日', '月', '火', '水', '木', '金', '土']" :key="weekday" class="weekday">{{ weekday }}</span>
                    <template v-for="(day, index) in calendarDays" :key="index">
                        <button v-if="day" type="button" :aria-pressed="versionDraft.day === day"
                            :aria-label="`${versionDraft.year}年${versionDraft.month}月${day}日`"
                            @click="versionDraft.day = day">{{ day }}</button>
                        <span v-else></span>
                    </template>
                </div>
                <div class="version-digits">
                    <span>Ver:</span>
                    <select v-model="versionDraft.tens" aria-label="バージョンの十の位"><option v-for="digit in digits" :key="digit" :value="digit">{{ digit }}</option></select>
                    <select v-model="versionDraft.ones" aria-label="バージョンの一の位"><option v-for="digit in digits" :key="digit" :value="digit">{{ digit }}</option></select>
                </div>
                <div class="actions">
                    <button type="button" :disabled="disabled" @click="confirmVersion">確定</button>
                    <button type="button" class="cancel" @click="close">キャンセル</button>
                </div>
            </template>
            <template v-else>
                <p v-if="stage === 'loading'" role="status">FILE-BCを確認しています…</p>
                <template v-else-if="snapshot">
                    <p>次のファイルの{{ fieldLabel }}設定を変更します。</p>
                    <p class="source-path">保存先：{{ snapshot.source_path.replace(/^\\\\\?\\UNC\\/, '\\\\').replace(/^\\\\\?\\/, '') }}</p>
                    <p>変更内容：{{ label(snapshot.value) }} → {{ label(replacement) }}</p>
                    <p>同じFILE-BCを参照するTS-MAIN系の各行に反映されます。</p>
                </template>
                <p v-if="error" role="alert">{{ error }}</p>
                <div class="actions">
                    <button v-if="snapshot" type="button" :disabled="saving || disabled || !!error" @click="save">{{ saving ? '保存中…' : '上書き保存' }}</button>
                    <button type="button" class="cancel" :disabled="saving" @click="close">キャンセル</button>
                </div>
            </template>
        </dialog>
    </Teleport>
</template>

<style scoped>
.car-type-dialog { position: fixed; inset: 0; margin: auto; width: min(460px, calc(100vw - 48px)); max-height: calc(100vh - 48px); overflow: auto; padding: 16px; border: 1px solid #cbd5e1; border-radius: 5px; background: #fff; color: #334155; font: 12px/1.6 'Yu Gothic UI', Meiryo, sans-serif; box-sizing: border-box; }
.car-type-dialog::backdrop { background: #0005; }
.car-type-dialog p { margin: 0 0 10px; }
.source-path { overflow-wrap: anywhere; white-space: pre-wrap; }
.actions { display: flex; justify-content: flex-end; gap: 8px; }
button { font: inherit; color: inherit; background: #f8fafc; border: 1px solid #cbd5e1; border-radius: 3px; padding: 4px 12px; cursor: pointer; }
button:hover:not(:disabled) { background: #dbeafe; }
button:disabled { opacity: .5; cursor: default; }
.car-type-menu { inset: auto; margin: 0; width: 148px; padding: 4px; }
.car-type-menu::backdrop { background: transparent; }
.car-type-menu button { display: flex; align-items: center; width: 100%; text-align: left; border: 0; background: #fff; padding: 5px; }
.car-type-menu button span { width: 20px; }
.version-popup { width: 248px; padding: 12px; }
.calendar-month, .version-digits { display: flex; align-items: center; gap: 8px; margin-bottom: 8px; }
select { font: inherit; color: inherit; border: 1px solid #cbd5e1; border-radius: 3px; background: #fff; padding: 1px 3px; }
.calendar { display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); gap: 2px; margin-bottom: 10px; text-align: center; }
.weekday { color: #64748b; }
.calendar button { padding: 3px 0; border: 0; background: transparent; }
.calendar button[aria-pressed='true'] { background: #2875d9; color: #fff; }
.version-popup .actions button { padding: 3px 10px; }
</style>
