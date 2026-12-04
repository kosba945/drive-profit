import React from 'react';
import { ExternalLink, MessageCircle } from 'lucide-react';

export const WHATSAPP_SUPPORT_NUMBER = '01020686337';
export const WHATSAPP_SUPPORT_URL = 'https://wa.me/201020686337';

interface WhatsAppSupportLinkProps {
  size?: 'sm' | 'md';
  fullWidth?: boolean;
  onDarkSurface?: boolean;
  compactOnMobile?: boolean;
  testId?: string;
  className?: string;
}

/**
 * Shared WhatsApp support button preserving the Arabic RTL design system
 * across public activation and logged-in user screens.
 */
export const WhatsAppSupportLink: React.FC<WhatsAppSupportLinkProps> = ({
  size = 'md',
  fullWidth = false,
  onDarkSurface = false,
  compactOnMobile = false,
  testId = 'whatsapp-support-link',
  className = '',
}) => {
  const toneClass = onDarkSurface
    ? 'border-emerald-500/45 bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300'
    : 'border-emerald-500/45 bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300';

  const sizeClass = compactOnMobile
    ? 'px-2.5 sm:px-3 py-2 text-xs'
    : size === 'sm'
      ? 'px-3 py-2 text-xs'
      : 'px-4 py-2.5 text-xs';

  return (
    <a
      href={WHATSAPP_SUPPORT_URL}
      target="_blank"
      rel="noopener noreferrer"
      data-testid={testId}
      aria-label="تواصل عبر واتساب"
      title="تواصل عبر واتساب"
      className={`inline-flex items-center justify-center gap-2 rounded-xl border font-extrabold whitespace-nowrap transition-colors shrink-0 ${toneClass} ${sizeClass} ${fullWidth ? 'w-full' : ''} ${className}`}
    >
      <MessageCircle className="w-4 h-4 shrink-0" />
      <span className={compactOnMobile ? 'hidden sm:inline' : undefined}>
        تواصل عبر واتساب
      </span>
      <ExternalLink className={`w-3.5 h-3.5 shrink-0 ${compactOnMobile ? 'hidden sm:inline' : ''}`} />
    </a>
  );
};
