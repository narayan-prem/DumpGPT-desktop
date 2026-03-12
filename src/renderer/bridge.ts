import type { DumpGPTBridge } from '../shared/types';

/**
 * Typed wrapper around the preload-exposed window.dumpgpt API.
 * Falls back to a no-op stub if preload hasn't run (e.g. opened in browser).
 */
const PRELOAD_ERROR = 'Preload not available';
const stub: DumpGPTBridge = {
  browser: {
    showChatGPT: () => Promise.resolve(),
    showClaude: () => Promise.resolve(),
    hideBoth: () => Promise.resolve(),
  },
  checkChatGPT: () => Promise.resolve({ connected: false, error: PRELOAD_ERROR }),
  checkClaude: () => Promise.resolve({ connected: false, error: PRELOAD_ERROR }),
  startScrape: () => Promise.reject(new Error(PRELOAD_ERROR)),
  startAutomation: () => Promise.reject(new Error(PRELOAD_ERROR)),
  importMemory: () => Promise.reject(new Error(PRELOAD_ERROR)),
  pauseProviderAutomation: () => Promise.reject(new Error(PRELOAD_ERROR)),
  resumeProviderAutomation: () => Promise.reject(new Error(PRELOAD_ERROR)),
  reopenProviderWindow: () => Promise.reject(new Error(PRELOAD_ERROR)),
  onScrapeProgress: () => () => {},
  onAutomateProgress: () => () => {},
  onAuthNotice: () => () => {},
  onProviderState: () => () => {},
};

const win = window as unknown as { dumpgpt?: DumpGPTBridge };
export const dumpgpt: DumpGPTBridge = win.dumpgpt ?? stub;
