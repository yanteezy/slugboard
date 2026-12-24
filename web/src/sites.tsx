import { useEffect, useState } from 'react';
import { api, fmtTime, siteName, type Link, type Site, type WasmerState } from './api';
import { DeleteSub, grouped, Visitors } from './screens';
import { A, CopyButton, OpensMeter, Dialog, Empty, ErrorBox, Loading, navigate, PageHead, useApp, useLoad } from './ui';

const STATUS: Record<Site['status'], string> = { pending: 'Ожидает', approved: 'Подтверждён', hidden: 'Скрыт' };
const SOURCE: Record<Site['source'], string> = { wasmer: 'Wasmer', script: 'Скрипт', manual: 'Вручную' };

type SitesData = { sites: Site[]; wasmer: WasmerState; script: string };

const WASMER_ERROR = {
  invalid: 'Wasmer не принял ключ. Создайте новый и вставьте его в настройках.',
  unavailable: 'Wasmer сейчас не отвечает. Показан последний известный список, ссылки работают как обычно.',
};

// ---------- Сайти ----------

export function Sites() {
  const { toast, refresh } = useApp();
  const { data, error, loading, reload } = useLoad(() => api<SitesData>('/sites'), []);
  const [showHidden, setShowHidden] = useState(false);
  const [adding, setAdding] = useState(false);
  const [syncing, setSyncing] = useState(false);

  // Позначку «Новый» знімаємо, коли сайт побачили.
  useEffect(() => {
    const fresh = data?.sites.filter((s) => s.is_new) ?? [];
    if (fresh.length) {
      const t = setTimeout(() => fresh.forEach((s) => api(`/sites/${s.id}`, 'PATCH', { seen: true }).catch(() => {})), 4000);
      return () => clearTimeout(t);
    }
  }, [data]);

  const setStatus = async (s: Site, status: Site['status']) => {
    try {
      await api(`/sites/${s.id}`, 'PATCH', { status });
      refresh();
    } catch (e) {
      toast((e as Error).message);
    }
  };
  const syncNow = async () => {
    setSyncing(true);
    try {
      const r = await api<{ count: number }>('/wasmer/sync', 'POST');
      toast(`Список обновлён: сайтов в Wasmer — ${r.count}`);
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setSyncing(false);
      refresh();
    }
  };

  const visible = data?.sites.filter((s) => showHidden || s.status !== 'hidden') ?? [];
  const hiddenCount = (data?.sites.length ?? 0) - (data?.sites.filter((s) => s.status !== 'hidden').length ?? 0);

  return (
    <>
      <PageHead title="Сайты">
        <button className="btn" onClick={() => setAdding(true)}>
          Добавить вручную
        </button>
        {data?.wasmer.connected && (
          <button className="btn" onClick={syncNow} disabled={syncing}>
            {syncing ? 'Обновляем…' : 'Обновить сейчас'}
          </button>
        )}
      </PageHead>
      {error ? (
        <ErrorBox text={error} retry={reload} />
      ) : loading && !data ? (
        <Loading />
      ) : (
        data && (
          <>
            {data.wasmer.error && (
              <div className={`banner ${data.wasmer.error === 'invalid' ? 'fuse' : ''}`} role="alert">
                <p>{WASMER_ERROR[data.wasmer.error]}</p>
                {data.wasmer.error === 'invalid' && (
                  <button className="btn small" onClick={() => navigate('/admin/settings#wasmer')}>
                    Вставить новый ключ
                  </button>
                )}
              </div>
            )}
            {!data.wasmer.connected && (
              <div className="banner">
                <p>Подключите Wasmer — сайты появятся здесь сами.</p>
                <button className="btn small primary" onClick={() => navigate('/admin/settings#wasmer')}>
                  Подключить Wasmer
                </button>
              </div>
            )}
            {!visible.length ? (
              <Empty title="Сайтов пока нет" text="Подключите Wasmer или добавьте сайт вручную." />
            ) : (
              <ul className="tiles">
                {visible.map((s) => (
                  <li key={s.id} className={`tile ${s.status === 'hidden' ? 'is-hidden' : ''}`}>
                    {s.status === 'pending' ? (
                      <div className="tile-body">
                        <div className="tile-top">
                          <span className="tile-name">{siteName(s)}</span>
                          <span className="badge">Ожидает</span>
                        </div>
                        <p className="tile-note">Этот сайт прислал статистику впервые. Это ваш сайт?</p>
                        <div className="row">
                          <button className="btn small primary" onClick={() => setStatus(s, 'approved')}>
                            Подтвердить
                          </button>
                          <button className="btn small" onClick={() => setStatus(s, 'hidden')}>
                            Скрыть
                          </button>
                        </div>
                      </div>
                    ) : (
                      <A className="tile-body" href={`/admin/sites/${s.id}`}>
                        <div className="tile-top">
                          <span className="tile-name">{siteName(s)}</span>
                          {!!s.is_new && <span className="badge teal">Новый</span>}
                          {s.status === 'hidden' && <span className="badge">Скрыт</span>}
                          {!!s.missing && <span className="badge">Нет в Wasmer</span>}
                        </div>
                        <div className="tile-num">{s.visits.toLocaleString('ru-RU')}</div>
                        <div className="tile-label">визитов</div>
                        <div className="tile-foot">
                          <span>
                            Уникальных <b>{s.uniq}</b>
                          </span>
                          <span>
                            За сутки <b>{s.day}</b>
                          </span>
                        </div>
                      </A>
                    )}
                  </li>
                ))}
              </ul>
            )}
            {hiddenCount > 0 && (
              <button className="btn quiet" onClick={() => setShowHidden((v) => !v)}>
                {showHidden ? 'Не показывать скрытые' : `Показать скрытые (${hiddenCount})`}
              </button>
            )}
          </>
        )
      )}
      {adding && <AddSite onClose={() => setAdding(false)} />}
    </>
  );
}

/** Сторінка одного сайту: дії зверху, нижче вся його статистика. */
export function SiteDetail({ id }: { id: number }) {
  const { openNewLink, toast, refresh } = useApp();
  const { data, error, loading, reload } = useLoad(() => api<SitesData>('/sites'), []);
  const [stats, setStats] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [sel, setSel] = useState<Link | null>(null);
  const links = useLoad(() => api<{ links: Link[] }>(`/links?site_id=${id}`), [id]);
  const s = data?.sites.find((x) => x.id === id);
  const showLink = (l: Link | null) => {
    setSel(l);
    requestAnimationFrame(() => document.getElementById('site-stats')?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  };

  const setStatus = async (status: Site['status']) => {
    try {
      await api(`/sites/${id}`, 'PATCH', { status });
      refresh();
      if (status === 'hidden') toast('Сайт скрыт', { label: 'Вернуть', run: () => setStatus('approved') });
    } catch (e) {
      toast((e as Error).message);
    }
  };
  const remove = async () => {
    if (!s || !confirm(`Удалить сайт ${s.host} навсегда? Его статистика тоже удалится. Отменить это нельзя.`)) return;
    try {
      await api(`/sites/${id}`, 'DELETE');
      navigate('/admin/sites');
      refresh();
    } catch (e) {
      toast((e as Error).message);
    }
  };

  if (error) return <ErrorBox text={error} retry={reload} />;
  if (loading && !data) return <Loading />;
  if (!data || !s) return <Empty title="Сайт не найден" text="Возможно, его удалили." />;
  return (
    <>
      <A className="back" href="/admin/sites">
        ← Все сайты
      </A>
      <PageHead title={siteName(s)}>
        <button className="btn" onClick={() => setRenaming(true)}>
          Переименовать
        </button>
      </PageHead>
      <p className="muted small-text">
        <span className="mono">{s.hosts.join(', ') || s.host}</span> · {SOURCE[s.source]} · {STATUS[s.status]} · последний визит: {fmtTime(s.last_visit)}
      </p>
      <div className="row wrap site-actions">
        <a className="btn small primary" href={s.link_url ?? `https://${s.host}/`} target="_blank" rel="noopener noreferrer">
          Открыть сайт
        </a>
        {s.link_url && <CopyButton text={s.link_url} label="Копировать ссылку" />}
        <button className="btn small" onClick={() => openNewLink({ target_url: `https://${s.host}/`, onetime: true, site_id: s.id, site_name: siteName(s) })}>
          Одноразовая ссылка
        </button>
        <button className="btn small" onClick={() => setStats(true)}>
          {s.last_seen_at ? 'Код скрипта' : 'Включить статистику на сайте'}
        </button>
        <span className="grow" />
        {s.status === 'hidden' ? (
          <button className="btn small" onClick={() => setStatus('approved')}>
            Показать
          </button>
        ) : (
          <button className="btn small quiet" onClick={() => setStatus('hidden')}>
            Скрыть
          </button>
        )}
        {s.source !== 'wasmer' && (
          <button className="btn small danger" onClick={remove}>
            Удалить
          </button>
        )}
      </div>
      {!s.last_seen_at && <p className="hint">Сейчас видны только переходы по коротким ссылкам. Чтобы видеть все заходы на сайт, нажмите «Включить статистику на сайте».</p>}
      <section className="card site-links">
        <h2>Ссылки сайта</h2>
        {!links.data?.links.length ? (
          <p className="muted">Ссылок на этот сайт пока нет.</p>
        ) : (
          <ul>
            {grouped(links.data.links).map((l) => (
              <li key={l.id} className={`${l.parent_id ? 'is-sub' : ''} ${sel?.id === l.id ? 'on' : ''}`}>
                <div className="grow">
                  <a className="mono" href={l.short_url} target="_blank" rel="noopener noreferrer">
                    {l.parent_id ? '↳ ' : ''}/{l.slug}
                  </a>
                  {l.title && <span className="muted small-text"> {l.title}</span>}
                  <div className="muted small-text">
                    {l.max_opens ? <OpensMeter max={l.max_opens} used={l.opens} /> : 'Без ограничений'} · переходов: {l.visits}
                  </div>
                </div>
                <CopyButton text={l.short_url} />
                <button className="btn small" onClick={() => showLink(sel?.id === l.id ? null : l)} aria-pressed={sel?.id === l.id}>
                  Статистика
                </button>
                {l.parent_id ? (
                  <span className="sub-gap" aria-hidden="true" />
                ) : (
                  <button className="btn small quiet" onClick={() => openNewLink({ target_url: l.target_url, parent: { id: l.id, slug: l.slug, host: l.host } })}>
                    + Саб-ссылка
                  </button>
                )}
                <DeleteSub l={l} done={() => sel?.id === l.id && setSel(null)} />
              </li>
            ))}
          </ul>
        )}
      </section>
      <div id="site-stats" />
      {sel && (
        <div className="banner">
          <p>
            Показана статистика только ссылки <span className="mono">/{sel.slug}</span>.
          </p>
          <button className="btn small" onClick={() => setSel(null)}>
            Весь сайт
          </button>
        </div>
      )}
      <Visitors fixedSite={id} fixedLink={sel?.id} key={sel?.id ?? 'site'} />
      {stats && <StatsDialog site={s} script={data.script} onClose={() => (setStats(false), refresh())} />}
      {renaming && <RenameSite site={s} onClose={() => setRenaming(false)} />}
    </>
  );
}

function StatsDialog({ site, script, onClose }: { site: Site; script: string; onClose: () => void }) {
  const [working, setWorking] = useState(!!site.last_seen_at);
  // Панель сама перевіряє, чи надходять візити.
  useEffect(() => {
    if (working) return;
    const t = setInterval(async () => {
      const r = await api<SitesData>('/sites').catch(() => null);
      if (r?.sites.find((x) => x.id === site.id)?.last_seen_at) setWorking(true);
    }, 10_000);
    return () => clearInterval(t);
  }, [working, site.id]);
  return (
    <Dialog title="Статистика на сайте" onClose={onClose} wide>
      <p>
        Вставьте эту строку перед <code>&lt;/head&gt;</code> на сайте <strong>{site.host}</strong>:
      </p>
      <div className="code-row">
        <code className="mono">{script}</code>
        <CopyButton text={script} />
      </div>
      <p className="muted small-text">Скрипт весит меньше 2 КБ, не использует cookie и ничего не отправляет, если в браузере включено «Не отслеживать».</p>
      <p className={working ? 'ok-text' : 'muted'} role="status">
        {working ? '● Статистика работает' : '○ Ждём первый визит… Откройте сайт после публикации.'}
      </p>
    </Dialog>
  );
}

function RenameSite({ site, onClose }: { site: Site; onClose: () => void }) {
  const { refresh, toast } = useApp();
  const [label, setLabel] = useState(site.label ?? '');
  const original = site.name || site.host;
  return (
    <Dialog title="Название сайта" onClose={onClose}>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          try {
            await api(`/sites/${site.id}`, 'PATCH', { label });
            refresh();
            onClose();
          } catch (err) {
            toast((err as Error).message);
          }
        }}
      >
        <label htmlFor="rn-label">Как называть сайт в панели</label>
        <input id="rn-label" value={label} onChange={(e) => setLabel(e.target.value)} placeholder={original} maxLength={100} autoComplete="off" />
        <p className="hint">Видно только вам. Оставьте пустым, чтобы вернуть «{original}».{site.source === 'wasmer' ? ' Обновления из Wasmer это название не меняют.' : ''}</p>
        <button className="btn primary wide">Сохранить</button>
      </form>
    </Dialog>
  );
}

function AddSite({ onClose }: { onClose: () => void }) {
  const { refresh } = useApp();
  const [host, setHost] = useState('');
  const [error, setError] = useState('');
  return (
    <Dialog title="Добавить сайт" onClose={onClose}>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          try {
            await api('/sites', 'POST', { host });
            refresh();
            onClose();
          } catch (err) {
            setError((err as Error).message);
          }
        }}
      >
        <label htmlFor="as-host">Адрес сайта</label>
        <input id="as-host" value={host} onChange={(e) => setHost(e.target.value)} placeholder="example.com" autoFocus required aria-invalid={!!error} />
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <button className="btn primary wide">Добавить</button>
      </form>
    </Dialog>
  );
}

// ---------- Налаштування ----------

type SettingsData = { retention_days: number; auto_links: boolean; wasmer: WasmerState };

export function Settings() {
  const { toast, refresh, authMode } = useApp();
  const { data, error, loading, reload } = useLoad(() => api<SettingsData>('/settings'), []);

  const save = async (v: Partial<SettingsData>, msg = 'Сохранено') => {
    try {
      await api('/settings', 'PUT', v);
      toast(msg);
      refresh();
    } catch (e) {
      toast((e as Error).message);
    }
  };

  if (error) return <ErrorBox text={error} retry={reload} />;
  if (loading && !data) return <Loading />;
  if (!data) return null;
  return (
    <>
      <PageHead title="Настройки" />
      <Wasmer state={data.wasmer} />
      <section className="card">
        <h2>Статистика</h2>
        <label htmlFor="st-ret">Сколько хранить визиты</label>
        <select id="st-ret" value={data.retention_days} onChange={(e) => save({ retention_days: Number(e.target.value) })} className="narrow">
          {[7, 14, 30, 90, 180, 365].map((d) => (
            <option key={d} value={d}>
              {d} дней
            </option>
          ))}
        </select>
        <p className="hint">Старые записи удаляются сами раз в сутки.</p>
        <label className="check">
          <input type="checkbox" checked={data.auto_links} onChange={(e) => save({ auto_links: e.target.checked })} />
          Создавать короткую ссылку для каждого нового сайта из Wasmer
        </label>
      </section>
      <section className="card">
        <h2>Выход и данные</h2>
        <div className="row wrap">
          <button type="button" className="btn" onClick={() => window.dispatchEvent(new Event('tour'))}>
            Пройти обучение
          </button>
          {authMode === 'key' && (
            <form method="post" action="/admin/logout">
              <button className="btn">Выйти из панели</button>
            </form>
          )}
          <button
            type="button"
            className="btn danger"
            onClick={async () => {
              if (!confirm('Стереть всех посетителей и всю статистику визитов? Ссылки и сайты останутся. Отменить это нельзя.')) return;
              try {
                let total = 0;
                for (;;) {
                  const r = await api<{ deleted: number; done: boolean }>('/visits', 'DELETE');
                  total += r.deleted;
                  if (r.done) break;
                }
                toast(`Стёрто визитов: ${total}`);
                refresh();
              } catch (e) {
                toast((e as Error).message);
              }
            }}
          >
            Стереть посетителей
          </button>
        </div>
      </section>
    </>
  );
}

type Found = { apps: { id: string; name: string; host: string }[] };

function Wasmer({ state }: { state: WasmerState }) {
  const { toast, refresh } = useApp();
  const [open, setOpen] = useState(!state.connected && location.hash === '#wasmer');
  const [key, setKey] = useState('');
  const [found, setFound] = useState<Found | null>(null);
  const [off, setOff] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const check = async () => {
    setBusy(true);
    setError('');
    try {
      setFound(await api<Found>('/wasmer/check', 'POST', { key }));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const connect = async () => {
    setBusy(true);
    setError('');
    try {
      const r = await api<{ count: number }>('/wasmer/connect', 'POST', { key, exclude: [...off] });
      setKey('');
      setFound(null);
      setOpen(false);
      toast(`Wasmer подключён. Добавлено сайтов: ${r.count}`);
      refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const form = (
    <div className="wasmer-form">
      <ol className="steps">
        <li>
          Откройте страницу ключей Wasmer:{' '}
          <a href={state.tokens_url} target="_blank" rel="noopener noreferrer">
            {state.tokens_url.replace('https://', '')}
          </a>
        </li>
        <li>Нажмите «Create token», дайте ему любое имя и скопируйте.</li>
        <li>Вставьте ключ сюда. Панель только читает список сайтов и ничего не меняет в Wasmer.</li>
      </ol>
      {!found ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            check();
          }}
        >
          <label htmlFor="wk">Ключ Wasmer</label>
          <input id="wk" type="password" value={key} onChange={(e) => setKey(e.target.value)} autoComplete="off" required aria-invalid={!!error} />
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          <button className="btn primary" disabled={busy || !key.trim()}>
            {busy ? 'Проверяем…' : 'Проверить ключ'}
          </button>
        </form>
      ) : (
        <div>
          <p className="ok-text">
            Ключ подходит. Найдено сайтов: {found.apps.length}.
          </p>
          {found.apps.length > 0 && (
            <ul className="checklist">
              {found.apps.map((a) => (
                <li key={a.id}>
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={!off.has(a.id)}
                      onChange={(e) => {
                        const n = new Set(off);
                        if (e.target.checked) n.delete(a.id);
                        else n.add(a.id);
                        setOff(n);
                      }}
                    />
                    {a.name} <span className="mono muted">{a.host}</span>
                  </label>
                </li>
              ))}
            </ul>
          )}
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          <div className="row">
            <button className="btn primary" onClick={connect} disabled={busy}>
              {busy ? 'Добавляем…' : off.size ? `Добавить выбранные (${found.apps.length - off.size})` : 'Добавить все'}
            </button>
            <button className="btn quiet" onClick={() => (setFound(null), setOff(new Set()))}>
              Другой ключ
            </button>
          </div>
        </div>
      )}
    </div>
  );

  return (
    <section className="card" id="wasmer">
      <h2>Wasmer</h2>
      {state.connected ? (
        <>
          <p className="status-dot on">Подключено</p>
          {state.error && (
            <p className={state.error === 'invalid' ? 'error' : 'muted'} role="alert">
              {WASMER_ERROR[state.error]}
            </p>
          )}
          {state.error === 'invalid' || open ? (
            form
          ) : (
            <div className="row">
              <button
                className="btn"
                onClick={async () => {
                  try {
                    const r = await api<{ count: number }>('/wasmer/sync', 'POST');
                    toast(`Список обновлён: сайтов в Wasmer — ${r.count}`);
                  } catch (e) {
                    toast((e as Error).message);
                  }
                  refresh();
                }}
              >
                Обновить сейчас
              </button>
              <button className="btn quiet" onClick={() => setOpen(true)}>
                Заменить ключ
              </button>
              <button
                className="btn quiet"
                onClick={async () => {
                  await api('/wasmer', 'DELETE');
                  toast('Wasmer отключён. Сайты и статистика остались.');
                  refresh();
                }}
              >
                Отключить
              </button>
            </div>
          )}
        </>
      ) : open ? (
        form
      ) : (
        <>
          <p className="status-dot">Не подключено</p>
          <p className="muted">Подключите Wasmer, и ваши сайты сами появятся в разделе «Сайты». Новые будут добавляться автоматически.</p>
          <button className="btn primary" onClick={() => setOpen(true)}>
            Подключить Wasmer
          </button>
        </>
      )}
    </section>
  );
}
