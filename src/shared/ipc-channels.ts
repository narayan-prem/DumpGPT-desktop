/** Typed IPC channel constants shared between main + renderer */
export const IPC = {
  // renderer → main (invoke, returns Promise)
  BROWSER_SHOW_CHATGPT: 'browser:show-chatgpt',
  BROWSER_SHOW_CLAUDE: 'browser:show-claude',
  BROWSER_HIDE_BOTH: 'browser:hide-both',
  CHECK_CHATGPT: 'check:chatgpt',
  CHECK_CLAUDE: 'check:claude',
  SCRAPE_START: 'scrape:start',
  AUTOMATE_START: 'automate:start',
  AUTOMATE_IMPORT_MEMORY: 'automate:import-memory',
  PROVIDER_PAUSE: 'provider:pause',
  PROVIDER_RESUME: 'provider:resume',
  PROVIDER_REOPEN: 'provider:reopen',

  // main → renderer (send, event-based)
  SCRAPE_PROGRESS: 'scrape:progress',
  AUTOMATE_PROGRESS: 'automate:progress',
  AUTH_NOTICE: 'auth:notice',
  PROVIDER_STATE: 'provider:state',
} as const;
