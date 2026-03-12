import { app } from 'electron';
import { createAppWindow } from './app-window';
import { BrowserCoordinator, cleanupStaleProviderChromeProcesses } from './browser-coordinator';
import { ScraperBridge } from './scraper-bridge';
import { AutomatorBridge } from './automator-bridge';
import { registerIpcHandlers } from './ipc-bridge';
import { createMenu } from './menu';

// Remove "Electron" from user agent to avoid Google's embedded browser detection
app.userAgentFallback = app.userAgentFallback
  .replace(/\s*Electron\/[\d.]+/, '')
  .replace(/\s*dumpgpt-desktop\/[\d.]+/, '');

app.whenReady().then(async () => {
  await cleanupStaleProviderChromeProcesses();

  // Create the main window
  const mainWindow = createAppWindow();

  // Create shared external-browser coordinator for all providers
  const coordinator = new BrowserCoordinator(mainWindow);

  // Create bridges for executing scripts in external provider popups
  const scraper = new ScraperBridge(coordinator, mainWindow);
  const automator = new AutomatorBridge(coordinator, mainWindow);

  // Register all IPC handlers
  registerIpcHandlers(coordinator, scraper, automator);

  // Set up app menu
  createMenu();

  mainWindow.on('closed', () => {
    void coordinator.destroy();
  });
});

app.on('window-all-closed', () => {
  app.quit();
});
