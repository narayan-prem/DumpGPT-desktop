import { describe, it, expect } from 'vitest';
import { ConversationTransformer } from '../conversation-transformer';
import type { OpenAIConversation } from '../../types';

function makeConversation(overrides: Partial<OpenAIConversation> = {}): OpenAIConversation {
  return {
    id: 'conv-1',
    title: 'Test Conversation',
    create_time: 1700000000,
    update_time: 1700001000,
    current_node: 'node-3',
    mapping: {
      'node-root': {
        id: 'node-root',
        message: null,
        parent: null,
        children: ['node-1'],
      },
      'node-1': {
        id: 'node-1',
        message: {
          id: 'msg-1',
          author: { role: 'system' },
          create_time: 1700000000,
          update_time: null,
          content: { content_type: 'text', parts: ['You are a helpful assistant.'] },
          metadata: {},
          status: 'finished_successfully',
          weight: 1,
        },
        parent: 'node-root',
        children: ['node-2'],
      },
      'node-2': {
        id: 'node-2',
        message: {
          id: 'msg-2',
          author: { role: 'user' },
          create_time: 1700000100,
          update_time: null,
          content: { content_type: 'text', parts: ['Hello, how are you?'] },
          metadata: {},
          status: 'finished_successfully',
          weight: 1,
        },
        parent: 'node-1',
        children: ['node-3'],
      },
      'node-3': {
        id: 'node-3',
        message: {
          id: 'msg-3',
          author: { role: 'assistant' },
          create_time: 1700000200,
          update_time: null,
          content: { content_type: 'text', parts: ["I'm doing well! How can I help you today?"] },
          metadata: { model_slug: 'gpt-4' },
          status: 'finished_successfully',
          weight: 1,
        },
        parent: 'node-2',
        children: [],
      },
    },
    ...overrides,
  };
}

describe('ConversationTransformer', () => {
  const transformer = new ConversationTransformer();

  describe('linearize', () => {
    it('should linearize a simple conversation tree', () => {
      const conv = makeConversation();
      const result = transformer.linearize(conv);

      expect(result.id).toBe('conv-1');
      expect(result.title).toBe('Test Conversation');
      expect(result.messages).toHaveLength(2); // system filtered out
      expect(result.messages[0].role).toBe('user');
      expect(result.messages[0].content).toBe('Hello, how are you?');
      expect(result.messages[1].role).toBe('assistant');
      expect(result.messages[1].content).toContain("I'm doing well");
    });

    it('should pick up the model slug', () => {
      const conv = makeConversation();
      const result = transformer.linearize(conv);
      expect(result.model).toBe('gpt-4');
    });

    it('should handle conversations with no title', () => {
      const conv = makeConversation({ title: '' });
      const result = transformer.linearize(conv);
      expect(result.title).toBe('Untitled Conversation');
    });

    it('should filter out visually hidden messages', () => {
      const conv = makeConversation();
      conv.mapping['node-2'].message!.metadata.is_visually_hidden_from_conversation = true;
      const result = transformer.linearize(conv);
      expect(result.messages).toHaveLength(1); // only assistant
    });
  });

  describe('toMarkdown', () => {
    it('should produce valid markdown with frontmatter', () => {
      const conv = makeConversation();
      const md = transformer.toMarkdown(conv);

      expect(md).toContain('---');
      expect(md).toContain('title: "Test Conversation"');
      expect(md).toContain('model: gpt-4');
      expect(md).toContain('messages: 2');
      expect(md).toContain('# Test Conversation');
      expect(md).toContain('## **User**');
      expect(md).toContain('## **Assistant**');
      expect(md).toContain('Hello, how are you?');
    });

    it('should handle code blocks in content', () => {
      const conv = makeConversation();
      conv.mapping['node-2'].message!.content = {
        content_type: 'code',
        text: 'console.log("hello")',
        language: 'javascript',
      };
      const md = transformer.toMarkdown(conv);
      expect(md).toContain('```javascript');
      expect(md).toContain('console.log("hello")');
    });

    it('should handle multimodal content with image references', () => {
      const conv = makeConversation();
      conv.mapping['node-2'].message!.content = {
        content_type: 'multimodal_text',
        parts: [
          'Look at this image:',
          { asset_pointer: 'file-abc123' },
        ],
      };
      const md = transformer.toMarkdown(conv);
      expect(md).toContain('Look at this image:');
      expect(md).toContain('*[Image: file-abc123]*');
    });

    it('should strip ChatGPT citation artifacts from exported markdown', () => {
      const conv = makeConversation();
      conv.mapping['node-3'].message!.content = {
        content_type: 'text',
        parts: ['Here is the answer. citeturn0search1turn0search10'],
      };
      const md = transformer.toMarkdown(conv);

      expect(md).toContain('Here is the answer.');
      expect(md).not.toContain('cite');
      expect(md).not.toContain('turn0search1');
    });
  });

  describe('edge cases', () => {
    it('should handle empty conversations', () => {
      const conv = makeConversation({
        current_node: 'node-root',
        mapping: {
          'node-root': {
            id: 'node-root',
            message: null,
            parent: null,
            children: [],
          },
        },
      });
      const result = transformer.linearize(conv);
      expect(result.messages).toHaveLength(0);
    });

    it('should handle missing current_node gracefully', () => {
      const conv = makeConversation({
        current_node: 'nonexistent',
      });
      const result = transformer.linearize(conv);
      expect(result.messages).toHaveLength(0);
    });

    it('should handle execution output content', () => {
      const conv = makeConversation();
      conv.mapping['node-3'].message!.content = {
        content_type: 'execution_output',
        text: '42',
      };
      const md = transformer.toMarkdown(conv);
      expect(md).toContain('**Execution Output:**');
      expect(md).toContain('42');
    });
  });
});
