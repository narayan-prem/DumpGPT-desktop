import React from 'react';
import type { MigrationStep } from '../../shared/types';

interface Props {
  steps: MigrationStep[];
}

export function ProgressDashboard({ steps }: Props) {
  const completed = steps.filter(s => s.status === 'completed').length;
  const total = steps.length;
  const overallProgress = total > 0 ? completed / total : 0;

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <div className="flex-1 bg-gray-200 rounded-full h-2">
          <div
            className="bg-claude-500 h-2 rounded-full transition-all duration-300"
            style={{ width: `${overallProgress * 100}%` }}
          />
        </div>
        <span className="text-xs text-gray-500 whitespace-nowrap">
          {completed}/{total}
        </span>
      </div>

      <div className="max-h-60 overflow-y-auto space-y-1">
        {steps.map(step => (
          <div
            key={step.id}
            className={`flex items-center gap-2 px-2 py-1.5 rounded text-xs ${
              step.status === 'in-progress'
                ? 'bg-blue-50'
                : step.status === 'completed'
                  ? 'bg-green-50'
                  : step.status === 'failed'
                    ? 'bg-red-50'
                    : ''
            }`}
          >
            <StatusIcon status={step.status} />
            <span className="flex-1 truncate text-gray-700">{step.label}</span>
            {step.status === 'in-progress' && (
              <span className="text-gray-400">{Math.round(step.progress * 100)}%</span>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

function StatusIcon({ status }: { status: MigrationStep['status'] }) {
  switch (status) {
    case 'completed':
      return <span className="text-green-500 text-xs">✓</span>;
    case 'in-progress':
      return <span className="animate-spin text-blue-500 text-xs">◐</span>;
    case 'failed':
      return <span className="text-red-500 text-xs">✗</span>;
    case 'skipped':
      return <span className="text-gray-400 text-xs">—</span>;
    default:
      return <span className="text-gray-300 text-xs">○</span>;
  }
}
