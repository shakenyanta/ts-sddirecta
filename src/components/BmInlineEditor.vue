<script setup lang="ts">
defineProps<{ modelValue: string; options: [string, string][]; busy: boolean; error: string; hint: string; isBit?: boolean }>()
const emit = defineEmits<{ 'update:modelValue': [value: string]; save: []; cancel: [] }>()
</script>

<template>
  <div class="bm-inline-editor" @click.stop @keydown.esc.stop.prevent="emit('cancel')" @keydown.enter.stop.prevent="emit('save')">
    <select v-if="options.length" :value="modelValue" :disabled="busy" aria-label="変更後の値" @change="emit('update:modelValue', ($event.target as HTMLSelectElement).value)">
      <option v-if="!options.some(([value]) => value === modelValue)" :value="modelValue" disabled>現在値（未定義）</option>
      <option v-for="[value, label] in options" :key="value" :value="value">{{ Number(value).toString(16).toUpperCase().padStart(isBit ? 1 : 2, '0') }} [{{ label }}]</option>
    </select>
    <input v-else :value="modelValue" :disabled="busy" aria-label="変更後の値" autocomplete="off" spellcheck="false" @input="emit('update:modelValue', ($event.target as HTMLInputElement).value)" />
    <button type="button" :disabled="busy" title="確定して保存" aria-label="確定して保存" @click="emit('save')">
      <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="M3 8 L6.5 11.5 L13 4.5" /></svg>
    </button>
    <button type="button" :disabled="busy" title="キャンセル" aria-label="キャンセル" @click="emit('cancel')">
      <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="M4 4 L12 12 M12 4 L4 12" /></svg>
    </button>
    <small>{{ busy ? '保存中…' : hint }}</small>
    <span v-if="error" class="bm-edit-error" role="alert">{{ error }}</span>
  </div>
</template>

<style scoped>
.bm-inline-editor { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; padding: 3px 0; }
input, select { min-width: 60px; width: 0; flex: 1; box-sizing: border-box; font: inherit; }
button { cursor: pointer; width: 24px; height: 24px; flex: 0 0 24px; padding: 0; box-sizing: border-box; display: inline-flex; align-items: center; justify-content: center; }
button svg { display: block; width: 14px; height: 14px; fill: none; stroke: currentColor; stroke-width: 1.5; stroke-linecap: round; stroke-linejoin: round; }
small, .bm-edit-error { flex-basis: 100%; white-space: normal; }
small { color: #526579; }
.bm-edit-error { color: #b42318; }
</style>
