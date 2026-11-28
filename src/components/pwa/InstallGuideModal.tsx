import React from 'react';
import { Smartphone, Share, PlusSquare, MoreVertical, Download } from 'lucide-react';
import { Modal } from '../ui/Modal';
import { Button } from '../ui/Button';

interface InstallGuideModalProps {
  open: boolean;
  onClose: () => void;
  canPromptInstall: boolean;
  onPromptInstall: () => Promise<'accepted' | 'dismissed' | 'unavailable'>;
}

export const InstallGuideModal: React.FC<InstallGuideModalProps> = ({
  open,
  onClose,
  canPromptInstall,
  onPromptInstall,
}) => {
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="تثبيت Drive Profit على الهاتف"
      subtitle="يعمل التطبيق بدون إنترنت بعد أول تحميل"
      maxWidth="md"
    >
      <div className="space-y-4 text-sm">
        {canPromptInstall && (
          <div className="p-4 rounded-xl bg-emerald-500/10 border border-emerald-500/30 flex items-center justify-between gap-3">
            <div>
              <div className="font-bold text-emerald-700 dark:text-emerald-300">
                التثبيت المباشر متاح على هذا المتصفح
              </div>
              <p className="text-xs text-slate-600 dark:text-slate-300 mt-0.5">
                اضغط الزر لإضافة التطبيق مباشرة إلى الشاشة الرئيسية.
              </p>
            </div>
            <Button
              variant="emerald"
              size="sm"
              onClick={async () => {
                await onPromptInstall();
                onClose();
              }}
            >
              <Download className="w-4 h-4" />
              تثبيت الآن
            </Button>
          </div>
        )}

        <div className="p-4 rounded-xl bg-slate-50 dark:bg-navy-950/60 border border-slate-200 dark:border-navy-800 space-y-2.5">
          <div className="flex items-center gap-2 font-bold text-slate-900 dark:text-white">
            <Smartphone className="w-5 h-5 text-emerald-500" />
            <span>على أجهزة iPhone (متصفح Safari)</span>
          </div>
          <ol className="list-decimal list-inside space-y-1.5 text-xs sm:text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
            <li>افتح التطبيق باستخدام متصفح <strong>Safari</strong>.</li>
            <li className="flex items-center gap-1.5 flex-wrap">
              <span>اضغط على زر المشاركة</span>
              <Share className="w-4 h-4 inline text-sky-500" />
              <span>أسفل الشاشة.</span>
            </li>
            <li className="flex items-center gap-1.5 flex-wrap">
              <span>اختر <strong>إضافة إلى الشاشة الرئيسية (Add to Home Screen)</strong></span>
              <PlusSquare className="w-4 h-4 inline text-emerald-500" />
              <span>.</span>
            </li>
            <li>اضغط <strong>إضافة (Add)</strong> ليظهر التطبيق كأيقونة مستقلة.</li>
          </ol>
        </div>

        <div className="p-4 rounded-xl bg-slate-50 dark:bg-navy-950/60 border border-slate-200 dark:border-navy-800 space-y-2.5">
          <div className="flex items-center gap-2 font-bold text-slate-900 dark:text-white">
            <Smartphone className="w-5 h-5 text-emerald-500" />
            <span>على أجهزة Android (متصفح Chrome)</span>
          </div>
          <ol className="list-decimal list-inside space-y-1.5 text-xs sm:text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
            <li>افتح التطبيق باستخدام متصفح <strong>Google Chrome</strong>.</li>
            <li className="flex items-center gap-1.5 flex-wrap">
              <span>اضغط على قائمة النقاط الثلاث</span>
              <MoreVertical className="w-4 h-4 inline text-slate-400" />
              <span>أعلى المتصفح.</span>
            </li>
            <li>اختر <strong>تثبيت التطبيق (Install app)</strong> أو <strong>إضافة إلى الشاشة الرئيسية</strong>.</li>
            <li>أكّد التثبيت ليعمل التطبيق بملء الشاشة وبدون إنترنت.</li>
          </ol>
        </div>

        <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
          ملاحظة: قد تختلف خطوات التثبيت قليلاً حسب نوع المتصفح وإصدار نظام التشغيل. بعد أول فتح
          ناجح، يمكنك استخدام جميع ميزات التطبيق وتسجيل الرحلات بدون اتصال بالإنترنت.
        </p>

        <div className="flex justify-end">
          <Button variant="secondary" onClick={onClose}>
            فهمت
          </Button>
        </div>
      </div>
    </Modal>
  );
};
