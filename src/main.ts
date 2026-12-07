import { createApp } from "vue";
import App from "./App.vue";
import router from "./router";
import { getCurrentWindow } from '@tauri-apps/api/window';
import { nextTick } from 'vue';
import { reportWebviewReady } from './utils/webviewRecovery';

createApp(App).use(router).mount("#app");

// The main view acknowledges only after reconnecting to the SD session.
if (getCurrentWindow().label !== 'main') {
    void router.isReady().then(() => nextTick()).then(reportWebviewReady).catch(console.error);
}
