import JSZip from 'jszip';
import type {
  ExportFileAsset,
  MigrationPlan,
  MigrationStep,
  MigrationTarget,
  OpenAIExportData,
  ScrapedChatGPTData,
} from '../../shared/types';
import {
  collectAttachmentReferences,
  collectCustomGptConversations,
} from '../../shared/services/source-audit';
import { buildClaudeSeedChat } from '../../shared/services/claude-seed-chat';
import { buildGemInstructions } from '../../shared/services/gemini-instructions';
import { TARGET_ITEM_LABELS, TARGET_LABELS } from '../../shared/target-config';

interface ManualExportOptions {
  plan: MigrationPlan;
  steps: MigrationStep[];
  target: MigrationTarget;
  exportData?: OpenAIExportData | null;
  scrapedData?: ScrapedChatGPTData | null;
}

export async function downloadManualMigrationKit(options: ManualExportOptions): Promise<void> {
  const blob = await buildManualMigrationKit(options);
  const date = new Date().toISOString().slice(0, 10);
  downloadBlob(blob, `dumpgpt-manual-kit-${date}.zip`);
}

async function buildManualMigrationKit({
  plan,
  steps,
  target,
  exportData,
  scrapedData,
}: ManualExportOptions): Promise<Blob> {
  const zip = new JSZip();
  const attachmentRefs = scrapedData ? collectAttachmentReferences(scrapedData.conversations) : [];
  const customGptConversations = scrapedData ? collectCustomGptConversations(scrapedData.conversations) : [];

  zip.file('README.md', renderReadme(plan, steps, target, attachmentRefs.length, customGptConversations.length));
  zip.file('reports/migration-plan.json', JSON.stringify(serializePlan(plan), null, 2));

  if (plan.stats.warnings.length > 0) {
    zip.file(
      'reports/warnings.md',
      ['# Migration Warnings', '', ...plan.stats.warnings.map(warning => `- ${warning}`)].join('\n'),
    );
  }

  if (exportData?.fileAssets.length) {
    zip.file(
      'reports/attachment-inventory.json',
      JSON.stringify(serializeFileAssets(exportData.fileAssets), null, 2),
    );
  }

  if (attachmentRefs.length > 0) {
    zip.file('reports/attachment-references.json', JSON.stringify(attachmentRefs, null, 2));
  }

  if (customGptConversations.length > 0) {
    zip.file('reports/custom-gpt-conversations.json', JSON.stringify(customGptConversations, null, 2));
  }

  for (const project of plan.projects) {
    const folderName = sanitizeSegment(project.name);
    const folder = zip.folder(`projects/${folderName}`);
    if (!folder) continue;

    folder.file(
      'instructions.md',
      renderProjectInstructions(target, project.description, project.customInstructions, plan.memoryImport.memoryText),
    );

    folder.file(
      'project.json',
      JSON.stringify(
        {
          id: project.id,
          name: project.name,
          description: project.description,
          type: project.type,
          totalSize: project.totalSize,
          topicLabel: project.topicLabel,
          files: project.files.map(file => ({
            id: file.id,
            name: file.name,
            size: file.size,
            type: file.type,
            sourceConversationIds: file.sourceConversationIds ?? [],
          })),
        },
        null,
        2,
      ),
    );

    if (project.customInstructions) {
      folder.file('custom-instructions.md', project.customInstructions);
    }

    for (const file of project.files) {
      folder.file(`files/${file.name}`, file.content);

      if (target === 'claude') {
        const seedChat = buildClaudeSeedChat(file);
        if (seedChat) {
          folder.file(`seed-chats/${stripMarkdownExtension(file.name)}.prompt.md`, seedChat.prompt);
        }
      }
    }
  }

  if (plan.memoryImport.sourceItems.length > 0) {
    const memoryFolder = zip.folder('memory');
    if (memoryFolder) {
      memoryFolder.file('memory-import.md', plan.memoryImport.memoryText);
      memoryFolder.file('memory-sources.json', JSON.stringify(plan.memoryImport.sourceItems, null, 2));
    }
  }

  return zip.generateAsync({ type: 'blob' });
}

function renderReadme(
  plan: MigrationPlan,
  steps: MigrationStep[],
  target: MigrationTarget,
  attachmentReferenceCount: number,
  customGptCount: number,
): string {
  const projectLines = plan.projects.map((project, index) => {
    const step = steps.find(item => item.id === `project-${project.id}`);
    const status = step?.status ?? 'pending';
    return `- ${index + 1}. ${project.name} [${status}] -> projects/${sanitizeSegment(project.name)}/`;
  });

  const lines = [
    '# DumpGPT Manual Migration Kit',
    '',
    `Generated: ${new Date().toISOString()}`,
    '',
    '## What To Upload',
    `- Each project folder contains markdown files ready to upload into a ${TARGET_LABELS[target]} ${TARGET_ITEM_LABELS[target]} knowledge area.`,
    target === 'claude'
      ? '- Each Claude project folder also includes `seed-chats/*.prompt.md` files. Paste one prompt per conversation into a new Claude chat inside that project to create visible imported chat threads.'
      : '- Gemini currently uses the manual kit and Gem knowledge files, not native imported chat threads.',
    target === 'claude'
      ? '- `memory/memory-import.md` contains the Claude memory text, if memory import was part of the plan.'
      : '- `memory/memory-import.md` contains the personal context text you can reuse in Gemini saved info or instructions.',
    '- `reports/` contains inventories for unsupported or partial source data.',
    '',
    '## Project Status',
    ...projectLines,
  ];

  const memoryStep = steps.find(step => step.id === 'memory-import');
  if (memoryStep) {
    lines.push(`- Memory import [${memoryStep.status}] -> memory/memory-import.md`);
  }

  lines.push('', '## Notes');
  lines.push('- ChatGPT conversation transcripts and custom instructions are included in this kit.');
  lines.push(
    target === 'claude'
      ? '- ChatGPT memories are not exported separately; memory text is derived from custom instructions and conversation patterns.'
      : '- Gemini does not expose a separate memory import; the kit includes memory text and each Gemini instruction file already folds that personalization into the Gem prompt.',
  );

  if (attachmentReferenceCount > 0) {
    lines.push(`- Attachment and image references were detected. ${TARGET_LABELS[target]} uploads still need to be handled manually.`);
  }

  if (customGptCount > 0) {
    lines.push(`- Custom GPT conversations are archived here, but custom GPT definitions are not recreated in ${TARGET_LABELS[target]}.`);
  }

  return lines.join('\n');
}

function renderProjectInstructions(
  target: MigrationTarget,
  description: string,
  customInstructions?: string,
  memoryText?: string,
) {
  if (target === 'gemini') {
    return ['# Destination Instructions', '', buildGemInstructions({ description, customInstructions }, memoryText)].join('\n');
  }

  const lines = [
    '# Destination Instructions',
    '',
    description,
    '',
    '## Visible Imported Chats',
    '',
    'After uploading the project files, open a new Claude chat inside the project and paste the matching prompt from `seed-chats/` for each conversation you want visible in Claude chat history.',
  ];

  if (customInstructions?.trim()) {
    lines.push('', '## Custom Instructions', '', customInstructions);
  }

  return lines.join('\n');
}

function serializePlan(plan: MigrationPlan) {
  return {
    id: plan.id,
    createdAt: plan.createdAt.toISOString(),
    source: plan.source,
    stats: plan.stats,
    projects: plan.projects.map(project => ({
      id: project.id,
      name: project.name,
      description: project.description,
      type: project.type,
      totalSize: project.totalSize,
      topicLabel: project.topicLabel,
      customInstructions: project.customInstructions ?? null,
      files: project.files.map(file => ({
        id: file.id,
        name: file.name,
        size: file.size,
        type: file.type,
        sourceConversationIds: file.sourceConversationIds ?? [],
      })),
    })),
    memoryImport: {
      memoryText: plan.memoryImport.memoryText,
      sourceItems: plan.memoryImport.sourceItems,
    },
  };
}

function serializeFileAssets(fileAssets: ExportFileAsset[]) {
  return fileAssets.map(asset => ({
    path: asset.path,
    originalName: asset.originalName,
    size: asset.size,
    conversationId: asset.conversationId ?? null,
  }));
}

function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

function sanitizeSegment(value: string) {
  return value
    .replace(/[<>:"/\\|?*]/g, '_')
    .replace(/\s+/g, '_')
    .replace(/_+/g, '_')
    .slice(0, 80);
}

function stripMarkdownExtension(value: string) {
  return value.replace(/\.md$/i, '');
}
