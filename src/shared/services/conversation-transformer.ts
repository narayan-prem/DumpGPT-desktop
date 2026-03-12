import type {
  OpenAIConversation,
  OpenAIMessageNode,
  OpenAIContent,
  LinearConversation,
  LinearMessage,
} from '../types';

/**
 * Transforms OpenAI conversation tree structures into linear Markdown documents.
 *
 * OpenAI conversations are stored as trees (mapping of node_id → node).
 * We walk from current_node backward via parent pointers, reverse to get
 * chronological order, then render as Markdown.
 */
export class ConversationTransformer {
  /**
   * Linearize an OpenAI conversation tree into a flat message list.
   */
  linearize(conversation: OpenAIConversation): LinearConversation {
    const messages: LinearMessage[] = [];
    const mapping = conversation.mapping;

    // Walk from current_node backward through parents
    const nodeChain: OpenAIMessageNode[] = [];
    let nodeId: string | null = conversation.current_node;

    while (nodeId && mapping[nodeId]) {
      nodeChain.push(mapping[nodeId]);
      nodeId = mapping[nodeId].parent;
    }

    // Reverse to chronological order
    nodeChain.reverse();

    let model = conversation.default_model_slug || '';

    for (const node of nodeChain) {
      if (!node.message) continue;
      const msg = node.message;

      // Skip system messages and hidden messages
      if (msg.author.role === 'system') continue;
      if (msg.metadata?.is_visually_hidden_from_conversation) continue;

      const content = this.extractContent(msg.content);
      if (!content.trim()) continue;

      // Track model from metadata
      if (msg.metadata?.model_slug) {
        model = msg.metadata.model_slug as string;
      }

      messages.push({
        role: msg.author.role as LinearMessage['role'],
        content,
        timestamp: msg.create_time,
        model: msg.metadata?.model_slug as string | undefined,
        authorName: msg.author.name,
      });
    }

    return {
      id: conversation.id,
      title: conversation.title || 'Untitled Conversation',
      createTime: new Date(conversation.create_time * 1000),
      updateTime: new Date(conversation.update_time * 1000),
      model,
      messages,
      messageCount: messages.length,
      gizmoId: conversation.gizmo_id,
      conversationTemplateId: conversation.conversation_template_id,
      workspaceId: conversation.workspace_id,
      isArchived: conversation.is_archived || false,
    };
  }

  /**
   * Convert an OpenAI conversation to a Markdown document with YAML frontmatter.
   */
  toMarkdown(conversation: OpenAIConversation): string {
    const linear = this.linearize(conversation);
    return this.linearToMarkdown(linear);
  }

  /**
   * Render a LinearConversation as Markdown.
   */
  linearToMarkdown(conv: LinearConversation): string {
    const dateStr = conv.createTime.toISOString().split('T')[0];
    const lines: string[] = [];

    // YAML frontmatter
    lines.push('---');
    lines.push(`title: "${this.escapeYaml(conv.title)}"`);
    lines.push(`date: ${dateStr}`);
    lines.push(`model: ${conv.model || 'unknown'}`);
    lines.push(`messages: ${conv.messageCount}`);
    if (conv.gizmoId) lines.push(`gizmo_id: ${conv.gizmoId}`);
    if (conv.conversationTemplateId) lines.push(`conversation_template_id: ${conv.conversationTemplateId}`);
    if (conv.workspaceId) lines.push(`workspace_id: ${conv.workspaceId}`);
    lines.push('---');
    lines.push('');
    lines.push(`# ${conv.title}`);
    lines.push('');

    for (const msg of conv.messages) {
      const roleLabel = this.formatRole(msg.role, msg.authorName);
      const timeStr = msg.timestamp
        ? new Date(msg.timestamp * 1000).toISOString().replace('T', ' ').replace(/\.\d+Z$/, ' UTC')
        : '';

      lines.push(`## ${roleLabel}${timeStr ? ` (${timeStr})` : ''}`);
      lines.push('');
      lines.push(msg.content);
      lines.push('');
    }

    return lines.join('\n');
  }

  /**
   * Extract plain text from OpenAI's content structure.
   */
  private extractContent(content: OpenAIContent): string {
    if (!content) return '';

    switch (content.content_type) {
      case 'text':
        return this.extractTextParts(content.parts);

      case 'code':
        return content.text
          ? `\`\`\`${content.language || ''}\n${this.sanitizeText(content.text)}\n\`\`\``
          : '';

      case 'execution_output':
        return content.text
          ? `**Execution Output:**\n\`\`\`\n${this.sanitizeText(content.text)}\n\`\`\``
          : '';

      case 'tether_browsing_display':
        return this.extractTextParts(content.parts);

      case 'tether_quote':
        return content.text ? `> ${this.sanitizeText(content.text)}` : '';

      case 'multimodal_text':
        return this.extractMultimodalParts(content.parts);

      case 'system_error':
        return content.text ? `*[System Error: ${this.sanitizeText(content.text)}]*` : '';

      default:
        return this.extractTextParts(content.parts);
    }
  }

  private extractTextParts(parts?: (string | { text?: string; asset_pointer?: string })[]) : string {
    if (!parts) return '';
    return parts
      .map(part => {
        if (typeof part === 'string') return this.sanitizeText(part);
        if (part && typeof part === 'object') {
          if (part.text) return this.sanitizeText(part.text);
          if (part.asset_pointer) return `*[File: ${part.asset_pointer}]*`;
        }
        return '';
      })
      .filter(part => part.trim().length > 0)
      .join('\n');
  }

  private extractMultimodalParts(parts?: (string | { content_type?: string; text?: string; asset_pointer?: string })[]): string {
    if (!parts) return '';
    return parts
      .map(part => {
        if (typeof part === 'string') return this.sanitizeText(part);
        if (part && typeof part === 'object') {
          if (part.text) return this.sanitizeText(part.text);
          if (part.asset_pointer) return `*[Image: ${part.asset_pointer}]*`;
        }
        return '';
      })
      .filter(part => part.trim().length > 0)
      .join('\n');
  }

  private formatRole(role: string, authorName?: string): string {
    switch (role) {
      case 'user': return '**User**';
      case 'assistant': return '**Assistant**';
      case 'tool': return `**Tool${authorName ? ` (${authorName})` : ''}**`;
      default: return `**${role}**`;
    }
  }

  private escapeYaml(str: string): string {
    return str.replace(/"/g, '\\"').replace(/\n/g, ' ');
  }

  private sanitizeText(text: string): string {
    return text
      .replace(/(?:cite|filecite|navlist)[^]+/gu, '')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n');
  }
}
