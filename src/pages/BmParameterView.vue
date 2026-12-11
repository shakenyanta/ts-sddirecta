<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue';
import { invoke } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import BmInlineEditor from '../components/BmInlineEditor.vue';
import { parseBmDefText, createFileBmParameterRows, type BmDefMap, type FileBmParameterRow, type BmEditTarget } from '../utils/bmParameter';
import { bmFieldDiffers } from '../utils/bmDiff';
import { useGridColumnResize } from '../utils/gridColumnResize';
const props = defineProps<{ directory: string }>();
const definition = ref<BmDefMap>({});
const sourceBytes = ref<number[]>([]);
const workBytes = ref<number[]>([]);
const workPath = ref('');
const sourcePath = ref('');
const displaySourcePath = computed(() => sourcePath.value.replace(/^\\\\\?\\UNC\\/i, '\\\\').replace(/^\\\\\?\\/, ''));
const updateDialog = ref<HTMLDialogElement | null>(null);
const updateError = ref('');
const hasChanges = computed(() => sourceBytes.value.length !== workBytes.value.length
  || sourceBytes.value.some((byte, index) => byte !== workBytes.value[index]));
const status = ref('読み込み中…');
const loadError = ref('');
const filters = ref<string[]>([]);
const search = ref('');
const filterOptions = ['音声', '休憩', '自動', '入庫', '出庫', '入出庫', '転送', '置換', '立替', '貸切', '定額', '売上', '明細', '日報', '日計', '最終ブロック', '集計', '印字', '軌跡', 'メーター', 'アプリ', 'WiFi', 'MOV', 'GTAB'];
const key = (row: FileBmParameterRow) => `${row.addressLabel}:${row.label}`;
const sourceRows = computed(() => createFileBmParameterRows(sourceBytes.value, definition.value));
const sourceMap = computed(() => new Map(sourceRows.value.map(row => [key(row), row])));
const rows = computed(() => {
  const work = createFileBmParameterRows(workBytes.value, definition.value);
  const keys = new Set(work.map(key));
  return [...work, ...sourceRows.value.filter(row => !keys.has(key(row))).map(row => ({ ...row, valueText: 'データなし', meaning: '', editTarget: undefined }))].sort((a, b) => a.address - b.address);
});
function differs(row: FileBmParameterRow) {
  const source = sourceMap.value.get(key(row));
  if (!source?.editTarget || !row.editTarget) return true;
  const { bitLow, bitHigh } = row.editTarget.entry;
  return bmFieldDiffers(source.editTarget.bytes, row.editTarget.bytes, bitLow, bitHigh);
}
function sourceText(row: FileBmParameterRow) {
  const source = sourceMap.value.get(key(row));
  return source ? `${source.valueText} [${source.meaning}]` : 'データなし';
}
function normalizeSearchText(value: string) {
  return value.normalize('NFKC').toLowerCase();
}
const displayRows = computed(() => {
  const query = normalizeSearchText(search.value.trim());
  return rows.value.filter(row => {
    if (filters.value.length && !filters.value.some(filter => normalizeSearchText(row.label).includes(normalizeSearchText(filter)))) return false;
    if (!query) return true;
    const source = sourceMap.value.get(key(row));
    return [row.label, row.addressLabel, row.valueText, row.meaning, source?.valueText ?? '', source?.meaning ?? '']
      .some(value => normalizeSearchText(value).includes(query));
  });
});
const selected = ref('');
const { resizedWidths, startResize, resizeColumn, stopResize } = useGridColumnResize();
const widths = computed(() => resizedWidths.value ?? [326, 48, 184, 184]);
const bmEdit = ref<{ row: FileBmParameterRow; target: BmEditTarget; path: string } | null>(null)
const bmDraft = ref('')
const bmEditError = ref('')
const bmSaving = ref(false)
const canUpdate = computed(() => !!workPath.value && hasChanges.value && !bmSaving.value && !bmEdit.value);

function requestUpdate() {
  if (!canUpdate.value) return;
  updateError.value = '';
  updateDialog.value?.showModal();
}
function cancelUpdate() {
  if (!bmSaving.value) updateDialog.value?.close();
}
async function updateSource() {
  if (!updateDialog.value?.open || !canUpdate.value) return;
  bmSaving.value = true;
  updateError.value = '';
  status.value = '元ファイルを更新中…';
  try {
    const data = await invoke<{ source: number[]; work: number[]; work_path: string }>('update_bm_parameter', {
      directory: props.directory, expectedSource: sourceBytes.value, expectedWork: workBytes.value,
    });
    sourceBytes.value = data.source;
    workBytes.value = data.work;
    workPath.value = data.work_path;
    status.value = '元ファイルを更新しました。SDカードへの反映は「SD書込」で行ってください。';
    updateDialog.value?.close();
  } catch (error) {
    updateError.value = String(error);
    status.value = '元ファイルの更新に失敗しました。';
  } finally { bmSaving.value = false; }
}
const bmEditOptions = computed(() => {
  const target = bmEdit.value?.target
  if (!target || target.entry.valueType !== 'enum') return []
  const { entry, bytes } = target
  const options = Object.entries(entry.values)
  const current = parseInt(bytes.map(byte => byte.toString(16).padStart(2, '0')).join(''), 16)
  if (!(current in entry.values) && entry.defaultMeaning) options.push([String(current), entry.defaultMeaning])
  return options
})
const bmEditIsBit = computed(() => {
  const entry = bmEdit.value?.target.entry
  return entry?.bitLow !== undefined && entry.bitHigh !== undefined
})
const bmEditHint = computed(() => {
  const entry = bmEdit.value?.target.entry
  if (!entry) return ''
  if (entry.valueType === 'bcd') {
    const specialValues = Object.entries(entry.values).map(([value, meaning]) => `${Number(value).toString(16).toUpperCase()}:${meaning}`)
    return `BCD・${entry.bcdStep ?? 1}単位（${specialValues.join('、') || 'FF:未初期化'}）`
  }
  if (entry.sjis || entry.valueType === 'hex') return '16進数で入力'
  return 'Enterで保存・Escで取消'
})

async function onEditFileBmRow(row: FileBmParameterRow) {
  if (bmSaving.value) return
  if (bmEdit.value && key(bmEdit.value.row) === key(row)) {
    cancelBmEdit()
    return
  }
  const target = row.editTarget
  if (!target) return
  const path = workPath.value
  if (!path) return
  bmEdit.value = { row, target, path }
  bmEditError.value = ''
  const { entry, bytes } = target
  const hex = bytes.map(b => b.toString(16).padStart(2, '0')).join('').toUpperCase()
  if (entry.bitLow !== undefined && entry.bitHigh !== undefined) {
    bmDraft.value = String((bytes[0] >> entry.bitLow) & ((1 << (entry.bitHigh - entry.bitLow + 1)) - 1))
  } else if (entry.valueType === 'enum') {
    bmDraft.value = String(parseInt(hex, 16))
  } else if (entry.valueType === 'ascii' && !entry.sjis) {
    bmDraft.value = String.fromCharCode(...bytes).replace(/\0+$/, '')
  } else {
    bmDraft.value = hex
  }
  await nextTick()
  const input = document.querySelector<HTMLInputElement | HTMLSelectElement>('.bm-inline-editor input, .bm-inline-editor select')
  input?.focus()
  if (input instanceof HTMLInputElement) input.select()
}

function cancelBmEdit() {
  if (!bmSaving.value) { bmEdit.value = null; bmEditError.value = '' }
}

async function saveBmEdit() {
  const edit = bmEdit.value
  if (!edit || bmSaving.value) return
  bmEditError.value = ''
  try {
    const { entry, bytes, address } = edit.target
    let replacement: number[]
    let mask: number | null = null
    const draft = bmDraft.value.trim()
    if (entry.bitLow !== undefined && entry.bitHigh !== undefined) {
      const width = entry.bitHigh - entry.bitLow + 1
      const value = Number(draft)
      if (!/^\d+$/.test(draft) || !Number.isInteger(value) || value >= 2 ** width) throw new Error(`0～${2 ** width - 1}を入力してください。`)
      mask = ((1 << width) - 1) << entry.bitLow
      replacement = [value << entry.bitLow]
    } else if (entry.valueType === 'enum') {
      if (!/^\d+$/.test(draft) || (!(draft in entry.values) && !entry.defaultMeaning)) throw new Error('定義済みの値を選択してください。')
      const hex = BigInt(draft).toString(16).padStart(bytes.length * 2, '0')
      if (hex.length !== bytes.length * 2) throw new Error('値が保存範囲を超えています。')
      replacement = hex.match(/../g)!.map(v => parseInt(v, 16))
    } else if (entry.valueType === 'bcd') {
      const specialValue = entry.values[parseInt(draft, 16)]
      // FF is the uninitialized sentinel, not a BCD number. Also accept the
      // full-width all-FF value shown when reopening a multi-byte field.
      if (/^[\da-f]+$/i.test(draft) && draft.length === bytes.length * 2 && specialValue) {
        replacement = draft.match(/../g)!.map(v => parseInt(v, 16))
      } else if (/^ff$/i.test(draft) || (draft.length === bytes.length * 2 && /^(ff)+$/i.test(draft))) {
        replacement = bytes.map(() => 0xff)
      } else {
        if (!/^\d+$/.test(draft) || draft.length > bytes.length * 2) throw new Error(`数字を${bytes.length * 2}桁以内、または未初期化値 FF を入力してください。`)
        if ((entry.bcdMin && BigInt(draft) < BigInt(entry.bcdMin)) || (entry.bcdMax && BigInt(draft) > BigInt(entry.bcdMax))) throw new Error(`範囲は${entry.bcdMin}～${entry.bcdMax}です。`)
        if (BigInt(draft) % BigInt(entry.bcdStep ?? 1) !== 0n) throw new Error(`${entry.bcdStep}単位で入力してください。`)
        replacement = draft.padStart(bytes.length * 2, '0').match(/../g)!.map(v => parseInt(v, 16))
      }
    } else if (entry.valueType === 'ascii' && !entry.sjis) {
      if (!/^[\x20-\x7e]*$/.test(bmDraft.value) || bmDraft.value.length > bytes.length) throw new Error(`半角英数字・記号を${bytes.length}文字以内で入力してください。`)
      replacement = Array.from(bmDraft.value, c => c.charCodeAt(0))
      while (replacement.length < bytes.length) replacement.push(0)
    } else {
      const hex = draft.replace(/\s/g, '')
      if (!/^[\da-f]+$/i.test(hex) || hex.length !== bytes.length * 2) throw new Error(`16進数を${bytes.length * 2}桁で入力してください。`)
      if (entry.valueType === 'hex' && entry.values[parseInt(hex, 16)] === undefined) {
        const value = BigInt(`0x${hex}`)
        if ((entry.hexMin && value < BigInt(`0x${entry.hexMin}`)) || (entry.hexMax && value > BigInt(`0x${entry.hexMax}`))) {
          throw new Error(`16進数の範囲は${entry.hexMin}～${entry.hexMax}です。`)
        }
      }
      replacement = hex.match(/../g)!.map(v => parseInt(v, 16))
    }
    bmSaving.value = true
    const updated = await invoke<number[]>('edit_bm_parameter', { path: edit.path, address, expected: bytes, replacement, mask })
    workBytes.value = updated
    status.value = '変更を作業ファイルに保存しました。'
    bmEdit.value = null
  } catch (e) {
    bmEditError.value = e instanceof Error ? e.message : String(e)
  } finally { bmSaving.value = false }
}


watch(filters, cancelBmEdit, { deep: true });
watch(search, cancelBmEdit);
onMounted(async () => {
  try {
    const data = await invoke<{ source: number[]; work: number[]; source_path: string; work_path: string; definition: string }>('read_bm_parameter', { directory: props.directory });
    definition.value = parseBmDefText(data.definition);
    sourceBytes.value = data.source;
    workBytes.value = data.work;
    workPath.value = data.work_path;
    sourcePath.value = data.source_path;
    status.value = '';
  } catch (error) {
    loadError.value = `FILE-BMを読み込めませんでした: ${String(error)}`;
    status.value = '';
  }
});
async function close() { if (!bmSaving.value) await getCurrentWindow().close(); }
</script>

<template>
 <main class="bm-parameter">
  <header>
   <div class="search">
    <label for="bm-search">検索</label>
    <input id="bm-search" v-model="search" :disabled="bmSaving" type="text" placeholder="項目名・アドレス・値の説明を検索" autocomplete="off" spellcheck="false" @keydown.esc.stop.prevent="search = ''" />
    <button type="button" :disabled="!search || bmSaving" aria-label="検索を解除" title="検索を解除" @click="search = ''">×</button>
   </div>
   <div class="actions"><button class="update-button" :disabled="!canUpdate" @click="requestUpdate">更新</button><button class="close-button" :disabled="bmSaving" aria-label="閉じる" @click="close">×</button></div>
  </header>
  <p v-if="loadError" class="error" role="alert">{{ loadError }}</p>
  <div v-else class="body">
   <div class="grid">
    <table :style="{ width: `${widths.reduce((sum, width) => sum + width, 0)}px` }">
     <colgroup><col v-for="(width, index) in widths" :key="index" :style="{ width: `${width}px` }" /></colgroup>
     <thead><tr><th v-for="(label, index) in ['address', 'edit', '作業ファイル（編集用）', '元ファイル（比較用）']" :key="label">{{ label }}<span class="resize" @pointerdown.stop="startResize($event, index)" @pointermove="resizeColumn" @pointerup="stopResize" @pointercancel="stopResize" @lostpointercapture="stopResize" /></th></tr></thead>
     <tbody><tr v-for="row in displayRows" :key="key(row)" :class="[row.valueKind, { undefined: row.isUndefined, diff: differs(row) }]">
      <td><b class="address">{{ row.addressLabel }}</b> <span v-if="differs(row)" title="差分あり">≠ </span><span>[{{ row.label }}]</span></td>
      <td class="edit"><button :disabled="bmSaving || !row.editTarget" aria-label="値を変更" title="変更" @click="onEditFileBmRow(row)">✏️</button></td>
      <td :class="{ selected: selected === key(row) }" @click="selected = key(row)"><BmInlineEditor v-if="bmEdit && key(bmEdit.row) === key(row)" v-model="bmDraft" :options="bmEditOptions" :busy="bmSaving" :error="bmEditError" :hint="bmEditHint" :is-bit="bmEditIsBit" @save="saveBmEdit" @cancel="cancelBmEdit" /><template v-else><b class="value">{{ row.valueText }}</b> [{{ row.meaning }}]</template></td>
      <td class="source">{{ sourceText(row) }}</td>
     </tr></tbody>
    </table>
    <p v-if="!displayRows.length" class="empty">表示できるパラメータがありません。</p>
   </div>
   <aside aria-label="項目フィルター"><button :disabled="!filters.length || bmSaving" @click="filters = []">クリア</button><label v-for="filter in filterOptions" :key="filter"><input v-model="filters" type="checkbox" :value="filter" :disabled="bmSaving" />{{ filter }}</label></aside>
  </div>
  <footer role="status">{{ displayRows.length }} 件表示<span>{{ status }}</span></footer>
  <dialog ref="updateDialog" class="update-dialog" aria-labelledby="update-title" @cancel.prevent="cancelUpdate">
   <p id="update-title">次の元ファイルを更新してもよろしいですか？</p>
   <p class="update-path">{{ displaySourcePath }}</p>
   <p v-if="updateError" class="error" role="alert">{{ updateError }}</p>
   <div class="dialog-actions"><button :disabled="bmSaving" @click="updateSource">YES</button><button autofocus :disabled="bmSaving" @click="cancelUpdate">NO</button></div>
  </dialog>
 </main>
</template>

<style scoped>
.bm-parameter { height:100%; display:flex; flex-direction:column; font:12px 'Meiryo',sans-serif; color:#263b50; background:white; }
header { display:flex; align-items:center; gap:10px; padding:8px 12px; border-bottom:1px solid #ddd; }
.search { display:flex; flex:1; min-width:0; align-items:center; gap:6px; }
.search label { flex-shrink:0; }
.search input { flex:1; min-width:0; max-width:480px; box-sizing:border-box; padding:4px 6px; border:1px solid #c7d5e5; border-radius:4px; font:inherit; color:inherit; }
.search button { flex-shrink:0; width:26px; height:26px; padding:0; border:1px solid #c7d5e5; border-radius:4px; background:#f6f9fc; cursor:pointer; }
.actions { margin-left:auto; display:flex; gap:10px; align-items:center; }
button { font:inherit; color:inherit; }
.actions .close-button { border:0; background:none; font-size:16px; cursor:pointer; }
.update-button { padding:4px 14px; border:1px solid #2563a6; border-radius:4px; background:#2563a6; color:white; cursor:pointer; }
.update-button:disabled { border-color:#c7d5e5; background:#f6f9fc; color:#63768b; }
.update-dialog { position:fixed; inset:0; margin:auto; max-width:min(460px, calc(100vw - 48px)); max-height:calc(100dvh - 32px); box-sizing:border-box; overflow:auto; padding:16px; border:1px solid #c7d5e5; border-radius:6px; color:#263b50; font:12px/1.6 'Meiryo',sans-serif; }
.update-dialog::backdrop { background:#0005; }
.update-path { overflow-wrap:anywhere; }
.dialog-actions { display:flex; justify-content:flex-end; gap:10px; }
.dialog-actions button { min-width:70px; padding:4px 12px; cursor:pointer; }
button:disabled { opacity:.45; cursor:default; }
label { display:flex; gap:4px; align-items:center; }
.body { display:flex; flex:1; min-height:0; gap:12px; padding:10px 12px; }
.grid { flex:1; min-width:0; overflow:auto; border:1px solid #dce2eb; color:#334155; font:11px/16px 'Yu Gothic UI',Meiryo,sans-serif; }
table { border-collapse:separate; border-spacing:0; table-layout:fixed; font:inherit; }
th, td { padding:0 3px; height:18px; border-right:1px solid #edf1f6; border-bottom:1px solid #e8edf4; text-align:left; vertical-align:middle; white-space:nowrap; overflow:hidden; }
th { position:sticky; top:0; z-index:1; height:24px; background:#edf4fd; color:#255b9f; border-bottom-color:#d7e5f5; font-weight:600; }
.resize { position:absolute; right:0; top:0; bottom:0; width:5px; cursor:col-resize; touch-action:none; }
tr:nth-child(even) td { background:#f5f9fe; }
tr.bit td { background:#eaf4ff; }
tr.bcd td { color:#8b4d00; }
tr.undefined td { color:#a33; }
tr.diff td { background:#fff1bd; }
tr:hover td { background:#edf5ff; }
.address, .value { font:inherit; }
.address { color:#145994; margin-right:4px; }
.value { background:#e6eef8; color:#173d64; }
.edit { text-align:center; }
.edit button { display:inline-flex; align-items:center; justify-content:center; width:20px; height:16px; padding:0; border:0; background:none; vertical-align:middle; line-height:14px; cursor:pointer; }
td.selected { box-shadow:inset 0 0 0 2px #487bb1; }
.source { color:#60758e; }
aside { width:116px; flex-shrink:0; overflow:auto; border:1px solid #c7d5e5; border-radius:6px; padding:10px 8px; }
aside>button { width:100%; padding:4px; border:1px solid #c7d5e5; border-radius:4px; background:#f6f9fc; margin-bottom:4px; }
aside label { line-height:17px; white-space:nowrap; }
.empty, .error { padding:12px; white-space:normal; }
.error { color:#b42318; }
footer { display:flex; gap:16px; min-height:24px; padding:4px 12px; color:#63768b; }
</style>
