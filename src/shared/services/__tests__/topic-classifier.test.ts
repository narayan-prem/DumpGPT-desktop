import { describe, it, expect } from 'vitest';
import { TopicClassifier } from '../topic-classifier';
import type { LinearConversation } from '../../types';

function makeLinearConv(id: string, title: string, messageContent: string, date?: Date): LinearConversation {
  return {
    id,
    title,
    createTime: date || new Date('2024-06-15'),
    updateTime: date || new Date('2024-06-15'),
    model: 'gpt-4',
    messages: [
      { role: 'user', content: messageContent, timestamp: null },
      { role: 'assistant', content: 'Sure, here is the answer.', timestamp: null },
    ],
    messageCount: 2,
    isArchived: false,
  };
}

describe('TopicClassifier', () => {
  const classifier = new TopicClassifier();

  it('should classify programming conversations', () => {
    const convs = [
      makeLinearConv('1', 'Debug TypeScript error', 'I have a typescript compile error in my function'),
      makeLinearConv('2', 'Fix React bug', 'My react component has a runtime error when I deploy'),
    ];

    const groups = classifier.classify(convs);
    const programmingGroup = groups.find(g => g.label === 'Programming');
    expect(programmingGroup).toBeDefined();
    expect(programmingGroup!.conversationCount).toBe(2);
  });

  it('should classify writing conversations', () => {
    const convs = [
      makeLinearConv('1', 'Write a blog post', 'Help me draft a blog article about productivity'),
      makeLinearConv('2', 'Edit my essay', 'Can you proofread this essay and fix the grammar?'),
    ];

    const groups = classifier.classify(convs);
    const writingGroup = groups.find(g => g.label === 'Writing & Content');
    expect(writingGroup).toBeDefined();
    expect(writingGroup!.conversationCount).toBe(2);
  });

  it('should fall back to quarter-based grouping for unclear topics', () => {
    const convs = [
      makeLinearConv('1', 'Random question', 'Tell me something interesting', new Date('2024-01-15')),
      makeLinearConv('2', 'Another random thing', 'What do you think about this?', new Date('2024-04-15')),
    ];

    const groups = classifier.classify(convs);
    expect(groups.some(g => g.label === 'Q1 2024')).toBe(true);
    expect(groups.some(g => g.label === 'Q2 2024')).toBe(true);
  });

  it('should sort groups by conversation count descending', () => {
    const convs = [
      makeLinearConv('1', 'Code review', 'Review this python function def'),
      makeLinearConv('2', 'Debug api', 'My api endpoint returns an error'),
      makeLinearConv('3', 'Write story', 'Help me write a creative fiction story'),
    ];

    const groups = classifier.classify(convs);
    expect(groups[0].conversationCount).toBeGreaterThanOrEqual(groups[groups.length - 1].conversationCount);
  });
});
