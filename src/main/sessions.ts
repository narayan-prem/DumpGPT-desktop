import { session, app } from 'electron';

/**
 * Persistent sessions for ChatGPT and Claude.
 * Each gets its own cookie store so logins persist across app restarts.
 */
export function getChatGPTSession() {
  return session.fromPartition('persist:chatgpt');
}

export function getClaudeSession() {
  return session.fromPartition('persist:claude');
}

const BLOCKED_HEADERS = new Set([
  'x-frame-options',
  'content-security-policy',
  'content-security-policy-report-only',
]);

/**
 * Strip x-frame-options and content-security-policy headers
 * so ChatGPT and Claude can load in WebContentsView.
 */
export function configureSessionHeaders(ses: Electron.Session) {
  ses.webRequest.onHeadersReceived((details, callback) => {
    const keys = Object.keys(details.responseHeaders ?? {});
    const needsStrip = keys.some(k => BLOCKED_HEADERS.has(k.toLowerCase()));

    if (!needsStrip) {
      callback({ responseHeaders: details.responseHeaders });
      return;
    }

    const headers = { ...details.responseHeaders };
    for (const key of keys) {
      if (BLOCKED_HEADERS.has(key.toLowerCase())) {
        delete headers[key];
      }
    }
    callback({ responseHeaders: headers });
  });
}

export function initSessions() {
  const chatgptSession = getChatGPTSession();
  const claudeSession = getClaudeSession();

  configureSessionHeaders(chatgptSession);
  configureSessionHeaders(claudeSession);

  // app.userAgentFallback is already stripped of "Electron/" in index.ts
  const userAgent = app.userAgentFallback;
  chatgptSession.setUserAgent(userAgent);
  claudeSession.setUserAgent(userAgent);
}
