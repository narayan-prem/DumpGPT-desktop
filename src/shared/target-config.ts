import type { MigrationTarget } from './types';

export const TARGET_LABELS: Record<MigrationTarget, string> = {
  claude: 'Claude',
};

export const TARGET_ITEM_LABELS: Record<MigrationTarget, string> = {
  claude: 'Project',
};

export const TARGET_ITEM_LABELS_PLURAL: Record<MigrationTarget, string> = {
  claude: 'Projects',
};

export function getTargetReadyDetail(target: MigrationTarget) {
  return target === 'claude'
    ? 'Open the Claude popup and sign in there →'
    : 'Open the Claude popup and sign in there →';
}
