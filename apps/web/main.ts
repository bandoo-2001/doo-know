import {receiveClip} from './incoming-clip';
import './browser-crypto';
import { createApp } from 'vue';
import App from './App.vue';
import { installAntDesign } from './ant-design';
import { bindImageRequests } from './image-requests';
import { bindWorkspaceLongPress } from './long-press';
import { bindToDooFormViewport } from './to-doo-form-viewport';
import './style.css';
import './calm.css';
import './ant-design.css';
import './document.css';
import './document-editor.css';
import './management.css';
import './workbench.css';
import './motion.css';
import './scrollbars.css';
import './workspace-tabbar.css';
import './to-doo-tokens.css';
import './platform-ui.css';
import './workspace-density.css';
import './share-reader.css';
receiveClip();
const app = createApp(App);
installAntDesign(app);
app.mount('#app');
app.onUnmount(bindToDooFormViewport());
app.onUnmount(bindWorkspaceLongPress());
const root = document.getElementById('app');
if (root) app.onUnmount(bindImageRequests(root));

// Keep the existing root scope and push subscription. No permission prompt on startup.
if (
  import.meta.env.PROD &&
  window.self === window.top &&
  window.isSecureContext &&
  'serviceWorker' in navigator &&
  (location.pathname === '/' || location.pathname === '/index.html')
) {
  void navigator.serviceWorker.register('/to-doo-sw.js').catch(() => {
    // Normal web access remains available without persistent browser storage.
  });
}
