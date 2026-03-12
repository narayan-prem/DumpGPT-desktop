import { BrowserWindow } from 'electron';
import { join } from 'path';

export function createAppWindow(): BrowserWindow {
  const preloadPath = join(__dirname, '../preload/preload.js');
  const isDev = !!process.env.VITE_DEV_SERVER_URL;

  const win = new BrowserWindow({
    width: 460,
    height: 760,
    minWidth: 420,
    minHeight: 680,
    title: 'DumpGPT',
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false, // preload needs access to electron APIs
    },
  });

  if (isDev) {
    win.loadURL(process.env.VITE_DEV_SERVER_URL!);
    win.webContents.openDevTools({ mode: 'detach' });
  } else {
    win.loadFile(join(__dirname, '../renderer/index.html'));
  }

  return win;
}
