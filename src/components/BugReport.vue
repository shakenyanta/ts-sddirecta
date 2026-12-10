<script setup lang="ts">
import { nextTick, onMounted, onUnmounted, ref } from 'vue';
import { invoke } from '@tauri-apps/api/core';
import { collectDropHistoryDiagnostics, type DropHistoryDiagnostics } from '../utils/dropHistoryState';

const props = defineProps<{ disabled: boolean; messages: string }>();
const emit = defineEmits<{ notice: [text: string, warning: boolean] }>();
interface Preview { token: string; captured: boolean; error: string | null }
interface Delivery { id: string; sent: boolean; local_path: string; destination: string; error: string | null }
interface Status { pending: number }
const dialog = ref<HTMLDialogElement | null>(null);
const preview = ref<Preview | null>(null);
const description = ref('');
const category = ref<'bug' | 'request' | 'other'>('bug');
const capturing = ref(false);
const sending = ref(false);
const pending = ref(0);
const error = ref('');
const result = ref<Delivery | null>(null);
const retryNotice = ref('');
let disposed = false;
let capturedMessages = '';
let capturedHistory: DropHistoryDiagnostics | null = null;

async function refreshStatus() {
    const status = await invoke<Status>('get_reporting_status');
    if (!disposed) pending.value = status.pending;
}
async function open() {
    if (props.disabled || capturing.value || sending.value || dialog.value?.open) return;
    error.value = ''; result.value = null; retryNotice.value = ''; description.value = '';
    category.value = 'bug';
    capturing.value = true;
    capturedMessages = props.messages;
    capturedHistory = collectDropHistoryDiagnostics();
    try {
        // Capture the app before opening any reporting UI.
        const captured = await invoke<Preview>('capture_report_preview');
        if (disposed) { void invoke('discard_report_capture', { token: captured.token }).catch(() => {}); return; }
        preview.value = captured;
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
async function focusSuccess() {
    await nextTick();
    if (result.value?.sent) dialog.value?.querySelector<HTMLButtonElement>('.report-ok')?.focus();
}
async function send() {
    if (props.disabled || sending.value || !preview.value?.captured || !capturedHistory) return;
    if (category.value !== 'bug' && !description.value.trim()) {
        error.value = '要望・その他の場合は内容を入力してください。';
        return;
    }
    sending.value = true; error.value = '';
    try {
        const delivery = await invoke<Delivery>('submit_bug_report', {
            token: preview.value.token, description: description.value,
            category: category.value,
            screenMessages: capturedMessages,
            historyDiagnostics: capturedHistory,
        });
        result.value = delivery;
        emit('notice', delivery.sent ? `報告を送信しました: ${delivery.id}` : `報告をPC内に未送信として保存しました: ${delivery.id}`, !delivery.sent);
        await refreshStatus().catch(reason => { error.value = `未送信件数を取得できません: ${String(reason)}`; });
    } catch (reason) { error.value = `報告を保存できませんでした: ${String(reason)}`; }
    finally { sending.value = false; await focusSuccess(); }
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
    finally { sending.value = false; await focusSuccess(); }
}
onMounted(() => { void refreshStatus().catch(() => {}); });
onUnmounted(() => { disposed = true; const token = preview.value?.token; if (token) void invoke('discard_report_capture', { token }).catch(() => {}); });
defineExpose({ open });
</script>

<template>
    <dialog ref="dialog" class="report-dialog" :class="{ 'report-success': result?.sent }" :aria-labelledby="result?.sent ? 'bug-report-success' : 'bug-report-title'" @cancel.prevent="close">
        <form v-if="result?.sent" @submit.prevent="close">
            <p id="bug-report-success" role="status">送信しました</p>
            <div class="report-actions">
                <button type="submit" class="report-ok" :disabled="sending">OK</button>
            </div>
        </form>
        <form v-else @submit.prevent="send">
            <h2 id="bug-report-title">報告</h2>
            <template v-if="!result">
                <fieldset class="report-category" :disabled="sending">
                    <legend>種別</legend>
                    <label><input v-model="category" type="radio" name="report-category" value="bug">不具合</label>
                    <label><input v-model="category" type="radio" name="report-category" value="request">要望</label>
                    <label><input v-model="category" type="radio" name="report-category" value="other">その他</label>
                </fieldset>
                <label for="bug-report-description">内容（{{ category === 'bug' ? '任意' : '必須' }}）</label>
                <textarea id="bug-report-description" v-model="description" maxlength="16000" rows="4" autofocus :required="category !== 'bug'" :disabled="sending" placeholder="困っていること、改善してほしいことなどを入力してください。"></textarea>
                <p v-if="!preview?.captured" class="report-warning" role="alert">画面を撮影できませんでした：{{ preview?.error }}。報告画面を開き直してください。</p>
            </template>
            <div v-else class="report-result" role="status">
                <strong>PC内に未送信として保存しました</strong>
                <p>報告ID：{{ result.id }}</p>
                <p class="report-folder">{{ result.local_path }}</p>
                <p>{{ result.error }}<br>共有先へ接続できる状態で「未送信を再送」を押してください。</p>
            </div>
            <p v-if="retryNotice" role="status">{{ retryNotice }}</p>
            <p v-if="error" class="report-warning" role="alert">{{ error }}</p>
            <div class="report-actions">
                <p class="report-progress" role="status">{{ sending ? '転送しています' : '' }}</p>
                <button v-if="pending" type="button" :disabled="sending || disabled" @click="retry">未送信を再送（{{ pending }}）</button>
                <button type="button" :disabled="sending" @click="close">{{ result ? '閉じる' : 'キャンセル' }}</button>
                <button v-if="!result" type="submit" :disabled="sending || disabled || !preview?.captured">送信</button>
            </div>
        </form>
    </dialog>
</template>

<style scoped>
button:disabled { opacity: .5; cursor: default; }
.report-dialog { position: fixed; inset: 0; margin: auto; width: min(760px, calc(100vw - 24px)); max-width: none; max-height: calc(100dvh - 24px); box-sizing: border-box; overflow: auto; padding: 16px; border: 1px solid #c8d8ec; border-radius: 7px; color: #26364d; font: 12px/1.6 'Yu Gothic UI', Meiryo, sans-serif; }
.report-dialog::backdrop { background: #0005; }
.report-dialog.report-success { width: min(340px, calc(100vw - 24px)); }
h2 { margin: 0 0 10px; font-size: 15px; }
label { display: block; }
.report-category { margin: 0 0 10px; padding: 0; border: 0; }
.report-category label { display: inline-flex; align-items: center; gap: 4px; margin-right: 16px; }
.report-category input { margin: 0; accent-color: #2875d9; }
textarea { display: block; width: 100%; box-sizing: border-box; resize: vertical; padding: 6px; font: inherit; border: 1px solid #b8c9df; border-radius: 3px; }
.report-folder, .report-warning, .report-result { overflow-wrap: anywhere; }
.report-warning { color: #a12323; }
.report-actions { display: flex; align-items: center; justify-content: flex-end; flex-wrap: wrap; gap: 8px; margin-top: 12px; }
.report-progress { flex: 1; white-space: nowrap; }
.report-actions button { padding: 4px 10px; border: 1px solid #c8d8ec; border-radius: 4px; background: white; color: #375b88; font: inherit; cursor: pointer; }
button:focus-visible, textarea:focus-visible { outline: 2px solid #2875d9; outline-offset: 1px; }
</style>
