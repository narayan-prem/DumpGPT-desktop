import { app, screen, type BrowserWindow } from 'electron';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import puppeteer, { type Browser, type Page } from 'puppeteer-core';
import { IPC } from '../shared/ipc-channels';
import type { ProviderName, ProviderPopupState, ProviderPopupStatus } from '../shared/types';
import { createInitialProviderState, transitionProviderState } from './provider-state';

const CONNECT_TIMEOUT_MS = 20_000;
const UI_TIMEOUT_MS = 15_000;
const PAGE_TIMEOUT_MS = 60_000;
const PROTOCOL_TIMEOUT_MS = 240_000;
const POPUP_WIDTH = 560;
const POPUP_HEIGHT = 820;

interface ProviderConfig {
  label: string;
  port: number;
  homeUrl: string;
  pageHosts: string[];
  authHosts: string[];
}

interface ProviderSession {
  provider: ProviderName;
  config: ProviderConfig;
  profileDir: string;
  browser: Browser | null;
  chromeProcess: ChildProcess | null;
  state: ProviderPopupState;
  lockMessage: string | null;
  pauseWaiters: Array<() => void>;
  takeoverPoll: NodeJS.Timeout | null;
}

interface LockState {
  active: boolean;
  paused: boolean;
  takeoverRequested: boolean;
  message?: string;
}

interface ProcessInfo {
  pid: number;
  command: string;
}

const PROVIDER_CONFIG: Record<ProviderName, ProviderConfig> = {
  chatgpt: {
    label: 'ChatGPT',
    port: 9331,
    homeUrl: 'https://chatgpt.com',
    pageHosts: ['chatgpt.com'],
    authHosts: ['auth.openai.com', 'accounts.google.com'],
  },
  claude: {
    label: 'Claude',
    port: 9332,
    homeUrl: 'https://claude.ai',
    pageHosts: ['claude.ai'],
    authHosts: ['accounts.google.com'],
  },
};

const LOCK_CLIENT_SOURCE = `(() => {
  const ROOT_ID = '__dumpgpt-lock-root';
  const STYLE_ID = '__dumpgpt-lock-style';
  const KEY_PREFIX = '__dumpgpt_lock_';

  const keys = {
    active: KEY_PREFIX + 'active',
    paused: KEY_PREFIX + 'paused',
    takeover: KEY_PREFIX + 'takeover',
    message: KEY_PREFIX + 'message',
    provider: KEY_PREFIX + 'provider',
  };

  const safeStorage = {
    get(key) {
      try {
        return window.sessionStorage.getItem(key);
      } catch {
        return null;
      }
    },
    set(key, value) {
      try {
        window.sessionStorage.setItem(key, value);
      } catch {
        // ignore
      }
    },
  };

  const cleanup = () => {
    document.getElementById(ROOT_ID)?.remove();
  };

  const ensureStyle = () => {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = [
      '#' + ROOT_ID + ' { position: fixed; inset: 0; z-index: 2147483647; display: flex; align-items: center; justify-content: center; background: rgba(15, 23, 42, 0.38); backdrop-filter: blur(2px); }',
      '#' + ROOT_ID + ' * { box-sizing: border-box; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }',
      '#' + ROOT_ID + ' .dumpgpt-card { width: min(420px, calc(100vw - 32px)); border-radius: 18px; padding: 18px; background: #ffffff; color: #0f172a; box-shadow: 0 20px 60px rgba(15, 23, 42, 0.28); }',
      '#' + ROOT_ID + ' .dumpgpt-eyebrow { font-size: 11px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; color: #2563eb; margin-bottom: 8px; }',
      '#' + ROOT_ID + ' .dumpgpt-title { font-size: 18px; font-weight: 700; margin: 0 0 8px; }',
      '#' + ROOT_ID + ' .dumpgpt-copy { font-size: 13px; line-height: 1.45; color: #475569; margin: 0; }',
      '#' + ROOT_ID + ' .dumpgpt-actions { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-top: 16px; }',
      '#' + ROOT_ID + ' .dumpgpt-hint { font-size: 12px; color: #64748b; }',
      '#' + ROOT_ID + ' .dumpgpt-button { appearance: none; border: 0; border-radius: 999px; padding: 10px 14px; font-size: 12px; font-weight: 700; cursor: pointer; background: #111827; color: #ffffff; }'
    ].join('');
    document.head.appendChild(style);
  };

  const build = () => {
    cleanup();
    ensureStyle();
    if (safeStorage.get(keys.active) !== '1') return;

    const provider = safeStorage.get(keys.provider) || 'provider';
    const message = safeStorage.get(keys.message) || 'DumpGPT is using this page right now.';
    const root = document.createElement('div');
    root.id = ROOT_ID;
    root.setAttribute('role', 'presentation');
    const card = document.createElement('div');
    card.className = 'dumpgpt-card';

    const eyebrow = document.createElement('div');
    eyebrow.className = 'dumpgpt-eyebrow';
    eyebrow.textContent = 'DumpGPT active';

    const title = document.createElement('h1');
    title.className = 'dumpgpt-title';
    title.textContent = provider + ' automation in progress';

    const copy = document.createElement('p');
    copy.className = 'dumpgpt-copy';
    copy.textContent = message;

    const actions = document.createElement('div');
    actions.className = 'dumpgpt-actions';

    const hint = document.createElement('div');
    hint.className = 'dumpgpt-hint';
    hint.textContent = 'Select "Take over" to pause automation and use this popup yourself.';

    const button = document.createElement('button');
    button.className = 'dumpgpt-button';
    button.type = 'button';
    button.textContent = 'Take over';

    actions.appendChild(hint);
    actions.appendChild(button);
    card.appendChild(eyebrow);
    card.appendChild(title);
    card.appendChild(copy);
    card.appendChild(actions);
    root.appendChild(card);

    root.addEventListener('wheel', event => {
      event.preventDefault();
      event.stopPropagation();
    }, { passive: false, capture: true });

    root.addEventListener('pointerdown', event => {
      if (event.target instanceof HTMLElement && event.target.closest('button')) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
    }, true);

    root.addEventListener('keydown', event => {
      event.preventDefault();
      event.stopPropagation();
    }, true);

    button.addEventListener('click', () => {
      safeStorage.set(keys.takeover, '1');
      safeStorage.set(keys.paused, '1');
      safeStorage.set(keys.active, '0');
      cleanup();
    });

    document.documentElement.appendChild(root);
  };

  const lockApi = {
    activate(provider, message) {
      safeStorage.set(keys.provider, provider);
      safeStorage.set(keys.message, message);
      safeStorage.set(keys.takeover, '0');
      safeStorage.set(keys.paused, '0');
      safeStorage.set(keys.active, '1');
      build();
    },
    update(message) {
      safeStorage.set(keys.message, message);
      build();
    },
    deactivate() {
      safeStorage.set(keys.active, '0');
      cleanup();
    },
    pause() {
      safeStorage.set(keys.paused, '1');
      safeStorage.set(keys.active, '0');
      cleanup();
    },
    resume() {
      safeStorage.set(keys.paused, '0');
      safeStorage.set(keys.takeover, '0');
      if (safeStorage.get(keys.message)) {
        safeStorage.set(keys.active, '1');
      }
      build();
    },
    state() {
      return {
        active: safeStorage.get(keys.active) === '1',
        paused: safeStorage.get(keys.paused) === '1',
        takeoverRequested: safeStorage.get(keys.takeover) === '1',
        message: safeStorage.get(keys.message) || undefined,
      };
    },
    async waitIfPaused() {
      while (safeStorage.get(keys.paused) === '1') {
        await new Promise(resolve => window.setTimeout(resolve, 250));
      }
    },
  };

  window.__dumpgptLock = lockApi;
  window.__dumpgptWaitIfPaused = () => lockApi.waitIfPaused();
  window.__dumpgptShouldPause = () => lockApi.state().paused || lockApi.state().takeoverRequested;

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
      if (safeStorage.get(keys.active) === '1') build();
    }, { once: true });
  } else if (safeStorage.get(keys.active) === '1') {
    build();
  }
})();`;

export class BrowserCoordinator {
  private readonly mainWindow: BrowserWindow;
  private readonly sessions = new Map<ProviderName, ProviderSession>();
  private readonly initializedPages = new WeakSet<Page>();
  private shuttingDown = false;

  constructor(mainWindow: BrowserWindow) {
    this.mainWindow = mainWindow;

    for (const provider of Object.keys(PROVIDER_CONFIG) as ProviderName[]) {
      const config = PROVIDER_CONFIG[provider];
      this.sessions.set(provider, {
        provider,
        config,
        profileDir: join(app.getPath('userData'), `${provider}-chrome-profile`),
        browser: null,
        chromeProcess: null,
        state: createInitialProviderState(provider),
        lockMessage: null,
        pauseWaiters: [],
        takeoverPoll: null,
      });
    }
  }

  async showProvider(provider: ProviderName, targetUrl?: string): Promise<Page> {
    this.updateState(provider, 'launching', 'Launching browser popup');
    try {
      const page = await this.ensureProviderPage(provider, targetUrl);
      await this.restoreWindow(provider);
      await page.bringToFront();

      const url = page.url();
      if (matchesAuthHost(provider, url)) {
        this.updateState(provider, 'auth-required', `Sign in to ${PROVIDER_CONFIG[provider].label} in the popup window`);
      } else {
        this.updateState(provider, 'ready', `${PROVIDER_CONFIG[provider].label} popup opened`);
      }

      return page;
    } catch (error) {
      this.updateState(
        provider,
        'attention-required',
        error instanceof Error ? error.message : `Failed to open ${PROVIDER_CONFIG[provider].label} popup`,
      );
      throw error;
    }
  }

  async reopenProvider(provider: ProviderName): Promise<void> {
    const page = await this.showProvider(provider);
    await page.bringToFront();
  }

  async minimizeProvider(provider: ProviderName): Promise<void> {
    const page = await this.ensureProviderPage(provider);
    await setPageWindowState(page, 'minimized');
    const current = this.sessions.get(provider)?.state;
    this.emitState({
      provider,
      status: 'minimized',
      detail: current?.detail ?? 'Popup minimized',
      canResume: current?.canResume,
      canTakeOver: false,
    });
  }

  async minimizeProviderIfOpen(provider: ProviderName): Promise<void> {
    const page = await this.getExistingProviderPage(provider);
    if (!page) {
      return;
    }

    await setPageWindowState(page, 'minimized');
    const current = this.sessions.get(provider)?.state;
    this.emitState({
      provider,
      status: 'minimized',
      detail: current?.detail ?? 'Popup minimized',
      canResume: current?.canResume,
      canTakeOver: false,
    });
  }

  async restoreWindow(provider: ProviderName): Promise<void> {
    const page = await this.ensureProviderPage(provider);
    await setPageWindowState(page, 'normal');
  }

  async setAttention(provider: ProviderName, detail: string): Promise<void> {
    await this.restoreWindow(provider);
    this.updateState(provider, 'attention-required', detail);
  }

  async pauseForUser(provider: ProviderName, detail: string): Promise<void> {
    const session = this.getSession(provider);
    const page = await this.ensureProviderPage(provider);
    await this.ensureLockClient(page);
    await page.evaluate(() => {
      window.__dumpgptLock?.pause();
    }).catch(() => {});
    this.updateState(provider, 'paused', detail, true, false);
    if (session.takeoverPoll) {
      clearInterval(session.takeoverPoll);
      session.takeoverPoll = null;
    }
    await this.restoreWindow(provider);
  }

  async resume(provider: ProviderName): Promise<void> {
    const session = this.getSession(provider);
    const page = await this.ensureProviderPage(provider);
    await this.ensureLockClient(page);

    if (session.lockMessage) {
      await page.evaluate((providerName, message) => {
        window.__dumpgptLock?.activate(providerName, message);
        window.__dumpgptLock?.resume();
      }, session.config.label, session.lockMessage).catch(() => {});
      this.updateState(provider, 'locked', session.lockMessage, false, true);
      this.startTakeoverPolling(provider, page);
    } else {
      await page.evaluate(() => {
        window.__dumpgptLock?.resume();
        window.__dumpgptLock?.deactivate();
      }).catch(() => {});
      this.updateState(provider, 'ready', `${session.config.label} popup ready`);
    }

    const waiters = session.pauseWaiters.splice(0);
    for (const waiter of waiters) {
      waiter();
    }
  }

  async waitIfPaused(provider: ProviderName): Promise<void> {
    const session = this.getSession(provider);
    if (session.state.status !== 'paused') {
      return;
    }

    await new Promise<void>(resolve => {
      session.pauseWaiters.push(resolve);
    });
  }

  async withSoftLock<T>(
    provider: ProviderName,
    message: string,
    task: (page: Page) => Promise<T>,
    options: { minimizeOnDone?: boolean } = {},
  ): Promise<T> {
    const session = this.getSession(provider);
    const page = await this.ensureProviderPage(provider);
    await this.ensureLockClient(page);

    session.lockMessage = message;
    await page.evaluate((providerName, nextMessage) => {
      window.__dumpgptLock?.activate(providerName, nextMessage);
    }, session.config.label, message);
    this.updateState(provider, 'locked', message, false, true);
    this.startTakeoverPolling(provider, page);

    try {
      const result = await task(page);
      session.lockMessage = null;
      if (session.takeoverPoll) {
        clearInterval(session.takeoverPoll);
        session.takeoverPoll = null;
      }
      await page.evaluate(() => {
        window.__dumpgptLock?.deactivate();
      }).catch(() => {});

      if (options.minimizeOnDone ?? true) {
        await this.minimizeProvider(provider);
      } else {
        this.updateState(provider, 'ready', `${session.config.label} popup ready`);
      }
      return result;
    } catch (error) {
      session.lockMessage = null;
      if (session.takeoverPoll) {
        clearInterval(session.takeoverPoll);
        session.takeoverPoll = null;
      }
      await page.evaluate(() => {
        window.__dumpgptLock?.deactivate();
      }).catch(() => {});
      await this.setAttention(
        provider,
        error instanceof Error ? error.message : `${session.config.label} automation needs attention`,
      );
      throw error;
    }
  }

  async updateLockMessage(provider: ProviderName, message: string): Promise<void> {
    const session = this.getSession(provider);
    session.lockMessage = message;
    const page = await this.ensureProviderPage(provider);
    await this.ensureLockClient(page);
    await page.evaluate((nextMessage) => {
      window.__dumpgptLock?.update(nextMessage);
    }, message).catch(() => {});
    if (session.state.status === 'locked') {
      this.updateState(provider, 'locked', message, false, true);
    }
  }

  async waitForUserTakeover(provider: ProviderName): Promise<void> {
    while (true) {
      const page = await this.ensureProviderPage(provider);
      const lockState = await readLockState(page);
      if (!lockState.takeoverRequested && !lockState.paused) {
        return;
      }

      await this.pauseForUser(provider, `Paused ${this.getSession(provider).config.label} automation. Resume when you are ready.`);
      await this.waitIfPaused(provider);

      if (this.getSession(provider).lockMessage) {
        await this.updateLockMessage(provider, this.getSession(provider).lockMessage ?? 'Resuming automation');
        await this.resume(provider);
      }
    }
  }

  getProviderState(provider: ProviderName): ProviderPopupState {
    return this.getSession(provider).state;
  }

  async destroy(): Promise<void> {
    this.shuttingDown = true;

    for (const session of this.sessions.values()) {
      if (session.takeoverPoll) {
        clearInterval(session.takeoverPoll);
        session.takeoverPoll = null;
      }
      if (session.browser?.connected) {
        await session.browser.disconnect();
        session.browser = null;
      }
      if (session.chromeProcess && session.chromeProcess.exitCode === null) {
        session.chromeProcess.kill('SIGTERM');
        session.chromeProcess = null;
      }
    }
  }

  async ensureProviderPage(provider: ProviderName, targetUrl?: string): Promise<Page> {
    const session = this.getSession(provider);
    const browser = await this.connectBrowser(provider);
    let page = await this.findProviderPage(provider, browser);

    if (!page) {
      page = await browser.newPage();
    }

    await this.ensureLockClient(page);

    const url = page.url();
    if (!url || (!matchesProvider(provider, url) && !matchesAuthHost(provider, url))) {
      await page.goto(targetUrl ?? session.config.homeUrl, { waitUntil: 'domcontentloaded' });
    } else if (targetUrl && !url.startsWith(targetUrl)) {
      await page.goto(targetUrl, { waitUntil: 'domcontentloaded' });
    }

    await page.waitForSelector('body', { timeout: UI_TIMEOUT_MS }).catch(() => {});
    page.setDefaultTimeout(PAGE_TIMEOUT_MS);
    page.setDefaultNavigationTimeout(PAGE_TIMEOUT_MS);
    return page;
  }

  async getExistingProviderPage(provider: ProviderName, targetUrl?: string): Promise<Page | null> {
    const session = this.getSession(provider);
    const browser = await this.connectExistingBrowser(provider);
    if (!browser) {
      return null;
    }

    const page = await this.findProviderPage(provider, browser);
    if (!page) {
      return null;
    }

    await this.ensureLockClient(page);

    const url = page.url();
    if (targetUrl && url && !url.startsWith(targetUrl) && !matchesAuthHost(provider, url)) {
      await page.goto(targetUrl, { waitUntil: 'domcontentloaded' }).catch(() => {});
    } else if (!url) {
      await page.goto(targetUrl ?? session.config.homeUrl, { waitUntil: 'domcontentloaded' }).catch(() => {});
    }

    await page.waitForSelector('body', { timeout: UI_TIMEOUT_MS }).catch(() => {});
    page.setDefaultTimeout(PAGE_TIMEOUT_MS);
    page.setDefaultNavigationTimeout(PAGE_TIMEOUT_MS);
    return page;
  }

  private async connectBrowser(provider: ProviderName): Promise<Browser> {
    const session = this.getSession(provider);
    if (session.browser?.connected) {
      return session.browser;
    }

    await this.ensureChromeProcess(provider);
    session.browser = await puppeteer.connect({
      browserURL: `http://127.0.0.1:${session.config.port}`,
      defaultViewport: null,
      protocolTimeout: PROTOCOL_TIMEOUT_MS,
    });
    session.browser.on('disconnected', () => {
      session.browser = null;
    });
    return session.browser;
  }

  private async connectExistingBrowser(provider: ProviderName): Promise<Browser | null> {
    const session = this.getSession(provider);
    if (session.browser?.connected) {
      return session.browser;
    }

    if (!(await isDebuggerReady(session.config.port))) {
      return null;
    }

    session.browser = await puppeteer.connect({
      browserURL: `http://127.0.0.1:${session.config.port}`,
      defaultViewport: null,
      protocolTimeout: PROTOCOL_TIMEOUT_MS,
    });
    session.browser.on('disconnected', () => {
      session.browser = null;
    });
    return session.browser;
  }

  private async ensureChromeProcess(provider: ProviderName): Promise<void> {
    const session = this.getSession(provider);
    if (await isDebuggerReady(session.config.port)) {
      if (await hasInspectablePageTargets(session.config.port)) {
        return;
      }

      await this.resetStaleDebuggerSession(session);
    }

    await mkdir(session.profileDir, { recursive: true });
    const executablePath = findChromeExecutable();
    if (!executablePath) {
      throw new Error('Chrome not found. Install Google Chrome or set CHROME_PATH to the executable.');
    }

    if (!session.chromeProcess || session.chromeProcess.exitCode !== null) {
      const bounds = getPopupBounds(provider);
      session.chromeProcess = spawn(
        executablePath,
        [
          `--remote-debugging-port=${session.config.port}`,
          `--user-data-dir=${session.profileDir}`,
          '--no-first-run',
          '--no-default-browser-check',
          `--window-size=${bounds.width},${bounds.height}`,
          `--window-position=${bounds.x},${bounds.y}`,
          `--app=${session.config.homeUrl}`,
        ],
        { stdio: 'ignore' },
      );

      session.chromeProcess.on('exit', () => {
        session.chromeProcess = null;
        session.browser = null;
        if (this.shuttingDown) {
          return;
        }
        this.updateState(provider, 'attention-required', `${session.config.label} popup was closed`);
      });
    }

    await waitForDebugger(session.config.port);
  }

  private async resetStaleDebuggerSession(session: ProviderSession): Promise<void> {
    if (session.browser?.connected) {
      await session.browser.disconnect().catch(() => {});
    }
    session.browser = null;

    if (session.chromeProcess && session.chromeProcess.exitCode === null) {
      session.chromeProcess.kill('SIGTERM');
      session.chromeProcess = null;
    }

    const pids = findPidsListeningOnPort(session.config.port);
    for (const pid of pids) {
      try {
        process.kill(pid, 'SIGTERM');
      } catch {
        // ignore missing processes
      }
    }

    const started = Date.now();
    while (Date.now() - started < 5_000) {
      if (!(await isDebuggerReady(session.config.port))) {
        return;
      }
      await delay(250);
    }
  }

  private async findProviderPage(provider: ProviderName, browser: Browser): Promise<Page | null> {
    const pages = await browser.pages();
    const providerPages = pages.filter(page => matchesProvider(provider, page.url()));
    if (providerPages.length > 0) {
      return providerPages.at(-1) ?? null;
    }

    const authPages = pages.filter(page => matchesAuthHost(provider, page.url()));
    return authPages.at(-1) ?? null;
  }

  private async ensureLockClient(page: Page): Promise<void> {
    if (this.initializedPages.has(page)) {
      return;
    }

    await page.evaluateOnNewDocument(LOCK_CLIENT_SOURCE);
    await page.evaluate(LOCK_CLIENT_SOURCE).catch(() => {});
    this.initializedPages.add(page);
  }

  private startTakeoverPolling(provider: ProviderName, page: Page): void {
    const session = this.getSession(provider);
    if (session.takeoverPoll) {
      clearInterval(session.takeoverPoll);
      session.takeoverPoll = null;
    }

    session.takeoverPoll = setInterval(() => {
      void this.handleTakeoverSignal(provider, page);
    }, 500);
  }

  private async handleTakeoverSignal(provider: ProviderName, page: Page): Promise<void> {
    const session = this.getSession(provider);
    if (session.state.status === 'paused') {
      return;
    }

    const lockState = await readLockState(page).catch(() => ({
      active: false,
      paused: false,
      takeoverRequested: false,
      message: undefined,
    }));

    if (!lockState.takeoverRequested && !lockState.paused) {
      return;
    }

    await this.pauseForUser(provider, `Paused ${session.config.label} automation. Resume when you are ready.`);
  }

  private updateState(
    provider: ProviderName,
    status: ProviderPopupStatus,
    detail: string,
    canResume = false,
    canTakeOver = false,
  ) {
    this.emitState({ provider, status, detail, canResume, canTakeOver });
  }

  private emitState(next: ProviderPopupState) {
    const session = this.getSession(next.provider);
    session.state = transitionProviderState(session.state, next);
    if (this.shuttingDown || this.mainWindow.isDestroyed() || this.mainWindow.webContents.isDestroyed()) {
      return;
    }
    this.mainWindow.webContents.send(IPC.PROVIDER_STATE, session.state);
  }

  private getSession(provider: ProviderName): ProviderSession {
    const session = this.sessions.get(provider);
    if (!session) {
      throw new Error(`Unknown provider: ${provider}`);
    }
    return session;
  }
}

export async function cleanupStaleProviderChromeProcesses(userDataPath = app.getPath('userData')): Promise<void> {
  const pids = collectManagedProviderProcessIds(userDataPath, listProcesses());
  if (pids.length === 0) {
    return;
  }

  for (const pid of pids) {
    try {
      process.kill(pid, 'SIGTERM');
    } catch {
      // ignore missing processes
    }
  }

  await waitForProcessExit(pids, 5_000);

  const remaining = pids.filter(isProcessAlive);
  if (remaining.length === 0) {
    return;
  }

  for (const pid of remaining) {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // ignore missing processes
    }
  }

  await waitForProcessExit(remaining, 2_000);
}

export function collectManagedProviderProcessIds(userDataPath: string, processList: ProcessInfo[]): number[] {
  const pids = new Set<number>();

  for (const provider of Object.keys(PROVIDER_CONFIG) as ProviderName[]) {
    const config = PROVIDER_CONFIG[provider];
    const profileDir = join(userDataPath, `${provider}-chrome-profile`);
    const portFlag = `--remote-debugging-port=${config.port}`;
    const profileFlag = `--user-data-dir=${profileDir}`;
    const appFlag = `--app=${config.homeUrl}`;

    for (const processInfo of processList) {
      if (processInfo.command.includes(profileFlag) || (processInfo.command.includes(portFlag) && processInfo.command.includes(appFlag))) {
        pids.add(processInfo.pid);
      }
    }
  }

  return [...pids];
}

async function readLockState(page: Page): Promise<LockState> {
  return page.evaluate(() => {
    return window.__dumpgptLock?.state?.() ?? {
      active: false,
      paused: false,
      takeoverRequested: false,
    };
  });
}

function getPopupBounds(provider: ProviderName) {
  const display = screen.getPrimaryDisplay();
  const workArea = display.workArea;
  const order = (Object.keys(PROVIDER_CONFIG) as ProviderName[]).indexOf(provider);
  const width = Math.min(POPUP_WIDTH, workArea.width - 40);
  const height = Math.min(POPUP_HEIGHT, workArea.height - 40);
  const x = Math.max(workArea.x + 20, workArea.x + workArea.width - width - 20 - (order * 32));
  const y = Math.max(workArea.y + 20, workArea.y + 32 + (order * 24));
  return { x, y, width, height };
}

async function waitForDebugger(port: number) {
  const started = Date.now();
  while (Date.now() - started < CONNECT_TIMEOUT_MS) {
    if (await isDebuggerReady(port)) {
      return;
    }
    await delay(250);
  }

  throw new Error('Chrome did not expose the remote debugging endpoint in time');
}

async function isDebuggerReady(port: number): Promise<boolean> {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/json/version`);
    return response.ok;
  } catch {
    return false;
  }
}

async function hasInspectablePageTargets(port: number): Promise<boolean> {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/json/list`);
    if (!response.ok) {
      return false;
    }

    const targets = await response.json() as Array<{ type?: string }>;
    return targets.some(target => target.type === 'page');
  } catch {
    return false;
  }
}

async function setPageWindowState(page: Page, state: 'normal' | 'minimized') {
  const session = await page.target().createCDPSession();
  const { windowId } = await session.send('Browser.getWindowForTarget');
  await session.send('Browser.setWindowBounds', { windowId, bounds: { windowState: state } });
}

function findChromeExecutable(): string | null {
  const fromEnv = process.env.CHROME_PATH || process.env.GOOGLE_CHROME_BIN;
  if (fromEnv) {
    return fromEnv;
  }

  const home = homedir();
  const programFiles = process.env.PROGRAMFILES ?? 'C:\\Program Files';
  const programFilesX86 = process.env['PROGRAMFILES(X86)'] ?? 'C:\\Program Files (x86)';
  const localAppData = process.env.LOCALAPPDATA ?? join(home, 'AppData', 'Local');

  const candidates: Record<'darwin' | 'win32' | 'linux', string[]> = {
    darwin: [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      join(home, 'Applications/Google Chrome.app/Contents/MacOS/Google Chrome'),
      '/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
    ],
    win32: [
      join(programFiles, 'Google/Chrome/Application/chrome.exe'),
      join(programFilesX86, 'Google/Chrome/Application/chrome.exe'),
      join(localAppData, 'Google/Chrome/Application/chrome.exe'),
      join(programFiles, 'Chromium/Application/chrome.exe'),
    ],
    linux: [
      ...findExecutablesOnPath(['google-chrome-stable', 'google-chrome', 'chromium', 'chromium-browser']),
      '/usr/bin/google-chrome-stable',
      '/usr/bin/google-chrome',
      '/usr/bin/chromium',
      '/snap/bin/chromium',
    ],
  };

  const platform = process.platform;
  if (platform !== 'darwin' && platform !== 'win32' && platform !== 'linux') {
    return null;
  }

  return candidates[platform].find(candidate => existsSync(candidate)) ?? null;
}

function findExecutablesOnPath(names: string[]): string[] {
  const pathValue = process.env.PATH ?? '';
  if (!pathValue) {
    return [];
  }

  const pathDirs = pathValue.split(delimiter).filter(Boolean);
  const results: string[] = [];

  for (const name of names) {
    const which = spawnSync('which', [name], { encoding: 'utf8' });
    if (which.status === 0 && which.stdout.trim()) {
      results.push(which.stdout.trim());
      continue;
    }

    for (const dir of pathDirs) {
      results.push(join(dir, name));
    }
  }

  return results;
}

function findPidsListeningOnPort(port: number): number[] {
  if (process.platform === 'win32') {
    const result = spawnSync('netstat', ['-ano', '-p', 'tcp'], { encoding: 'utf8' });
    if (result.status !== 0 || !result.stdout.trim()) {
      return [];
    }

    return parseWindowsNetstatPids(result.stdout, port);
  }

  const result = spawnSync('lsof', ['-ti', `tcp:${port}`], { encoding: 'utf8' });
  if (result.status !== 0 || !result.stdout.trim()) {
    return [];
  }

  return result.stdout
    .split('\n')
    .map(line => Number.parseInt(line.trim(), 10))
    .filter(Number.isFinite);
}

function listProcesses(): ProcessInfo[] {
  if (process.platform === 'win32') {
    const result = spawnSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-Command',
        'Get-CimInstance Win32_Process | Select-Object ProcessId,CommandLine | ConvertTo-Json -Compress',
      ],
      { encoding: 'utf8' },
    );

    if (result.status !== 0 || !result.stdout.trim()) {
      return [];
    }

    return parseWindowsProcessList(result.stdout);
  }

  const result = spawnSync('ps', ['-axww', '-o', 'pid=,command='], { encoding: 'utf8' });
  if (result.status !== 0 || !result.stdout.trim()) {
    return [];
  }

  return result.stdout
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean)
    .map((line): ProcessInfo | null => {
      const match = line.match(/^(\d+)\s+(.*)$/);
      if (!match) {
        return null;
      }

      return {
        pid: Number.parseInt(match[1], 10),
        command: match[2],
      };
    })
    .filter((processInfo): processInfo is ProcessInfo => Boolean(processInfo));
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitForProcessExit(pids: number[], timeoutMs: number): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (pids.every(pid => !isProcessAlive(pid))) {
      return;
    }
    await delay(100);
  }
}

export function parseWindowsNetstatPids(output: string, port: number): number[] {
  const pids = new Set<number>();
  const lines = output.split(/\r?\n/);

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line.startsWith('TCP')) {
      continue;
    }

    const columns = line.split(/\s+/);
    if (columns.length < 5) {
      continue;
    }

    const localAddress = columns[1] ?? '';
    const pidValue = columns.at(-1) ?? '';
    if (!localAddress.endsWith(`:${port}`)) {
      continue;
    }

    const pid = Number.parseInt(pidValue, 10);
    if (Number.isFinite(pid)) {
      pids.add(pid);
    }
  }

  return [...pids];
}

export function parseWindowsProcessList(output: string): ProcessInfo[] {
  try {
    const parsed = JSON.parse(output) as
      | { ProcessId?: number; CommandLine?: string | null }
      | Array<{ ProcessId?: number; CommandLine?: string | null }>;
    const rows = Array.isArray(parsed) ? parsed : [parsed];

    return rows
      .map((row): ProcessInfo | null => {
        const pid = Number.parseInt(String(row?.ProcessId ?? ''), 10);
        const command = row?.CommandLine?.trim();
        if (!Number.isFinite(pid) || !command) {
          return null;
        }

        return { pid, command };
      })
      .filter((row): row is ProcessInfo => Boolean(row));
  } catch {
    return [];
  }
}

function matchesProvider(provider: ProviderName, url: string): boolean {
  return matchesHosts(PROVIDER_CONFIG[provider].pageHosts, url);
}

function matchesAuthHost(provider: ProviderName, url: string): boolean {
  return matchesHosts(PROVIDER_CONFIG[provider].authHosts, url);
}

function matchesHosts(hosts: string[], url: string): boolean {
  try {
    const parsed = new URL(url);
    return hosts.some(host => parsed.hostname.includes(host));
  } catch {
    return false;
  }
}

export function delay(ms: number) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

export async function waitForPageCondition(
  page: Page,
  predicate: () => Promise<boolean>,
  timeoutMs: number,
): Promise<boolean> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      if (await predicate()) {
        return true;
      }
    } catch {
      // navigation in progress
    }

    await delay(250);
  }

  return false;
}

export async function waitForPageText(page: Page, expected: string[], timeoutMs: number): Promise<void> {
  const matched = await waitForPageCondition(page, async () => page.evaluate((candidates) => {
    const text = (document.body?.innerText ?? '').toLowerCase();
    return candidates.some(candidate => text.includes(candidate.toLowerCase()));
  }, expected), timeoutMs);

  if (!matched) {
    throw new Error(`Timed out waiting for: ${expected[0]}`);
  }
}
