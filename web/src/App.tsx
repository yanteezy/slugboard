import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from './api';
import { NewLinkPanel } from './NewLink';
import { Tour } from './Tour';
import { Links, Overview, Visitors } from './screens';
import { Settings, SiteDetail, Sites } from './sites';
import { A, AppCtx, ErrorBox, Loading, usePath, type NewLinkPrefill } from './ui';

const NAV = [
  { href: '/admin/', label: 'Обзор', icon: 'M3 12h4l3-8 4 16 3-8h4' },
  { href: '/admin/links', label: 'Ссылки', icon: 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1' },
  { href: '/admin/visitors', label: 'Посетители', icon: 'M16 19v-1a4 4 0 0 0-8 0v1M12 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6' },
  { href: '/admin/sites', label: 'Сайты', icon: 'M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18' },
  { href: '/admin/settings', label: 'Настройки', icon: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6M4 12h2M18 12h2M12 4v2M12 18v2' },
];

const Icon = ({ d }: { d: string }) => (
  <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={d} />
  </svg>
);

/** Схоже на адресу сайту: без пробілів, з крапкою. */
export const looksLikeUrl = (t: string) => /^(https?:\/\/)?[^\s/]+\.[^\s]{2,}$/i.test(t.trim()) && t.length < 2048;

export default function App() {
  const path = usePath();
  const [me, setMe] = useState<{ origin: string; auth_mode: string; onboarding_done: boolean } | null>(null);
  const [meError, setMeError] = useState('');
  const [panel, setPanel] = useState<NewLinkPrefill | null>(null);
  const [toastState, setToast] = useState<{ text: string; action?: { label: string; run: () => void }; id: number } | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const toastTimer = useRef<number>(undefined);

  const loadMe = useCallback(() => {
    setMeError('');
    api('/me').then(setMe, (e) => setMeError(e.message));
  }, []);
  useEffect(loadMe, [loadMe]);

  const toast = useCallback((text: string, action?: { label: string; run: () => void }) => {
    clearTimeout(toastTimer.current);
    setToast({ text, action, id: Date.now() });
    toastTimer.current = window.setTimeout(() => setToast(null), action ? 8000 : 3000);
  }, []);

  // Ctrl/Cmd+V з адресою поза полем вводу відкриває форму з уже вставленою адресою.
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.closest('input, textarea, select, [contenteditable="true"], dialog')) return;
      const text = e.clipboardData?.getData('text') ?? '';
      if (!looksLikeUrl(text)) return;
      e.preventDefault();
      setPanel({ target_url: text.trim() });
    };
    document.addEventListener('paste', onPaste);
    return () => document.removeEventListener('paste', onPaste);
  }, []);

  if (meError) return <ErrorBox text={meError} retry={loadMe} />;
  if (!me) return <Loading />;

  const ctx = {
    origin: me.origin,
    authMode: me.auth_mode,
    openNewLink: (p: NewLinkPrefill = {}) => setPanel(p),
    toast,
    refreshKey,
    refresh: () => setRefreshKey((k) => k + 1),
  };
  const route = path.split('?')[0].replace(/\/+$/, '') || '/admin';
  const screen =
    route === '/admin/links' ? (
      <Links />
    ) : route === '/admin/visitors' ? (
      <Visitors />
    ) : route === '/admin/sites' ? (
      <Sites />
    ) : route.startsWith('/admin/sites/') ? (
      <SiteDetail id={Number(route.split('/')[3])} />
    ) : route === '/admin/settings' ? (
      <Settings />
    ) : (
      <Overview onboarding={!me.onboarding_done} onOnboardingDone={() => setMe({ ...me, onboarding_done: true })} />
    );

  return (
    <AppCtx.Provider value={ctx}>
      <a href="#main" className="skip">
        Перейти к содержимому
      </a>
      <div className="layout">
        <nav className="sidebar" aria-label="Разделы">
          <div className="brand">
            <span className="logo" aria-hidden="true" />
            Slugboard
          </div>
          <button className="btn primary new-btn" onClick={() => setPanel({})}>
            + Новая ссылка
          </button>
          <ul>
            {NAV.map((n) => {
              const active = (n.href.replace(/\/$/, '') || '/admin') === route || (n.href === '/admin/' && route === '/admin');
              return (
                <li key={n.href}>
                  <A href={n.href} className={active ? 'active' : ''}>
                    <Icon d={n.icon} />
                    <span>{n.label}</span>
                  </A>
                </li>
              );
            })}
          </ul>
          <button className="btn quiet onetime-btn" onClick={() => setPanel({ onetime: true })}>
            Одноразовая ссылка
          </button>
        </nav>
        <main id="main" tabIndex={-1}>
          {screen}
        </main>
      </div>
      <button className="fab" onClick={() => setPanel({})} aria-label="Новая ссылка">
        +
      </button>
      <Tour />
      {panel && (
        <NewLinkPanel
          prefill={panel}
          onClose={() => setPanel(null)}
          onCreated={() => setRefreshKey((k) => k + 1)}
        />
      )}
      {toastState && (
        <div className="toast" role="status" key={toastState.id}>
          <span>{toastState.text}</span>
          {toastState.action && (
            <button
              className="btn small"
              onClick={() => {
                toastState.action!.run();
                setToast(null);
              }}
            >
              {toastState.action.label}
            </button>
          )}
        </div>
      )}
    </AppCtx.Provider>
  );
}
