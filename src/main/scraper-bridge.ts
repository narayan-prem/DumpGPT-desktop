import type { BrowserWindow } from 'electron';
import type { CDPSession, Page } from 'puppeteer-core';
import { IPC } from '../shared/ipc-channels';
import type {
  ChatGPTConnectionStatus,
  DumpProgress,
  OpenAIConversation,
  ScrapedChatGPTData,
  SourceProjectContainer,
} from '../shared/types';
import { buildSourceProjectContainers } from '../shared/services/source-projects';
import { BrowserCoordinator, delay } from './browser-coordinator';
import { assessChatGPTConnection, type ChatGPTConnectionProbe } from './provider-logic';

const CHATGPT_HOME_URL = 'https://chatgpt.com/';
const PAGE_SIZE = 100;
const AUTH_CAPTURE_TIMEOUT_MS = 8_000;
const CONNECTION_CACHE_MS = 20_000;

interface ConversationPageResponse {
  items: ConversationSummary[];
  total: number;
  limit: number;
  offset: number;
}

interface ConversationSummary {
  id: string;
  title?: string;
  create_time?: string | number | null;
  update_time?: string | number | null;
  conversation_template_id?: string | null;
  gizmo_id?: string | null;
  workspace_id?: string | null;
  is_archived?: boolean | null;
  is_starred?: boolean | null;
}

interface GizmoSidebarResponse {
  items?: Array<{
    gizmo?: {
      gizmo?: {
        id?: string;
        short_url?: string;
        instructions?: string;
        display?: {
          name?: string;
          description?: string;
        };
      };
    };
    conversations?: {
      items?: ConversationSummary[];
      cursor?: string | null;
    };
  }>;
  cursor?: string | null;
}

interface GizmoConversationPageResponse {
  items?: ConversationSummary[];
  cursor?: string | null;
}

interface ConversationIndex {
  summaries: ConversationSummary[];
  sourceProjects: SourceProjectContainer[];
  projectNames: string[];
}

interface GizmoProjectFetchResult {
  sourceProjects: SourceProjectContainer[];
  summaries: ConversationSummary[];
  projectNames: string[];
}

interface ChatGPTProfileResponse {
  id?: string;
  email?: string;
  name?: string;
  chatgpt_plus_user?: boolean;
}

interface CustomInstructionsResponse {
  about_user_message?: string;
  about_model_message?: string;
}

interface ConnectionCacheEntry {
  value: ChatGPTConnectionStatus;
  at: number;
}

interface CachedProjectSnapshot {
  projectNames: string[];
}

export class ScraperBridge {
  private readonly coordinator: BrowserCoordinator;
  private readonly mainWindow: BrowserWindow;
  private connectionCache: ConnectionCacheEntry | null = null;

  constructor(coordinator: BrowserCoordinator, mainWindow: BrowserWindow) {
    this.coordinator = coordinator;
    this.mainWindow = mainWindow;
  }

  async checkConnection(): Promise<ChatGPTConnectionStatus> {
    if (this.connectionCache && Date.now() - this.connectionCache.at < CONNECTION_CACHE_MS) {
      return this.connectionCache.value;
    }

    try {
      const page = await this.coordinator.getExistingProviderPage('chatgpt');
      if (!page) {
        return { connected: false, error: 'Open the ChatGPT popup to connect' };
      }
      const probe = await page.evaluate(async () => {
        try {
          const res = await fetch('https://chatgpt.com/backend-api/me', { credentials: 'include' });
          if (!res.ok) {
            return { ok: false, error: 'Please sign in to ChatGPT in the popup window' };
          }

          const me = await res.json();
          if (!me.email && !me.id && !me.name) {
            return { ok: false, error: 'Please sign in to ChatGPT in the popup window' };
          }

          const listRes = await fetch('https://chatgpt.com/backend-api/conversations?offset=0&limit=1&order=updated&is_archived=false&is_starred=false', {
            credentials: 'include',
          });
          const list = await listRes.json();
          return { ok: true, id: me.id, email: me.email, name: me.name, total: list.total };
        } catch (error) {
          return {
            ok: false,
            error: error instanceof Error ? error.message : 'Failed to connect to ChatGPT',
          };
        }
      });

      const result = assessChatGPTConnection(probe as ChatGPTConnectionProbe);
      const cachedProjects = result.connected
        ? await this.readCachedProjectSnapshot(page).catch<CachedProjectSnapshot>(() => ({ projectNames: [] }))
        : { projectNames: [] };
      if (result.connected) {
        try {
          const authHeader = await this.captureAuthHeader(page, { navigateHome: true });
          const conversationIndex = await this.fetchConversationIndex(page, authHeader);
          result.conversationCount = conversationIndex.summaries.length;
          result.projectNames = mergeProjectNames(conversationIndex.projectNames, cachedProjects.projectNames);
          result.projectCount = result.projectNames.length;
        } catch {
          if (cachedProjects.projectNames.length > 0) {
            result.projectNames = cachedProjects.projectNames;
            result.projectCount = cachedProjects.projectNames.length;
          }
        }
      }

      this.publishConnectionState(result);
      this.connectionCache = { value: result, at: Date.now() };
      return result;
    } catch (err) {
      const error = err instanceof Error ? err.message : 'Failed to check ChatGPT connection';
      this.mainWindow.webContents.send(IPC.PROVIDER_STATE, {
        provider: 'chatgpt',
        status: 'attention-required',
        detail: error,
        canResume: false,
        canTakeOver: false,
      });
      return { connected: false, error };
    }
  }

  async startScrape(): Promise<ScrapedChatGPTData> {
    return this.coordinator.withSoftLock(
      'chatgpt',
      'DumpGPT is collecting your conversations and saved instructions from ChatGPT.',
      async (page) => {
        this.emitScrapeProgress({
          phase: 'fetching-conversations',
          detail: 'Preparing ChatGPT session...',
          progress: 0.02,
        });

        const authHeader = await this.captureAuthHeader(page, { navigateHome: true });
        const [user, customInstructions, conversationIndex] = await Promise.all([
          this.fetchJson<ChatGPTProfileResponse>(page, '/backend-api/me', authHeader),
          this.fetchJson<CustomInstructionsResponse>(page, '/backend-api/user_system_messages', authHeader)
            .catch<CustomInstructionsResponse>(() => ({})),
          this.fetchConversationIndex(page, authHeader),
        ]);
        const summaries = conversationIndex.summaries;

        const total = summaries.length;
        const conversations: OpenAIConversation[] = [];
        let messageCount = 0;

        for (let index = 0; index < summaries.length; index += 1) {
          const summary = summaries[index];
          await this.coordinator.waitForUserTakeover('chatgpt');
          this.emitScrapeProgress({
            phase: 'fetching-conversations',
            detail: `Fetching conversation ${index + 1} of ${total}...`,
            progress: total > 0 ? (index + 1) / total : 1,
            conversationsFetched: index + 1,
            conversationsTotal: total,
          });
          await this.coordinator.updateLockMessage('chatgpt', `Fetching conversation ${index + 1} of ${total}`);

          try {
            const detail = await this.fetchJson<Record<string, unknown>>(
              page,
              `/backend-api/conversation/${summary.id}`,
              authHeader,
            );
            const normalized = normalizeConversation(detail, summary);
            conversations.push(normalized);
            messageCount += countVisibleMessages(normalized);
          } catch {
            // Skip individual failures and continue collecting the rest.
          }
        }

        this.emitScrapeProgress({
          phase: 'fetching-conversations',
          detail: 'Fetching profile...',
          progress: 1,
          conversationsFetched: conversations.length,
          conversationsTotal: total,
        });

        return {
          conversations,
          user: user.id
            ? {
                id: user.id,
                email: user.email ?? '',
                chatgpt_plus_user: user.chatgpt_plus_user ?? false,
              }
            : undefined,
          customInstructions: customInstructions.about_user_message || customInstructions.about_model_message
            ? {
                aboutUser: customInstructions.about_user_message ?? '',
                responseStyle: customInstructions.about_model_message ?? '',
              }
            : undefined,
          messageCount,
          sourceProjects: buildSourceProjectContainers(conversations, conversationIndex.sourceProjects),
        };
      },
    );
  }

  private async fetchConversationCount(page: Page, authHeader: string): Promise<number> {
    const index = await this.fetchConversationIndex(page, authHeader);
    return index.summaries.length;
  }

  private async fetchConversationIndex(page: Page, authHeader: string): Promise<ConversationIndex> {
    this.emitScrapeProgress({
      phase: 'fetching-conversations',
      detail: 'Collecting chat history...',
      progress: 0.08,
    });

    const [standardBuckets, pinnedSummaries, gizmoData] = await Promise.all([
      Promise.all([
        this.fetchConversationBucket(page, authHeader, false, false),
        this.fetchConversationBucket(page, authHeader, false, true),
        this.fetchConversationBucket(page, authHeader, true, false),
        this.fetchConversationBucket(page, authHeader, true, true),
      ]),
      this.fetchPinnedSummaries(page, authHeader),
      this.fetchGizmoProjects(page, authHeader),
    ]);

    return {
      summaries: dedupeConversationSummaries([
        ...standardBuckets.flat(),
        ...pinnedSummaries,
        ...gizmoData.summaries,
      ]),
      sourceProjects: gizmoData.sourceProjects,
      projectNames: gizmoData.projectNames,
    };
  }

  private async fetchConversationBucket(
    page: Page,
    authHeader: string,
    isArchived: boolean,
    isStarred: boolean,
  ): Promise<ConversationSummary[]> {
    const summaries: ConversationSummary[] = [];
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
      const pageData = await this.fetchJson<ConversationPageResponse>(
        page,
        `/backend-api/conversations?${params.toString()}`,
        authHeader,
      );

      total = pageData.total ?? summaries.length;
      const items = (pageData.items ?? []).map(normalizeSummary).filter((item): item is ConversationSummary => !!item.id);
      summaries.push(...items);

      if (items.length === 0) {
        break;
      }
      offset += items.length;
    }

    return summaries;
  }

  private async fetchPinnedSummaries(page: Page, authHeader: string): Promise<ConversationSummary[]> {
    const pinned = await this.fetchJson<ConversationSummary[]>(page, '/backend-api/pins?limit=100', authHeader)
      .catch(() => []);
    return pinned.map(normalizeSummary).filter((item): item is ConversationSummary => !!item.id);
  }

  private async fetchGizmoProjects(page: Page, authHeader: string): Promise<GizmoProjectFetchResult> {
    const projects: SourceProjectContainer[] = [];
    const allSummaries: ConversationSummary[] = [];
    const projectNames: string[] = [];
    let cursor: string | null = null;

    do {
      const params = new URLSearchParams({
        owned_only: 'true',
        conversations_per_gizmo: '20',
      });
      if (cursor) {
        params.set('cursor', cursor);
      }

      const response = await this.fetchJson<GizmoSidebarResponse>(
        page,
        `/backend-api/gizmos/snorlax/sidebar?${params.toString()}`,
        authHeader,
      ).catch(() => ({ items: [], cursor: null }));

      for (const item of response.items ?? []) {
        const gizmo = item.gizmo?.gizmo;
        const gizmoId = gizmo?.id;
        if (!gizmoId) {
          continue;
        }

        const projectName = gizmo.display?.name?.trim() || `ChatGPT Project ${gizmoId.slice(0, 8)}`;
        if (!projectNames.includes(projectName)) {
          projectNames.push(projectName);
        }

        const conversationSummaries = await this.fetchAllGizmoConversationSummaries(page, authHeader, gizmoId);
        if (conversationSummaries.length === 0) {
          continue;
        }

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

    return {
      sourceProjects: projects,
      summaries: dedupeConversationSummaries(allSummaries),
      projectNames,
    };
  }

  private async fetchAllGizmoConversationSummaries(
    page: Page,
    authHeader: string,
    gizmoId: string,
  ): Promise<ConversationSummary[]> {
    const summaries: ConversationSummary[] = [];
    let cursor = '0';
    const seenCursors = new Set<string>();

    while (cursor) {
      if (seenCursors.has(cursor)) {
        break;
      }
      seenCursors.add(cursor);

      const response = await this.fetchJson<GizmoConversationPageResponse>(
        page,
        `/backend-api/gizmos/${gizmoId}/conversations?cursor=${encodeURIComponent(cursor)}`,
        authHeader,
      ).catch(() => ({ items: [], cursor: null }));

      const pageItems = (response.items ?? [])
        .map(normalizeSummary)
        .filter((item): item is ConversationSummary => !!item.id);
      summaries.push(...pageItems);

      if (pageItems.length === 0 || !response.cursor) {
        break;
      }
      cursor = response.cursor;
    }

    return dedupeConversationSummaries(summaries);
  }

  private async fetchJson<T>(page: Page, path: string, authHeader: string): Promise<T> {
    return page.evaluate(async ({ targetPath, authorization }) => {
      const response = await fetch(`https://chatgpt.com${targetPath}`, {
        credentials: 'include',
        headers: {
          authorization,
        },
      });
      const text = await response.text();
      if (!response.ok) {
        throw new Error(`${targetPath}: ${response.status} ${text.slice(0, 200)}`);
      }
      return JSON.parse(text) as T;
    }, { targetPath: path, authorization: authHeader });
  }

  private async readCachedProjectSnapshot(page: Page): Promise<CachedProjectSnapshot> {
    return page.evaluate(() => {
      const projectNames = new Set<string>();

      for (let index = 0; index < localStorage.length; index += 1) {
        const key = localStorage.key(index);
        if (!key || !key.includes('snorlax-history')) {
          continue;
        }

        const raw = localStorage.getItem(key);
        if (!raw) {
          continue;
        }

        try {
          const parsed = JSON.parse(raw) as {
            value?: {
              pages?: Array<{
                items?: Array<{
                  gizmo?: {
                    gizmo?: {
                      id?: string;
                      display?: {
                        name?: string;
                      };
                    };
                  };
                }>;
              }>;
            };
          };

          for (const pageEntry of parsed.value?.pages ?? []) {
            for (const item of pageEntry.items ?? []) {
              const gizmo = item.gizmo?.gizmo;
              const gizmoId = gizmo?.id;
              if (!gizmoId) {
                continue;
              }

              const projectName = gizmo.display?.name?.trim() || `ChatGPT Project ${gizmoId.slice(0, 8)}`;
              projectNames.add(projectName);
            }
          }
        } catch {
          // Ignore malformed cache entries.
        }
      }

      return {
        projectNames: Array.from(projectNames),
      };
    });
  }

  private async captureAuthHeader(page: Page, options: { navigateHome: boolean }): Promise<string> {
    const cdp = await page.target().createCDPSession();
    await cdp.send('Network.enable');

    const headersByRequestId = new Map<string, Record<string, string>>();
    let authorization: string | null = null;

    const handleExtraInfo = (event: { requestId: string; headers: Record<string, string> }) => {
      headersByRequestId.set(event.requestId, event.headers);
    };

    const handleRequest = (event: { requestId: string; request: { url: string } }) => {
      if (authorization || !event.request.url.includes('/backend-api/')) {
        return;
      }

      const headers = headersByRequestId.get(event.requestId) ?? {};
      authorization = headers.authorization ?? headers.Authorization ?? null;
    };

    cdp.on('Network.requestWillBeSentExtraInfo', handleExtraInfo);
    cdp.on('Network.requestWillBeSent', handleRequest);

    try {
      if (options.navigateHome) {
        await page.goto(CHATGPT_HOME_URL, { waitUntil: 'domcontentloaded' });
      }

      const startedAt = Date.now();
      while (!authorization && Date.now() - startedAt < AUTH_CAPTURE_TIMEOUT_MS) {
        await this.tryOpenSidebar(page);
        await delay(250);
      }

      if (!authorization) {
        throw new Error('Could not capture the ChatGPT session token. Refresh the ChatGPT popup and try again.');
      }

      return authorization;
    } finally {
      cdp.off('Network.requestWillBeSentExtraInfo', handleExtraInfo);
      cdp.off('Network.requestWillBeSent', handleRequest);
    }
  }

  private async tryOpenSidebar(page: Page): Promise<void> {
    await page.evaluate(() => {
      const buttons = Array.from(document.querySelectorAll('button'));
      const toggle = buttons.find(button => {
        const text = (button.textContent ?? '').trim().toLowerCase();
        const label = (button.getAttribute('aria-label') ?? '').trim().toLowerCase();
        return text.includes('open sidebar') || label.includes('open sidebar');
      });

      if (toggle instanceof HTMLElement) {
        toggle.click();
      }
    }).catch(() => {});
  }

  private emitScrapeProgress(progress: DumpProgress) {
    this.mainWindow.webContents.send(IPC.SCRAPE_PROGRESS, progress);
  }

  private publishConnectionState(result: ChatGPTConnectionStatus) {
    if (result.connected) {
      this.mainWindow.webContents.send(IPC.PROVIDER_STATE, {
        provider: 'chatgpt',
        status: 'ready',
        detail: `${result.userEmail ?? 'ChatGPT'} ready in popup`,
        canResume: false,
        canTakeOver: false,
      });
      return;
    }

    this.mainWindow.webContents.send(IPC.PROVIDER_STATE, {
      provider: 'chatgpt',
      status: 'auth-required',
      detail: result.error ?? 'Sign in to ChatGPT in the popup window',
      canResume: false,
      canTakeOver: false,
    });
  }
}

function dedupeConversationSummaries(summaries: ConversationSummary[]): ConversationSummary[] {
  const byId = new Map<string, ConversationSummary>();
  for (const summary of summaries) {
    if (!summary.id) continue;
    byId.set(summary.id, { ...byId.get(summary.id), ...summary });
  }
  return Array.from(byId.values());
}

function normalizeSummary(input: ConversationSummary): ConversationSummary {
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

function normalizeConversation(detail: Record<string, unknown>, summary: ConversationSummary): OpenAIConversation {
  return {
    id: (detail.conversation_id as string | undefined) ?? summary.id,
    title: (detail.title as string | undefined) ?? summary.title ?? 'Untitled conversation',
    create_time: toTimestamp(detail.create_time) ?? toTimestamp(summary.create_time) ?? 0,
    update_time: toTimestamp(detail.update_time) ?? toTimestamp(summary.update_time) ?? toTimestamp(detail.create_time) ?? 0,
    current_node: (detail.current_node as string | undefined) ?? '',
    mapping: (detail.mapping as OpenAIConversation['mapping']) ?? {},
    conversation_template_id: (detail.conversation_template_id as string | undefined) ?? summary.conversation_template_id ?? undefined,
    gizmo_id: (detail.gizmo_id as string | undefined) ?? summary.gizmo_id ?? undefined,
    workspace_id: (detail.workspace_id as string | undefined) ?? summary.workspace_id ?? undefined,
    is_archived: (detail.is_archived as boolean | undefined) ?? summary.is_archived ?? false,
    default_model_slug: (detail.default_model_slug as string | undefined) ?? undefined,
  };
}

function countVisibleMessages(conversation: OpenAIConversation): number {
  let total = 0;
  for (const node of Object.values(conversation.mapping)) {
    const role = node.message?.author?.role;
    if (role === 'user' || role === 'assistant') {
      total += 1;
    }
  }
  return total;
}

function mergeProjectNames(primary: string[], fallback: string[]): string[] {
  return Array.from(new Set([...primary, ...fallback]));
}


function toTimestamp(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === 'string') {
    const numeric = Number(value);
    if (Number.isFinite(numeric)) {
      return numeric;
    }
    const parsed = Date.parse(value);
    if (!Number.isNaN(parsed)) {
      return parsed / 1000;
    }
  }
  return undefined;
}
