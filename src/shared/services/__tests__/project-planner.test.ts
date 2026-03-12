import { describe, it, expect } from 'vitest';
import { ProjectPlanner } from '../project-planner';
import { ConversationTransformer } from '../conversation-transformer';
import type { LinearConversation, TopicGroup, PlannedMemoryImport, SourceProjectContainer } from '../../types';

function makeConv(id: string, title: string): LinearConversation {
  return {
    id,
    title,
    createTime: new Date('2024-06-15'),
    updateTime: new Date('2024-06-15'),
    model: 'gpt-4',
    messages: [
      { role: 'user', content: 'Hello', timestamp: null },
      { role: 'assistant', content: 'Hi there!', timestamp: null },
    ],
    messageCount: 2,
    isArchived: false,
  };
}

describe('ProjectPlanner', () => {
  const planner = new ProjectPlanner();
  const transformer = new ConversationTransformer();
  const emptyMemory: PlannedMemoryImport = { memoryText: '', sourceItems: [] };

  it('should create one project per topic group', () => {
    const convs = [makeConv('1', 'Conv A'), makeConv('2', 'Conv B')];
    const groups: TopicGroup[] = [
      { label: 'Programming', conversationIds: ['1', '2'], conversationCount: 2 },
    ];

    const plan = planner.buildPlan({
      linearConversations: convs,
      topicGroups: groups,
      transformer,
      memoryImport: emptyMemory,
    });

    expect(plan.projects).toHaveLength(1);
    expect(plan.projects[0].name).toContain('Programming');
    expect(plan.projects[0].files).toHaveLength(2);
  });

  it('should split large groups into multiple projects (max 20 files)', () => {
    const convs = Array.from({ length: 25 }, (_, i) => makeConv(`${i}`, `Conv ${i}`));
    const groups: TopicGroup[] = [
      { label: 'Big Topic', conversationIds: convs.map(c => c.id), conversationCount: 25 },
    ];

    const plan = planner.buildPlan({
      linearConversations: convs,
      topicGroups: groups,
      transformer,
      memoryImport: emptyMemory,
    });

    expect(plan.projects.length).toBe(2); // 20 + 5
    expect(plan.projects[0].files).toHaveLength(20);
    expect(plan.projects[1].files).toHaveLength(5);
    expect(plan.projects[0].name).toContain('Part 1/2');
    expect(plan.projects[1].name).toContain('Part 2/2');
  });

  it('should respect custom target limits', () => {
    const convs = Array.from({ length: 21 }, (_, i) => makeConv(`${i}`, `Conv ${i}`));
    const groups: TopicGroup[] = [
      { label: 'Gem Topic', conversationIds: convs.map(c => c.id), conversationCount: 21 },
    ];

    const plan = planner.buildPlan({
      linearConversations: convs,
      topicGroups: groups,
      transformer,
      memoryImport: emptyMemory,
    }, {
      maxFilesPerProject: 10,
      maxFileSizeBytes: 100 * 1024 * 1024,
    });

    expect(plan.projects.length).toBe(3);
    expect(plan.projects[0].files).toHaveLength(10);
    expect(plan.projects[1].files).toHaveLength(10);
    expect(plan.projects[2].files).toHaveLength(1);
  });

  it('should include correct stats', () => {
    const convs = [makeConv('1', 'A'), makeConv('2', 'B')];
    const groups: TopicGroup[] = [
      { label: 'Topic', conversationIds: ['1', '2'], conversationCount: 2 },
    ];

    const plan = planner.buildPlan({
      linearConversations: convs,
      topicGroups: groups,
      transformer,
      memoryImport: emptyMemory,
    });

    expect(plan.stats.totalConversations).toBe(2);
    expect(plan.stats.totalMessages).toBe(4);
    expect(plan.stats.plannedProjects).toBe(1);
    expect(plan.stats.plannedFiles).toBe(2);
  });

  it('preserves source project containers and groups unassigned chats into an ungrouped project', () => {
    const convs = [
      makeConv('1', 'Investing chat'),
      makeConv('2', 'Portfolio rebalance'),
      makeConv('3', 'Unrelated coding chat'),
    ];
    const groups: TopicGroup[] = [
      { label: 'Programming', conversationIds: ['1', '2', '3'], conversationCount: 3 },
    ];
    const sourceProjects: SourceProjectContainer[] = [
      {
        id: 'gizmo:g-p-investing',
        kind: 'gizmo',
        name: 'Investing',
        description: 'Imported from my Investing project',
        customInstructions: 'Answer like a careful portfolio analyst.',
        conversationIds: ['1', '2'],
        conversationCount: 2,
        externalId: 'g-p-investing',
        sourceUrl: 'https://chatgpt.com/g/g-p-investing/project',
      },
    ];

    const plan = planner.buildPlan({
      linearConversations: convs,
      topicGroups: groups,
      sourceProjects,
      transformer,
      memoryImport: emptyMemory,
    });

    expect(plan.projects).toHaveLength(2);
    expect(plan.projects[0].name).toBe('Investing');
    expect(plan.projects[0].files).toHaveLength(2);
    expect(plan.projects[0].customInstructions).toBe('Answer like a careful portfolio analyst.');
    expect(plan.projects[1].name).toBe('ChatGPT Ungrouped Chats');
    expect(plan.projects[1].files).toHaveLength(1);
    expect(plan.stats.warnings).not.toContain(
      'Skipped 1 ungrouped ChatGPT conversation. DumpGPT will not invent destination projects for chats with no source project.',
    );
  });
});
