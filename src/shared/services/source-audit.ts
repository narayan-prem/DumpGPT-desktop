import type { ExportFileAsset, OpenAIConversation, OpenAIContentPart } from '../types';

export interface AttachmentReference {
  conversationId: string;
  title: string;
  messageId: string;
  assetPointer: string;
}

export interface CustomGptConversation {
  conversationId: string;
  title: string;
  gizmoId: string;
}

export function collectAttachmentReferences(conversations: OpenAIConversation[]): AttachmentReference[] {
  const references: AttachmentReference[] = [];

  for (const conversation of conversations) {
    for (const node of Object.values(conversation.mapping)) {
      const parts = node.message?.content?.parts;
      if (!parts?.length || !node.message) continue;

      for (const part of parts) {
        if (typeof part === 'string') continue;
        const contentPart = part as OpenAIContentPart;
        if (!contentPart.asset_pointer) continue;

        references.push({
          conversationId: conversation.id,
          title: conversation.title || 'Untitled Conversation',
          messageId: node.message.id,
          assetPointer: contentPart.asset_pointer,
        });
      }
    }
  }

  return references;
}

export function collectCustomGptConversations(conversations: OpenAIConversation[]): CustomGptConversation[] {
  return conversations
    .filter((conversation): conversation is OpenAIConversation & { gizmo_id: string } => !!conversation.gizmo_id)
    .map(conversation => ({
      conversationId: conversation.id,
      title: conversation.title || 'Untitled Conversation',
      gizmoId: conversation.gizmo_id,
    }));
}

export function buildScopeWarnings(
  conversations: OpenAIConversation[],
  fileAssets: ExportFileAsset[] = [],
): string[] {
  const warnings: string[] = [];
  const attachmentRefs = collectAttachmentReferences(conversations);
  const customGptConversations = collectCustomGptConversations(conversations);

  if (attachmentRefs.length > 0) {
    const inventoryNote = fileAssets.length > 0
      ? ` The ZIP import found ${fileAssets.length} exported attachment file(s).`
      : '';
    warnings.push(
      `${attachmentRefs.length} attachment or image reference(s) were detected.${inventoryNote} DumpGPT preserves the references in the chat archive but does not upload binary attachments to the destination automatically.`,
    );
  }

  if (customGptConversations.length > 0) {
    warnings.push(
      `${customGptConversations.length} conversation(s) came from custom GPTs. DumpGPT migrates the conversation transcripts only; custom GPT definitions stay in ChatGPT.`,
    );
  }

  return warnings;
}
