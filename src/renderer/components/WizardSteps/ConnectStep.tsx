import React, { useState, useEffect, useRef, useCallback } from 'react';
import type { DumpContext } from '../../App';
import { dumpgpt } from '../../bridge';
import { ZipParser } from '../../../shared/services/zip-parser';
import { getTargetReadyDetail } from '../../../shared/target-config';
import type { ProviderPopupState } from '../../../shared/types';

interface Props {
  ctx: DumpContext;
  updateCtx: (u: Partial<DumpContext>) => void;
  onNext: () => void;
}

export function ConnectStep({ ctx, updateCtx, onNext }: Props) {
  const [showZipFallback, setShowZipFallback] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadStatus, setUploadStatus] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const hasExportData = !!ctx.exportData;

  const checkConnections = useCallback(async () => {
    try {
      const chatgptStatus = await dumpgpt.checkChatGPT();
      const claudeStatus = await dumpgpt.checkClaude();
      updateCtx({ chatgptStatus, claudeStatus });

      if (!chatgptStatus.connected && !hasExportData) {
        setShowZipFallback(true);
      }
    } catch {
      // retry on next poll
    }
  }, [ctx.target, hasExportData, updateCtx]);

  useEffect(() => {
    void checkConnections();
    pollRef.current = setInterval(checkConnections, 3000);
    return () => {
      if (pollRef.current) clearInterval(pollRef.current);
    };
  }, [checkConnections]);

  const chatgptReady = !!ctx.chatgptStatus?.connected || hasExportData;
  const destinationReady = !!ctx.claudeStatus?.connected;

  useEffect(() => {
    if (chatgptReady && destinationReady && pollRef.current) {
      clearInterval(pollRef.current);
      pollRef.current = null;
    }
  }, [chatgptReady, destinationReady]);

  const handleZipUpload = async () => {
    const file = fileRef.current?.files?.[0];
    if (!file) return;

    setUploading(true);
    setUploadStatus('Reading ZIP file...');
    updateCtx({ error: null });

    try {
      const buffer = await file.arrayBuffer();
      const parser = new ZipParser();
      const exportData = await parser.parse(buffer, (_progress, step) => {
        setUploadStatus(step);
      });

      updateCtx({
        exportData,
        chatgptStatus: {
          connected: true,
          conversationCount: exportData.conversations.length,
          projectCount: exportData.sourceProjects.length,
          userEmail: exportData.user?.email,
        },
      });
      setShowZipFallback(false);
    } catch (err) {
      updateCtx({ error: err instanceof Error ? err.message : 'Failed to parse ZIP file' });
    } finally {
      setUploading(false);
    }
  };

  const handleDumpClick = () => {
    if (pollRef.current) clearInterval(pollRef.current);
    void dumpgpt.browser.hideBoth();
    onNext();
  };

  const destinationStatus = ctx.claudeStatus;
  const canDump = chatgptReady && destinationReady;
  const chatgptPopupState = ctx.providerStates.chatgpt;
  const targetPopupState = ctx.providerStates.claude;
  const chatgptProjectNames = ctx.exportData
    ? ctx.exportData.sourceProjects.map(project => project.name)
    : ctx.chatgptStatus?.projectNames ?? [];

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-sky-200 bg-sky-50 p-3 text-xs text-sky-900 space-y-1.5">
        <div className="font-medium">Real browser popups, lighter touch</div>
        <p>
          DumpGPT uses dedicated Chrome popups for ChatGPT and Claude. Open them when you need them, sign in once,
          then they stay minimized unless a provider needs attention.
        </p>
        <p className="text-sky-700">
          During automation the popup shows a soft lock overlay. If you take over, DumpGPT pauses and lets you resume.
        </p>
      </div>

      <div className="rounded-lg border border-gray-200 bg-gray-50 px-3 py-2 text-xs text-gray-600">
        <span className="font-medium text-gray-800">Destination:</span> Claude
        <span className="ml-2 text-gray-500">Gemini migration is deferred to the v2 roadmap.</span>
      </div>

      <div className="space-y-3">
        <ProviderCard
          label="ChatGPT"
          popupState={chatgptPopupState}
          connected={chatgptReady}
          detail={
            ctx.exportData
              ? `ZIP loaded: ${ctx.exportData.conversations.length} conversations${formatProjectCountSuffix(ctx.exportData.sourceProjects.length)}`
              : ctx.chatgptStatus?.connected
                ? `${ctx.chatgptStatus.userEmail ?? 'Connected'} • ${ctx.chatgptStatus.conversationCount ?? '?'} conversations${formatProjectCountSuffix(ctx.chatgptStatus.projectCount)}`
                : ctx.chatgptStatus?.error ?? 'Open the ChatGPT popup and sign in'
          }
          onOpen={() => dumpgpt.browser.showChatGPT()}
          onResume={chatgptPopupState?.canResume ? () => dumpgpt.resumeProviderAutomation('chatgpt') : undefined}
        />
        {chatgptProjectNames.length > 0 && (
          <div className="rounded-lg border border-gray-200 bg-gray-50 px-3 py-2">
            <div className="text-[11px] font-semibold uppercase tracking-[0.12em] text-gray-400">
              ChatGPT Projects
            </div>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {chatgptProjectNames.map(projectName => (
                <span
                  key={projectName}
                  className="rounded-full bg-white px-2.5 py-1 text-xs text-gray-700 border border-gray-200"
                >
                  {projectName}
                </span>
              ))}
            </div>
          </div>
        )}
        <ProviderCard
          label="Claude"
          popupState={targetPopupState}
          connected={destinationReady}
          detail={
            destinationStatus?.connected
              ? (destinationStatus.note ?? 'Claude popup ready')
              : destinationStatus?.error ?? destinationStatus?.note ?? getTargetReadyDetail('claude')
          }
          onOpen={() => openTargetPopup()}
          onResume={targetPopupState?.canResume ? () => dumpgpt.resumeProviderAutomation('claude') : undefined}
        />
      </div>

      {canDump && (
        <div className="pt-2">
          <p className="text-xs text-gray-500 mb-3 text-center">
            Found {ctx.chatgptStatus?.conversationCount ?? ctx.exportData?.conversations.length ?? 0} conversations{formatProjectLead(
              ctx.chatgptStatus?.projectCount ?? ctx.exportData?.sourceProjects.length,
            )} on ChatGPT
          </p>
          <button
            onClick={handleDumpClick}
            className="w-full py-3 px-6 bg-claude-500 text-white rounded-lg text-base font-semibold hover:bg-claude-600 transition-colors"
          >
            Dump GPT into Claude
          </button>
        </div>
      )}

      {showZipFallback && !ctx.exportData && (
        <div className="border-t pt-4 space-y-2">
          <p className="text-xs text-gray-500">
            Can&apos;t connect to ChatGPT live? Upload your export ZIP instead.
          </p>
          <p className="text-xs text-gray-400">
            Go to ChatGPT → Settings → Data Controls → Export Data. You&apos;ll receive a ZIP via email.
          </p>
          <div className="border-2 border-dashed border-gray-300 rounded-lg p-4 text-center">
            <input
              ref={fileRef}
              type="file"
              accept=".zip"
              className="hidden"
              id="zip-upload"
              onChange={() => {
                if (fileRef.current?.files?.[0]) void handleZipUpload();
              }}
            />
            <label
              htmlFor="zip-upload"
              className="cursor-pointer text-sm text-gray-600 hover:text-claude-500"
            >
              {uploading ? uploadStatus : 'Click to select your ChatGPT export ZIP'}
            </label>
          </div>
        </div>
      )}

      {ctx.error && (
        <div className="p-3 bg-red-50 text-red-700 text-sm rounded-lg">
          {ctx.error}
        </div>
      )}

      <p className="text-xs text-gray-400 text-center pt-2">
        All data stays on your machine. No cloud. No telemetry.
      </p>
    </div>
  );
}

function formatProjectCountSuffix(projectCount?: number): string {
  if (!projectCount || projectCount < 1) {
    return '';
  }

  return ` • ${projectCount} project${projectCount === 1 ? '' : 's'}`;
}

function formatProjectLead(projectCount?: number): string {
  if (!projectCount || projectCount < 1) {
    return '';
  }

  return ` across ${projectCount} project${projectCount === 1 ? '' : 's'}`;
}

function ProviderCard({
  label,
  popupState,
  connected,
  detail,
  onOpen,
  onResume,
}: {
  label: string;
  popupState?: ProviderPopupState;
  connected: boolean;
  detail: string;
  onOpen: () => Promise<void> | void;
  onResume?: () => Promise<void> | void;
}) {
  const status = popupState?.status ?? (connected ? 'ready' : 'auth-required');
  const statusColor = connected
    ? 'bg-green-500'
    : status === 'attention-required'
      ? 'bg-red-500'
      : status === 'paused'
        ? 'bg-amber-500'
        : 'bg-orange-400';

  return (
    <div className="rounded-xl border border-gray-200 bg-white p-3 space-y-2">
      <div className="flex items-start justify-between gap-3">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <span className={`h-2.5 w-2.5 rounded-full ${statusColor}`} />
            <span className="text-sm font-medium text-gray-900">{label}</span>
          </div>
          <div className="text-xs text-gray-500">{popupState?.detail ?? detail}</div>
        </div>
        <span className="rounded-full bg-gray-100 px-2 py-0.5 text-[10px] font-medium uppercase tracking-[0.08em] text-gray-600">
          {status}
        </span>
      </div>

      <div className="flex items-center gap-2">
        <button
          onClick={() => { void onOpen(); }}
          className="rounded-lg border border-gray-300 px-3 py-2 text-xs font-medium text-gray-700 hover:bg-gray-50"
        >
          Open Popup
        </button>
        {onResume && (
          <button
            onClick={() => { void onResume(); }}
            className="rounded-lg bg-claude-500 px-3 py-2 text-xs font-medium text-white hover:bg-claude-600"
          >
            Resume
          </button>
        )}
      </div>
    </div>
  );
}

async function openTargetPopup() {
  await dumpgpt.browser.showClaude();
}
