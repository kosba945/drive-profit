import React from 'react';
import { Card } from './Card';

interface StatCardProps {
  title: string;
  value: string;
  subtitle?: string;
  icon?: React.ReactNode;
  tone?: 'default' | 'profit' | 'loss' | 'warn' | 'navy';
  compact?: boolean;
}

export const StatCard: React.FC<StatCardProps> = ({
  title,
  value,
  subtitle,
  icon,
  tone = 'default',
  compact = false,
}) => {
  const valueTone =
    tone === 'profit'
      ? 'text-emerald-600 dark:text-emerald-400'
      : tone === 'loss'
        ? 'text-rose-600 dark:text-rose-400'
        : tone === 'warn'
          ? 'text-amber-600 dark:text-amber-400'
          : 'text-slate-900 dark:text-white';

  const iconTone =
    tone === 'profit'
      ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
      : tone === 'loss'
        ? 'bg-rose-500/10 text-rose-600 dark:text-rose-400'
        : tone === 'warn'
          ? 'bg-amber-500/10 text-amber-600 dark:text-amber-400'
          : 'bg-navy-500/10 text-navy-600 dark:text-navy-300';

  return (
    <Card padding={compact ? 'sm' : 'md'} className="flex flex-col justify-between gap-2">
      <div className="flex items-start justify-between gap-2">
        <span className="text-xs sm:text-sm font-medium text-slate-500 dark:text-slate-400 leading-snug">
          {title}
        </span>
        {icon && <div className={`p-2 rounded-xl shrink-0 ${iconTone}`}>{icon}</div>}
      </div>
      <div>
        <div className={`num-tabular font-bold tracking-tight ${compact ? 'text-lg sm:text-xl' : 'text-xl sm:text-2xl'} ${valueTone}`}>
          {value}
        </div>
        {subtitle && (
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 leading-relaxed">
            {subtitle}
          </p>
        )}
      </div>
    </Card>
  );
};
