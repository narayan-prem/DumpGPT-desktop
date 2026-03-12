import React, { useState, useEffect, useRef, useCallback } from 'react';
import type { DumpContext } from '../../App';
import { dumpgpt } from '../../bridge';
import type {
  AutomationProgressEvent,
  DumpProgress,
  MigrationPlan,
  OpenAIExportData,
  ScrapedChatGPTData,
  MigrationStep as MigrationStepType,
} from '../../../shared/types';
import { ConversationTransformer } from '../../../shared/services/conversation-transformer';
import { TopicClassifier } from '../../../shared/services/topic-classifier';
import { MemoryGenerator } from '../../../shared/services/memory-generator';
import { ProjectPlanner } from '../../../shared/services/project-planner';
import { buildScopeWarnings } from '../../../shared/services/source-audit';
import { buildSourceProjectContainers } from '../../../shared/services/source-projects';
import { ProgressDashboard } from '../ProgressDashboard';
import { downloadManualMigrationKit } from '../../services/manual-export';
import { TARGET_ITEM_LABELS } from '../../../shared/target-config';

interface Props {
  ctx: DumpContext;
  updateCtx: (u: Partial<DumpContext>) => void;
  onNext: () => void;
}

export function DumpingStep({ ctx, updateCtx, onNext }: Props) {
  const [progress, setProgress] = useState<DumpProgress>({
    phase: 'fetching-conversations',
    detail: 'Starting...',
    progress: 0,
  });
  const [manualMode, setManualMode] = useState(false);
  const [steps, setSteps] = useState<MigrationStepType[]>([]);
  const startedRef = useRef(false);
  const stepsRef = useRef<MigrationStepType[]>([]);
  const activeProvider = progress.phase === 'fetching-conversations' && !ctx.exportData ? 'chatgpt' : ctx.target;
  const activeProviderState = ctx.providerStates[activeProvider];

  const setTrackedSteps = useCallback((next: MigrationStepType[]) => {
    stepsRef.current = next;
    setSteps(next);
  }, []);

  const handleAutomationProgress = useCallback((event: AutomationProgressEvent) => {
    const nextSteps = stepsRef.current.map(step => {
      if (step.id !== event.step) return step;
      return {
        ...step,
        status: event.status,
        progress: event.progress,
        detail: event.detail,
        error: event.status === 'failed' ? event.detail : undefined,
      };
    });

    setTrackedSteps(nextSteps);
    setProgress(describeAutomationProgress(nextSteps, event));
  }, [setTrackedSteps]);

  useEffect(() => {
    if (startedRef.current) return;
    startedRef.current = true;
    runDump();
  }, []);

  useEffect(() => dumpgpt.onAutomateProgress(handleAutomationProgress), [handleAutomationProgress]);

  const runDump = async () => {
    try {
      // Phase 1: Scrape (or use existing data)
      let scrapedData: ScrapedChatGPTData;

      if (ctx.exportData) {
        // ZIP fallback — convert exportData to ScrapedChatGPTData shape
        setProgress({ phase: 'processing-data', detail: 'Using uploaded ZIP data...', progress: 0.3 });
        scrapedData = {
          conversations: ctx.exportData.conversations,
          user: ctx.exportData.user,
          customInstructions: ctx.exportData.user?.custom_instructions
            ? {
                aboutUser: ctx.exportData.user.custom_instructions.about_user_message,
                responseStyle: ctx.exportData.user.custom_instructions.about_model_message,
              }
            : undefined,
          messageCount: ctx.exportData.messageCount,
          sourceProjects: ctx.exportData.sourceProjects,
        };
      } else {
        // Live scrape from ChatGPT via main process
        scrapedData = await scrapePhase(setProgress);
      }

      updateCtx({ scrapedData });

      // Phase 2: Process data locally
      setProgress({ phase: 'processing-data', detail: 'Processing conversations...', progress: 0.4 });
      const plan = processData(scrapedData, ctx.exportData);
      updateCtx({ plan });

      // Phase 3: Send to destination
      setProgress({
        phase: 'creating-projects',
        detail: 'Creating Claude projects...',
        progress: 0.5,
        projectsCreated: 0,
        projectsTotal: plan.projects.length,
      });

      const automationSuccess = await createPhase(plan, setTrackedSteps);
      const hasAutomationFailures = stepsRef.current.some(step => step.status === 'failed');

      if (!automationSuccess || hasAutomationFailures) {
        setManualMode(true);
        if (stepsRef.current.length === 0) {
          setTrackedSteps(buildManualSteps(plan, ctx.target));
        }
        return;
      }

      // Done
      setProgress({ phase: 'complete', detail: 'Migration complete!', progress: 1 });
      const memoryStep = stepsRef.current.find(step => step.id === 'memory-import');
      updateCtx({
        completionStats: {
          conversationsMigrated: countPlannedConversationIds(plan),
          projectsCreated: plan.projects.length,
          memoryImported: !!memoryStep && memoryStep.status === 'completed',
          mode: 'automated',
          target: ctx.target,
        },
      });

      setTimeout(onNext, 800);
    } catch (err) {
      setProgress({
        phase: 'failed',
        detail: err instanceof Error ? err.message : 'Migration failed',
        progress: 0,
      });
      updateCtx({ error: err instanceof Error ? err.message : 'Migration failed' });
    }
  };

  if (manualMode && ctx.plan) {
    return (
      <ManualFallback
        plan={ctx.plan}
        steps={steps}
        target={ctx.target}
        exportData={ctx.exportData}
        scrapedData={ctx.scrapedData}
        onDone={() => {
          const memoryStep = stepsRef.current.find(step => step.id === 'memory-import');
          updateCtx({
            completionStats: {
              conversationsMigrated: countPlannedConversationIds(ctx.plan),
              projectsCreated: ctx.plan?.projects.length ?? 0,
              memoryImported: !!memoryStep && memoryStep.status === 'completed',
              mode: 'manual',
              target: ctx.target,
            },
          });
          onNext();
        }}
      />
    );
  }

  return (
    <div className="space-y-4">
      <h2 className="text-sm font-medium text-gray-700">
        {progress.phase === 'failed'
          ? 'Migration Failed'
          : 'Dumping GPT into Claude...'}
      </h2>

      {activeProviderState && (
        <ProviderRecoveryCard
          provider={activeProvider}
          detail={activeProviderState.detail}
          status={activeProviderState.status}
          canResume={!!activeProviderState.canResume}
        />
      )}

      {/* Progress bar */}
      <div className="flex items-center gap-2">
        <div className="flex-1 bg-gray-200 rounded-full h-2.5">
          <div
            className={`h-2.5 rounded-full transition-all duration-300 ${
              progress.phase === 'failed' ? 'bg-red-500' : 'bg-claude-500'
            }`}
            style={{ width: `${Math.max(progress.progress * 100, 2)}%` }}
          />
        </div>
        <span className="text-xs text-gray-500 whitespace-nowrap">
          {Math.round(progress.progress * 100)}%
        </span>
      </div>

      <p className="text-xs text-gray-500">{progress.detail}</p>

      {progress.phase === 'fetching-conversations' && progress.conversationsTotal && (
        <p className="text-xs text-gray-400">
          {progress.conversationsFetched ?? 0} / {progress.conversationsTotal} conversations
        </p>
      )}
      {progress.phase === 'creating-projects' && progress.projectsTotal && (
        <p className="text-xs text-gray-400">
          {progress.projectsCreated ?? 0} / {progress.projectsTotal} projects
        </p>
      )}

      {steps.length > 0 && <ProgressDashboard steps={steps} />}

      {progress.phase === 'failed' && (
        <div className="p-3 bg-red-50 text-red-700 text-sm rounded-lg">
          {progress.detail}
        </div>
      )}
    </div>
  );
}

// ─── Scrape Phase ─────────────────────────────────────────────────────

async function scrapePhase(
  setProgress: (p: DumpProgress) => void,
): Promise<ScrapedChatGPTData> {
  // Listen for progress events from main process
  const cleanup = dumpgpt.onScrapeProgress((progressData) => {
    setProgress(progressData);
  });

  try {
    const data = await dumpgpt.startScrape();
    return data;
  } finally {
    cleanup();
  }
}

// ─── Process Phase ────────────────────────────────────────────────────

function processData(
  data: ScrapedChatGPTData,
  exportData?: OpenAIExportData | null,
): MigrationPlan {
  const transformer = new ConversationTransformer();
  const classifier = new TopicClassifier();
  const memoryGen = new MemoryGenerator();
  const planner = new ProjectPlanner();

  const linearConversations = data.conversations.map(c => transformer.linearize(c));
  const topicGroups = classifier.classify(linearConversations);
  const sourceProjects = data.sourceProjects.length > 0
    ? data.sourceProjects
    : buildSourceProjectContainers(data.conversations);

  const memoryImport = memoryGen.generate({
    customInstructions: data.customInstructions
      ? {
          aboutUser: data.customInstructions.aboutUser,
          responseStyle: data.customInstructions.responseStyle,
        }
      : data.user?.custom_instructions
        ? {
            aboutUser: data.user.custom_instructions.about_user_message,
            responseStyle: data.user.custom_instructions.about_model_message,
          }
        : undefined,
    conversations: linearConversations,
  });

  const plan = planner.buildPlan({
    linearConversations,
    topicGroups,
    sourceProjects,
    transformer,
    memoryImport,
  });

  plan.source = exportData
    ? {
        zipFile: {
          name: 'export.zip',
          size: 0,
          conversationCount: exportData.conversations.length,
        },
      }
    : {
        liveScrape: {
          conversationCount: data.conversations.length,
          hasCustomInstructions: !!data.customInstructions || !!data.user?.custom_instructions,
        },
      };

  plan.stats.warnings.push(...buildScopeWarnings(data.conversations, exportData?.fileAssets ?? []));

  return plan;
}

// ─── Create Phase ─────────────────────────────────────────────────────

async function createPhase(
  plan: MigrationPlan,
  setSteps: (s: MigrationStepType[]) => void,
): Promise<boolean> {
  try {
    const migrationSteps: MigrationStepType[] = plan.projects.map(p => ({
      id: `project-${p.id}`,
      label: `Create project: ${p.name}`,
      status: 'pending' as const,
      progress: 0,
    }));

    if (plan.memoryImport.sourceItems.length > 0) {
      migrationSteps.push({
        id: 'memory-import',
        label: 'Import memory',
        status: 'pending',
        progress: 0,
      });
    }

    setSteps(migrationSteps);
    await dumpgpt.startAutomation(plan);

    return true;
  } catch {
    return false;
  }
}

// ─── Manual Fallback ──────────────────────────────────────────────────

function buildManualSteps(plan: MigrationPlan, target: DumpContext['target']): MigrationStepType[] {
  const steps: MigrationStepType[] = plan.projects.map(p => ({
    id: `project-${p.id}`,
    label: `Create project: ${p.name}`,
    status: 'pending' as const,
    progress: 0,
    detail: 'Manual mode — follow instructions below',
  }));

  if (plan.memoryImport.sourceItems.length > 0) {
    steps.push({
      id: 'memory-import',
      label: 'Import memory',
      status: 'pending',
      progress: 0,
      detail: 'Manual mode',
    });
  }

  return steps;
}

function ManualFallback({
  plan,
  steps,
  target,
  exportData,
  scrapedData,
  onDone,
}: {
  plan: MigrationPlan;
  steps: MigrationStepType[];
  target: DumpContext['target'];
  exportData?: OpenAIExportData | null;
  scrapedData?: ScrapedChatGPTData | null;
  onDone: () => void;
}) {
  const [copiedIdx, setCopiedIdx] = useState<number | null>(null);
  const [exportState, setExportState] = useState<'idle' | 'working' | 'done' | 'failed'>('idle');
  const [exportError, setExportError] = useState<string | null>(null);

  const stepById = new Map(steps.map(step => [step.id, step]));
  const completedProjects = plan.projects.filter(project =>
    stepById.get(`project-${project.id}`)?.status === 'completed',
  ).length;
  const remainingProjects = plan.projects.filter(project =>
    stepById.get(`project-${project.id}`)?.status !== 'completed',
  );
  const memoryStep = stepById.get('memory-import');

  const copyToClipboard = (text: string, idx: number) => {
    navigator.clipboard.writeText(text);
    setCopiedIdx(idx);
    setTimeout(() => setCopiedIdx(null), 2000);
  };

  const handleDownloadKit = async () => {
    setExportState('working');
    setExportError(null);

    try {
      await downloadManualMigrationKit({ plan, steps, target, exportData, scrapedData });
      setExportState('done');
    } catch (err) {
      setExportState('failed');
      setExportError(err instanceof Error ? err.message : 'Failed to create manual export kit');
    }
  };

  return (
    <div className="space-y-4">
      <div className="p-3 bg-yellow-50 text-yellow-800 text-xs rounded-lg">
        <p className="font-medium">Manual Mode</p>
        <p>
          Automated project creation needs manual cleanup. Download the manual kit to get all project files, memory text,
          and scope reports in one ZIP.
        </p>
      </div>

      <div className="rounded-lg border border-gray-200 p-3 space-y-2">
        <div className="flex items-center justify-between gap-3">
          <div>
            <div className="text-xs font-medium text-gray-700">Manual Export Kit</div>
            <div className="text-xs text-gray-500">
              {completedProjects} of {plan.projects.length} {TARGET_ITEM_LABELS[target].toLowerCase()}
              {plan.projects.length !== 1 ? 's' : ''} already completed automatically
            </div>
          </div>
          <button
            onClick={handleDownloadKit}
            disabled={exportState === 'working'}
            className="px-3 py-2 rounded-lg bg-gray-900 text-white text-xs font-medium disabled:opacity-60"
          >
            {exportState === 'working' ? 'Preparing...' : exportState === 'done' ? 'Download Again' : 'Download Kit'}
          </button>
        </div>
        {exportError && <div className="text-xs text-red-600">{exportError}</div>}
        {exportState === 'done' && !exportError && (
          <div className="text-xs text-green-700">Manual kit downloaded.</div>
        )}
      </div>

      {plan.stats.warnings.length > 0 && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 space-y-1">
          <div className="text-xs font-medium text-amber-900">Scope Notes</div>
          {plan.stats.warnings.map((warning, index) => (
            <p key={index} className="text-xs text-amber-800">{warning}</p>
          ))}
        </div>
      )}

      <div className="max-h-72 overflow-y-auto space-y-3">
        {plan.projects.map((project, i) => {
          const status = stepById.get(`project-${project.id}`)?.status ?? 'pending';
          const isDone = status === 'completed';

          return (
          <div key={project.id} className="border rounded-lg p-3">
            <div className="flex items-center justify-between gap-3 mb-1">
              <div className="text-xs font-medium text-gray-700">
                {i + 1}. Create {TARGET_ITEM_LABELS[target].toLowerCase()}: {project.name}
              </div>
              <StatusBadge status={status} />
            </div>
            {isDone ? (
              <p className="text-xs text-green-700">Already created automatically.</p>
            ) : (
              <div className="space-y-2">
                {status === 'failed' && stepById.get(`project-${project.id}`)?.error && (
                  <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
                    {stepById.get(`project-${project.id}`)?.error}
                  </div>
                )}
                <ol className="text-xs text-gray-500 space-y-1 ml-4 list-decimal">
                  <li>Go to claude.ai/projects/create</li>
                  <li>Name: "{project.name}"</li>
                  {project.customInstructions && (
                    <li>
                      Paste instructions{' '}
                      <button
                        onClick={() => copyToClipboard(project.customInstructions!, i)}
                        className="text-claude-500 hover:underline"
                      >
                        {copiedIdx === i ? 'Copied!' : '(copy)'}
                      </button>
                    </li>
                  )}
                  <li>
                    Upload {project.files.length} file(s) from the downloaded kit to the{' '}
                    Project knowledge base
                  </li>
                  <li>
                    Open a new Claude chat in the project and paste each matching prompt from{' '}
                    <code>seed-chats/</code> to create visible imported chat threads
                  </li>
                </ol>
              </div>
            )}
          </div>
          );
        })}

        {plan.memoryImport.sourceItems.length > 0 && (
          <div className="border rounded-lg p-3">
            <div className="flex items-center justify-between gap-3 mb-1">
              <div className="text-xs font-medium text-gray-700">Import Memory</div>
              <StatusBadge status={memoryStep?.status ?? 'pending'} />
            </div>
            {memoryStep?.status === 'completed' ? (
              <p className="text-xs text-green-700">Memory import completed automatically.</p>
            ) : memoryStep?.status === 'skipped' ? (
              <p className="text-xs text-gray-500">Memory import skipped.</p>
            ) : (
              <div className="space-y-2">
                {memoryStep?.status === 'failed' && memoryStep.error && (
                  <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
                    {memoryStep.error}
                  </div>
                )}
                <ol className="text-xs text-gray-500 space-y-1 ml-4 list-decimal">
                  <li>Go to claude.ai/settings</li>
                  <li>Navigate to Memory settings</li>
                  <li>
                    Paste memory text{' '}
                    <button
                      onClick={() => copyToClipboard(plan.memoryImport.memoryText, -1)}
                      className="text-claude-500 hover:underline"
                    >
                      {copiedIdx === -1 ? 'Copied!' : '(copy)'}
                    </button>
                  </li>
                </ol>
              </div>
            )}
          </div>
        )}
      </div>

        {remainingProjects.length === 0 && memoryStep?.status === 'completed' && (
        <div className="text-xs text-green-700">
          Automation already completed everything. The manual kit is only there as a backup copy.
        </div>
      )}

      <button
        onClick={onDone}
        className="w-full py-2 px-4 bg-claude-500 text-white rounded-lg text-sm font-medium hover:bg-claude-600"
      >
        Done
      </button>
    </div>
  );
}

function describeAutomationProgress(
  steps: MigrationStepType[],
  event: AutomationProgressEvent,
): DumpProgress {
  const projectSteps = steps.filter(step => step.id.startsWith('project-'));
  const completedProjects = projectSteps.filter(step => step.status === 'completed').length;
  const totalSteps = Math.max(steps.length, 1);

  const units = steps.reduce((sum, step) => {
    switch (step.status) {
      case 'completed':
      case 'failed':
      case 'skipped':
        return sum + 1;
      case 'in-progress':
        return sum + Math.max(step.progress, 0.05);
      default:
        return sum;
    }
  }, 0);

  return {
    phase: event.step === 'memory-import' ? 'importing-memory' : 'creating-projects',
    detail: event.detail ?? 'Creating Claude projects...',
    progress: Math.min(0.95, 0.5 + (units / totalSteps) * 0.45),
    projectsCreated: completedProjects,
    projectsTotal: projectSteps.length,
  };
}

function countPlannedConversationIds(plan: MigrationPlan | null | undefined): number {
  if (!plan) {
    return 0;
  }

  const conversationIds = new Set<string>();
  for (const project of plan.projects) {
    for (const file of project.files) {
      for (const sourceConversationId of file.sourceConversationIds ?? []) {
        conversationIds.add(sourceConversationId);
      }
    }
  }

  return conversationIds.size;
}

function StatusBadge({ status }: { status: MigrationStepType['status'] }) {
  const classes = {
    completed: 'bg-green-100 text-green-700',
    'in-progress': 'bg-blue-100 text-blue-700',
    failed: 'bg-red-100 text-red-700',
    skipped: 'bg-gray-100 text-gray-500',
    pending: 'bg-gray-100 text-gray-500',
  }[status];

  return (
    <span className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${classes}`}>
      {status}
    </span>
  );
}

function ProviderRecoveryCard({
  provider,
  status,
  detail,
  canResume,
}: {
  provider: 'chatgpt' | 'claude';
  status: 'launching' | 'auth-required' | 'ready' | 'locked' | 'paused' | 'attention-required' | 'minimized';
  detail?: string;
  canResume: boolean;
}) {
  const label = provider === 'chatgpt' ? 'ChatGPT' : 'Claude';
  const tone = status === 'attention-required'
    ? 'border-red-200 bg-red-50 text-red-900'
    : status === 'paused'
      ? 'border-amber-200 bg-amber-50 text-amber-900'
      : 'border-sky-200 bg-sky-50 text-sky-900';

  return (
    <div className={`rounded-lg border p-3 space-y-2 ${tone}`}>
      <div className="flex items-center justify-between gap-3">
        <div className="text-xs font-medium uppercase tracking-[0.08em]">
          {label} popup · {status}
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => { void dumpgpt.reopenProviderWindow(provider); }}
            className="rounded-lg border border-current/25 px-2.5 py-1.5 text-[11px] font-medium"
          >
            Open Popup
          </button>
          {canResume && (
            <button
              onClick={() => { void dumpgpt.resumeProviderAutomation(provider); }}
              className="rounded-lg bg-gray-900 px-2.5 py-1.5 text-[11px] font-medium text-white"
            >
              Resume
            </button>
          )}
        </div>
      </div>
      <p className="text-xs leading-5">
        {detail ?? `DumpGPT is coordinating the ${label} popup.`}
      </p>
      {status === 'locked' && (
        <button
          onClick={() => { void dumpgpt.pauseProviderAutomation(provider); }}
          className="rounded-lg border border-current/25 px-2.5 py-1.5 text-[11px] font-medium"
        >
          Pause and take over
        </button>
      )}
    </div>
  );
}
