import React from 'react';

interface CardProps extends React.HTMLAttributes<HTMLDivElement> {
  padding?: 'none' | 'sm' | 'md' | 'lg';
}

export const Card: React.FC<CardProps> = ({
  children,
  className = '',
  padding = 'md',
  ...props
}) => {
  const padClass =
    padding === 'none'
      ? ''
      : padding === 'sm'
        ? 'p-3.5'
        : padding === 'lg'
          ? 'p-5 sm:p-6'
          : 'p-4 sm:p-5';

  return (
    <div
      className={`rounded-2xl bg-white dark:bg-navy-900/90 border border-slate-200/80 dark:border-navy-700/60 shadow-card dark:shadow-card-dark transition-colors ${padClass} ${className}`}
      {...props}
    >
      {children}
    </div>
  );
};
