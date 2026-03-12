import type { BrowserWindow } from 'electron';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import type { ElementHandle, Page } from 'puppeteer-core';
import { IPC } from '../shared/ipc-channels';
import type {
  AutomationProgressEvent,
  ClaudeConnectionStatus,
  MigrationPlan,
  PlannedFile,
} from '../shared/types';
import { buildClaudeSeedChat } from '../shared/services/claude-seed-chat';
import { BrowserCoordinator, delay, waitForPageCondition } from './browser-coordinator';
import { assessClaudeConnection, type ClaudeConnectionProbe } from './provider-logic';

const UI_TIMEOUT_MS = 15_000;
const UPLOAD_TIMEOUT_MS = 90_000;

interface StagedPlanFiles {
  rootDir: string;
  filesByProjectId: Map<string, StagedProjectFile[]>;
}

interface StagedProjectFile {
  file: PlannedFile;
  path: string;
}

export class AutomatorBridge {
  private readonly coordinator: BrowserCoordinator;
  private readonly mainWindow: BrowserWindow;

  constructor(coordinator: BrowserCoordinator, mainWindow: BrowserWindow) {
    this.coordinator = coordinator;
    this.mainWindow = mainWindow;
  }

  async checkConnection(): Promise<ClaudeConnectionStatus> {
    try {
      const page = await this.coordinator.getExistingProviderPage('claude');
      if (!page) {
        return { connected: false, note: 'Open the Claude popup to connect' };
      }
      const probe = await page.evaluate(() => {
        try {
          const url = window.location.href;
          const text = (document.body?.innerText ?? '').toLowerCase();
          const hasAppContent = Boolean(
            document.querySelector('[data-testid="chat-input"]') ||
            document.querySelector('button[aria-label="Send"]') ||
            document.querySelector('button[data-testid="create-project-button"]') ||
            document.querySelector('a[href="/projects"]') ||
            document.querySelector('a[href^="/project/"]') ||
            document.querySelector('main [contenteditable="true"]')
          );

          return { url, text, hasAppContent };
        } catch (error) {
          return {
            error: error instanceof Error ? error.message : 'Check failed',
          };
        }
      });
      const result = assessClaudeConnection(probe as ClaudeConnectionProbe);

      if (result.connected) {
        this.mainWindow.webContents.send(IPC.PROVIDER_STATE, {
          provider: 'claude',
          status: 'ready',
          detail: result.note ?? 'Claude popup ready',
          canResume: false,
          canTakeOver: false,
        });
      } else {
        this.mainWindow.webContents.send(IPC.PROVIDER_STATE, {
          provider: 'claude',
          status: 'auth-required',
          detail: result.error ?? 'Sign in to Claude in the popup window',
          canResume: false,
          canTakeOver: false,
        });
      }

      return result as ClaudeConnectionStatus;
    } catch (err) {
      const error = err instanceof Error ? err.message : 'Failed to check Claude connection';
      this.mainWindow.webContents.send(IPC.PROVIDER_STATE, {
        provider: 'claude',
        status: 'attention-required',
        detail: error,
        canResume: false,
        canTakeOver: false,
      });
      return { connected: false, error };
    }
  }

  async startAutomation(plan: MigrationPlan): Promise<void> {
    const staged = await stagePlanFiles(plan);

    try {
      await this.coordinator.withSoftLock(
        'claude',
        'DumpGPT is creating Claude projects and uploading your archive files.',
        async (page) => {
          for (let index = 0; index < plan.projects.length; index += 1) {
            const project = plan.projects[index];
            const stepId = `project-${project.id}`;
            const stagedFiles = staged.filesByProjectId.get(project.id) ?? [];

            try {
              this.emitProgress(stepId, 'in-progress', 0.05, `Creating project ${index + 1} of ${plan.projects.length}`);
              await this.coordinator.waitForUserTakeover('claude');
              await this.openProjectEditor(page);

              this.emitProgress(stepId, 'in-progress', 0.15, `Naming project: ${project.name}`);
              await this.coordinator.updateLockMessage('claude', `Creating Claude project: ${project.name}`);
              await fillField(page, [
                'input[name="name"]',
                'input[placeholder*="project" i]',
                'input[aria-label*="name" i]',
              ], project.name, 'project name field');

              this.emitProgress(stepId, 'in-progress', 0.25, 'Applying project description');
              await fillField(page, [
                'textarea[name="description"]',
                'textarea[placeholder*="description" i]',
              ], project.description, 'project description field', true);

              await clickElementByText(page, ['Create project', 'Create Project', 'Create'], [
                'button[type="submit"]',
                'button',
                '[role="button"]',
              ], UI_TIMEOUT_MS);
              await waitForClaudeProjectReady(page);
              await stabilizeClaudeProjectPage(page);
              const projectUrl = page.url();
              await this.coordinator.waitForUserTakeover('claude');

              if (project.customInstructions) {
                this.emitProgress(stepId, 'in-progress', 0.35, 'Applying project instructions');
                await ensureClaudeInstructionsEditor(page);
                await fillField(page, [
                  'textarea[data-testid="custom-instructions-textarea"]',
                  'textarea[aria-label*="set project instructions" i]',
                  'textarea[data-testid="project-instructions"]',
                  'textarea[placeholder*="instruction" i]',
                  'textarea',
                ], project.customInstructions, 'project instructions field', true);
                await clickElementByText(page, ['Save instructions', 'Save'], ['button[type="submit"]', 'button', '[role="button"]'], 5000, true);
                await delay(1000);
              }

              const conversationFiles = stagedFiles.filter(item => item.file.type === 'conversation-archive');
              const totalProjectUnits = Math.max(stagedFiles.length + conversationFiles.length, 1);
              let completedUnits = 0;

              for (let fileIndex = 0; fileIndex < stagedFiles.length; fileIndex += 1) {
                const stagedFile = stagedFiles[fileIndex];
                const filePath = stagedFile.path;
                this.emitProgress(
                  stepId,
                  'in-progress',
                  projectProgress(completedUnits, totalProjectUnits),
                  `Uploading ${fileIndex + 1} of ${stagedFiles.length}: ${basename(filePath)}`,
                );
                await this.coordinator.updateLockMessage('claude', `Uploading ${basename(filePath)} to ${project.name}`);
                await this.coordinator.waitForUserTakeover('claude');
                await uploadClaudeFile(page, filePath);
                completedUnits += 1;
              }

              for (let chatIndex = 0; chatIndex < conversationFiles.length; chatIndex += 1) {
                const stagedFile = conversationFiles[chatIndex];
                const seedChat = buildClaudeSeedChat(stagedFile.file);
                if (!seedChat) {
                  completedUnits += 1;
                  continue;
                }

                this.emitProgress(
                  stepId,
                  'in-progress',
                  projectProgress(completedUnits, totalProjectUnits),
                  `Creating imported chat ${chatIndex + 1} of ${conversationFiles.length}: ${seedChat.title}`,
                );
                await this.coordinator.updateLockMessage('claude', `Creating imported chat for ${seedChat.title}`);
                await this.coordinator.waitForUserTakeover('claude');
                await seedClaudeConversationChat(page, projectUrl, seedChat.prompt);
                completedUnits += 1;
              }

              this.emitProgress(stepId, 'completed', 1, `Created project: ${project.name}`);
            } catch (error) {
              console.error('[DumpGPT][Claude] Project automation failed', {
                projectName: project.name,
                error: error instanceof Error ? error.message : 'Project creation failed',
              });
              this.emitProgress(
                stepId,
                'failed',
                1,
                `Failed: ${error instanceof Error ? error.message : 'Project creation failed'}`,
              );
            }
          }

          if (plan.memoryImport.sourceItems.length > 0) {
            try {
              this.emitProgress('memory-import', 'in-progress', 0.1, 'Importing Claude memory');
              await this.importMemory(plan.memoryImport.memoryText);
              this.emitProgress('memory-import', 'completed', 1, 'Memory imported');
            } catch (error) {
              console.error('[DumpGPT][Claude] Memory import failed', {
                error: error instanceof Error ? error.message : 'Memory import failed',
              });
              this.emitProgress(
                'memory-import',
                'failed',
                1,
                `Failed: ${error instanceof Error ? error.message : 'Memory import failed'}`,
              );
            }
          }
        },
      );
    } finally {
      await rm(staged.rootDir, { recursive: true, force: true });
    }
  }

  async importMemory(text: string): Promise<void> {
    const page = await this.coordinator.ensureProviderPage('claude');
    await this.coordinator.updateLockMessage('claude', 'Importing memory into Claude');
    await page.goto('https://claude.ai/settings/capabilities?open_memory_import=true', { waitUntil: 'domcontentloaded' });
    await fillField(page, [
      'textarea[data-testid="memory-import"]',
      'textarea[placeholder*="memory" i]',
      'textarea',
    ], text, 'memory import textarea');
    await clickClaudeMemoryImportButton(page);
    await waitForClaudeMemoryImport(page);
  }

  private async openProjectEditor(page: Page): Promise<void> {
    await page.goto('https://claude.ai/projects/create', { waitUntil: 'domcontentloaded' });
    await delay(1000);
    await waitForField(page, ['input[name="name"]', 'input[placeholder*="project" i]'], UI_TIMEOUT_MS);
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

async function stagePlanFiles(plan: MigrationPlan): Promise<StagedPlanFiles> {
  const rootDir = await mkdtemp(join(tmpdir(), `dumpgpt-claude-${plan.id}-`));
  const filesByProjectId = new Map<string, StagedProjectFile[]>();

  for (const project of plan.projects) {
    const projectDir = join(rootDir, sanitizePathSegment(project.name));
    await mkdir(projectDir, { recursive: true });
    const stagedFiles: StagedProjectFile[] = [];

    for (const file of project.files) {
      const filePath = join(projectDir, sanitizePathSegment(file.name));
      await writePlannedFile(filePath, file);
      stagedFiles.push({ file, path: filePath });
    }

    filesByProjectId.set(project.id, stagedFiles);
  }

  return { rootDir, filesByProjectId };
}

async function uploadClaudeFile(page: Page, filePath: string): Promise<void> {
  let projectInput = await waitForClaudeProjectFileInput(page, 3000);
  if (!projectInput) {
    await clickElementByText(
      page,
      ['Add files', 'Upload', 'Upload files'],
      [
        'button[data-testid="project-doc-uploader-dropdown-trigger"]',
        'button[aria-label="Add files"]',
        'button',
        '[role="button"]',
        'label',
      ],
      5000,
      true,
    );
    await delay(1000);
    projectInput = await waitForClaudeProjectFileInput(page, UI_TIMEOUT_MS);
  }

  if (!projectInput) {
    throw new Error('Could not find Claude project knowledge upload input');
  }

  try {
    await projectInput.uploadFile(filePath);
  } finally {
    await projectInput.dispose().catch(() => {});
  }

  await waitForProjectUpload(page, basename(filePath));
}

async function ensureClaudeInstructionsEditor(page: Page): Promise<void> {
  const editorPresent = await page.$(
    'textarea[data-testid="custom-instructions-textarea"], textarea[aria-label*="Set project instructions" i], textarea[data-testid="project-instructions"]',
  );
  if (editorPresent) {
    await editorPresent.dispose();
    return;
  }

  await clickElementByText(
    page,
    ['Edit Instructions', 'Add instructions', 'Set project instructions'],
    ['button', '[role="button"]'],
    5000,
    true,
  );

  await waitForField(page, [
    'textarea[data-testid="custom-instructions-textarea"]',
    'textarea[aria-label*="set project instructions" i]',
    'textarea[data-testid="project-instructions"]',
    'textarea[placeholder*="instruction" i]',
  ], UI_TIMEOUT_MS);
}

async function seedClaudeConversationChat(page: Page, projectUrl: string, prompt: string): Promise<void> {
  await page.goto(projectUrl, { waitUntil: 'domcontentloaded' });
  await delay(1500);
  await fillClaudeComposer(page, prompt);
  await clickSendMessage(page);
  await waitForClaudeSeedChat(page);
}

async function waitForProjectUpload(page: Page, fileName: string): Promise<void> {
  const matched = await waitForPageCondition(page, async () => page.evaluate((name) => {
    const isVisible = (element: Element | null): element is HTMLElement => {
      if (!(element instanceof HTMLElement)) return false;
      const style = window.getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      return style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0;
    };

    const containsNameOutsideComposer = Array.from(document.querySelectorAll('*')).some(element => {
      if (!isVisible(element)) {
        return false;
      }

      if (element.closest('[data-testid="chat-input-grid-container"]')) {
        return false;
      }

      const text = (element.textContent ?? '').replace(/\s+/g, ' ').trim();
      return text.includes(name);
    });

    return containsNameOutsideComposer;
  }, fileName), UPLOAD_TIMEOUT_MS);

  if (!matched) {
    throw new Error(`Claude did not attach ${fileName} to the project knowledge base`);
  }
}

async function fillClaudeComposer(page: Page, prompt: string): Promise<void> {
  const filled = await waitForPageCondition(page, async () => page.evaluate((nextPrompt) => {
    const editor = document.querySelector('[data-testid="chat-input"]');
    if (!(editor instanceof HTMLElement)) {
      return false;
    }

    editor.focus();
    editor.innerHTML = '';

    const blocks = nextPrompt.split('\n');
    for (const block of blocks) {
      const paragraph = document.createElement('p');
      if (block.length === 0) {
        paragraph.appendChild(document.createElement('br'));
      } else {
        paragraph.textContent = block;
      }
      editor.appendChild(paragraph);
    }

    editor.dispatchEvent(new InputEvent('input', {
      bubbles: true,
      data: nextPrompt,
      inputType: 'insertText',
    }));

    return (editor.textContent ?? '').trim().length > 0;
  }, prompt), UI_TIMEOUT_MS);

  if (!filled) {
    throw new Error('Could not populate the Claude chat composer');
  }
}

async function clickSendMessage(page: Page): Promise<void> {
  const clicked = await waitForPageCondition(page, async () => page.evaluate(() => {
    const button = document.querySelector('button[aria-label="Send message"]');
    if (!(button instanceof HTMLElement)) {
      return false;
    }

    button.click();
    return true;
  }), UI_TIMEOUT_MS);

  if (!clicked) {
    throw new Error('Could not send the imported Claude chat');
  }
}

async function waitForClaudeSeedChat(page: Page): Promise<void> {
  const chatOpened = await waitForPageCondition(page, async () => page.evaluate(() => {
    return window.location.pathname.startsWith('/chat/');
  }), UI_TIMEOUT_MS);
  if (!chatOpened) {
    throw new Error('Claude did not open the imported chat');
  }

  const settled = await waitForPageCondition(page, async () => page.evaluate(() => {
    const stopButton = document.querySelector('button[aria-label="Stop response"]');
    const chatInput = document.querySelector('[data-testid="chat-input"]');
    const placeholderVisible = Boolean(
      document.querySelector('[data-testid="chat-input"] p.is-empty')
      || document.querySelector('[data-testid="chat-input"] .is-editor-empty'),
    );

    return !stopButton
      && chatInput instanceof HTMLElement
      && (chatInput.textContent ?? '').trim().length === 0
      && placeholderVisible;
  }), UPLOAD_TIMEOUT_MS);

  if (!settled) {
    throw new Error('Claude did not finish creating the imported chat in time');
  }
}

async function clickClaudeMemoryImportButton(page: Page): Promise<void> {
  const clicked = await waitForPageCondition(page, async () => page.evaluate(() => {
    const isVisible = (element: Element | null): element is HTMLElement => {
      if (!(element instanceof HTMLElement)) return false;
      const style = window.getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      return style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0;
    };

    const buttons = Array.from(document.querySelectorAll('button'));
    const target = buttons.find(button => {
      if (!isVisible(button)) return false;
      if (button.disabled || button.getAttribute('aria-disabled') === 'true') return false;
      const text = (button.textContent ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
      return text === 'add to memory' || text === 'import';
    });

    if (!(target instanceof HTMLButtonElement)) {
      return false;
    }

    target.click();
    return true;
  }), UI_TIMEOUT_MS);

  if (!clicked) {
    throw new Error('Could not click Claude "Add to memory"');
  }
}

async function waitForClaudeMemoryImport(page: Page): Promise<void> {
  const completed = await waitForPageCondition(page, async () => page.evaluate(() => {
    const modalStillOpen = Array.from(document.querySelectorAll('button'))
      .some(button => (button.textContent ?? '').replace(/\s+/g, ' ').trim().toLowerCase() === 'add to memory');
    return !modalStillOpen;
  }), UPLOAD_TIMEOUT_MS);

  if (!completed) {
    throw new Error('Claude memory import did not complete');
  }
}

async function fillField(
  page: Page,
  selectors: string[],
  value: string,
  description: string,
  optional = false,
): Promise<void> {
  const filled = await waitForPageCondition(page, async () => page.evaluate(({ selectorList, nextValue }) => {
    const isVisible = (element: Element | null): element is HTMLElement => {
      if (!(element instanceof HTMLElement)) return false;
      const style = window.getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      return style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0;
    };

    const setValue = (element: HTMLElement, valueToSet: string) => {
      if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
        const prototype = element instanceof HTMLTextAreaElement
          ? window.HTMLTextAreaElement.prototype
          : window.HTMLInputElement.prototype;
        const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set;
        if (setter) {
          setter.call(element, valueToSet);
        } else {
          element.value = valueToSet;
        }
      } else if (element.isContentEditable || element.getAttribute('role') === 'textbox') {
        element.textContent = valueToSet;
      } else {
        return;
      }

      element.dispatchEvent(new Event('input', { bubbles: true }));
      element.dispatchEvent(new Event('change', { bubbles: true }));
    };

    for (const selector of selectorList) {
      try {
        const nodes = Array.from(document.querySelectorAll(selector));
        const match = nodes.find(node => isVisible(node));
        if (match instanceof HTMLElement) {
          match.focus();
          setValue(match, nextValue);
          return true;
        }
      } catch {
        // ignore invalid selector
      }
    }

    return false;
  }, { selectorList: selectors, nextValue: value }), UI_TIMEOUT_MS);

  if (!filled && !optional) {
    throw new Error(`Could not find ${description}`);
  }
}

async function waitForField(page: Page, selectors: string[], timeoutMs: number): Promise<void> {
  const found = await waitForPageCondition(page, async () => page.evaluate((selectorList) => {
    return selectorList.some(selector => {
      try {
        return Boolean(document.querySelector(selector));
      } catch {
        return false;
      }
    });
  }, selectors), timeoutMs);

  if (!found) {
    throw new Error('Claude project editor did not become ready');
  }
}

async function waitForClaudeProjectReady(page: Page): Promise<void> {
  const ready = await waitForPageCondition(page, async () => page.evaluate(() => {
    return window.location.pathname.includes('/project/')
      || Boolean(document.querySelector('button[aria-label="Edit Instructions"]'))
      || Boolean(document.querySelector('button[aria-label="Add files"]'))
      || (document.body?.innerText ?? '').includes('Files');
  }), UI_TIMEOUT_MS);

  if (!ready) {
    await delay(1500);
  }
}

async function stabilizeClaudeProjectPage(page: Page): Promise<void> {
  const url = page.url();
  if (!url.includes('/project/')) {
    return;
  }

  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await delay(2500);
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
      try {
        await handle.evaluate(element => {
          if (element instanceof HTMLElement) {
            element.scrollIntoView({ block: 'center' });
            element.click();
          }
        });
        await handle.dispose();
        return true;
      } catch {
        await handle.dispose();
      }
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

async function waitForClaudeProjectFileInput(page: Page, timeoutMs: number): Promise<ElementHandle<HTMLInputElement> | null> {
  const matched = await waitForPageCondition(page, async () => {
    const handles = await page.$$('input[type="file"]');
    try {
      for (const handle of handles) {
        const meta = await handle.evaluate(element => ({
          dataTestId: element.getAttribute('data-testid') ?? '',
          ariaLabel: element.getAttribute('aria-label') ?? '',
        }));

        if (
          meta.dataTestId === 'project-doc-upload' ||
          meta.ariaLabel.toLowerCase().includes('project documents')
        ) {
          return true;
        }
      }

      return false;
    } finally {
      await Promise.all(handles.map(handle => handle.dispose().catch(() => {})));
    }
  }, timeoutMs);

  if (!matched) {
    return null;
  }

  const handles = await page.$$('input[type="file"]');
  for (const handle of handles) {
    const meta = await handle.evaluate(element => ({
      dataTestId: element.getAttribute('data-testid') ?? '',
      ariaLabel: element.getAttribute('aria-label') ?? '',
    }));

    if (
      meta.dataTestId === 'project-doc-upload' ||
      meta.ariaLabel.toLowerCase().includes('project documents')
    ) {
      return handle as ElementHandle<HTMLInputElement>;
    }

    await handle.dispose().catch(() => {});
  }

  return null;
}

function projectProgress(completedUnits: number, totalUnits: number): number {
  const clampedUnits = Math.max(totalUnits, 1);
  return Math.min(0.92, 0.45 + (completedUnits / clampedUnits) * 0.47);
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
