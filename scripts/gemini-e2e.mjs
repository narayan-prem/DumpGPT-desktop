import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, basename } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import puppeteer from 'puppeteer-core';
import { ConversationTransformer } from '../src/shared/services/conversation-transformer.ts';
import { TopicClassifier } from '../src/shared/services/topic-classifier.ts';
import { MemoryGenerator } from '../src/shared/services/memory-generator.ts';
import { ProjectPlanner } from '../src/shared/services/project-planner.ts';
import { buildSourceProjectContainers } from '../src/shared/services/source-projects.ts';
import { buildGemInstructions } from '../src/shared/services/gemini-instructions.ts';
import { GEMINI_LIMITS } from '../src/shared/types.ts';

const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const CHATGPT_HOME_URL = 'https://chatgpt.com/';
const GEMINI_HOME_URL = 'https://gemini.google.com/app';
const GEMINI_GEMS_URL = 'https://gemini.google.com/gems/view';
const GEMINI_GEM_CREATE_URL = 'https://gemini.google.com/gems/create';
const PAGE_SIZE = 100;
const UI_TIMEOUT_MS = 15000;
const AUTH_CAPTURE_TIMEOUT_MS = 8000;
const UPLOAD_TIMEOUT_MS = 90000;

const launches = [
  { name: 'chatgpt', port: 9441, profile: '/Users/narayan/Library/Application Support/dumpgpt-desktop/chatgpt-chrome-profile', url: CHATGPT_HOME_URL },
  { name: 'gemini', port: 9444, profile: '/Users/narayan/Library/Application Support/dumpgpt-desktop/gemini-chrome-profile', url: GEMINI_HOME_URL },
];

async function waitForDebugger(port) {
  const started = Date.now();
  while (Date.now() - started < 20000) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/version`);
      if (res.ok) return;
    } catch {}
    await delay(250);
  }
  throw new Error(`Debugger on port ${port} did not become ready`);
}

function normalizeSummary(input) {
  return {
    id: input.id,
    title: input.title,
    create_time: input.create_time ?? null,
    update_time: input.update_time ?? null,
    conversation_template_id: input.conversation_template_id ?? null,
    gizmo_id: input.gizmo_id ?? null,
    workspace_id: input.workspace_id ?? null,
    is_archived: input.is_archived ?? null,
    is_starred: input.is_starred ?? null,
  };
}

function dedupeConversationSummaries(summaries) {
  const byId = new Map();
  for (const summary of summaries) {
    if (!summary.id) continue;
    byId.set(summary.id, { ...byId.get(summary.id), ...summary });
  }
  return Array.from(byId.values());
}

function toTimestamp(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const numeric = Number(value);
    if (Number.isFinite(numeric)) return numeric;
    const parsed = Date.parse(value);
    if (!Number.isNaN(parsed)) return parsed / 1000;
  }
  return undefined;
}

function normalizeConversation(detail, summary) {
  return {
    id: detail.conversation_id ?? summary.id,
    title: detail.title ?? summary.title ?? 'Untitled conversation',
    create_time: toTimestamp(detail.create_time) ?? toTimestamp(summary.create_time) ?? 0,
    update_time: toTimestamp(detail.update_time) ?? toTimestamp(summary.update_time) ?? toTimestamp(detail.create_time) ?? 0,
    current_node: detail.current_node ?? '',
    mapping: detail.mapping ?? {},
    conversation_template_id: detail.conversation_template_id ?? summary.conversation_template_id ?? undefined,
    gizmo_id: detail.gizmo_id ?? summary.gizmo_id ?? undefined,
    workspace_id: detail.workspace_id ?? summary.workspace_id ?? undefined,
    is_archived: detail.is_archived ?? summary.is_archived ?? false,
    default_model_slug: detail.default_model_slug ?? undefined,
  };
}

function countVisibleMessages(conversation) {
  let total = 0;
  for (const node of Object.values(conversation.mapping)) {
    const role = node.message?.author?.role;
    if (role === 'user' || role === 'assistant') total += 1;
  }
  return total;
}

async function captureAuthHeader(page) {
  const cdp = await page.target().createCDPSession();
  await cdp.send('Network.enable');
  const headersByRequestId = new Map();
  let authorization = null;
  const handleExtraInfo = event => headersByRequestId.set(event.requestId, event.headers);
  const handleRequest = event => {
    if (authorization || !event.request.url.includes('/backend-api/')) return;
    const headers = headersByRequestId.get(event.requestId) ?? {};
    authorization = headers.authorization ?? headers.Authorization ?? null;
  };
  cdp.on('Network.requestWillBeSentExtraInfo', handleExtraInfo);
  cdp.on('Network.requestWillBeSent', handleRequest);
  try {
    await page.goto(CHATGPT_HOME_URL, { waitUntil: 'domcontentloaded' });
    const started = Date.now();
    while (!authorization && Date.now() - started < AUTH_CAPTURE_TIMEOUT_MS) {
      await page.evaluate(() => {
        const buttons = Array.from(document.querySelectorAll('button'));
        const toggle = buttons.find(button => {
          const text = (button.textContent ?? '').trim().toLowerCase();
          const label = (button.getAttribute('aria-label') ?? '').trim().toLowerCase();
          return text.includes('open sidebar') || label.includes('open sidebar');
        });
        if (toggle instanceof HTMLElement) toggle.click();
      }).catch(() => {});
      await delay(250);
    }
    if (!authorization) {
      throw new Error('Could not capture the ChatGPT session token');
    }
    return authorization;
  } finally {
    cdp.off('Network.requestWillBeSentExtraInfo', handleExtraInfo);
    cdp.off('Network.requestWillBeSent', handleRequest);
  }
}

async function fetchJson(page, path, authorization) {
  return page.evaluate(async ({ targetPath, authorization }) => {
    const response = await fetch(`https://chatgpt.com${targetPath}`, {
      credentials: 'include',
      headers: { authorization },
    });
    const text = await response.text();
    if (!response.ok) {
      throw new Error(`${targetPath}: ${response.status} ${text.slice(0, 200)}`);
    }
    return JSON.parse(text);
  }, { targetPath: path, authorization });
}

async function fetchConversationBucket(page, authorization, isArchived, isStarred) {
  const summaries = [];
  let offset = 0;
  let total = Number.POSITIVE_INFINITY;
  while (offset < total) {
    const params = new URLSearchParams({
      offset: String(offset),
      limit: String(PAGE_SIZE),
      order: 'updated',
      is_archived: String(isArchived),
      is_starred: String(isStarred),
    });
    const pageData = await fetchJson(page, `/backend-api/conversations?${params.toString()}`, authorization);
    total = pageData.total ?? summaries.length;
    const items = (pageData.items ?? []).map(normalizeSummary).filter(item => !!item.id);
    summaries.push(...items);
    if (items.length === 0) break;
    offset += items.length;
  }
  return summaries;
}

async function fetchPinnedSummaries(page, authorization) {
  const pinned = await fetchJson(page, '/backend-api/pins?limit=100', authorization).catch(() => []);
  return pinned.map(normalizeSummary).filter(item => !!item.id);
}

async function fetchAllGizmoConversationSummaries(page, authorization, gizmoId) {
  const summaries = [];
  let cursor = '0';
  const seenCursors = new Set();
  while (cursor) {
    if (seenCursors.has(cursor)) break;
    seenCursors.add(cursor);
    const response = await fetchJson(page, `/backend-api/gizmos/${gizmoId}/conversations?cursor=${encodeURIComponent(cursor)}`, authorization)
      .catch(() => ({ items: [], cursor: null }));
    const pageItems = (response.items ?? []).map(normalizeSummary).filter(item => !!item.id);
    summaries.push(...pageItems);
    if (pageItems.length === 0 || !response.cursor) break;
    cursor = response.cursor;
  }
  return dedupeConversationSummaries(summaries);
}

async function fetchGizmoProjects(page, authorization) {
  const projects = [];
  const allSummaries = [];
  let cursor = null;
  do {
    const params = new URLSearchParams({ owned_only: 'true', conversations_per_gizmo: '20' });
    if (cursor) params.set('cursor', cursor);
    const response = await fetchJson(page, `/backend-api/gizmos/snorlax/sidebar?${params.toString()}`, authorization)
      .catch(() => ({ items: [], cursor: null }));
    for (const item of response.items ?? []) {
      const gizmo = item.gizmo?.gizmo;
      const gizmoId = gizmo?.id;
      if (!gizmoId) continue;
      const projectName = gizmo.display?.name?.trim() || `ChatGPT Project ${gizmoId.slice(0, 8)}`;
      const conversationSummaries = await fetchAllGizmoConversationSummaries(page, authorization, gizmoId);
      if (conversationSummaries.length === 0) continue;
      allSummaries.push(...conversationSummaries);
      projects.push({
        id: `gizmo:${gizmoId}`,
        kind: 'gizmo',
        name: projectName,
        description: gizmo.display?.description?.trim() || undefined,
        customInstructions: gizmo.instructions?.trim() || undefined,
        conversationIds: conversationSummaries.map(conversation => conversation.id),
        conversationCount: conversationSummaries.length,
        externalId: gizmoId,
        sourceUrl: gizmo.short_url ? `https://chatgpt.com/g/${gizmo.short_url}/project` : undefined,
      });
    }
    cursor = response.cursor ?? null;
  } while (cursor);
  return { sourceProjects: projects, summaries: dedupeConversationSummaries(allSummaries) };
}

async function scrapeChatGPT(page) {
  const authorization = await captureAuthHeader(page);
  const [user, customInstructions, standardBuckets, pinnedSummaries, gizmoData] = await Promise.all([
    fetchJson(page, '/backend-api/me', authorization),
    fetchJson(page, '/backend-api/user_system_messages', authorization).catch(() => ({})),
    Promise.all([
      fetchConversationBucket(page, authorization, false, false),
      fetchConversationBucket(page, authorization, false, true),
      fetchConversationBucket(page, authorization, true, false),
      fetchConversationBucket(page, authorization, true, true),
    ]),
    fetchPinnedSummaries(page, authorization),
    fetchGizmoProjects(page, authorization),
  ]);
  const summaries = dedupeConversationSummaries([
    ...standardBuckets.flat(),
    ...pinnedSummaries,
    ...gizmoData.summaries,
  ]);
  const conversations = [];
  let messageCount = 0;
  for (let index = 0; index < summaries.length; index += 1) {
    const summary = summaries[index];
    console.log(`Fetching conversation ${index + 1}/${summaries.length}: ${summary.title ?? summary.id}`);
    const detail = await fetchJson(page, `/backend-api/conversation/${summary.id}`, authorization);
    const normalized = normalizeConversation(detail, summary);
    conversations.push(normalized);
    messageCount += countVisibleMessages(normalized);
  }
  return {
    conversations,
    user: user?.id ? { id: user.id, email: user.email ?? '', chatgpt_plus_user: user.chatgpt_plus_user ?? false } : undefined,
    customInstructions: customInstructions.about_user_message || customInstructions.about_model_message
      ? { aboutUser: customInstructions.about_user_message ?? '', responseStyle: customInstructions.about_model_message ?? '' }
      : undefined,
    messageCount,
    sourceProjects: buildSourceProjectContainers(conversations, gizmoData.sourceProjects),
  };
}

function processData(data) {
  const transformer = new ConversationTransformer();
  const classifier = new TopicClassifier();
  const memoryGen = new MemoryGenerator();
  const planner = new ProjectPlanner();
  const linearConversations = data.conversations.map(c => transformer.linearize(c));
  const topicGroups = classifier.classify(linearConversations);
  const sourceProjects = data.sourceProjects.length > 0 ? data.sourceProjects : buildSourceProjectContainers(data.conversations);
  const memoryImport = memoryGen.generate({
    customInstructions: data.customInstructions
      ? { aboutUser: data.customInstructions.aboutUser, responseStyle: data.customInstructions.responseStyle }
      : data.user?.custom_instructions
        ? {
            aboutUser: data.user.custom_instructions.about_user_message,
            responseStyle: data.user.custom_instructions.about_model_message,
          }
        : undefined,
    conversations: linearConversations,
  });
  return planner.buildPlan({ linearConversations, topicGroups, sourceProjects, transformer, memoryImport }, {
    maxFilesPerProject: GEMINI_LIMITS.MAX_FILES_PER_GEM,
    maxFileSizeBytes: GEMINI_LIMITS.MAX_FILE_SIZE_BYTES,
  });
}

async function waitForPageCondition(page, predicate, timeoutMs) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (await predicate()) return true;
    await delay(250);
  }
  return false;
}

async function fillField(page, { selectors, labelTexts, value, description }) {
  const filled = await waitForPageCondition(page, async () => page.evaluate(({ selectors, labelTexts, value }) => {
    const normalize = input => (input ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
    const isVisible = element => {
      if (!(element instanceof HTMLElement)) return false;
      const style = window.getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      return style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0;
    };
    const isEditable = element => {
      if (!(element instanceof HTMLElement)) return false;
      if (element instanceof HTMLTextAreaElement || element instanceof HTMLInputElement) return true;
      return element.isContentEditable || element.getAttribute('role') === 'textbox';
    };
    const setValue = (element, nextValue) => {
      if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
        const prototype = element instanceof HTMLTextAreaElement ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
        const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set;
        if (setter) setter.call(element, nextValue); else element.value = nextValue;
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
          if (match && isEditable(match)) return match;
        } catch {}
      }
      return null;
    };
    const findByLabel = () => {
      const labels = Array.from(document.querySelectorAll('label, span, div, p, h1, h2, h3, h4'));
      const wanted = labelTexts.map(label => normalize(label));
      for (const label of labels) {
        const text = normalize(label.textContent);
        if (!text || !wanted.some(candidate => text.includes(candidate))) continue;
        const containers = [label.closest('section'), label.closest('form'), label.closest('article'), label.closest('div'), label.parentElement]
          .filter(container => container instanceof HTMLElement);
        for (const container of containers) {
          const field = Array.from(container.querySelectorAll('textarea, input, [contenteditable="true"], [role="textbox"]'))
            .find(candidate => isEditable(candidate) && isVisible(candidate));
          if (field && isEditable(field)) return field;
        }
      }
      return null;
    };
    const field = findInSelectors() ?? findByLabel();
    if (!field || !isEditable(field)) return false;
    field.focus();
    setValue(field, value);
    return true;
  }, { selectors, labelTexts, value }), UI_TIMEOUT_MS);
  if (!filled) throw new Error(`Could not find ${description}`);
}

async function findElementByText(page, texts, selectors) {
  const wanted = texts.map(item => item.replace(/\s+/g, ' ').trim().toLowerCase());
  for (const selector of selectors) {
    const handles = await page.$$(selector);
    for (const handle of handles) {
      const matches = await handle.evaluate((element, candidates) => {
        if (!(element instanceof HTMLElement)) return false;
        const style = window.getComputedStyle(element);
        const rect = element.getBoundingClientRect();
        if (style.display === 'none' || style.visibility === 'hidden' || rect.width === 0 || rect.height === 0) return false;
        const text = (element.textContent ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
        const ariaLabel = (element.getAttribute('aria-label') ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
        return candidates.some(candidate => (text.length > 0 && text.includes(candidate)) || (ariaLabel.length > 0 && ariaLabel.includes(candidate)));
      }, wanted);
      if (matches) return handle;
      await handle.dispose();
    }
  }
  return null;
}

async function clickElementByText(page, texts, selectors, timeoutMs, optional = false) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const handle = await findElementByText(page, texts, selectors);
    if (handle) {
      await handle.evaluate(element => {
        if (!(element instanceof HTMLElement)) return;
        element.scrollIntoView({ block: 'center' });
        for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) {
          element.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window }));
        }
      });
      await handle.dispose();
      return true;
    }
    await delay(250);
  }
  if (!optional) throw new Error(`Could not find clickable text: ${texts[0]}`);
  return false;
}

async function waitForFileInput(page, timeoutMs) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const handle = await page.$('input[type="file"]');
    if (handle) return handle;
    await delay(250);
  }
  return null;
}

async function uploadFilesThroughDeepInput(page, filePaths, timeoutMs = 1000) {
  const session = await page.target().createCDPSession();
  const started = Date.now();
  try {
    while (Date.now() - started < timeoutMs) {
      const document = await session.send('DOM.getDocument', { depth: -1, pierce: true });
      let nodeId = null;
      const visit = node => {
        if (node.nodeName === 'INPUT') {
          const attrs = node.attributes ?? [];
          for (let index = 0; index < attrs.length; index += 2) {
            if (attrs[index] === 'type' && attrs[index + 1] === 'file') {
              nodeId = node.nodeId;
              return;
            }
          }
        }
        for (const child of node.children ?? []) {
          if (!nodeId) visit(child);
        }
        for (const child of node.shadowRoots ?? []) {
          if (!nodeId) visit(child);
        }
      };
      visit(document.root);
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

async function waitForFileChooserEvent(session, timeoutMs) {
  return await new Promise(resolve => {
    const timeout = setTimeout(() => {
      session.off('Page.fileChooserOpened', handleEvent);
      resolve(null);
    }, timeoutMs);
    const handleEvent = event => {
      clearTimeout(timeout);
      session.off('Page.fileChooserOpened', handleEvent);
      resolve(event);
    };
    session.on('Page.fileChooserOpened', handleEvent);
  });
}

async function dismissGeminiTips(page) {
  await page.evaluate(() => {
    const button = Array.from(document.querySelectorAll('button')).find(candidate =>
      (candidate.textContent ?? '').replace(/\s+/g, ' ').trim().toLowerCase() === 'got it'
    );
    if (button instanceof HTMLElement) button.click();
  }).catch(() => {});
  await delay(250);
}

async function clickGeminiUploadTrigger(page) {
  const clicked = await ensureGeminiUploadMenuOpen(page, UI_TIMEOUT_MS);
  if (!clicked) throw new Error('Could not find Gemini upload trigger');
}

async function clickGeminiUploadMenuItem(page) {
  const clicked = await waitForPageCondition(page, async () => page.evaluate(() => {
    const normalize = value => (value ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
    const item = Array.from(document.querySelectorAll('button[role="menuitem"], [role="menuitem"]')).find(candidate => {
      if (!(candidate instanceof HTMLElement)) return false;
      const style = window.getComputedStyle(candidate);
      const rect = candidate.getBoundingClientRect();
      if (style.display === 'none' || style.visibility === 'hidden' || rect.width === 0 || rect.height === 0) {
        return false;
      }
      const text = normalize(candidate.textContent);
      const aria = normalize(candidate.getAttribute('aria-label'));
      return text.includes('upload files') || aria.includes('upload files');
    });
    if (!(item instanceof HTMLElement)) return false;
    item.scrollIntoView({ block: 'center' });
    item.click();
    return true;
  }), 5000);
  if (!clicked) throw new Error('Could not select Gemini Upload files menu item');
}

async function uploadFilesThroughInterceptedChooser(page, filePaths) {
  const session = await page.target().createCDPSession();
  await session.send('Page.enable');
  await session.send('DOM.enable');
  await session.send('Page.setInterceptFileChooserDialog', { enabled: true });
  try {
    const chooserEvent = waitForFileChooserEvent(session, 5000);
    await clickGeminiUploadTrigger(page);
    await clickGeminiUploadMenuItem(page);
    const chooser = await chooserEvent;
    console.log('Chooser event:', JSON.stringify(chooser));
    if (chooser?.backendNodeId) {
      await session.send('DOM.setFileInputFiles', { backendNodeId: chooser.backendNodeId, files: filePaths });
      return true;
    }
    if (await uploadFilesThroughDeepInput(page, filePaths, 5000)) return true;
    const fallbackInput = await waitForFileInput(page, 5000);
    if (fallbackInput) {
      await fallbackInput.uploadFile(...filePaths);
      return true;
    }
    return false;
  } finally {
    await session.send('Page.setInterceptFileChooserDialog', { enabled: false }).catch(() => {});
    await session.detach().catch(() => {});
  }
}

async function uploadFiles(page, filePaths) {
  await restorePageWindow(page);
  await revealGemKnowledgeSection(page);

  const directInput = await waitForFileInput(page, 3000);
  if (directInput) {
    await directInput.uploadFile(...filePaths);
    return;
  }
  await dismissGeminiTips(page);
  if (await uploadFilesThroughInterceptedChooser(page, filePaths)) return;
  await clickGeminiUploadTrigger(page);
  const menuOpened = await waitForPageCondition(page, async () => page.evaluate(() => document.querySelector('button[role="menuitem"][aria-label^="Upload files"]') instanceof HTMLElement), 5000);
  if (!menuOpened) throw new Error('Could not open Gemini upload menu');
  await clickGeminiUploadMenuItem(page);
  if (await uploadFilesThroughDeepInput(page, filePaths, 5000)) return;
  const fallbackInput = await waitForFileInput(page, 5000);
  if (fallbackInput) {
    await fallbackInput.uploadFile(...filePaths);
    return;
  }
  throw new Error('Could not upload files through Gemini chooser interception');
}

async function ensureGeminiUploadMenuOpen(page, timeoutMs) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const menuOpen = await page.evaluate(() => document.querySelector('button[role=\"menuitem\"][aria-label^=\"Upload files\"]') instanceof HTMLElement).catch(() => false);
    if (menuOpen) return true;
    const clicked = await page.evaluate(() => {
      const button = document.querySelector('button[aria-label=\"Open upload file menu for Gem knowledge section\"]');
      if (!(button instanceof HTMLElement)) return false;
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

async function revealGemKnowledgeSection(page) {
  const revealed = await waitForPageCondition(page, async () => page.evaluate(() =>
    document.querySelector('button[aria-label=\"Open upload file menu for Gem knowledge section\"]') instanceof HTMLElement,
  ), 1000);
  if (revealed) return;
  const started = Date.now();
  while (Date.now() - started < UI_TIMEOUT_MS) {
    await page.evaluate(() => {
      window.scrollBy(0, Math.max(window.innerHeight * 0.8, 320));
    }).catch(() => {});
    const visible = await page.evaluate(() =>
      document.querySelector('button[aria-label=\"Open upload file menu for Gem knowledge section\"]') instanceof HTMLElement,
    ).catch(() => false);
    if (visible) return;
    await delay(250);
  }
  throw new Error('Could not reveal the Gemini knowledge section');
}

async function restorePageWindow(page) {
  const session = await page.target().createCDPSession();
  const { windowId } = await session.send('Browser.getWindowForTarget');
  await session.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'normal' } }).catch(() => {});
  await page.bringToFront().catch(() => {});
}

async function openGemEditor(page) {
  await page.goto(GEMINI_GEM_CREATE_URL, { waitUntil: 'domcontentloaded' });
  const ready = await waitForPageCondition(page, async () => page.evaluate(() => {
    const text = (document.body?.innerText ?? '').toLowerCase();
    return text.includes('name') && text.includes('instructions');
  }), UI_TIMEOUT_MS);
  if (!ready) throw new Error('Gem editor did not become ready');
}

function sanitizePathSegment(value) {
  return value.replace(/[<>:"/\\|?*]/g, '_').replace(/\s+/g, '_').replace(/_+/g, '_').slice(0, 120);
}

async function stagePlanFiles(plan) {
  const rootDir = await mkdtemp(join(tmpdir(), `dumpgpt-gemini-${plan.id}-`));
  const filesByProjectId = new Map();
  for (const project of plan.projects) {
    const projectDir = join(rootDir, sanitizePathSegment(project.name));
    await mkdir(projectDir, { recursive: true });
    const stagedPaths = [];
    for (const file of project.files) {
      const filePath = join(projectDir, sanitizePathSegment(file.name));
      const content = typeof file.content === 'string' ? Buffer.from(file.content, 'utf8') : Buffer.from(file.content);
      await writeFile(filePath, content);
      stagedPaths.push(filePath);
    }
    filesByProjectId.set(project.id, stagedPaths);
  }
  return { rootDir, filesByProjectId };
}

async function createGem(page, project, filePaths, memoryText) {
  console.log(`Creating Gem: ${project.name}`);
  await openGemEditor(page);
  await fillGemPlainTextField(page, 'input[aria-label="Input for a Gem name"], #gem-name-input', project.name, 'Gem name field');
  await fillGemPlainTextField(page, 'textarea[data-test-id="description-input-field"], #gem-description-input, textarea[placeholder*="describe your gem" i]', project.description, 'Gem description field');
  const instructions = buildGemInstructions(project, memoryText);
  console.log(`Instructions length for ${project.name}: ${instructions.length}`);
  console.log(`Instructions prefix for ${project.name}: ${JSON.stringify(instructions.slice(0, 120))}`);
  await fillGemInstructionsField(page, instructions);
  const gemState = await page.evaluate(() => ({
    triggerCount: document.querySelectorAll('button[aria-label="Open upload file menu for Gem knowledge section"]').length,
    body: (document.body?.innerText ?? '').replace(/\s+/g, ' ').slice(0, 300),
  }));
  console.log(`Gem state after fill for ${project.name}: ${JSON.stringify(gemState)}`);
  if (filePaths.length > 0) {
    await uploadFiles(page, filePaths);
    await waitForGemUploadsToSettle(page, filePaths, UPLOAD_TIMEOUT_MS);
  }
  await clickElementByText(page, ['Save Gem', 'Save', 'Create', 'Done'], ['button', '[role="button"]'], UI_TIMEOUT_MS);
  await delay(4000);
  console.log(`Saved Gem: ${project.name}`);
}

async function waitForGemUploadsToSettle(page, filePaths, timeoutMs) {
  const expectedNames = filePaths.map(path => basename(path).toLowerCase());
  const settled = await waitForPageCondition(page, async () => page.evaluate(({ names }) => {
    const body = (document.body?.innerText ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
    const fileNameVisible = names.some(name => body.includes(name));
    const inputHasFiles = Array.from(document.querySelectorAll('input[type="file"]')).some(candidate =>
      candidate instanceof HTMLInputElement && (candidate.files?.length ?? 0) > 0,
    );
    const saveReady = Array.from(document.querySelectorAll('button')).some(candidate => {
      if (!(candidate instanceof HTMLButtonElement)) return false;
      const label = `${candidate.textContent ?? ''} ${candidate.getAttribute('aria-label') ?? ''}`.replace(/\s+/g, ' ').trim().toLowerCase();
      return label.includes('save') && !candidate.disabled;
    });
    return fileNameVisible || (inputHasFiles && saveReady);
  }, { names: expectedNames }), Math.min(timeoutMs, 15000));

  if (!settled) {
    await delay(4000);
    return;
  }

  await delay(1500);
}

async function fillGemPlainTextField(page, selector, value, description) {
  const handle = await page.waitForSelector(selector, { visible: true, timeout: UI_TIMEOUT_MS }).catch(() => null);
  if (!handle) throw new Error(`Could not find ${description}`);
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
    const prototype = field instanceof HTMLTextAreaElement ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set;
    if (setter) setter.call(field, nextValue);
    else field.value = nextValue;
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
  if (!filled) throw new Error(`Could not fill ${description}`);
}

async function fillGemInstructionsField(page, value) {
  const selector = 'div[role="textbox"][aria-label="Enter a prompt for Gemini"][contenteditable="true"]';
  const handle = await page.waitForSelector(selector, { visible: true, timeout: UI_TIMEOUT_MS }).catch(() => null);
  if (!handle) throw new Error('Could not find Gem instructions field');
  await handle.evaluate(element => {
    if (element instanceof HTMLElement) {
      element.scrollIntoView({ block: 'center' });
      element.focus();
    }
  }).catch(() => {});
  await handle.dispose();
  await delay(100);
  const session = await page.target().createCDPSession();
  await session.send('Input.insertText', { text: value });
  const filled = await waitForPageCondition(page, async () => page.evaluate(expected => {
    const editor = document.querySelector('div[role="textbox"][aria-label="Enter a prompt for Gemini"][contenteditable="true"]');
    const text = (editor?.textContent ?? '').replace(/\s+/g, ' ').trim();
    return text.includes(expected.replace(/\s+/g, ' ').trim().slice(0, 32));
  }, value), UI_TIMEOUT_MS);
  if (!filled) {
    const actual = await page.evaluate(() =>
      (document.querySelector('div[role="textbox"][aria-label="Enter a prompt for Gemini"][contenteditable="true"]')?.textContent ?? '').replace(/\s+/g, ' ').trim(),
    );
    throw new Error(`Could not fill Gem instructions field. Actual text: ${JSON.stringify(actual.slice(0, 160))}`);
  }
}

async function verifyGems(page, names) {
  await page.goto(GEMINI_GEMS_URL, { waitUntil: 'domcontentloaded' });
  await delay(4000);
  const found = await page.evaluate(() => Array.from(document.querySelectorAll('body *'))
    .map(node => (node.textContent ?? '').replace(/\s+/g, ' ').trim())
    .filter(Boolean));
  const missing = names.filter(name => !found.includes(name));
  if (missing.length > 0) {
    throw new Error(`Missing Gems after save: ${missing.join(', ')}`);
  }
}

const processes = [];
let staged = null;
try {
  for (const launch of launches) {
    await mkdir(launch.profile, { recursive: true });
    const proc = spawn(chrome, [
      `--remote-debugging-port=${launch.port}`,
      `--user-data-dir=${launch.profile}`,
      '--no-first-run',
      '--no-default-browser-check',
      `--app=${launch.url}`,
    ], { stdio: 'ignore' });
    processes.push(proc);
  }
  await Promise.all(launches.map(launch => waitForDebugger(launch.port)));

  const chatgptBrowser = await puppeteer.connect({ browserURL: 'http://127.0.0.1:9441', defaultViewport: null, protocolTimeout: 240000 });
  const geminiBrowser = await puppeteer.connect({ browserURL: 'http://127.0.0.1:9444', defaultViewport: null, protocolTimeout: 240000 });
  const chatgptPage = (await chatgptBrowser.pages()).at(-1) ?? await chatgptBrowser.newPage();
  const geminiPage = (await geminiBrowser.pages()).find(page => page.url().includes('gemini.google.com')) ?? await geminiBrowser.newPage();
  await chatgptPage.waitForSelector('body', { timeout: UI_TIMEOUT_MS }).catch(() => {});
  await geminiPage.waitForSelector('body', { timeout: UI_TIMEOUT_MS }).catch(() => {});

  const scraped = await scrapeChatGPT(chatgptPage);
  console.log('Scraped conversations:', scraped.conversations.length);
  console.log('Source projects:', scraped.sourceProjects.map(project => `${project.name} (${project.conversationCount})`).join(', '));

  const plan = processData(scraped);
  console.log('Planned projects:', plan.projects.map(project => `${project.name} [${project.files.length} file(s)]`).join(', '));

  staged = await stagePlanFiles(plan);
  for (const project of plan.projects) {
    const filePaths = staged.filesByProjectId.get(project.id) ?? [];
    await createGem(geminiPage, project, filePaths, plan.memoryImport.memoryText);
  }
  await verifyGems(geminiPage, plan.projects.map(project => project.name));
  console.log('Gemini migration verified successfully');

  await chatgptBrowser.disconnect();
  await geminiBrowser.disconnect();
} finally {
  if (staged?.rootDir) {
    await rm(staged.rootDir, { recursive: true, force: true }).catch(() => {});
  }
  for (const proc of processes) {
    try { process.kill(proc.pid, 'SIGTERM'); } catch {}
  }
}
