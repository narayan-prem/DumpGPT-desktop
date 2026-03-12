import type { OpenAIConversation, SourceProjectContainer } from '../types';

interface SeedProject {
  id: string;
  kind: SourceProjectContainer['kind'];
  name: string;
  description?: string;
  customInstructions?: string;
  conversationIds: string[];
  externalId: string;
  sourceUrl?: string;
}

export function buildSourceProjectContainers(
  conversations: OpenAIConversation[],
  seedProjects: SeedProject[] = [],
): SourceProjectContainer[] {
  const conversationIds = new Set(conversations.map(conversation => conversation.id));
  const seenProjectIds = new Set<string>();
  const assignedConversationIds = new Set<string>();
  const projects: SourceProjectContainer[] = [];

  for (const seed of seedProjects) {
    const dedupedConversationIds = dedupeConversationIds(seed.conversationIds)
      .filter(conversationId => conversationIds.has(conversationId));

    if (dedupedConversationIds.length === 0 || seenProjectIds.has(seed.id)) {
      continue;
    }

    dedupedConversationIds.forEach(conversationId => assignedConversationIds.add(conversationId));
    seenProjectIds.add(seed.id);
    projects.push({
      id: seed.id,
      kind: seed.kind,
      name: seed.name.trim() || fallbackProjectName(seed.kind, seed.externalId),
      description: normalizeOptionalText(seed.description),
      customInstructions: normalizeOptionalText(seed.customInstructions),
      conversationIds: dedupedConversationIds,
      conversationCount: dedupedConversationIds.length,
      externalId: seed.externalId,
      sourceUrl: seed.sourceUrl,
    });
  }

  const workspaceBuckets = new Map<string, string[]>();
  const gizmoBuckets = new Map<string, string[]>();

  for (const conversation of conversations) {
    if (assignedConversationIds.has(conversation.id)) {
      continue;
    }

    if (conversation.workspace_id) {
      const bucket = workspaceBuckets.get(conversation.workspace_id) ?? [];
      bucket.push(conversation.id);
      workspaceBuckets.set(conversation.workspace_id, bucket);
      continue;
    }

    const gizmoId = conversation.gizmo_id ?? conversation.conversation_template_id;
    if (gizmoId) {
      const bucket = gizmoBuckets.get(gizmoId) ?? [];
      bucket.push(conversation.id);
      gizmoBuckets.set(gizmoId, bucket);
    }
  }

  for (const [workspaceId, ids] of workspaceBuckets) {
    const id = `workspace:${workspaceId}`;
    if (seenProjectIds.has(id)) {
      continue;
    }
    const conversationIds = dedupeConversationIds(ids);
    projects.push({
      id,
      kind: 'workspace',
      name: fallbackProjectName('workspace', workspaceId),
      conversationIds,
      conversationCount: conversationIds.length,
      externalId: workspaceId,
    });
    seenProjectIds.add(id);
  }

  for (const [gizmoId, ids] of gizmoBuckets) {
    const id = `gizmo:${gizmoId}`;
    if (seenProjectIds.has(id)) {
      continue;
    }
    const conversationIds = dedupeConversationIds(ids);
    projects.push({
      id,
      kind: 'gizmo',
      name: fallbackProjectName('gizmo', gizmoId),
      conversationIds,
      conversationCount: conversationIds.length,
      externalId: gizmoId,
    });
    seenProjectIds.add(id);
  }

  return projects.filter(project => project.conversationIds.length > 0);
}

function dedupeConversationIds(ids: string[]): string[] {
  return Array.from(new Set(ids.filter(Boolean)));
}

function normalizeOptionalText(value: string | undefined): string | undefined {
  const normalized = value?.trim();
  return normalized ? normalized : undefined;
}

function fallbackProjectName(kind: SourceProjectContainer['kind'], externalId: string): string {
  const shortId = externalId.slice(0, 8);
  return kind === 'workspace'
    ? `ChatGPT Project ${shortId}`
    : `ChatGPT Project ${shortId}`;
}
