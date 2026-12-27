'use client';

import Icono from '@/components/ui/Icono';
import { useEffect, useState } from 'react';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

function registerWorker(): void {
  navigator.serviceWorker
    .register('/sw.js', { updateViaCache: 'none' })
    .then((reg) => {
      // Long-lived PWA sessions (Android keeps the app alive for days) never
      // hit the browser's on-navigation update check, so old builds keep
      // running — and calling stale endpoints — indefinitely. Check for a new
      // service worker every time the app returns to the foreground; the SW
      // itself reloads open pages when a new version activates.
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') {
          reg.update().catch(() => null);
        }
      });
    })
    .catch(() => null);
}

export default function PwaInstaller() {
  const [deferred, setDeferred] = useState<BeforeInstallPromptEvent | null>(null);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (globalThis.window === undefined) return;
    if (!('serviceWorker' in navigator)) return;

    // Register worker after load to avoid blocking hydration
    const onLoad = () => registerWorker();
    if (document.readyState === 'complete') onLoad();
    else globalThis.addEventListener('load', onLoad, { once: true });

    const onPrompt = (e: Event) => {
      e.preventDefault();
      setDeferred(e as BeforeInstallPromptEvent);
      const dismissed = localStorage.getItem('foody-install-dismissed');
      if (!dismissed) setVisible(true);
    };
    globalThis.addEventListener('beforeinstallprompt', onPrompt);

    return () => {
      globalThis.removeEventListener('beforeinstallprompt', onPrompt);
    };
  }, []);

  async function install() {
    if (!deferred) return;
    await deferred.prompt();
    await deferred.userChoice;
    setDeferred(null);
    setVisible(false);
  }

  function dismiss() {
    localStorage.setItem('foody-install-dismissed', '1');
    setVisible(false);
  }

  if (!visible || !deferred) return null;

  return (
    <div className="fixed bottom-4 inset-x-4 md:left-auto md:right-4 md:w-80 z-50 bg-white dark:bg-slate-900 rounded-2xl shadow-2xl border border-slate-100 p-4 animate-fade-up">
      <div className="flex items-start gap-3">
        <span className="text-3xl"><Icono e="🥑" className="h-8 w-8" /></span>
        <div className="flex-1">
          <p className="font-bold text-slate-800 text-sm">Instala Foody</p>
          <p className="text-xs text-slate-500 mt-0.5">
            Accede rápido desde tu pantalla de inicio y úsalo sin conexión.
          </p>
          <div className="flex gap-2 mt-3">
            <button
              type="button"
              onClick={install}
              className="flex-1 bg-brand-500 hover:bg-brand-600 text-white text-sm font-semibold py-2 rounded-xl transition">
              Instalar
            </button>
            <button
              type="button"
              onClick={dismiss}
              className="px-3 text-sm text-slate-500 hover:text-slate-700 transition">
              Después
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
