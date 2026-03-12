import type { ProviderName, ProviderPopupState, ProviderPopupStatus } from '../shared/types';

export function createInitialProviderState(provider: ProviderName): ProviderPopupState {
  return {
    provider,
    status: 'launching',
    detail: 'Waiting to launch browser popup',
    canResume: false,
    canTakeOver: false,
  };
}

export function transitionProviderState(
  current: ProviderPopupState,
  patch: {
    status: ProviderPopupStatus;
    detail?: string;
    canResume?: boolean;
    canTakeOver?: boolean;
  },
): ProviderPopupState {
  return {
    provider: current.provider,
    status: patch.status,
    detail: patch.detail ?? current.detail,
    canResume: patch.canResume ?? false,
    canTakeOver: patch.canTakeOver ?? false,
  };
}
