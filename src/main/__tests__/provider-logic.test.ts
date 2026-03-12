import { describe, expect, it } from 'vitest';
import {
  assessChatGPTConnection,
  assessClaudeConnection,
  findDeepFileInputNodeId,
} from '../provider-logic';

describe('provider connection logic', () => {
  it('marks ChatGPT connected when email is present', () => {
    expect(assessChatGPTConnection({ ok: true, email: 'user@example.com', total: 42 })).toEqual({
      connected: true,
      userEmail: 'user@example.com',
      conversationCount: 42,
    });
  });

  it('marks ChatGPT connected when email is blank but the session has a user id', () => {
    expect(assessChatGPTConnection({ ok: true, id: 'ua-123', email: '', total: 0 })).toEqual({
      connected: true,
      userEmail: 'Connected',
      conversationCount: 0,
    });
  });

  it('marks ChatGPT disconnected when the probe fails', () => {
    expect(assessChatGPTConnection({ ok: false, error: 'Please sign in' })).toEqual({
      connected: false,
      error: 'Please sign in',
    });
  });

  it('marks Claude disconnected on login page without auth content', () => {
    expect(assessClaudeConnection({
      url: 'https://claude.ai/login',
      text: 'Sign in to Claude',
      hasAppContent: false,
    })).toEqual({
      connected: false,
      error: 'Please sign in to Claude in the popup window',
    });
  });

  it('keeps Claude disconnected on auth pages even if generic page chrome exists', () => {
    expect(assessClaudeConnection({
      url: 'https://claude.ai/login?returnTo=%2Fprojects',
      text: 'Welcome back Continue with Google',
      hasAppContent: true,
    })).toEqual({
      connected: false,
      error: 'Please sign in to Claude in the popup window',
    });
  });

  it('marks Claude connected when authenticated navigation is available', () => {
    expect(assessClaudeConnection({
      url: 'https://claude.ai/projects',
      text: 'Projects',
      hasAppContent: true,
    })).toEqual({
      connected: true,
      note: 'Claude popup ready',
    });
  });
});

describe('Gemini deep DOM file input discovery', () => {
  it('finds a hidden file input nested in shadow roots', () => {
    const nodeId = findDeepFileInputNodeId({
      nodeName: 'HTML',
      children: [{
        nodeName: 'BODY',
        shadowRoots: [{
          nodeName: 'DIV',
          children: [{
            nodeId: 77,
            nodeName: 'INPUT',
            attributes: ['type', 'file', 'name', 'Filedata', 'multiple', ''],
          }],
        }],
      }],
    });

    expect(nodeId).toBe(77);
  });

  it('returns null when no file input exists', () => {
    expect(findDeepFileInputNodeId({ nodeName: 'HTML', children: [{ nodeName: 'BODY' }] })).toBeNull();
  });
});
