import { describe, it, expect } from 'vitest';
import { MemoryGenerator } from '../memory-generator';

describe('MemoryGenerator', () => {
  const gen = new MemoryGenerator();

  it('should format custom instructions into memory text', () => {
    const result = gen.generate({
      customInstructions: {
        aboutUser: 'I am a software engineer working at Acme Corp.\nI prefer TypeScript.',
        responseStyle: 'Be concise. Use code examples.',
      },
    });

    expect(result.memoryText).toContain('## About Me');
    expect(result.memoryText).toContain('software engineer');
    expect(result.memoryText).toContain('## How I Prefer Responses');
    expect(result.memoryText).toContain('Be concise');
    expect(result.sourceItems.length).toBe(2); // 2 lines from aboutUser
  });

  it('should handle empty input gracefully', () => {
    const result = gen.generate({});
    expect(result.memoryText).toBe('');
    expect(result.sourceItems).toHaveLength(0);
  });

  it('should detect programming language patterns from conversations', () => {
    const result = gen.generate({
      conversations: Array.from({ length: 10 }, (_, i) => ({
        id: `conv-${i}`,
        title: `TypeScript question ${i}`,
        createTime: new Date(),
        updateTime: new Date(),
        model: 'gpt-4',
        messages: [
          { role: 'user' as const, content: 'How do I use typescript interface for this .ts file?', timestamp: null },
          { role: 'assistant' as const, content: 'Here is an example...', timestamp: null },
        ],
        messageCount: 2,
        isArchived: false,
      })),
    });

    expect(result.memoryText).toContain('TypeScript');
  });
});
