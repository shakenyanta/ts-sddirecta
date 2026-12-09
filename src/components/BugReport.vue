<script setup lang="ts">
import { nextTick, onMounted, onUnmounted, ref } from 'vue';
import { invoke } from '@tauri-apps/api/core';

const props = defineProps<{ disabled: boolean; folder: string; messages: string }>();
const emit = defineEmits<{ notice: [text: string, warning: boolean] }>();
interface Preview { token: string; image: string | null; error: string | null }
interface Delivery { id: string; sent: boolean; local_path: string; destination: string; error: string | null }
interface Status { folder: string; pending: number; local_folder: string }
const dialog = ref<HTMLDialogElement | null>(null);
const preview = ref<Preview | null>(null);
const description = ref('');
const includeImage = ref(true);
const capturing = ref(false);
const sending = ref(false);
const pending = ref(0);
const destination = ref('');
const error = ref('');
const result = ref<Delivery | null>(null);
const retryNotice = ref('');
let disposed = false;
let capturedMessages = '';

async function refreshStatus() {
    const status = await invoke<Status>('get_reporting_status');
    if (!disposed) { pending.value = status.pending; destination.value = status.folder; }
}
async function open() {
    if (props.disabled || capturing.value || sending.value || dialog.value?.open) return;
    error.value = ''; result.value = null; retryNotice.value = ''; description.value = '';
    includeImage.value = true; capturing.value = true;
    capturedMessages = props.messages;
    try {
        // Capture the app before opening any reporting UI.
        const captured = await invoke<Preview>('capture_report_preview');
        if (disposed) { void invoke('discard_report_capture', { token: captured.token }).catch(() => {}); return; }
        preview.value = captured;
        includeImage.value = !!captured.image;
        await nextTick();
        dialog.value?.showModal();
        void refreshStatus().catch(reason => { error.value = `未送信件数を取得できません: ${String(reason)}`; });
    } catch (reason) {
        emit('notice', `報告画面を開けませんでした: ${String(reason)}`, true);
    } finally { capturing.value = false; }
}
function close() {
    if (sending.value) return;
    const token = preview.value?.token;
    preview.value = null;
    dialog.value?.close();
    if (token) void invoke('discard_report_capture', { token }).catch(() => {});
}
async function send() {
    if (props.disabled || sending.value || !preview.value || !description.value.trim()) return;
    sending.value = true; error.value = '';
    try {
        const delivery = await invoke<Delivery>('submit_bug_report', {
            token: preview.value.token, description: description.value,
            includeImage: includeImage.value, screenMessages: capturedMessages,
        });
        result.value = delivery;
        emit('notice', delivery.sent ? `不具合報告を送信しました: ${delivery.id}` : `不具合報告をPC内に未送信として保存しました: ${delivery.id}`, !delivery.sent);
        await refreshStatus().catch(reason => { error.value = `未送信件数を取得できません: ${String(reason)}`; });
    } catch (reason) { error.value = `報告を保存できませんでした: ${String(reason)}`; }
    finally { sending.value = false; }
}
async function retry() {
    if (sending.value || props.disabled) return;
    sending.value = true; error.value = ''; retryNotice.value = '';
    try {
        const deliveries = await invoke<Delivery[]>('retry_bug_reports');
        const sent = deliveries.filter(d => d.sent).length;
        retryNotice.value = `${deliveries.length}件中${sent}件を送信しました。`;
        const failure = deliveries.find(d => !d.sent);
        if (failure) error.value = failure.error ?? '共有先へ保存できませんでした。PC内の報告は保持しています。';
        if (result.value) result.value = deliveries.find(d => d.id === result.value?.id) ?? result.value;
        await refreshStatus().catch(reason => { error.value = `未送信件数を取得できません: ${String(reason)}`; });
    } catch (reason) { error.value = `未送信の報告を再送できませんでした: ${String(reason)}`; }
    finally { sending.value = false; }
}
async function openLocal() {
    try { await invoke('open_local_reports'); }
    catch (reason) { error.value = `保存先を開けませんでした: ${String(reason)}`; }
}
onMounted(() => { void refreshStatus().catch(() => {}); });
onUnmounted(() => { disposed = true; const token = preview.value?.token; if (token) void invoke('discard_report_capture', { token }).catch(() => {}); });
defineExpose({ open });
</script>

<template>
    <button type="button" class="report-button" :disabled="disabled || capturing || sending" @click="open" title="ログとアプリ画面を添えて不具合を報告">
        {{ capturing ? '撮影中…' : pending ? `報告（未送信${pending}）` : '報告' }}
    </button>
    <dialog ref="dialog" class="report-dialog" aria-labelledby="bug-report-title" @cancel.prevent="close">
        <form @submit.prevent="send">
            <h2 id="bug-report-title">不具合を報告</h2>
            <template v-if="!result">
                <label for="bug-report-description">症状・発生までの操作</label>
                <textarea id="bug-report-description" v-model="description" required maxlength="16000" rows="4" autofocus :disabled="sending" placeholder="何をしたときに、どのような問題が起きたかを入力してください。"></textarea>
                <template v-if="preview?.image">
                    <label class="report-image-option"><input v-model="includeImage" type="checkbox" :disabled="sending">アプリ画面を添付する</label>
                    <img :src="preview.image" class="report-preview" alt="報告ボタンを押した時点の本アプリの画面">
                </template>
                <p v-else class="report-warning" role="status">画面を撮影できませんでした：{{ preview?.error }}。ログと説明文で報告できます。</p>
                <p>診断ログ・操作ログ・画面のメッセージ・アプリとWindowsの情報を添付します。</p>
                <p class="report-folder">保存先：{{ destination || folder }}</p>
            </template>
            <div v-else class="report-result" role="status">
                <strong>{{ result.sent ? '送信完了' : 'PC内に未送信として保存しました' }}</strong>
                <p>報告ID：{{ result.id }}</p>
                <p class="report-folder">{{ result.sent ? result.destination : result.local_path }}</p>
                <p v-if="!result.sent">{{ result.error }}<br>共有先へ接続できる状態で「未送信を再送」を押してください。</p>
            </div>
            <p v-if="retryNotice" role="status">{{ retryNotice }}</p>
            <p v-if="error" class="report-warning" role="alert">{{ error }}</p>
            <p v-if="sending" role="status">PC内への保存・共有先への転送を確認しています…</p>
            <div class="report-actions">
                <button type="button" :disabled="sending" @click="openLocal">PC内の保存先</button>
                <button v-if="pending" type="button" :disabled="sending || disabled" @click="retry">未送信を再送（{{ pending }}）</button>
                <button type="button" :disabled="sending" @click="close">{{ result ? '閉じる' : 'キャンセル' }}</button>
                <button v-if="!result" type="submit" :disabled="sending || disabled || !description.trim()">送信</button>
            </div>
        </form>
    </dialog>
</template>

<style scoped>
.report-button { align-self: center; flex-shrink: 0; padding: 3px 8px; border: 1px solid #c8d8ec; border-radius: 4px; background: white; color: #375b88; font: inherit; cursor: pointer; }
.report-button:disabled, button:disabled { opacity: .5; cursor: default; }
.report-dialog { width: min(760px, calc(100vw - 24px)); max-width: none; max-height: calc(100dvh - 24px); box-sizing: border-box; overflow: auto; padding: 16px; border: 1px solid #c8d8ec; border-radius: 7px; color: #26364d; font: 12px/1.6 'Yu Gothic UI', Meiryo, sans-serif; }
.report-dialog::backdrop { background: #0005; }
h2 { margin: 0 0 10px; font-size: 15px; }
label { display: block; }
textarea { display: block; width: 100%; box-sizing: border-box; resize: vertical; padding: 6px; font: inherit; border: 1px solid #b8c9df; border-radius: 3px; }
.report-image-option { margin: 8px 0 4px; }
.report-preview { display: block; max-width: 100%; max-height: 260px; object-fit: contain; border: 1px solid #d7e5f5; }
.report-folder, .report-warning, .report-result { overflow-wrap: anywhere; }
.report-warning { color: #a12323; }
.report-actions { display: flex; justify-content: flex-end; flex-wrap: wrap; gap: 8px; margin-top: 12px; }
.report-actions button { padding: 4px 10px; border: 1px solid #c8d8ec; border-radius: 4px; background: white; color: #375b88; font: inherit; cursor: pointer; }
button:focus-visible, textarea:focus-visible { outline: 2px solid #2875d9; outline-offset: 1px; }
</style>
