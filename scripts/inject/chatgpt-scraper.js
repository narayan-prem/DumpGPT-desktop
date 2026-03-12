/**
 * Injectable ChatGPT scraper — runs inside the ChatGPT WebContentsView.
 * Self-contained IIFE. Communicates via window globals:
 *   window.__dumpgptProgress  — { detail, progress, conversationsFetched, conversationsTotal }
 *   window.__dumpgptResult    — ScrapedChatGPTData (set on completion)
 *   window.__dumpgptError     — string (set on failure)
 */
(async function dumpgptScraper() {
  'use strict';

  const API_DELAY_MS = 200;
  const PAGE_SIZE = 100;

  function delay(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  async function waitIfPaused() {
    if (typeof window.__dumpgptWaitIfPaused === 'function') {
      await window.__dumpgptWaitIfPaused();
    }
  }

  async function apiFetch(path) {
    await waitIfPaused();
    const res = await fetch(`https://chatgpt.com/backend-api${path}`, {
      credentials: 'include',
    });
    if (!res.ok) {
      throw new Error(`ChatGPT API ${path}: ${res.status} ${res.statusText}`);
    }
    return res.json();
  }

  function setProgress(detail, progress, fetched, total) {
    window.__dumpgptProgress = {
      detail,
      progress,
      conversationsFetched: fetched,
      conversationsTotal: total,
    };
  }

  try {
    // Fetch conversation list
    setProgress('Fetching conversation list...', 0);

    const ids = [];
    await waitIfPaused();
    const first = await apiFetch(`/conversations?offset=0&limit=${PAGE_SIZE}`);
    const total = first.total;
    for (const item of first.items) {
      ids.push(item.id);
    }

    let offset = first.items.length;
    while (offset < total) {
      await waitIfPaused();
      await delay(API_DELAY_MS);
      const page = await apiFetch(`/conversations?offset=${offset}&limit=${PAGE_SIZE}`);
      for (const item of page.items) {
        ids.push(item.id);
      }
      offset += page.items.length;
      if (page.items.length === 0) break;
    }

    await delay(API_DELAY_MS);

    // Fetch each conversation
    const conversations = [];
    let messageCount = 0;

    for (let i = 0; i < ids.length; i++) {
      await waitIfPaused();
      setProgress(
        `Fetching conversation ${i + 1} of ${total}...`,
        (i + 1) / total,
        i + 1,
        total,
      );

      try {
        const conv = await apiFetch(`/conversation/${ids[i]}`);
        conversations.push(conv);

        for (const node of Object.values(conv.mapping)) {
          const role = node.message?.author?.role;
          if (role === 'user' || role === 'assistant') {
            messageCount++;
          }
        }
      } catch (err) {
        console.warn(`[DumpGPT] Failed to fetch conversation ${ids[i]}:`, err);
      }

      await delay(API_DELAY_MS);
    }

    // Fetch user profile
    await waitIfPaused();
    setProgress('Fetching profile...', 1);
    let user;
    try {
      const me = await apiFetch('/me');
      user = { id: me.id, email: me.email, chatgpt_plus_user: me.chatgpt_plus_user ?? false };
    } catch {
      // non-critical
    }
    await delay(API_DELAY_MS);

    // Fetch custom instructions
    let customInstructions;
    try {
      await waitIfPaused();
      const data = await apiFetch('/user_system_messages');
      if (data.about_user_message || data.about_model_message) {
        customInstructions = {
          aboutUser: data.about_user_message || '',
          responseStyle: data.about_model_message || '',
        };
      }
    } catch {
      // non-critical
    }

    // Done — set result
    window.__dumpgptResult = {
      conversations,
      user,
      customInstructions,
      messageCount,
    };
  } catch (err) {
    window.__dumpgptError = err.message || 'Scrape failed';
  }
})();
