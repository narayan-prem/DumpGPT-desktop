import { describe, expect, it } from 'vitest';
import { buildSourceProjectContainers } from '../source-projects';
import type { OpenAIConversation, SourceProjectContainer } from '../../types';

function makeConversation(id: string, overrides: Partial<OpenAIConversation> = {}): OpenAIConversation {
  return {
    id,
    title: `Conversation ${id}`,
    create_time: 1718409600,
    update_time: 1718409600,
    current_node: '',
    mapping: {},
    ...overrides,
  };
}

describe('buildSourceProjectContainers', () => {
  it('keeps discovered gizmo projects and filters missing conversations', () => {
    const conversations = [
      makeConversation('1', { gizmo_id: 'g-p-investing', conversation_template_id: 'g-p-investing' }),
      makeConversation('2', { gizmo_id: 'g-p-investing', conversation_template_id: 'g-p-investing' }),
    ];
    const seedProjects: SourceProjectContainer[] = [
      {
        id: 'gizmo:g-p-investing',
        kind: 'gizmo',
        name: 'Investing',
        description: 'My investing project',
        customInstructions: 'Be careful.',
        conversationIds: ['1', '2', 'missing'],
        conversationCount: 3,
        externalId: 'g-p-investing',
        sourceUrl: 'https://chatgpt.com/g/g-p-investing/project',
      },
    ];

    const projects = buildSourceProjectContainers(conversations, seedProjects);
    expect(projects).toHaveLength(1);
    expect(projects[0].name).toBe('Investing');
    expect(projects[0].conversationIds).toEqual(['1', '2']);
    expect(projects[0].conversationCount).toBe(2);
  });

  it('falls back to workspace and gizmo grouping when no metadata is provided', () => {
    const conversations = [
      makeConversation('1', { workspace_id: 'ws-123' }),
      makeConversation('2', { workspace_id: 'ws-123' }),
      makeConversation('3', { gizmo_id: 'g-p-investing', conversation_template_id: 'g-p-investing' }),
    ];

    const projects = buildSourceProjectContainers(conversations);

    expect(projects).toHaveLength(2);
    expect(projects.find(project => project.id === 'workspace:ws-123')?.conversationIds).toEqual(['1', '2']);
    expect(projects.find(project => project.id === 'gizmo:g-p-investing')?.conversationIds).toEqual(['3']);
  });
});
