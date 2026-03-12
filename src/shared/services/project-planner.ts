import type {
  LinearConversation,
  TopicGroup,
  MigrationPlan,
  PlannedProject,
  PlannedFile,
  PlannedMemoryImport,
  MigrationStats,
  SourceProjectContainer,
} from '../types';
import type { ConversationTransformer } from './conversation-transformer';

export interface ProjectPlanningLimits {
  maxFilesPerProject: number;
  maxFileSizeBytes: number;
}

const encoder = new TextEncoder();

export interface PlanInput {
  linearConversations: LinearConversation[];
  topicGroups: TopicGroup[];
  sourceProjects?: SourceProjectContainer[];
  transformer: ConversationTransformer;
  memoryImport: PlannedMemoryImport;
}

/**
 * Builds a MigrationPlan that respects Claude's project constraints:
 * - Max 20 files per project
 * - Max 30MB per file
 * Preserves detected ChatGPT project containers first, then groups leftovers by topic.
 */
export class ProjectPlanner {
  buildPlan(
    input: PlanInput,
    limits: ProjectPlanningLimits = {
      maxFilesPerProject: 20,
      maxFileSizeBytes: 30 * 1024 * 1024,
    },
  ): MigrationPlan {
    const projects: PlannedProject[] = [];
    const warnings: string[] = [];
    const assignedConversationIds = new Set<string>();
    const conversationsById = new Map(input.linearConversations.map(conversation => [conversation.id, conversation]));
    const hasSourceProjects = (input.sourceProjects?.length ?? 0) > 0;

    // 1. Preserve original ChatGPT project containers when available.
    for (const sourceProject of input.sourceProjects ?? []) {
      const convs = sourceProject.conversationIds
        .map(id => conversationsById.get(id))
        .filter((conversation): conversation is LinearConversation => conversation !== undefined)
        .filter(conversation => !assignedConversationIds.has(conversation.id));

      if (convs.length === 0) {
        continue;
      }

      convs.forEach(conversation => assignedConversationIds.add(conversation.id));
      projects.push(...this.buildNamedProjects(
        sourceProject.name,
        sourceProject.description,
        sourceProject.customInstructions,
        convs,
        input.transformer,
        warnings,
        limits,
      ));
    }

    // 2. Only synthesize topic-based projects when we did not detect any real ChatGPT projects.
    if (!hasSourceProjects) {
      for (const group of input.topicGroups) {
        const convs = group.conversationIds
          .map(id => conversationsById.get(id))
          .filter((conversation): conversation is LinearConversation => conversation !== undefined)
          .filter(conversation => !assignedConversationIds.has(conversation.id));

        if (convs.length === 0) {
          continue;
        }

        convs.forEach(conversation => assignedConversationIds.add(conversation.id));
        const topicProjects = this.buildTopicProjects(
          group.label,
          convs,
          input.transformer,
          warnings,
          limits,
        );
        projects.push(...topicProjects);
      }
    } else {
      const unassignedConversations = input.linearConversations.filter(
        conversation => !assignedConversationIds.has(conversation.id),
      );

      if (unassignedConversations.length > 0) {
        unassignedConversations.forEach(conversation => assignedConversationIds.add(conversation.id));
        projects.push(...this.buildNamedProjects(
          'ChatGPT Ungrouped Chats',
          `Imported from ChatGPT conversations that were not assigned to a ChatGPT project (${unassignedConversations.length} conversation${unassignedConversations.length === 1 ? '' : 's'})`,
          undefined,
          unassignedConversations,
          input.transformer,
          warnings,
          limits,
          'ungrouped',
        ));
      }
    }

    // 2. Build stats
    const stats: MigrationStats = {
      totalConversations: input.linearConversations.length,
      totalMessages: input.linearConversations.reduce((sum, c) => sum + c.messageCount, 0),
      plannedProjects: projects.length,
      plannedFiles: projects.reduce((sum, p) => sum + p.files.length, 0),
      estimatedMemoryItems: input.memoryImport.sourceItems.length,
      warnings,
    };

    assertConversationCoverage(input.linearConversations, projects);

    return {
      id: crypto.randomUUID(),
      createdAt: new Date(),
      source: {
        zipFile: {
          name: 'export.zip',
          size: 0,
          conversationCount: input.linearConversations.length,
        },
      },
      projects,
      memoryImport: input.memoryImport,
      stats,
    };
  }

  private buildTopicProjects(
    topicLabel: string,
    conversations: LinearConversation[],
    transformer: ConversationTransformer,
    warnings: string[],
    limits: ProjectPlanningLimits,
  ): PlannedProject[] {
    return this.buildNamedProjects(
      `ChatGPT Archive: ${topicLabel}`,
      `Imported from ChatGPT — ${conversations.length} conversations about ${topicLabel}`,
      undefined,
      conversations,
      transformer,
      warnings,
      limits,
      topicLabel,
    );
  }

  private buildNamedProjects(
    name: string,
    description: string | undefined,
    customInstructions: string | undefined,
    conversations: LinearConversation[],
    transformer: ConversationTransformer,
    warnings: string[],
    limits: ProjectPlanningLimits,
    topicLabel?: string,
  ): PlannedProject[] {
    // Convert conversations to markdown files
    const allFiles: PlannedFile[] = [];
    for (const conv of conversations) {
      const markdown = transformer.linearToMarkdown(conv);
      const content = this.truncateToByteLimit(markdown, limits.maxFileSizeBytes);
      const size = encoder.encode(content).byteLength;

      if (content !== markdown) {
        warnings.push(`Conversation "${conv.title}" exceeded the target upload limit and was truncated to fit`);
      }

      allFiles.push({
        id: crypto.randomUUID(),
        name: this.sanitizeFilename(`${conv.createTime.toISOString().split('T')[0]}_${conv.title}.md`),
        content,
        size,
        type: 'conversation-archive',
        sourceConversationIds: [conv.id],
      });
    }

    // If all files fit in one project, return single project
    if (allFiles.length <= limits.maxFilesPerProject) {
      return [{
        id: crypto.randomUUID(),
        name,
        description: description ?? `Imported from ChatGPT — ${conversations.length} conversation${conversations.length === 1 ? '' : 's'}`,
        type: 'chat-archive',
        customInstructions,
        files: allFiles,
        totalSize: allFiles.reduce((sum, f) => sum + f.size, 0),
        topicLabel,
      }];
    }

    // Split into multiple projects respecting file limit
    const projects: PlannedProject[] = [];
    for (let i = 0; i < allFiles.length; i += limits.maxFilesPerProject) {
      const chunk = allFiles.slice(i, i + limits.maxFilesPerProject);
      const partNum = Math.floor(i / limits.maxFilesPerProject) + 1;
      const totalParts = Math.ceil(allFiles.length / limits.maxFilesPerProject);

      projects.push({
        id: crypto.randomUUID(),
        name: `${name} (Part ${partNum}/${totalParts})`,
        description: description
          ? `${description} — Part ${partNum} of ${totalParts}, ${chunk.length} conversation${chunk.length === 1 ? '' : 's'}`
          : `Imported from ChatGPT — Part ${partNum} of ${totalParts}, ${chunk.length} conversation${chunk.length === 1 ? '' : 's'}`,
        type: 'chat-archive',
        customInstructions,
        files: chunk,
        totalSize: chunk.reduce((sum, f) => sum + f.size, 0),
        topicLabel,
      });
    }

    return projects;
  }

  private sanitizeFilename(name: string): string {
    return name
      .replace(/[<>:"/\\|?*]/g, '_')
      .replace(/\s+/g, '_')
      .replace(/_+/g, '_')
      .slice(0, 200);
  }

  private truncateToByteLimit(content: string, byteLimit: number): string {
    if (encoder.encode(content).byteLength <= byteLimit) {
      return content;
    }

    const suffix = '\n\n...[truncated by DumpGPT to fit the destination file-size limit]\n';
    let low = 0;
    let high = content.length;

    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      const candidate = content.slice(0, mid) + suffix;

      if (encoder.encode(candidate).byteLength <= byteLimit) {
        low = mid;
      } else {
        high = mid - 1;
      }
    }

    return content.slice(0, low) + suffix;
  }
}

function assertConversationCoverage(
  conversations: LinearConversation[],
  projects: PlannedProject[],
): void {
  const expectedIds = new Set(conversations.map(conversation => conversation.id));
  const assignedCounts = new Map<string, number>();

  for (const project of projects) {
    for (const file of project.files) {
      for (const sourceConversationId of file.sourceConversationIds ?? []) {
        assignedCounts.set(sourceConversationId, (assignedCounts.get(sourceConversationId) ?? 0) + 1);
      }
    }
  }

  const missing = conversations
    .filter(conversation => !assignedCounts.has(conversation.id))
    .map(conversation => conversation.title);
  const duplicated = Array.from(assignedCounts.entries())
    .filter(([, count]) => count > 1)
    .map(([conversationId]) => conversations.find(conversation => conversation.id === conversationId)?.title ?? conversationId);
  const unknown = Array.from(assignedCounts.keys())
    .filter(conversationId => !expectedIds.has(conversationId));

  if (missing.length === 0 && duplicated.length === 0 && unknown.length === 0) {
    return;
  }

  const parts: string[] = [];
  if (missing.length > 0) {
    parts.push(`missing ${missing.length} conversation(s): ${missing.slice(0, 5).join(', ')}`);
  }
  if (duplicated.length > 0) {
    parts.push(`duplicated ${duplicated.length} conversation(s): ${duplicated.slice(0, 5).join(', ')}`);
  }
  if (unknown.length > 0) {
    parts.push(`unknown assigned ids: ${unknown.slice(0, 5).join(', ')}`);
  }

  throw new Error(`Project plan does not cover the ChatGPT conversations correctly: ${parts.join(' | ')}`);
}
