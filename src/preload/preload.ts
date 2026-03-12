import { contextBridge, ipcRenderer } from 'electron';
import { IPC } from '../shared/ipc-channels';
import type { ProviderName } from '../shared/types';

contextBridge.exposeInMainWorld('dumpgpt', {
  browser: {
    showChatGPT: () => ipcRenderer.invoke(IPC.BROWSER_SHOW_CHATGPT),
    showClaude: () => ipcRenderer.invoke(IPC.BROWSER_SHOW_CLAUDE),
    hideBoth: () => ipcRenderer.invoke(IPC.BROWSER_HIDE_BOTH),
  },

  checkChatGPT: () => ipcRenderer.invoke(IPC.CHECK_CHATGPT),
  checkClaude: () => ipcRenderer.invoke(IPC.CHECK_CLAUDE),

  startScrape: () => ipcRenderer.invoke(IPC.SCRAPE_START),
  startAutomation: (plan: unknown) => ipcRenderer.invoke(IPC.AUTOMATE_START, plan),
  importMemory: (text: string) => ipcRenderer.invoke(IPC.AUTOMATE_IMPORT_MEMORY, text),
  pauseProviderAutomation: (provider: ProviderName) => ipcRenderer.invoke(IPC.PROVIDER_PAUSE, provider),
  resumeProviderAutomation: (provider: ProviderName) => ipcRenderer.invoke(IPC.PROVIDER_RESUME, provider),
  reopenProviderWindow: (provider: ProviderName) => ipcRenderer.invoke(IPC.PROVIDER_REOPEN, provider),

  onScrapeProgress: (cb: (progress: unknown) => void) => {
    const handler = (_event: unknown, progress: unknown) => cb(progress);
    ipcRenderer.on(IPC.SCRAPE_PROGRESS, handler);
    return () => {
      ipcRenderer.removeListener(IPC.SCRAPE_PROGRESS, handler);
    };
  },

  onAutomateProgress: (cb: (data: unknown) => void) => {
    const handler = (_event: unknown, data: unknown) => cb(data);
    ipcRenderer.on(IPC.AUTOMATE_PROGRESS, handler);
    return () => {
      ipcRenderer.removeListener(IPC.AUTOMATE_PROGRESS, handler);
    };
  },

  onAuthNotice: (cb: (notice: unknown) => void) => {
    const handler = (_event: unknown, notice: unknown) => cb(notice);
    ipcRenderer.on(IPC.AUTH_NOTICE, handler);
    return () => {
      ipcRenderer.removeListener(IPC.AUTH_NOTICE, handler);
    };
  },

  onProviderState: (cb: (state: unknown) => void) => {
    const handler = (_event: unknown, state: unknown) => cb(state);
    ipcRenderer.on(IPC.PROVIDER_STATE, handler);
    return () => {
      ipcRenderer.removeListener(IPC.PROVIDER_STATE, handler);
    };
  },
});
