// ─── OpenAI Export Types ───────────────────────────────────────────────

/** A single node in the conversation tree from conversations.json */
export interface OpenAIMessageNode {
  id: string;
  message: OpenAIMessage | null;
  parent: string | null;
  children: string[];
}

export interface OpenAIMessage {
  id: string;
  author: { role: 'system' | 'user' | 'assistant' | 'tool'; name?: string };
  create_time: number | null;
  update_time: number | null;
  content: OpenAIContent;
  metadata: OpenAIMessageMetadata;
  status: string;
  weight: number;
}

export interface OpenAIContent {
  content_type: 'text' | 'code' | 'execution_output' | 'tether_browsing_display' | 'tether_quote' | 'multimodal_text' | 'system_error';
  parts?: (string | OpenAIContentPart)[];
  text?: string;
  language?: string;
  result?: string;
}

export interface OpenAIContentPart {
  content_type?: string;
  asset_pointer?: string;
  metadata?: Record<string, unknown>;
  text?: string;
}

export interface OpenAIMessageMetadata {
  model_slug?: string;
  finish_details?: { type: string; stop?: string };
  is_visually_hidden_from_conversation?: boolean;
  citations?: OpenAICitation[];
  [key: string]: unknown;
}

export interface OpenAICitation {
  start_ix: number;
  end_ix: number;
  citation_format_type: string;
  metadata?: {
    title?: string;
    url?: string;
    text?: string;
  };
}

/** A single conversation from the OpenAI export */
export interface OpenAIConversation {
  id: string;
  title: string;
  create_time: number;
  update_time: number;
  current_node: string;
  mapping: Record<string, OpenAIMessageNode>;
  conversation_template_id?: string;
  gizmo_id?: string;
  workspace_id?: string;
  is_archived?: boolean;
  default_model_slug?: string;
}

/** user.json from the OpenAI export */
export interface OpenAIUserProfile {
  id: string;
  email: string;
  chatgpt_plus_user: boolean;
  custom_instructions?: {
    about_user_message: string;
    about_model_message: string;
    enabled: boolean;
  };
}

/** Parsed result of the full OpenAI ZIP export */
export interface OpenAIExportData {
  conversations: OpenAIConversation[];
  user?: OpenAIUserProfile;
  messageCount: number;
  fileAssets: ExportFileAsset[];
  sourceProjects: SourceProjectContainer[];
}

export interface ExportFileAsset {
  path: string;
  originalName: string;
  size: number;
  conversationId?: string;
}

// ─── Linearized Conversation (after tree-walking) ──────────────────────

export interface LinearMessage {
  role: 'user' | 'assistant' | 'system' | 'tool';
  content: string;
  timestamp: number | null;
  model?: string;
  authorName?: string;
}

export interface LinearConversation {
  id: string;
  title: string;
  createTime: Date;
  updateTime: Date;
  model: string;
  messages: LinearMessage[];
  messageCount: number;
  gizmoId?: string;
  conversationTemplateId?: string;
  workspaceId?: string;
  isArchived: boolean;
}

// ─── Migration Plan Types ──────────────────────────────────────────────

export interface MigrationPlan {
  id: string;
  createdAt: Date;
  source: DataSourceInfo;
  projects: PlannedProject[];
  memoryImport: PlannedMemoryImport;
  stats: MigrationStats;
}

export interface DataSourceInfo {
  zipFile?: { name: string; size: number; conversationCount: number };
  liveScrape?: { conversationCount: number; hasCustomInstructions: boolean };
}

export interface PlannedProject {
  id: string;
  name: string;
  description: string;
  type: 'chat-archive';
  customInstructions?: string;
  files: PlannedFile[];
  /** Total size of all files in bytes */
  totalSize: number;
  topicLabel?: string;
}

export interface PlannedFile {
  id: string;
  name: string;
  content: string | Uint8Array;
  size: number;
  type: 'conversation-archive' | 'reference-doc';
  sourceConversationIds?: string[];
}

export interface PlannedMemoryImport {
  /** Formatted text ready to paste into Claude's memory import */
  memoryText: string;
  sourceItems: MemorySourceItem[];
}

export interface MemorySourceItem {
  text: string;
  source: 'custom-instructions' | 'conversation-pattern';
}

export interface MigrationStats {
  totalConversations: number;
  totalMessages: number;
  plannedProjects: number;
  plannedFiles: number;
  estimatedMemoryItems: number;
  warnings: string[];
}

// ─── Migration Execution State ─────────────────────────────────────────

export type MigrationStepStatus = 'pending' | 'in-progress' | 'completed' | 'failed' | 'skipped';

export interface MigrationStep {
  id: string;
  label: string;
  status: MigrationStepStatus;
  progress: number; // 0-1
  error?: string;
  detail?: string;
}

export interface MigrationState {
  planId: string;
  status: 'idle' | 'running' | 'paused' | 'completed' | 'failed';
  steps: MigrationStep[];
  completedProjects: CompletedProject[];
  currentStep?: string;
  startedAt?: Date;
  completedAt?: Date;
}

export interface CompletedProject {
  plannedProjectId: string;
  targetItemUrl?: string;
  filesUploaded: number;
  method: 'automated' | 'manual';
}

// ─── Topic Classification ──────────────────────────────────────────────

export interface TopicGroup {
  label: string;
  conversationIds: string[];
  conversationCount: number;
}

export type SourceProjectKind = 'gizmo' | 'workspace';

export interface SourceProjectContainer {
  id: string;
  kind: SourceProjectKind;
  name: string;
  description?: string;
  customInstructions?: string;
  conversationIds: string[];
  conversationCount: number;
  externalId: string;
  sourceUrl?: string;
}

// ─── Claude Constraints ────────────────────────────────────────────────

export const CLAUDE_LIMITS = {
  MAX_FILES_PER_PROJECT: 20,
  MAX_FILE_SIZE_BYTES: 30 * 1024 * 1024, // 30MB
  MAX_PROJECT_NAME_LENGTH: 200,
  MAX_CUSTOM_INSTRUCTIONS_LENGTH: 8000,
} as const;

export const GEMINI_LIMITS = {
  MAX_FILES_PER_GEM: 10,
  MAX_FILE_SIZE_BYTES: 100 * 1024 * 1024, // 100MB
} as const;

export type MigrationTarget = 'claude' | 'gemini';

// ─── Scraper / Dump Types ──────────────────────────────────────────────

export interface ChatGPTConnectionStatus {
  connected: boolean;
  userEmail?: string;
  conversationCount?: number;
  projectCount?: number;
  projectNames?: string[];
  error?: string;
}

export interface TargetConnectionStatus {
  connected: boolean;
  manualOnly?: boolean;
  note?: string;
  error?: string;
}

export type ClaudeConnectionStatus = TargetConnectionStatus;
export type GeminiConnectionStatus = TargetConnectionStatus;

export type ProviderName = 'chatgpt' | 'claude' | 'gemini';

export type ProviderPopupStatus =
  | 'launching'
  | 'auth-required'
  | 'ready'
  | 'locked'
  | 'paused'
  | 'attention-required'
  | 'minimized';

export interface ProviderPopupState {
  provider: ProviderName;
  status: ProviderPopupStatus;
  detail?: string;
  canResume?: boolean;
  canTakeOver?: boolean;
}

export interface ScrapedChatGPTData {
  conversations: OpenAIConversation[];
  user?: OpenAIUserProfile;
  customInstructions?: { aboutUser: string; responseStyle: string };
  messageCount: number;
  sourceProjects: SourceProjectContainer[];
}

export type DumpPhase =
  | 'fetching-conversations'
  | 'processing-data'
  | 'creating-projects'
  | 'importing-memory'
  | 'complete'
  | 'failed';

export interface DumpProgress {
  phase: DumpPhase;
  detail: string;
  /** 0-1 */
  progress: number;
  conversationsFetched?: number;
  conversationsTotal?: number;
  projectsCreated?: number;
  projectsTotal?: number;
}

export interface AutomationProgressEvent {
  step: string;
  status: Extract<MigrationStepStatus, 'in-progress' | 'completed' | 'failed' | 'skipped'>;
  progress: number;
  detail?: string;
}

export interface AuthNotice {
  service: 'chatgpt' | 'claude' | 'gemini';
  provider: 'google';
  title: string;
  message: string;
}

export interface MigrationCompletionStats {
  conversationsMigrated: number;
  projectsCreated: number;
  memoryImported: boolean;
  mode: 'automated' | 'manual';
  target: MigrationTarget;
}

// ─── IPC Payload Types (Electron-specific) ─────────────────────────────

export interface DumpGPTBridge {
  browser: {
    showChatGPT: () => Promise<void>;
    showClaude: () => Promise<void>;
    hideBoth: () => Promise<void>;
  };
  checkChatGPT: () => Promise<ChatGPTConnectionStatus>;
  checkClaude: () => Promise<ClaudeConnectionStatus>;
  startScrape: () => Promise<ScrapedChatGPTData>;
  startAutomation: (plan: MigrationPlan) => Promise<void>;
  importMemory: (text: string) => Promise<void>;
  pauseProviderAutomation: (provider: ProviderName) => Promise<void>;
  resumeProviderAutomation: (provider: ProviderName) => Promise<void>;
  reopenProviderWindow: (provider: ProviderName) => Promise<void>;
  onScrapeProgress: (cb: (progress: DumpProgress) => void) => () => void;
  onAutomateProgress: (cb: (data: AutomationProgressEvent) => void) => () => void;
  onAuthNotice: (cb: (notice: AuthNotice) => void) => () => void;
  onProviderState: (cb: (state: ProviderPopupState) => void) => () => void;
}
