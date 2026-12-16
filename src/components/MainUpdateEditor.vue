<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import { invoke } from '@tauri-apps/api/core';

const props = defineProps<{ directory: string; files: string[]; disabled?: boolean }>();
const emit = defineEmits<{ saved: [directory: string, message: string] }>();
type UpdateField = 'car_type' | 'condition';
const field = ref<UpdateField>('car_type');
const fieldLabel = computed(() => field.value === 'condition' ? '条件' : '車種');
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
const stage = ref<'menu' | 'loading' | 'confirm'>('menu');
const error = ref('');
const saving = ref(false);
const position = ref({ left: '0px', top: '0px' });
let request = 0;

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
    target.value = { filename, current, directory: props.directory, files: [...new Set(props.files)] };
    stage.value = 'menu';
    position.value = {
        left: `${Math.max(8, Math.min(event.clientX, window.innerWidth - 156))}px`,
        top: `${Math.max(8, Math.min(event.clientY, window.innerHeight - 120))}px`,
    };
    await nextTick();
    if (target.value && !props.disabled) dialog.value?.showModal();
}

function label(value: string) {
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
        <dialog ref="dialog" class="car-type-dialog" :class="{ 'car-type-menu': stage === 'menu' }"
            :style="stage === 'menu' ? position : undefined" :aria-label="`${fieldLabel}設定`"
            @cancel.prevent="close" @click="stage === 'menu' && $event.target === dialog && close()">
            <template v-if="stage === 'menu'">
                <button v-for="choice in choices" :key="choice.value" type="button"
                    :aria-pressed="target?.current === choice.value" @click="choose(choice.value)">
                    <span aria-hidden="true">{{ target?.current === choice.value ? '✓' : '' }}</span>{{ choice.label }}
                </button>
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
</style>
