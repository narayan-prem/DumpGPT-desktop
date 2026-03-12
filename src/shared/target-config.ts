import type { MigrationTarget } from './types';

export const TARGET_LABELS: Record<MigrationTarget, string> = {
  claude: 'Claude',
  gemini: 'Gemini',
};

export const TARGET_ITEM_LABELS: Record<MigrationTarget, string> = {
  claude: 'Project',
  gemini: 'Gem',
};

export const TARGET_ITEM_LABELS_PLURAL: Record<MigrationTarget, string> = {
  claude: 'Projects',
  gemini: 'Gems',
};

export function getTargetReadyDetail(target: MigrationTarget) {
  switch (target) {
    case 'claude':
      return 'Open the Claude popup and sign in there →';
    case 'gemini':
      return 'Open the Gemini popup and sign in there →';
  }
}
