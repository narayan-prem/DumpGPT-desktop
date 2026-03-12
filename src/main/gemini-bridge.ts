import type { BrowserWindow } from 'electron';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import type { CDPSession, ElementHandle, Page } from 'puppeteer-core';
import { IPC } from '../shared/ipc-channels';
import type {
  AutomationProgressEvent,
  GeminiConnectionStatus,
  MigrationPlan,
  PlannedFile,
  PlannedProject,
} from '../shared/types';
import { buildGemInstructions } from '../shared/services/gemini-instructions';
import { BrowserCoordinator, delay, waitForPageCondition } from './browser-coordinator';
import { findDeepFileInputNodeId, type DeepDomNode } from './provider-logic';

const GEMINI_HOME_URL = 'https://gemini.google.com/app';
const GEMINI_GEMS_URL = 'https://gemini.google.com/gems/view';
const GEMINI_GEM_CREATE_URL = 'https://gemini.google.com/gems/create';
const UI_TIMEOUT_MS = 15_000;
const UPLOAD_TIMEOUT_MS = 90_000;

interface GeminiPageState {
  loggedIn: boolean;
  message?: string;
}

interface StagedPlanFiles {
  rootDir: string;
  filesByProjectId: Map<string, string[]>;
}

export class GeminiBridge {
  private readonly coordinator: BrowserCoordinator;
  private readonly mainWindow: BrowserWindow;

  constructor(coordinator: BrowserCoordinator, mainWindow: BrowserWindow) {
    this.coordinator = coordinator;
    this.mainWindow = mainWindow;
  }

  async showBrowser(): Promise<void> {
    const page = await this.coordinator.showProvider('gemini', GEMINI_HOME_URL);
    await page.bringToFront();
  }

  async checkConnection(): Promise<GeminiConnectionStatus> {
    try {
      const page = await this.coordinator.getExistingProviderPage('gemini', GEMINI_HOME_URL);
      if (!page) {
        return {
          connected: false,
          note: 'Open the Gemini popup to connect',
        };
      }
      const state = await inspectPageState(page);

      if (!state.loggedIn) {
        this.mainWindow.webContents.send(IPC.PROVIDER_STATE, {
          provider: 'gemini',
          status: 'auth-required',
          detail: state.message ?? 'Sign in to Gemini in the popup window',
          canResume: false,
          canTakeOver: false,
        });
        return {
          connected: false,
          note: 'Dedicated Gemini popup ready. Sign in there.',
          error: state.message ?? 'Please sign in to Gemini in the popup window',
        };
      }

      this.mainWindow.webContents.send(IPC.PROVIDER_STATE, {
        provider: 'gemini',
        status: 'ready',
        detail: 'Gemini popup ready',
        canResume: false,
        canTakeOver: false,
      });

      return {
        connected: true,
        note: 'Gemini popup ready',
      };
    } catch (err) {
      const error = err instanceof Error ? err.message : 'Failed to start Gemini popup';
      this.mainWindow.webContents.send(IPC.PROVIDER_STATE, {
        provider: 'gemini',
        status: 'attention-required',
        detail: error,
        canResume: false,
        canTakeOver: false,
      });
      return {
        connected: false,
        error,
      };
    }
  }

  async startAutomation(plan: MigrationPlan): Promise<void> {
    const staged = await stagePlanFiles(plan);

    try {
      await this.coordinator.withSoftLock(
        'gemini',
        'DumpGPT is creating Gemini Gems and uploading your archive files.',
        async (page) => {
          await page.goto(GEMINI_GEMS_URL, { waitUntil: 'domcontentloaded' });

          for (let index = 0; index < plan.projects.length; index += 1) {
            const project = plan.projects[index];
            const stepId = `project-${project.id}`;
            const filePaths = staged.filesByProjectId.get(project.id) ?? [];

            try {
              this.emitProgress(stepId, 'in-progress', 0.05, `Opening Gem editor ${index + 1} of ${plan.projects.length}`);
              await this.coordinator.waitForUserTakeover('gemini');
              await createGem(page, project, filePaths, plan.memoryImport.memoryText, this.coordinator, this.emitProgress.bind(this));
              this.emitProgress(stepId, 'completed', 1, `Created Gem: ${project.name}`);
            } catch (err) {
              const message = err instanceof Error ? err.message : 'Gem creation failed';
              this.emitProgress(stepId, 'failed', 1, `Failed: ${message}`);
            }
          }

          if (plan.memoryImport.sourceItems.length > 0) {
            this.emitProgress(
              'memory-import',
              'skipped',
              1,
              'Gemini has no separate memory import. Personalization was folded into each Gem instruction set.',
            );
          }
        },
      );
    } finally {
      await rm(staged.rootDir, { recursive: true, force: true });
    }
  }

  private emitProgress(
    step: string,
    status: AutomationProgressEvent['status'],
    progress: number,
    detail: string,
  ) {
    const event: AutomationProgressEvent = { step, status, progress, detail };
    this.mainWindow.webContents.send(IPC.AUTOMATE_PROGRESS, event);
  }
}

async function createGem(
  page: Page,
  project: PlannedProject,
  filePaths: string[],
  memoryText: string,
  coordinator: BrowserCoordinator,
  emitProgress: (step: string, status: AutomationProgressEvent['status'], progress: number, detail: string) => void,
): Promise<void> {
  const stepId = `project-${project.id}`;
  await openGemEditor(page);

  emitProgress(stepId, 'in-progress', 0.15, `Naming Gem: ${project.name}`);
  await coordinator.updateLockMessage('gemini', `Creating Gem: ${project.name}`);
  await fillGemPlainTextField(
    page,
    'input[aria-label="Input for a Gem name"], #gem-name-input',
    project.name,
    'Gem name field',
  );

  emitProgress(stepId, 'in-progress', 0.25, 'Applying Gem description');
  await fillGemPlainTextField(
    page,
    'textarea[data-test-id="description-input-field"], #gem-description-input, textarea[placeholder*="describe your gem" i]',
    project.description,
    'Gem description field',
  );

  const instructions = buildGemInstructions(project, memoryText);
  emitProgress(stepId, 'in-progress', 0.4, 'Applying Gem instructions');
  await fillGemInstructionsField(page, instructions);

  if (filePaths.length > 0) {
    emitProgress(stepId, 'in-progress', 0.6, `Uploading ${filePaths.length} knowledge file(s)`);
    await coordinator.updateLockMessage('gemini', `Uploading ${filePaths.length} file(s) to ${project.name}`);
    await uploadFiles(page, filePaths, coordinator);
    emitProgress(stepId, 'in-progress', 0.85, 'Finishing uploads');
    await waitForGemUploadsToSettle(page, filePaths, UPLOAD_TIMEOUT_MS);
  }

  emitProgress(stepId, 'in-progress', 0.95, 'Saving Gem');
  await clickElementByText(page, ['Save Gem', 'Save', 'Create', 'Done'], ['button', '[role="button"]'], UI_TIMEOUT_MS);
  await delay(3000);
}

async function uploadFiles(page: Page, filePaths: string[], coordinator: BrowserCoordinator): Promise<void> {
  await coordinator.restoreWindow('gemini');
  await page.bringToFront().catch(() => {});
  await revealGemKnowledgeSection(page);

  const directInput = await waitForFileInput(page, 3000);
  if (directInput) {
    await directInput.uploadFile(...filePaths);
    return;
  }

  await dismissGeminiTips(page);

  if (await uploadFilesThroughInterceptedChooser(page, filePaths)) {
    return;
  }

  await clickGeminiUploadTrigger(page);

  const menuOpened = await waitForPageCondition(page, async () => page.evaluate(() =>
    document.querySelector('button[role="menuitem"][aria-label^="Upload files"]') instanceof HTMLElement,
  ), 5000);

  if (!menuOpened) {
    throw new Error('Could not open Gemini upload menu');
  }

  await clickGeminiUploadMenuItem(page);

  if (await uploadFilesThroughDeepInput(page, filePaths, 5_000)) {
    return;
  }

  const fallbackInput = await waitForFileInput(page, 5_000);
  if (fallbackInput) {
    await fallbackInput.uploadFile(...filePaths);
    return;
  }

  await coordinator.pauseForUser(
    'gemini',
    'Gemini opened a native file chooser. Select the staged files in the popup, wait for them to finish uploading, then click Resume in DumpGPT.',
  );
  await coordinator.waitIfPaused('gemini');
}

async function uploadFilesThroughDeepInput(page: Page, filePaths: string[], timeoutMs = 1_000): Promise<boolean> {
  const session = await page.target().createCDPSession();
  const started = Date.now();

  try {
    while (Date.now() - started < timeoutMs) {
      const document = await session.send('DOM.getDocument', { depth: -1, pierce: true }) as { root: DeepDomNode };
      const nodeId = findDeepFileInputNodeId(document.root);

      if (nodeId) {
        await session.send('DOM.setFileInputFiles', { nodeId, files: filePaths });
        return true;
      }

      await delay(250);
    }

    return false;
  } finally {
    await session.detach().catch(() => {});
  }
}

async function uploadFilesThroughInterceptedChooser(page: Page, filePaths: string[]): Promise<boolean> {
  const session = await page.target().createCDPSession();
  await session.send('Page.enable');
  await session.send('DOM.enable');
  await session.send('Page.setInterceptFileChooserDialog', { enabled: true });

  try {
    const chooserEvent = waitForFileChooserEvent(session, 5_000);
    await clickGeminiUploadTrigger(page);
    await clickGeminiUploadMenuItem(page);
    const chooser = await chooserEvent;

    if (chooser?.backendNodeId) {
      await session.send('DOM.setFileInputFiles', {
        backendNodeId: chooser.backendNodeId,
        files: filePaths,
      });

      return true;
    }

    if (await uploadFilesThroughDeepInput(page, filePaths, 5_000)) {
      return true;
    }

    const fallbackInput = await waitForFileInput(page, 5_000);
    if (fallbackInput) {
      await fallbackInput.uploadFile(...filePaths);
      return true;
    }

    return false;
  } catch {
    return false;
  } finally {
    await session.send('Page.setInterceptFileChooserDialog', { enabled: false }).catch(() => {});
    await session.detach().catch(() => {});
  }
}

async function waitForFileChooserEvent(
  session: CDPSession,
  timeoutMs: number,
): Promise<{ backendNodeId?: number } | null> {
  return await new Promise((resolve) => {
    const timeout = setTimeout(() => {
      session.off('Page.fileChooserOpened', handleEvent);
      resolve(null);
    }, timeoutMs);

    const handleEvent = (event: { backendNodeId?: number }) => {
      clearTimeout(timeout);
      session.off('Page.fileChooserOpened', handleEvent);
      resolve(event);
    };

    session.on('Page.fileChooserOpened', handleEvent);
  });
}

async function dismissGeminiTips(page: Page): Promise<void> {
  await page.evaluate(() => {
    const button = Array.from(document.querySelectorAll('button')).find(candidate =>
      (candidate.textContent ?? '').replace(/\s+/g, ' ').trim().toLowerCase() === 'got it',
    );
    if (button instanceof HTMLElement) {
      button.click();
    }
  }).catch(() => {});
  await delay(250);
}

async function clickGeminiUploadTrigger(page: Page): Promise<void> {
  const clicked = await ensureGeminiUploadMenuOpen(page, UI_TIMEOUT_MS);

  if (!clicked) {
    throw new Error('Could not find Gemini upload trigger');
  }
}

async function clickGeminiUploadMenuItem(page: Page): Promise<void> {
  const clicked = await waitForPageCondition(page, async () => page.evaluate(() => {
    const normalize = (value: string | null | undefined) =>
      (value ?? '').replace(/\s+/g, ' ').trim().toLowerCase();

    const items = Array.from(document.querySelectorAll('button[role="menuitem"], [role="menuitem"]'));
    const item = items.find((candidate): candidate is HTMLElement => {
      if (!(candidate instanceof HTMLElement)) {
        return false;
      }

      const style = window.getComputedStyle(candidate);
      const rect = candidate.getBoundingClientRect();
      if (style.display === 'none' || style.visibility === 'hidden' || rect.width === 0 || rect.height === 0) {
        return false;
      }

      const text = normalize(candidate.textContent);
      const aria = normalize(candidate.getAttribute('aria-label'));
      return text.includes('upload files') || aria.includes('upload files');
    });

    if (!item) {
      return false;
    }

    item.scrollIntoView({ block: 'center' });
    item.click();
    return true;
  }), 5_000);

  if (!clicked) {
    throw new Error('Could not select Gemini "Upload files" menu item');
  }
}

async function ensureGeminiUploadMenuOpen(page: Page, timeoutMs: number): Promise<boolean> {
  const started = Date.now();

  while (Date.now() - started < timeoutMs) {
    const menuOpen = await page.evaluate(() =>
      document.querySelector('button[role="menuitem"][aria-label^="Upload files"]') instanceof HTMLElement,
    ).catch(() => false);
    if (menuOpen) {
      return true;
    }

    const clicked = await page.evaluate(() => {
      const button = document.querySelector('button[aria-label="Open upload file menu for Gem knowledge section"]');
      if (!(button instanceof HTMLElement)) {
        return false;
      }

      button.scrollIntoView({ block: 'center' });
      button.click();
      return true;
    }).catch(() => false);
    if (!clicked) {
      await delay(250);
      continue;
    }

    await delay(300);
  }

  return false;
}

async function revealGemKnowledgeSection(page: Page): Promise<void> {
  const revealed = await waitForPageCondition(page, async () => page.evaluate(() => {
    return document.querySelector('button[aria-label="Open upload file menu for Gem knowledge section"]') instanceof HTMLElement;
  }), 1_000);

  if (revealed) {
    return;
  }

  const started = Date.now();
  while (Date.now() - started < UI_TIMEOUT_MS) {
    await page.evaluate(() => {
      window.scrollBy(0, Math.max(window.innerHeight * 0.8, 320));
    }).catch(() => {});

    const visible = await page.evaluate(() =>
      document.querySelector('button[aria-label="Open upload file menu for Gem knowledge section"]') instanceof HTMLElement,
    ).catch(() => false);

    if (visible) {
      return;
    }

    await delay(250);
  }

  throw new Error('Could not reveal the Gemini knowledge section');
}

async function openGemEditor(page: Page): Promise<void> {
  await page.goto(GEMINI_GEM_CREATE_URL, { waitUntil: 'domcontentloaded' });

  await waitForEditableField(page, ['Name', 'Instructions'], UI_TIMEOUT_MS);
}

async function waitForGemUploadsToSettle(page: Page, filePaths: string[], timeoutMs: number): Promise<void> {
  const expectedNames = filePaths.map(path => basename(path).toLowerCase());
  const settled = await waitForPageCondition(page, async () => page.evaluate(({ names }) => {
    const body = (document.body?.innerText ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
    const fileNameVisible = names.some(name => body.includes(name));
    const inputHasFiles = Array.from(document.querySelectorAll('input[type="file"]')).some(candidate =>
      candidate instanceof HTMLInputElement && (candidate.files?.length ?? 0) > 0,
    );
    const saveReady = Array.from(document.querySelectorAll('button')).some(candidate => {
      if (!(candidate instanceof HTMLButtonElement)) {
        return false;
      }

      const label = `${candidate.textContent ?? ''} ${candidate.getAttribute('aria-label') ?? ''}`
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase();
      return label.includes('save') && !candidate.disabled;
    });

    return fileNameVisible || (inputHasFiles && saveReady);
  }, { names: expectedNames }), Math.min(timeoutMs, 15_000));

  if (!settled) {
    await delay(4_000);
    return;
  }

  await delay(1_500);
}

async function fillField(
  page: Page,
  options: {
    selectors: string[];
    labelTexts: string[];
    value: string;
    description: string;
  },
): Promise<void> {
  const filled = await waitForPageCondition(page, async () => page.evaluate(({ selectors, labelTexts, value }) => {
    const normalize = (input: string | null | undefined) =>
      (input ?? '').replace(/\s+/g, ' ').trim().toLowerCase();

    const isVisible = (element: Element | null): element is HTMLElement => {
      if (!(element instanceof HTMLElement)) return false;
      const style = window.getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      return style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0;
    };

    const isEditable = (element: Element | null): element is HTMLElement => {
      if (!(element instanceof HTMLElement)) return false;
      if (element instanceof HTMLTextAreaElement || element instanceof HTMLInputElement) return true;
      return element.isContentEditable || element.getAttribute('role') === 'textbox';
    };

    const setValue = (element: HTMLElement, nextValue: string) => {
      if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
        const prototype = element instanceof HTMLTextAreaElement
          ? window.HTMLTextAreaElement.prototype
          : window.HTMLInputElement.prototype;
        const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set;
        if (setter) {
          setter.call(element, nextValue);
        } else {
          element.value = nextValue;
        }
      } else if (element.isContentEditable || element.getAttribute('role') === 'textbox') {
        element.textContent = nextValue;
      } else {
        return;
      }

      element.dispatchEvent(new Event('input', { bubbles: true }));
      element.dispatchEvent(new Event('change', { bubbles: true }));
    };

    const findInSelectors = () => {
      for (const selector of selectors) {
        try {
          const nodes = Array.from(document.querySelectorAll(selector));
          const match = nodes.find(node => isEditable(node) && isVisible(node));
          if (match && isEditable(match)) {
            return match;
          }
        } catch {
          // invalid selector on this page
        }
      }
      return null;
    };

    const findByLabel = () => {
      const labels = Array.from(document.querySelectorAll('label, span, div, p, h1, h2, h3, h4'));
      const wanted = labelTexts.map(label => normalize(label));

      for (const label of labels) {
        const text = normalize(label.textContent);
        if (!text || !wanted.some(candidate => text.includes(candidate))) {
          continue;
        }

        const containers = [
          label.closest('section'),
          label.closest('form'),
          label.closest('article'),
          label.closest('div'),
          label.parentElement,
        ].filter((container): container is HTMLElement => container instanceof HTMLElement);

        for (const container of containers) {
          const field = Array.from(
            container.querySelectorAll('textarea, input, [contenteditable="true"], [role="textbox"]'),
          ).find(candidate => isEditable(candidate) && isVisible(candidate));

          if (field && isEditable(field)) {
            return field;
          }
        }
      }

      return null;
    };

    const field = findInSelectors() ?? findByLabel();
    if (!field || !isEditable(field)) {
      return false;
    }

    field.focus();
    setValue(field, value);
    return true;
  }, options), UI_TIMEOUT_MS);

  if (!filled) {
    throw new Error(`Could not find ${options.description}`);
  }
}

async function fillGemPlainTextField(
  page: Page,
  selector: string,
  value: string,
  description: string,
): Promise<void> {
  const handle = await page.waitForSelector(selector, { visible: true, timeout: UI_TIMEOUT_MS }).catch(() => null);

  if (!handle) {
    throw new Error(`Could not find ${description}`);
  }

  await handle.evaluate(element => {
    if (element instanceof HTMLElement) {
      element.scrollIntoView({ block: 'center' });
      element.focus();
    }
  }).catch(() => {});
  await handle.dispose();
  await delay(100);
  await page.evaluate(({ selector: targetSelector, nextValue }) => {
    const field = document.querySelector(targetSelector);
    if (!(field instanceof HTMLInputElement) && !(field instanceof HTMLTextAreaElement)) {
      return;
    }

    const prototype = field instanceof HTMLTextAreaElement
      ? window.HTMLTextAreaElement.prototype
      : window.HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set;
    if (setter) {
      setter.call(field, nextValue);
    } else {
      field.value = nextValue;
    }

    field.dispatchEvent(new Event('input', { bubbles: true }));
    field.dispatchEvent(new Event('change', { bubbles: true }));
  }, { selector, nextValue: value });

  const filled = await waitForPageCondition(page, async () => page.evaluate(({ selector, expected }) => {
    const field = document.querySelector(selector);
    if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) {
      return field.value.includes(expected);
    }
    return false;
  }, { selector, expected: value }), UI_TIMEOUT_MS);

  if (!filled) {
    throw new Error(`Could not fill ${description}`);
  }
}

async function fillGemInstructionsField(page: Page, value: string): Promise<void> {
  const selector = 'div[role="textbox"][aria-label="Enter a prompt for Gemini"][contenteditable="true"]';
  const handle = await getVisibleElementHandle(page, selector, UI_TIMEOUT_MS);

  if (!handle) {
    throw new Error('Could not find Gem instructions field');
  }

  await handle.evaluate(element => {
    if (element instanceof HTMLElement) {
      element.scrollIntoView({ block: 'center' });
      element.focus();
    }
  }).catch(() => {});
  await delay(100);

  await handle.evaluate((element, nextValue) => {
    if (!(element instanceof HTMLElement)) {
      return;
    }

    element.focus();
    element.replaceChildren(document.createTextNode(nextValue));
    element.dispatchEvent(new InputEvent('input', {
      bubbles: true,
      cancelable: true,
      data: nextValue,
      inputType: 'insertText',
    }));
    element.dispatchEvent(new Event('change', { bubbles: true }));
  }, value).catch(() => {});

  if (await visibleGemInstructionsMatch(page, value)) {
    await handle.dispose();
    return;
  }

  const session = await page.target().createCDPSession();
  await session.send('Input.insertText', { text: value }).catch(() => {});
  await session.detach().catch(() => {});

  const filled = await visibleGemInstructionsMatch(page, value);
  await handle.dispose();

  if (!filled) {
    throw new Error('Could not fill Gem instructions field');
  }
}

async function waitForEditableField(page: Page, labels: string[], timeoutMs: number): Promise<void> {
  const matched = await waitForPageCondition(page, async () => page.evaluate((candidates) => {
    const normalize = (input: string | null | undefined) =>
      (input ?? '').replace(/\s+/g, ' ').trim().toLowerCase();

    const text = normalize(document.body?.innerText);
    return candidates.some(candidate => text.includes(normalize(candidate)));
  }, labels), timeoutMs);

  if (!matched) {
    throw new Error('Gem editor did not become ready');
  }
}

async function getVisibleElementHandle(
  page: Page,
  selector: string,
  timeoutMs: number,
): Promise<ElementHandle<HTMLElement> | null> {
  const started = Date.now();

  while (Date.now() - started < timeoutMs) {
    const handles = await page.$$(selector);

    for (const handle of handles) {
      const visible = await handle.evaluate(element => {
        if (!(element instanceof HTMLElement)) {
          return false;
        }

        const style = window.getComputedStyle(element);
        const rect = element.getBoundingClientRect();
        return style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0;
      }).catch(() => false);

      if (visible) {
        return handle as ElementHandle<HTMLElement>;
      }

      await handle.dispose().catch(() => {});
    }

    await delay(250);
  }

  return null;
}

async function visibleGemInstructionsMatch(page: Page, expected: string): Promise<boolean> {
  const prefix = expected.replace(/\s+/g, ' ').trim().slice(0, 32);
  return await waitForPageCondition(page, async () => page.evaluate((matchPrefix) => {
    const candidates = Array.from(
      document.querySelectorAll('div[role="textbox"][aria-label="Enter a prompt for Gemini"][contenteditable="true"]'),
    );

    return candidates.some(candidate => {
      if (!(candidate instanceof HTMLElement)) {
        return false;
      }

      const style = window.getComputedStyle(candidate);
      const rect = candidate.getBoundingClientRect();
      if (style.display === 'none' || style.visibility === 'hidden' || rect.width === 0 || rect.height === 0) {
        return false;
      }

      const text = (candidate.textContent ?? '').replace(/\s+/g, ' ').trim();
      return text.includes(matchPrefix);
    });
  }, prefix), UI_TIMEOUT_MS);
}

async function clickElementByText(
  page: Page,
  texts: string[],
  selectors: string[],
  timeoutMs: number,
  optional = false,
): Promise<boolean> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const handle = await findElementByText(page, texts, selectors);
    if (handle) {
      await handle.evaluate(element => {
        if (!(element instanceof HTMLElement)) {
          return;
        }

        element.scrollIntoView({ block: 'center' });
        for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) {
          element.dispatchEvent(new MouseEvent(type, {
            bubbles: true,
            cancelable: true,
            view: window,
          }));
        }
      });
      await handle.dispose();
      return true;
    }

    await delay(250);
  }

  if (!optional) {
    throw new Error(`Could not find clickable text: ${texts[0]}`);
  }

  return false;
}

async function findElementByText(
  page: Page,
  texts: string[],
  selectors: string[],
): Promise<ElementHandle<HTMLElement> | null> {
  const wanted = texts.map(item => normalizeText(item));

  for (const selector of selectors) {
    const handles = await page.$$(selector);

    for (const handle of handles) {
      const matches = await handle.evaluate((element, candidates) => {
        if (!(element instanceof HTMLElement)) return false;
        const style = window.getComputedStyle(element);
        const rect = element.getBoundingClientRect();
        if (style.display === 'none' || style.visibility === 'hidden' || rect.width === 0 || rect.height === 0) {
          return false;
        }

        const text = (element.textContent ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
        const ariaLabel = (element.getAttribute('aria-label') ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
        return candidates.some(candidate =>
          (text.length > 0 && text.includes(candidate)) ||
          (ariaLabel.length > 0 && ariaLabel.includes(candidate)),
        );
      }, wanted);

      if (matches) {
        return handle as ElementHandle<HTMLElement>;
      }

      await handle.dispose();
    }
  }

  return null;
}

async function waitForFileInput(page: Page, timeoutMs: number): Promise<ElementHandle<HTMLInputElement> | null> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const handle = await page.$('input[type="file"]');
    if (handle) {
      return handle as ElementHandle<HTMLInputElement>;
    }
    await delay(250);
  }
  return null;
}

async function inspectPageState(page: Page): Promise<GeminiPageState> {
  const url = page.url();
  if (url.includes('accounts.google.com')) {
    return {
      loggedIn: false,
      message: 'Sign in to Gemini in the popup window',
    };
  }

  const result = await page.evaluate(() => {
    const text = document.body?.innerText ?? '';
    const title = document.title ?? '';
    const lowerText = text.toLowerCase();
    const lowerTitle = title.toLowerCase();

    if (lowerTitle.includes('sign in') || lowerTitle.includes('google accounts')) {
      return { loggedIn: false, message: 'Sign in to Gemini in the popup window' };
    }

    if (lowerText.includes('sign in') && !lowerText.includes('new chat') && !lowerText.includes('explore gems')) {
      return { loggedIn: false, message: 'Sign in to Gemini in the popup window' };
    }

    if (lowerText.includes('unsupported browser') || lowerText.includes('browser or app may not be secure')) {
      return { loggedIn: false, message: 'Gemini rejected this popup session. Reopen the Gemini popup and sign in again.' };
    }

    return { loggedIn: true };
  });

  return result;
}

async function stagePlanFiles(plan: MigrationPlan): Promise<StagedPlanFiles> {
  const rootDir = await mkdtemp(join(tmpdir(), `dumpgpt-gemini-${plan.id}-`));
  const filesByProjectId = new Map<string, string[]>();

  for (const project of plan.projects) {
    const projectDir = join(rootDir, sanitizePathSegment(project.name));
    await mkdir(projectDir, { recursive: true });
    const stagedPaths: string[] = [];

    for (const file of project.files) {
      const filePath = join(projectDir, sanitizePathSegment(file.name));
      await writePlannedFile(filePath, file);
      stagedPaths.push(filePath);
    }

    filesByProjectId.set(project.id, stagedPaths);
  }

  return { rootDir, filesByProjectId };
}

async function writePlannedFile(filePath: string, file: PlannedFile) {
  const content = typeof file.content === 'string'
    ? Buffer.from(file.content, 'utf8')
    : Buffer.from(file.content);
  await writeFile(filePath, content);
}

function sanitizePathSegment(value: string): string {
  return value
    .replace(/[<>:"/\\|?*]/g, '_')
    .replace(/\s+/g, '_')
    .replace(/_+/g, '_')
    .slice(0, 120);
}

function normalizeText(value: string) {
  return value.replace(/\s+/g, ' ').trim().toLowerCase();
}
