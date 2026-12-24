import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';

// ---------- навігація без бібліотек ----------

export function navigate(path: string) {
  history.pushState(null, '', path);
  dispatchEvent(new PopStateEvent('popstate'));
}

export function usePath() {
  const [path, setPath] = useState(location.pathname + location.search);
  useEffect(() => {
    const on = () => setPath(location.pathname + location.search);
    addEventListener('popstate', on);
    return () => removeEventListener('popstate', on);
  }, []);
  return path;
}

export function A({ href, children, className }: { href: string; children: ReactNode; className?: string }) {
  return (
    <a
      href={href}
      className={className}
      onClick={(e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
        e.preventDefault();
        navigate(href);
      }}
    >
      {children}
    </a>
  );
}

// ---------- спільний стан застосунку ----------

export type NewLinkPrefill = { target_url?: string; onetime?: boolean; site_id?: number; site_name?: string; parent?: { id: number; slug: string; host: string } };

type Ctx = {
  origin: string;
  authMode: string;
  openNewLink: (p?: NewLinkPrefill) => void;
  toast: (text: string, action?: { label: string; run: () => void }) => void;
  refreshKey: number;
  refresh: () => void;
};
export const AppCtx = createContext<Ctx>(null!);
export const useApp = () => useContext(AppCtx);

/** Завантаження даних зі станами «завантаження» та «помилка». */
export function useLoad<T>(fn: () => Promise<T>, deps: unknown[]) {
  const { refreshKey } = useApp();
  const [state, set] = useState<{ data?: T; error?: string; loading: boolean }>({ loading: true });
  const [n, setN] = useState(0);
  useEffect(() => {
    let live = true;
    set((s) => ({ ...s, loading: true, error: undefined }));
    fn().then(
      (data) => live && set({ data, loading: false }),
      (e) => live && set({ error: String(e.message ?? e), loading: false }),
    );
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, n, refreshKey]);
  return { ...state, reload: useCallback(() => setN((x) => x + 1), []) };
}

// ---------- дрібні компоненти ----------

export async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // запасний шлях для старих браузерів
    const t = document.createElement('textarea');
    t.value = text;
    document.body.appendChild(t);
    t.select();
    const ok = document.execCommand('copy');
    t.remove();
    return ok;
  }
}

export function CopyButton({ text, label = 'Копировать', className = '' }: { text: string; label?: string; className?: string }) {
  const [done, setDone] = useState(false);
  const timer = useRef<number>(undefined);
  return (
    <button
      type="button"
      className={`btn small ${done ? 'ok' : ''} ${className}`}
      onClick={async () => {
        if (await copyText(text)) {
          setDone(true);
          clearTimeout(timer.current);
          timer.current = window.setTimeout(() => setDone(false), 1800);
        }
      }}
    >
      <span aria-live="polite">{done ? 'Скопировано' : label}</span>
    </button>
  );
}

export const Loading = () => (
  <div className="state" role="status">
    <span className="spinner" aria-hidden="true" /> Загружаем…
  </div>
);

export const ErrorBox = ({ text, retry }: { text: string; retry?: () => void }) => (
  <div className="state error" role="alert">
    <p>{text}</p>
    {retry && (
      <button className="btn" onClick={retry}>
        Попробовать снова
      </button>
    )}
  </div>
);

export const Empty = ({ title, text, children }: { title: string; text?: string; children?: ReactNode }) => (
  <div className="state empty">
    <p className="state-title">{title}</p>
    {text && <p className="muted">{text}</p>}
    {children}
  </div>
);

export function PageHead({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <header className="page-head">
      <h1>{title}</h1>
      <div className="page-actions">{children}</div>
    </header>
  );
}

/** Модальне вікно з фокусом усередині й закриттям по Esc. */
export function Dialog({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current!;
    d.showModal();
    d.querySelector<HTMLElement>('input:not([type=checkbox]), textarea, select')?.focus();
    return () => d.close();
  }, []);
  return (
    <dialog
      ref={ref}
      className={`dialog ${wide ? 'wide' : ''}`}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => e.target === ref.current && onClose()}
    >
      <div className="dialog-head">
        <h2>{title}</h2>
        <button className="icon-btn" onClick={onClose} aria-label="Закрыть">
          ×
        </button>
      </div>
      {children}
    </dialog>
  );
}

/** Шкала відкриттів: fuse — відкриття лишилося, line — витрачено. */
export function OpensMeter({ max, used }: { max: number; used: number }) {
  const shown = Math.min(max, 10);
  const left = Math.max(0, max - used);
  const leftShown = Math.round((left / max) * shown);
  return (
    <span className="meter" role="img" aria-label={`Осталось открытий: ${left} из ${max}`}>
      {Array.from({ length: shown }, (_, i) => (
        <i key={i} className={i < leftShown ? 'on' : ''} />
      ))}
      <span className="meter-text">
        {left}/{max}
      </span>
    </span>
  );
}

export function Bars({ rows, label }: { rows: { k: string; n: number }[]; label: (k: string) => string }) {
  const max = Math.max(1, ...rows.map((r) => r.n));
  if (!rows.length) return <p className="muted small-text">Пока нет данных</p>;
  return (
    <ul className="bars">
      {rows.map((r) => (
        <li key={r.k ?? 'none'}>
          <span className="bars-label">{label(r.k)}</span>
          <span className="bars-track">
            <span style={{ width: `${(r.n / max) * 100}%` }} />
          </span>
          <span className="bars-n">{r.n}</span>
        </li>
      ))}
    </ul>
  );
}
