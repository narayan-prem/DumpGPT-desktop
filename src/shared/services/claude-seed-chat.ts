import type { PlannedFile } from '../types';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export const CLAUDE_SEED_CHAT_MAX_BYTES = 120 * 1024;

export interface ClaudeSeedChatPayload {
  title: string;
  prompt: string;
  truncated: boolean;
}

export function buildClaudeSeedChat(file: PlannedFile): ClaudeSeedChatPayload | null {
  if (file.type !== 'conversation-archive') {
    return null;
  }

  const rawContent = typeof file.content === 'string' ? file.content : decoder.decode(file.content);
  const transcript = stripFrontmatter(rawContent).trim();
  const title = extractConversationTitle(transcript, file.name);

  const intro = [
    `Imported ChatGPT conversation: ${title}`,
    '',
    `This Claude chat is a migrated transcript from ChatGPT. The full archive is also stored in this project's Files area as "${file.name}".`,
    'Do not continue or analyze the conversation.',
    'Reply with exactly: Imported transcript ready.',
    '',
    '--- BEGIN TRANSCRIPT ---',
    '',
  ].join('\n');
  const outro = '\n\n--- END TRANSCRIPT ---\n';
  const truncationNotice = [
    '',
    `[DumpGPT note: this seeded chat transcript was truncated to fit Claude's message size. The full transcript remains in "${file.name}" in the project Files area.]`,
  ].join('\n');

  const availableTranscriptBytes = CLAUDE_SEED_CHAT_MAX_BYTES
    - encoder.encode(intro).byteLength
    - encoder.encode(outro).byteLength;
  const fullTranscriptBytes = encoder.encode(transcript).byteLength;

  let finalTranscript = transcript;
  let truncated = false;

  if (fullTranscriptBytes > availableTranscriptBytes) {
    const transcriptBudget = availableTranscriptBytes - encoder.encode(truncationNotice).byteLength;
    finalTranscript = truncateToByteLimit(transcript, Math.max(transcriptBudget, 0), truncationNotice);
    truncated = true;
  }

  return {
    title,
    prompt: `${intro}${finalTranscript}${outro}`,
    truncated,
  };
}

function stripFrontmatter(markdown: string): string {
  if (!markdown.startsWith('---\n')) {
    return markdown;
  }

  const endIndex = markdown.indexOf('\n---\n', 4);
  if (endIndex === -1) {
    return markdown;
  }

  return markdown.slice(endIndex + 5);
}

function extractConversationTitle(transcript: string, fallbackName: string): string {
  const heading = transcript
    .split('\n')
    .map(line => line.trim())
    .find(line => line.startsWith('# '));

  if (heading) {
    return heading.replace(/^#\s+/, '').trim();
  }

  return fallbackName
    .replace(/\.md$/i, '')
    .replace(/_/g, ' ')
    .trim();
}

function truncateToByteLimit(content: string, byteLimit: number, suffix: string): string {
  if (byteLimit <= 0) {
    return suffix.trimStart();
  }

  if (encoder.encode(content).byteLength <= byteLimit) {
    return content;
  }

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
