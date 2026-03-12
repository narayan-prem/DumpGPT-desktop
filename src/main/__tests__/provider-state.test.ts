import { describe, expect, it } from 'vitest';
import { createInitialProviderState, transitionProviderState } from '../provider-state';

describe('provider popup state transitions', () => {
  it('moves from auth required to ready', () => {
    const initial = createInitialProviderState('chatgpt');
    const authRequired = transitionProviderState(initial, {
      status: 'auth-required',
      detail: 'Sign in to ChatGPT in the popup window',
    });
    const ready = transitionProviderState(authRequired, {
      status: 'ready',
      detail: 'ChatGPT popup ready',
    });

    expect(authRequired.status).toBe('auth-required');
    expect(ready.status).toBe('ready');
    expect(ready.canResume).toBe(false);
    expect(ready.canTakeOver).toBe(false);
  });

  it('tracks locked to paused to ready recovery flow', () => {
    const initial = createInitialProviderState('claude');
    const locked = transitionProviderState(initial, {
      status: 'locked',
      detail: 'Creating Claude project',
      canTakeOver: true,
    });
    const paused = transitionProviderState(locked, {
      status: 'paused',
      detail: 'Paused Claude automation. Resume when you are ready.',
      canResume: true,
    });
    const resumed = transitionProviderState(paused, {
      status: 'ready',
      detail: 'Claude popup ready',
    });

    expect(locked.status).toBe('locked');
    expect(locked.canTakeOver).toBe(true);
    expect(paused.status).toBe('paused');
    expect(paused.canResume).toBe(true);
    expect(resumed.status).toBe('ready');
    expect(resumed.canResume).toBe(false);
  });

  it('supports minimized steady state after automation', () => {
    const locked = transitionProviderState(createInitialProviderState('claude'), {
      status: 'locked',
      detail: 'Creating Claude project',
      canTakeOver: true,
    });
    const minimized = transitionProviderState(locked, {
      status: 'minimized',
      detail: 'Claude popup minimized',
    });

    expect(minimized.status).toBe('minimized');
    expect(minimized.detail).toContain('minimized');
    expect(minimized.canTakeOver).toBe(false);
  });
});
