import type {
  LinearConversation,
  PlannedMemoryImport,
  MemorySourceItem,
} from '../types';

interface MemoryInput {
  customInstructions?: {
    aboutUser: string;
    responseStyle: string;
  };
  conversations?: LinearConversation[];
}

/**
 * Generates structured text for Claude's memory import feature.
 * Combines custom instructions, ChatGPT memories, and conversation patterns.
 */
export class MemoryGenerator {
  generate(input: MemoryInput): PlannedMemoryImport {
    const sourceItems: MemorySourceItem[] = [];

    // 1. Custom Instructions → "about user" portion
    if (input.customInstructions?.aboutUser?.trim()) {
      const lines = input.customInstructions.aboutUser
        .split('\n')
        .map(l => l.trim())
        .filter(Boolean);

      for (const line of lines) {
        sourceItems.push({
          text: line,
          source: 'custom-instructions',
        });
      }
    }

    // 2. Extract patterns from conversations (lightweight heuristic)
    if (input.conversations?.length) {
      const patterns = this.extractConversationPatterns(input.conversations);
      for (const pattern of patterns) {
        sourceItems.push({
          text: pattern,
          source: 'conversation-pattern',
        });
      }
    }

    // Format for Claude's memory import
    const memoryText = this.formatForImport(sourceItems, input.customInstructions?.responseStyle);

    return { memoryText, sourceItems };
  }

  private extractConversationPatterns(conversations: LinearConversation[]): string[] {
    const patterns: string[] = [];

    // Detect frequently used programming languages
    const langCounts = new Map<string, number>();
    const langKeywords: Record<string, string[]> = {
      'TypeScript': ['typescript', '.ts', 'tsx', 'interface ', 'type '],
      'Python': ['python', '.py', 'import ', 'def ', 'class '],
      'JavaScript': ['javascript', '.js', 'const ', 'let ', 'var ', 'function'],
      'Rust': ['rust', '.rs', 'fn ', 'impl ', 'struct ', 'enum '],
      'Go': ['golang', '.go', 'func ', 'package '],
    };

    for (const conv of conversations) {
      const text = conv.messages.map(m => m.content).join(' ').toLowerCase();
      for (const [lang, keywords] of Object.entries(langKeywords)) {
        for (const kw of keywords) {
          if (text.includes(kw)) {
            langCounts.set(lang, (langCounts.get(lang) || 0) + 1);
            break; // count once per conversation per language
          }
        }
      }
    }

    // Report languages used in >10% of conversations
    const threshold = Math.max(2, conversations.length * 0.1);
    const topLangs = [...langCounts.entries()]
      .filter(([, count]) => count >= threshold)
      .sort((a, b) => b[1] - a[1])
      .map(([lang]) => lang);

    if (topLangs.length > 0) {
      patterns.push(`Frequently uses: ${topLangs.join(', ')}`);
    }

    // Detect common topics
    const topicSignals: Record<string, number> = {};
    for (const conv of conversations) {
      const title = conv.title.toLowerCase();
      if (title.includes('debug') || title.includes('fix') || title.includes('error')) {
        topicSignals['debugging'] = (topicSignals['debugging'] || 0) + 1;
      }
      if (title.includes('build') || title.includes('create') || title.includes('implement')) {
        topicSignals['building projects'] = (topicSignals['building projects'] || 0) + 1;
      }
      if (title.includes('explain') || title.includes('what is') || title.includes('how does')) {
        topicSignals['learning/explanations'] = (topicSignals['learning/explanations'] || 0) + 1;
      }
      if (title.includes('write') || title.includes('draft') || title.includes('edit')) {
        topicSignals['writing assistance'] = (topicSignals['writing assistance'] || 0) + 1;
      }
    }

    const commonTopics = Object.entries(topicSignals)
      .filter(([, count]) => count >= threshold)
      .sort((a, b) => b[1] - a[1])
      .map(([topic]) => topic);

    if (commonTopics.length > 0) {
      patterns.push(`Common use cases: ${commonTopics.join(', ')}`);
    }

    return patterns;
  }

  private formatForImport(items: MemorySourceItem[], responseStyle?: string): string {
    const sections: string[] = [];

    // About the user
    const aboutItems = items.filter(i => i.source === 'custom-instructions');
    if (aboutItems.length > 0) {
      sections.push('## About Me');
      for (const item of aboutItems) {
        sections.push(`- ${item.text}`);
      }
    }

    // Patterns from conversations
    const patternItems = items.filter(i => i.source === 'conversation-pattern');
    if (patternItems.length > 0) {
      sections.push('');
      sections.push('## My Preferences & Patterns');
      for (const item of patternItems) {
        sections.push(`- ${item.text}`);
      }
    }

    // Response style preferences
    if (responseStyle?.trim()) {
      sections.push('');
      sections.push('## How I Prefer Responses');
      const lines = responseStyle.split('\n').map(l => l.trim()).filter(Boolean);
      for (const line of lines) {
        sections.push(`- ${line}`);
      }
    }

    return sections.join('\n');
  }
}
