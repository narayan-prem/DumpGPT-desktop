import { describe, expect, it } from 'vitest';
import { buildClaudeSeedChat, CLAUDE_SEED_CHAT_MAX_BYTES } from '../claude-seed-chat';
import type { PlannedFile } from '../../types';

function makeFile(content: string): PlannedFile {
  return {
    id: 'file-1',
    name: '2024-06-15_Test_Conversation.md',
    content,
    size: content.length,
    type: 'conversation-archive',
    sourceConversationIds: ['conv-1'],
  };
}

describe('buildClaudeSeedChat', () => {
  it('strips markdown frontmatter and keeps the conversation heading', () => {
    const seed = buildClaudeSeedChat(makeFile([
      '---',
      'title: "Test Conversation"',
      'date: 2024-06-15',
      '---',
      '',
      '# Test Conversation',
      '',
      '## **User**',
      '',
      'Hello there',
      '',
      '## **Assistant**',
      '',
      'Hi back',
    ].join('\n')));

    expect(seed).not.toBeNull();
    expect(seed?.title).toBe('Test Conversation');
    expect(seed?.prompt).toContain('Imported ChatGPT conversation: Test Conversation');
    expect(seed?.prompt).toContain('# Test Conversation');
    expect(seed?.prompt).not.toContain('title: "Test Conversation"');
  });

  it('truncates oversized transcripts and preserves the file reference note', () => {
    const oversized = '# Huge Conversation\n\n' + 'A'.repeat(CLAUDE_SEED_CHAT_MAX_BYTES * 2);
    const seed = buildClaudeSeedChat(makeFile(oversized));

    expect(seed).not.toBeNull();
    expect(seed?.truncated).toBe(true);
    expect(seed?.prompt).toContain('full transcript remains');
    expect(seed?.prompt.length).toBeLessThan(oversized.length);
  });
});
