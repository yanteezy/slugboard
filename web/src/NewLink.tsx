import { useEffect, useRef, useState } from 'react';
import { api, type Link } from './api';
import { copyText, CopyButton, useApp, type NewLinkPrefill } from './ui';

const EXPIRY = [
  { v: '', label: 'Без срока' },
  { v: '3600', label: '1 час' },
  { v: '86400', label: '24 часа' },
  { v: '604800', label: '7 дней' },
  { v: '2592000', label: '30 дней' },
];

type Mode = 'unlimited' | 'once' | 'many';

/** Панель справа. Обов'язкове лише поле «Куда ведёт». */
export function NewLinkPanel({ prefill, onClose, onCreated }: { prefill: NewLinkPrefill; onClose: () => void; onCreated: (l: Link) => void }) {
  const { origin } = useApp();
  const ref = useRef<HTMLDialogElement>(null);
  const [target, setTarget] = useState(prefill.target_url ?? '');
  const [mode, setMode] = useState<Mode>(prefill.onetime ? 'once' : 'unlimited');
  const [many, setMany] = useState('3');
  const [expires, setExpires] = useState(prefill.onetime ? '86400' : '');
  const [slug, setSlug] = useState('');
  const [title, setTitle] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [created, setCreated] = useState<{ link: Link; copied: boolean } | null>(null);
  const [base, setBase] = useState('');
  const [permanent, setPermanent] = useState<Link[]>([]);

  useEffect(() => {
    const d = ref.current!;
    d.showModal();
    // showModal ставить фокус на першу кнопку; потрібне поле адреси
    d.querySelector<HTMLInputElement>('#nl-target')?.focus();
    return () => d.close();
  }, []);

  const limited = mode !== 'unlimited';
  const baseLink = limited && !prefill.parent ? permanent.find((l) => String(l.id) === base) : undefined;

  // Одноразове можна зробити з постійного: список підвантажуємо, коли обрано ліміт.
  useEffect(() => {
    if (limited && !prefill.parent && !permanent.length)
      api<{ links: Link[] }>('/links?tab=permanent').then((r) => setPermanent(r.links), () => {});
  }, [limited]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setBusy(true);
    const body: Record<string, unknown> = { target_url: target };
    if (mode === 'once') body.max_opens = 1;
    if (mode === 'many') body.max_opens = Number(many);
    if (expires) body.expires_in = Number(expires);
    if (slug.trim()) body.slug = slug.trim();
    if (title.trim()) body.title = title.trim();
    if (password) body.password = password;
    if (prefill.site_id) body.site_id = prefill.site_id;
    if (prefill.parent) body.parent_id = prefill.parent.id;
    if (baseLink) body.parent_id = baseLink.parent_id ?? baseLink.id;
    try {
      const { link } = await api<{ link: Link }>('/links', 'POST', body);
      const copied = await copyText(link.short_url);
      setCreated({ link, copied });
      onCreated(link);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <dialog
      ref={ref}
      className="panel"
      aria-label="Новая ссылка"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => e.target === ref.current && onClose()}
    >
      <div className="dialog-head">
        <h2>{prefill.parent ? 'Саб-ссылка' : prefill.onetime ? 'Одноразовая ссылка' : 'Новая ссылка'}</h2>
        <button className="icon-btn" onClick={onClose} aria-label="Закрыть">
          ×
        </button>
      </div>

      {created ? (
        <div className="created">
          <p className="ok-text">{created.copied ? 'Готово, ссылка скопирована.' : 'Готово. Скопируйте ссылку:'}</p>
          <p className="mono big">{created.link.short_url}</p>
          <p className="muted">Ведёт на {created.link.host}</p>
          <div className="row">
            <CopyButton text={created.link.short_url} />
            <button
              className="btn"
              onClick={() => {
                setCreated(null);
                setTarget(prefill.target_url ?? '');
                setSlug('');
                setTitle('');
                setPassword('');
              }}
            >
              Создать ещё
            </button>
            <button className="btn primary" onClick={onClose}>
              Готово
            </button>
          </div>
        </div>
      ) : (
        <form onSubmit={submit} noValidate>
          {prefill.parent ? (
            <p className="hint">
              Ещё одна ссылка на тот же сайт, что и <span className="mono">/{prefill.parent.slug}</span> ({prefill.parent.host}). Переходы по ней считаются отдельно.
            </p>
          ) : (
          <>
          {limited && permanent.length > 0 && (
            <>
              <label htmlFor="nl-base">Из постоянной ссылки</label>
              <select id="nl-base" value={base} onChange={(e) => setBase(e.target.value)}>
                <option value="">— Нет, указать адрес —</option>
                {permanent.map((l) => (
                  <option key={l.id} value={l.id}>
                    /{l.slug} — {l.site_name || l.title || l.host}
                  </option>
                ))}
              </select>
            </>
          )}
          {baseLink ? (
            <p className="hint">Одноразовая ссылка поведёт туда же, куда /{baseLink.slug} ({baseLink.host}).</p>
          ) : (
          <>
          <label htmlFor="nl-target">Куда ведёт</label>
          <input
            id="nl-target"
            value={target}
            onChange={(e) => setTarget(e.target.value)}
            placeholder="example.com/страница"
            autoFocus
            required
            inputMode="url"
            autoComplete="off"
            aria-invalid={!!error}
            aria-describedby={error ? 'nl-error' : undefined}
          />
          </>
          )}
          </>
          )}
          {prefill.site_name && <p className="hint">Сайт «{prefill.site_name}». Сам сайт останется доступен по своему обычному адресу.</p>}

          <fieldset>
            <legend>Сколько раз откроется</legend>
            <div className="seg" role="radiogroup">
              {(
                [
                  ['unlimited', 'Без ограничений'],
                  ['once', 'Один раз'],
                  ['many', 'Несколько'],
                ] as [Mode, string][]
              ).map(([v, l]) => (
                <label key={v} className={mode === v ? 'on' : ''}>
                  <input type="radio" name="mode" value={v} checked={mode === v} onChange={() => setMode(v)} />
                  {l}
                </label>
              ))}
            </div>
            {mode === 'many' && (
              <input aria-label="Число открытий" type="number" min={2} max={1000} value={many} onChange={(e) => setMany(e.target.value)} className="narrow" />
            )}
          </fieldset>

          <label htmlFor="nl-exp">Срок действия</label>
          <select id="nl-exp" value={expires} onChange={(e) => setExpires(e.target.value)}>
            {EXPIRY.map((o) => (
              <option key={o.v} value={o.v}>
                {o.label}
              </option>
            ))}
          </select>

          <details>
            <summary>Дополнительно</summary>
            <label htmlFor="nl-slug">Короткий адрес</label>
            <div className="prefixed">
              <span className="mono">{origin.replace(/^https?:\/\//, '')}/</span>
              <input id="nl-slug" value={slug} onChange={(e) => setSlug(e.target.value)} placeholder="придумается сам" autoComplete="off" />
            </div>
            <label htmlFor="nl-title">Название для себя</label>
            <input id="nl-title" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Например: рассылка в марте" />
            <label htmlFor="nl-pw">Пароль</label>
            <input id="nl-pw" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" placeholder="Без пароля" />
          </details>

          {error && (
            <p className="error" id="nl-error" role="alert">
              {error}
            </p>
          )}
          <button className={`btn primary wide ${mode !== 'unlimited' ? 'fuse' : ''}`} disabled={busy}>
            {busy ? 'Создаём…' : 'Создать и скопировать'}
          </button>
        </form>
      )}
    </dialog>
  );
}
