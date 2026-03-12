import React, { useCallback, useEffect, useState } from 'react';
import { ConnectStep } from './components/WizardSteps/ConnectStep';
import { DumpingStep } from './components/WizardSteps/DumpingStep';
import { FreeStep } from './components/WizardSteps/FreeStep';
import { dumpgpt } from './bridge';
import dumpgptLogo from './assets/dumpgpt-logo.png';
import type {
  AuthNotice,
  ChatGPTConnectionStatus,
  ClaudeConnectionStatus,
  MigrationCompletionStats,
  MigrationTarget,
  ProviderName,
  ProviderPopupState,
  ScrapedChatGPTData,
  MigrationPlan,
  DumpProgress,
  OpenAIExportData,
} from '../shared/types';

export type WizardStep = 'connect' | 'dumping' | 'free';

export interface DumpContext {
  target: MigrationTarget;
  chatgptStatus: ChatGPTConnectionStatus | null;
  claudeStatus: ClaudeConnectionStatus | null;
  scrapedData: ScrapedChatGPTData | null;
  exportData: OpenAIExportData | null;
  plan: MigrationPlan | null;
  dumpProgress: DumpProgress | null;
  completionStats: MigrationCompletionStats | null;
  authNotice: AuthNotice | null;
  providerStates: Partial<Record<ProviderName, ProviderPopupState>>;
  error: string | null;
}

const initialContext: DumpContext = {
  target: 'claude',
  chatgptStatus: null,
  claudeStatus: null,
  scrapedData: null,
  exportData: null,
  plan: null,
  dumpProgress: null,
  completionStats: null,
  authNotice: null,
  providerStates: {},
  error: null,
};

export default function App() {
  const [step, setStep] = useState<WizardStep>('connect');
  const [ctx, setCtx] = useState<DumpContext>(initialContext);

  const updateCtx = useCallback((updates: Partial<DumpContext>) => {
    setCtx(prev => ({ ...prev, ...updates }));
  }, []);

  useEffect(() => dumpgpt.onProviderState((state) => {
    setCtx(prev => ({
      ...prev,
      providerStates: {
        ...prev.providerStates,
        [state.provider]: state,
      },
    }));
  }), []);

  return (
    <div className="min-h-screen w-full overflow-hidden bg-slate-50 flex flex-col">
      <header className="brand-header flex-shrink-0 px-4 pb-3 pt-4 text-white">
        <div className="brand-logo-crop">
          <img src={dumpgptLogo} alt="DumpGPT logo" className="brand-logo-image" />
        </div>
        <div className="mt-2">
          <p className="max-w-sm text-[11px] leading-4 text-cyan-100/82">
            Move ChatGPT projects, chats, and memory into Claude from a controlled external-browser flow.
          </p>
        </div>
        <div className="mt-3">
          <StepIndicator current={step} />
        </div>
      </header>

      <main className="flex-1 min-h-0 overflow-y-auto p-4">
        {step === 'connect' && (
          <ConnectStep ctx={ctx} updateCtx={updateCtx} onNext={() => setStep('dumping')} />
        )}
        {step === 'dumping' && (
          <DumpingStep ctx={ctx} updateCtx={updateCtx} onNext={() => setStep('free')} />
        )}
        {step === 'free' && (
          <FreeStep ctx={ctx} onRestart={() => { setCtx(initialContext); setStep('connect'); }} />
        )}
      </main>
    </div>
  );
}

function StepIndicator({ current }: { current: WizardStep }) {
  const currentIdx = STEPS.indexOf(current);
  return (
    <div className="flex items-center gap-1.5 flex-wrap">
      {STEPS.map((s, i) => (
        <React.Fragment key={s}>
          <span
            className={`rounded-full px-2.5 py-1 text-[11px] font-medium tracking-[0.04em] ${
              i === currentIdx
                ? 'bg-cyan-400 text-slate-950 shadow-[0_0_18px_rgba(34,211,238,0.3)]'
                : i < currentIdx
                  ? 'bg-emerald-400/20 text-emerald-100'
                  : 'bg-white/10 text-slate-300'
            }`}
          >
            {i + 1} {STEP_LABELS[s]}
          </span>
          {i < STEPS.length - 1 && <span className="text-cyan-200/35 text-xs">→</span>}
        </React.Fragment>
      ))}
    </div>
  );
}

const STEPS: WizardStep[] = ['connect', 'dumping', 'free'];
const STEP_LABELS: Record<WizardStep, string> = {
  connect: 'Connect',
  dumping: 'Dump',
  free: 'Free!',
};
