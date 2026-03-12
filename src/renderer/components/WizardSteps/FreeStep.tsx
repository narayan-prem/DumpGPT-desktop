import React from 'react';
import type { DumpContext } from '../../App';

interface Props {
  ctx: DumpContext;
  onRestart: () => void;
}

export function FreeStep({ ctx, onRestart }: Props) {
  const stats = ctx.completionStats;
  const manualMode = stats?.mode === 'manual';

  return (
    <div className="space-y-4">
      <div className="text-center py-4">
        <div className="w-12 h-12 bg-green-100 rounded-full flex items-center justify-center mx-auto mb-3">
          <span className="text-green-600 text-xl">✓</span>
        </div>
        <h2 className="text-lg font-semibold text-gray-900">
          {manualMode ? 'Claude Kit Ready' : "You're Free!"}
        </h2>
        <p className="text-sm text-gray-500 mt-1">
          {manualMode
            ? 'Your ChatGPT data is packaged for Claude'
            : 'Your ChatGPT data has been migrated to Claude'}
        </p>
      </div>

      {stats && (
        <div className="bg-gray-50 rounded-lg p-3 space-y-1">
          <div className="text-xs font-medium text-gray-700">Migration Summary</div>
          <div className="text-xs text-gray-500">
            {stats.conversationsMigrated.toLocaleString()} conversations prepared
          </div>
          <div className="text-xs text-gray-500">
            {stats.projectsCreated} Claude projects
          </div>
          {stats.memoryImported && (
            <div className="text-xs text-gray-500">Memory imported</div>
          )}
          {manualMode && (
            <div className="text-xs text-gray-500">Manual completion path selected</div>
          )}
        </div>
      )}

      <div className="bg-blue-50 rounded-lg p-3 space-y-2">
        <div className="text-xs font-medium text-blue-700">
          Getting Started with Claude
        </div>
        <ul className="text-xs text-blue-600 space-y-1.5">
          <li>Your conversations are now searchable in Claude Projects</li>
          <li>Your preferences have been imported into Claude memory when possible</li>
          <li>Start a new conversation on claude.ai to try it out</li>
        </ul>
      </div>

      <div className="bg-orange-50 rounded-lg p-3 space-y-2">
        <div className="text-xs font-medium text-orange-700">Cancel ChatGPT Subscription</div>
        <ol className="text-xs text-orange-600 space-y-1 ml-4 list-decimal">
          <li>
            <a
              href="https://chatgpt.com/settings/subscription"
              target="_blank"
              rel="noopener noreferrer"
              className="underline hover:text-orange-800"
            >
              Open ChatGPT subscription settings
            </a>
          </li>
          <li>Click "Cancel plan"</li>
          <li>Confirm cancellation</li>
        </ol>
      </div>

      <button
        onClick={onRestart}
        className="w-full py-2 px-4 border border-gray-300 rounded-lg text-xs text-gray-500 hover:bg-gray-50"
      >
        Start another migration
      </button>
    </div>
  );
}
