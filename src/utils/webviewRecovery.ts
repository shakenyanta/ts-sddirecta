import { invoke } from '@tauri-apps/api/core';

let connected = false;

export async function reportWebviewReady() {
    connected = true;
    await invoke('webview_ready');
}

// A native response probe must execute in JavaScript before acknowledging it.
window.addEventListener('sddirecta-health-check', () => {
    if (connected) void invoke('webview_ready', { probe: true }).catch(console.error);
});
