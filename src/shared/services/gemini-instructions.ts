import type { PlannedProject } from '../types';

export function buildGemInstructions(
  project: Pick<PlannedProject, 'description' | 'customInstructions'>,
  memoryText?: string,
): string {
  const sections = [project.description.trim()].filter(Boolean);

  if (project.customInstructions?.trim()) {
    sections.push(['Project-specific instructions', project.customInstructions.trim()].join('\n\n'));
  }

  if (memoryText?.trim()) {
    sections.push(['User preferences to honor in responses', memoryText.trim()].join('\n\n'));
  }

  return sections.join('\n\n---\n\n');
}
