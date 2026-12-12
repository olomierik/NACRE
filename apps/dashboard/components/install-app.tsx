'use client';

/**
 * Saving the site as an app. Android and computers offer an install window
 * (beforeinstallprompt); an iPhone has none, so it gets the steps to follow in Safari
 * (https://support.apple.com/guide/iphone/iphea86e5236/ios).
 */
import { BRAND } from '@aetherpay/core/brand';
import { Download, Share, SquarePlus, X } from 'lucide-react';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';

type InstallEvent = Event & { prompt: () => Promise<unknown> };
type Way = 'none' | 'prompt' | 'iphone';

let offer: InstallEvent | null = null;
const listeners = new Set<() => void>();
const changed = () => {
  for (const tell of listeners) tell();
};
if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    offer = e as InstallEvent;
    changed();
  });
  window.addEventListener('appinstalled', () => {
    offer = null;
    changed();
  });
}

function way(): Way {
  const nav = navigator as Navigator & { standalone?: boolean };
  if (nav.standalone || window.matchMedia('(display-mode: standalone)').matches) return 'none';
  if (offer) return 'prompt';
  // An iPad says it is a Mac, but a Mac has no touch screen.
  const apple = /iPhone|iPad|iPod/.test(nav.userAgent);
  return apple || (nav.userAgent.includes('Macintosh') && nav.maxTouchPoints > 1)
    ? 'iphone'
    : 'none';
}

function useInstallWay(): Way {
  return useSyncExternalStore(
    (tell) => {
      listeners.add(tell);
      return () => {
        listeners.delete(tell);
      };
    },
    way,
    () => 'none',
  );
}

function IphoneSteps({ onClose }: { onClose: () => void }) {
  return createPortal(
    <div
      className="fixed inset-0 z-[60] flex items-end justify-center bg-black/80 sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="install-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-md rounded-t-2xl border border-white/10 bg-[#070b18] p-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))] text-[#e6e9f5] sm:rounded-2xl">
        <div className="flex items-center justify-between">
          <h2 id="install-title" className="text-lg font-semibold">
            Save {BRAND} to your Home Screen
          </h2>
          <button
            type="button"
            aria-label="Close"
            onClick={onClose}
            className="rounded-md p-2 text-[#8a93b2] hover:text-white"
          >
            <X className="size-5" />
          </button>
        </div>
        <ol className="mt-4 space-y-4 text-sm">
          <li className="flex items-center gap-3">
            <Share className="size-6 shrink-0 text-[#22d3ee]" aria-hidden />
            <span>
              In Safari, tap <b>Share</b>. On newer iPhones it is behind the <b>···</b> button.
            </span>
          </li>
          <li className="flex items-center gap-3">
            <SquarePlus className="size-6 shrink-0 text-[#22d3ee]" aria-hidden />
            <span>
              Scroll down and tap <b>Add to Home Screen</b>, then <b>Add</b>.
            </span>
          </li>
        </ol>
        <p className="mt-5 text-xs text-[#8a93b2]">
          The saved app keeps its own sign-in, so connect your wallet once more inside it.
        </p>
      </div>
    </div>,
    document.body,
  );
}

const HIDDEN_KEY = 'privex.install-hidden';

/** `row` is the menu entry; `card` sits above the tab bar on phones until it is closed. */
export function InstallApp({ variant }: { variant: 'row' | 'card' }) {
  const how = useInstallWay();
  const [steps, setSteps] = useState(false);
  const [hidden, setHidden] = useState(true);
  useEffect(() => {
    try {
      setHidden(localStorage.getItem(HIDDEN_KEY) === '1');
    } catch {
      // Storage is blocked, so closing it could not be remembered: leave it to the menu.
    }
  }, []);
  if (how === 'none') return null;

  const install = () => {
    if (how === 'iphone') setSteps(true);
    // The browser allows one use of each offer; it sends a new one if the user said no.
    else void offer?.prompt().catch(() => undefined);
  };
  const sheet = steps ? (
    <IphoneSteps
      onClose={() => {
        setSteps(false);
      }}
    />
  ) : null;

  if (variant === 'row') {
    return (
      <>
        <button
          type="button"
          onClick={install}
          className="flex w-full items-center gap-2.5 rounded-md px-3 py-2 text-sm text-[#22d3ee] hover:bg-white/[0.05]"
        >
          <Download className="size-4 shrink-0" aria-hidden />
          Install the app
        </button>
        {sheet}
      </>
    );
  }
  if (hidden) return sheet;
  return (
    <>
      <div className="fixed inset-x-3 bottom-[calc(4.25rem+env(safe-area-inset-bottom))] z-30 flex items-center gap-3 rounded-xl border border-white/15 bg-[#0b1020] p-3 shadow-xl md:hidden">
        <img src="/icons/icon-192.png" alt="" className="size-10 rounded-lg" />
        <p className="min-w-0 flex-1 text-sm font-medium text-white">Use {BRAND} as an app</p>
        <button
          type="button"
          onClick={install}
          className="rounded-lg bg-[#22d3ee] px-3 py-2 text-sm font-semibold text-[#04060c]"
        >
          {how === 'iphone' ? 'Show me' : 'Install'}
        </button>
        <button
          type="button"
          aria-label="Not now"
          onClick={() => {
            setHidden(true);
            try {
              localStorage.setItem(HIDDEN_KEY, '1');
            } catch {
              // It comes back on the next visit.
            }
          }}
          className="rounded-md p-2 text-[#8a93b2]"
        >
          <X className="size-4" />
        </button>
      </div>
      {sheet}
    </>
  );
}

/** The offline page (public/sw.js). Not in development, where it would hide rebuilds. */
export function OfflinePage() {
  useEffect(() => {
    if (process.env.NODE_ENV !== 'production' || !('serviceWorker' in navigator)) return;
    navigator.serviceWorker.register('/sw.js').catch(() => undefined);
  }, []);
  return null;
}
