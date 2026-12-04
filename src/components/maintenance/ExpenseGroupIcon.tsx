import React from 'react';
import {
  CircleDot,
  FileCheck2,
  Hammer,
  Receipt,
  Sparkles,
  Wrench,
} from 'lucide-react';
import type { ExpenseGroupId } from '../../types/models';

export const EXPENSE_GROUP_STYLES: Record<
  ExpenseGroupId,
  {
    icon: React.FC<{ className?: string }>;
    textClass: string;
    bgClass: string;
    borderClass: string;
    barClass: string;
  }
> = {
  periodic_maintenance: {
    icon: Wrench,
    textClass: 'text-emerald-600 dark:text-emerald-400',
    bgClass: 'bg-emerald-500/12',
    borderClass: 'border-emerald-500/35',
    barClass: 'bg-emerald-500',
  },
  repairs: {
    icon: Hammer,
    textClass: 'text-rose-600 dark:text-rose-400',
    bgClass: 'bg-rose-500/12',
    borderClass: 'border-rose-500/35',
    barClass: 'bg-rose-500',
  },
  tires_wheels: {
    icon: CircleDot,
    textClass: 'text-amber-600 dark:text-amber-400',
    bgClass: 'bg-amber-500/12',
    borderClass: 'border-amber-500/35',
    barClass: 'bg-amber-500',
  },
  cleaning_care: {
    icon: Sparkles,
    textClass: 'text-sky-600 dark:text-sky-400',
    bgClass: 'bg-sky-500/12',
    borderClass: 'border-sky-500/35',
    barClass: 'bg-sky-500',
  },
  legal_admin: {
    icon: FileCheck2,
    textClass: 'text-violet-600 dark:text-violet-400',
    bgClass: 'bg-violet-500/12',
    borderClass: 'border-violet-500/35',
    barClass: 'bg-violet-500',
  },
  operating: {
    icon: Receipt,
    textClass: 'text-slate-600 dark:text-slate-300',
    bgClass: 'bg-slate-500/12',
    borderClass: 'border-slate-500/35',
    barClass: 'bg-slate-500',
  },
};

export const ExpenseGroupIcon: React.FC<{
  groupId: ExpenseGroupId;
  className?: string;
}> = ({ groupId, className = 'w-4 h-4' }) => {
  const style = EXPENSE_GROUP_STYLES[groupId] ?? EXPENSE_GROUP_STYLES.operating;
  const Icon = style.icon;
  return <Icon className={`${className} ${style.textClass}`} />;
};
