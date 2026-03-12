import { ipcMain } from 'electron';
import { IPC } from '../shared/ipc-channels';
import type { BrowserCoordinator } from './browser-coordinator';
import type { ScraperBridge } from './scraper-bridge';
import type { AutomatorBridge } from './automator-bridge';
import type { MigrationPlan } from '../shared/types';

export function registerIpcHandlers(
  coordinator: BrowserCoordinator,
  scraper: ScraperBridge,
  automator: AutomatorBridge,
) {
  // ─── Browser popup controls ───────────────────────────────────────
  ipcMain.handle(IPC.BROWSER_SHOW_CHATGPT, async () => {
    await coordinator.showProvider('chatgpt');
  });

  ipcMain.handle(IPC.BROWSER_SHOW_CLAUDE, async () => {
    await coordinator.showProvider('claude');
  });

  ipcMain.handle(IPC.BROWSER_HIDE_BOTH, () => {
    return Promise.all([
      coordinator.minimizeProviderIfOpen('chatgpt').catch(() => {}),
      coordinator.minimizeProviderIfOpen('claude').catch(() => {}),
    ]).then(() => undefined);
  });

  // ─── Connection checks ─────────────────────────────────────────────
  ipcMain.handle(IPC.CHECK_CHATGPT, async () => {
    return scraper.checkConnection();
  });

  ipcMain.handle(IPC.CHECK_CLAUDE, async () => {
    return automator.checkConnection();
  });

  // ─── Scraping ──────────────────────────────────────────────────────
  ipcMain.handle(IPC.SCRAPE_START, async () => {
    return scraper.startScrape();
  });

  // ─── Automation ────────────────────────────────────────────────────
  ipcMain.handle(IPC.AUTOMATE_START, async (_event, plan: MigrationPlan) => {
    return automator.startAutomation(plan);
  });

  ipcMain.handle(IPC.AUTOMATE_IMPORT_MEMORY, async (_event, text: string) => {
    return automator.importMemory(text);
  });

  ipcMain.handle(IPC.PROVIDER_PAUSE, async (_event, provider) => {
    return coordinator.pauseForUser(provider, 'Paused from DumpGPT. Resume when you are ready.');
  });

  ipcMain.handle(IPC.PROVIDER_RESUME, async (_event, provider) => {
    return coordinator.resume(provider);
  });

  ipcMain.handle(IPC.PROVIDER_REOPEN, async (_event, provider) => {
    return coordinator.reopenProvider(provider);
  });
}
