import { describe, it, expect } from 'vitest';
import {
  buildScopeWarnings,
  collectAttachmentReferences,
  collectCustomGptConversations,
} from '../source-audit';
import type { OpenAIConversation } from '../../types';

function makeConversation(overrides: Partial<OpenAIConversation> = {}): OpenAIConversation {
  return {
    id: 'conv-1',
    title: 'Investigate attachment issue',
    create_time: 1700000000,
    update_time: 1700000100,
    current_node: 'node-2',
    mapping: {
      root: {
        id: 'root',
        message: null,
        parent: null,
        children: ['node-1'],
      },
      'node-1': {
        id: 'node-1',
        message: {
          id: 'msg-1',
          author: { role: 'user' },
          create_time: 1700000000,
          update_time: null,
          content: {
            content_type: 'multimodal_text',
            parts: ['See attached', { asset_pointer: 'file-123' }],
          },
          metadata: {},
          status: 'finished_successfully',
          weight: 1,
        },
        parent: 'root',
        children: ['node-2'],
      },
      'node-2': {
        id: 'node-2',
        message: {
          id: 'msg-2',
          author: { role: 'assistant' },
          create_time: 1700000010,
          update_time: null,
          content: {
            content_type: 'text',
            parts: ['Looks good'],
          },
          metadata: {},
          status: 'finished_successfully',
          weight: 1,
        },
        parent: 'node-1',
        children: [],
      },
    },
    ...overrides,
  };
}

describe('source-audit', () => {
  it('collects attachment references from conversation parts', () => {
    const refs = collectAttachmentReferences([makeConversation()]);
    expect(refs).toEqual([
      {
        conversationId: 'conv-1',
        title: 'Investigate attachment issue',
        messageId: 'msg-1',
        assetPointer: 'file-123',
      },
    ]);
  });

  it('collects custom GPT conversations', () => {
    const items = collectCustomGptConversations([
      makeConversation({ gizmo_id: 'g-abc' }),
      makeConversation({ id: 'conv-2', gizmo_id: undefined }),
    ]);

    expect(items).toEqual([
      {
        conversationId: 'conv-1',
        title: 'Investigate attachment issue',
        gizmoId: 'g-abc',
      },
    ]);
  });

  it('builds warnings for unsupported scope', () => {
    const warnings = buildScopeWarnings(
      [makeConversation({ gizmo_id: 'g-abc' })],
      [{ path: 'files/foo.txt', originalName: 'foo.txt', size: 42 }],
    );

    expect(warnings).toHaveLength(2);
    expect(warnings[0]).toContain('attachment or image reference');
    expect(warnings[0]).toContain('1 exported attachment file');
    expect(warnings[1]).toContain('custom GPT');
  });
});
