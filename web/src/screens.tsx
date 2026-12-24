import { useEffect, useState } from 'react';
import { api, country, DEVICE, siteName, fmtDay, fmtLeft, fmtTime, tzOffset, type Link, type Site, type WasmerState } from './api';
import { A, Bars, CopyButton, Empty, ErrorBox, Loading, navigate, OpensMeter, PageHead, useApp, useLoad } from './ui';

// ---------- Обзор ----------

type Overview = {
  visits: number;
  uniques: number;
  active_links: number;
  pending_onetime: number;
  chart: { day: number; visits: number }[];
  top: (Link & { visits: number })[];
  recent: { ts: number; country: string | null; city: string | null; device: string | null; ip: string | null; slug: string | null; site: string | null }[];
};

const SKIP_KEY = 'slugboard-onboarding-skipped';

function Onboarding({ onDone }: { onDone: () => void }) {
  const { openNewLink } = useApp();
  const [skipped, setSkipped] = useState<string[]>(() => JSON.parse(localStorage.getItem(SKIP_KEY) ?? '[]'));
  const s = useLoad(() => Promise.all([api<{ wasmer: WasmerState }>('/settings'), api<{ links: Link[] }>('/links?tab=all')]), []);
  const finish = () => api('/settings', 'PUT', { onboarding_done: true }).finally(onDone);
  const skip = (k: string) => {
    const next = [...skipped, k];
    localStorage.setItem(SKIP_KEY, JSON.stringify(next));
    setSkipped(next);
  };
  const done = {
    wasmer: !!s.data?.[0].wasmer.connected,
    sites: skipped.includes('sites-visited'),
    link: (s.data?.[1].links.length ?? 0) > 0,
  };
  const steps = [
    { k: 'wasmer', title: 'Подключите Wasmer', text: 'Панель сама найдёт ваши сайты.', action: 'Подключить', run: () => navigate('/admin/settings#wasmer') },
    {
      k: 'sites',
      title: 'Проверьте найденные сайты',
      text: 'Скройте лишние, остальные уже готовы.',
      action: 'Открыть сайты',
      run: () => {
        skip('sites-visited');
        navigate('/admin/sites');
      },
    },
    { k: 'link', title: 'Создайте первую ссылку', text: 'Вставьте адрес и нажмите одну кнопку.', action: 'Создать', run: () => openNewLink() },
  ];
  const left = steps.filter((st) => !done[st.k as keyof typeof done] && !skipped.includes(st.k));
  const allDone = !!s.data && !left.length;
  useEffect(() => {
    if (allDone) finish();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allDone]);
  if (!s.data || allDone) return null;
  return (
    <section className="card onboarding" aria-label="Быстрый старт">
      <div className="card-head">
        <h2>Быстрый старт</h2>
        <button className="btn quiet small" onClick={finish}>
          Скрыть
        </button>
      </div>
      <ol>
        {steps.map((st, i) => {
          const isDone = done[st.k as keyof typeof done];
          const isSkipped = skipped.includes(st.k);
          return (
            <li key={st.k} className={isDone || isSkipped ? 'done' : ''}>
              <span className="step-n" aria-hidden="true">
                {isDone ? '✓' : i + 1}
              </span>
              <div>
                <strong>{st.title}</strong>
                <p className="muted">{isDone ? 'Готово' : isSkipped ? 'Пропущено' : st.text}</p>
              </div>
              {!isDone && !isSkipped && (
                <div className="row">
                  <button className="btn small primary" onClick={st.run}>
                    {st.action}
                  </button>
                  <button className="btn small quiet" onClick={() => skip(st.k)}>
                    Пропустить
                  </button>
                </div>
              )}
            </li>
          );
        })}
      </ol>
    </section>
  );
}

export function Overview({ onboarding, onOnboardingDone }: { onboarding: boolean; onOnboardingDone: () => void }) {
  const { data, error, loading, reload } = useLoad(() => api<Overview>(`/overview?tz=${tzOffset()}`), []);
  return (
    <>
      <PageHead title="Обзор" />
      {onboarding && <Onboarding onDone={onOnboardingDone} />}
      {error ? (
        <ErrorBox text={error} retry={reload} />
      ) : loading && !data ? (
        <Loading />
      ) : (
        data && (
          <>
            <div className="stats">
              <Stat label="Переходы за 14 дней" value={data.visits} />
              <Stat label="Уникальные посетители" value={data.uniques} hint="Сумма уникальных за каждый день" />
              <Stat label="Активные ссылки" value={data.active_links} />
              <Stat label="Одноразовые ждут открытия" value={data.pending_onetime} fuse />
            </div>
            <section className="card">
              <h2>Переходы по дням</h2>
              <Chart data={data.chart} />
            </section>
            <div className="grid2">
              <section className="card">
                <h2>Популярные ссылки</h2>
                {data.top.length ? (
                  <ul className="list">
                    {data.top.map((l) => (
                      <li key={l.id}>
                        <div className="grow">
                          <span className="mono">/{l.slug}</span>
                          <span className="muted small-text"> {l.title || l.host}</span>
                        </div>
                        <strong>{l.visits}</strong>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <Empty title="Переходов пока нет" text="Они появятся, когда кто-нибудь откроет вашу ссылку." />
                )}
              </section>
              <section className="card">
                <h2>Недавние визиты</h2>
                {data.recent.length ? (
                  <ul className="list">
                    {data.recent.map((v, i) => (
                      <li key={i}>
                        <div className="grow">
                          <span className="mono">{v.slug ? '/' + v.slug : v.site}</span>
                          <span className="muted small-text">
                            {' '}
                            {[v.city, country(v.country)].filter(Boolean).join(', ')} · {DEVICE[v.device ?? ''] ?? '—'}
                          </span>
                        </div>
                        <span className="muted small-text">{fmtTime(v.ts)}</span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <Empty title="Визитов пока нет" />
                )}
              </section>
            </div>
          </>
        )
      )}
    </>
  );
}

const Stat = ({ label, value, hint, fuse }: { label: string; value: number; hint?: string; fuse?: boolean }) => (
  <div className={`card stat ${fuse ? 'fuse' : ''}`}>
    <span className="muted">{label}</span>
    <strong>{value.toLocaleString('ru-RU')}</strong>
    {hint && <span className="hint">{hint}</span>}
  </div>
);

function Chart({ data }: { data: { day: number; visits: number }[] }) {
  const max = Math.max(1, ...data.map((d) => d.visits));
  return (
    <div className="chart" role="img" aria-label={`График переходов: ${data.map((d) => `${fmtDay(d.day)} — ${d.visits}`).join(', ')}`}>
      {data.map((d) => (
        <div key={d.day} className="chart-col" title={`${fmtDay(d.day)}: ${d.visits}`}>
          <span className="chart-n">{d.visits || ''}</span>
          <span className="chart-bar" style={{ height: `${(d.visits / max) * 100}%` }} />
          <span className="chart-day">{fmtDay(d.day).replace(/\.$/, '')}</span>
        </div>
      ))}
    </div>
  );
}

// ---------- Ссылки ----------

const TABS = [
  ['all', 'Все'],
  ['permanent', 'Постоянные'],
  ['onetime', 'Одноразовые'],
  ['archive', 'Архив'],
] as const;

/** Саб-посилання показуємо одразу під основним. */
export function grouped(links: Link[]) {
  const ids = new Set(links.map((l) => l.id));
  const kids = new Map<number, Link[]>();
  for (const l of links) if (l.parent_id && ids.has(l.parent_id)) kids.set(l.parent_id, [...(kids.get(l.parent_id) ?? []), l]);
  return links.filter((l) => !l.parent_id || !ids.has(l.parent_id)).flatMap((l) => [l, ...(kids.get(l.id) ?? [])]);
}

/** Хрестик праворуч: видаляє саб-посилання. У звичайного посилання — порожнє місце, щоб кнопки стояли рівно. */
export function DeleteSub({ l, done }: { l: Link; done?: () => void }) {
  const { toast, refresh } = useApp();
  if (!l.parent_id) return <span className="x-btn" aria-hidden="true" />;
  const run = async () => {
    if (!confirm(`Удалить саб-ссылку /${l.slug}? Её статистика тоже удалится. Отменить это нельзя.`)) return;
    try {
      await api(`/links/${l.id}`, 'DELETE');
      done?.();
      refresh();
      toast('Саб-ссылка удалена');
    } catch (e) {
      toast((e as Error).message);
    }
  };
  return (
    <button className="x-btn" title="Удалить саб-ссылку" aria-label={`Удалить саб-ссылку /${l.slug}`} onClick={run}>
      ×
    </button>
  );
}

export function Links() {
  const { openNewLink, toast, refresh } = useApp();
  const [tab, setTab] = useState<string>(new URLSearchParams(location.search).get('tab') ?? 'all');
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');
  const { data, error, loading, reload } = useLoad(() => api<{ links: Link[] }>(`/links?tab=${tab}&q=${encodeURIComponent(query)}`), [tab, query]);

  const archive = async (l: Link, archived: boolean) => {
    try {
      await api(`/links/${l.id}`, 'PATCH', { archived });
      refresh();
      if (archived) toast('Ссылка в архиве', { label: 'Вернуть', run: () => archive(l, false) });
      else toast('Ссылка снова работает');
    } catch (e) {
      toast((e as Error).message);
    }
  };
  const remove = async (l: Link) => {
    if (!confirm(`Удалить ссылку /${l.slug} навсегда? Её статистика тоже удалится. Отменить это нельзя.`)) return;
    try {
      await api(`/links/${l.id}`, 'DELETE');
      refresh();
      toast('Ссылка удалена');
    } catch (e) {
      toast((e as Error).message);
    }
  };

  return (
    <>
      <PageHead title="Ссылки">
        <button className="btn" onClick={() => openNewLink({ onetime: true })}>
          Одноразовая ссылка
        </button>
        <button className="btn primary" onClick={() => openNewLink()}>
          + Новая ссылка
        </button>
      </PageHead>
      <div className="toolbar">
        <div className="tabs" role="tablist">
          {TABS.map(([k, label]) => (
            <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>
              {label}
            </button>
          ))}
        </div>
        <form
          className="search"
          role="search"
          onSubmit={(e) => {
            e.preventDefault();
            setQuery(q);
          }}
        >
          <input type="search" aria-label="Поиск по ссылкам" placeholder="Поиск" value={q} onChange={(e) => (setQ(e.target.value), e.target.value === '' && setQuery(''))} />
        </form>
      </div>
      {error ? (
        <ErrorBox text={error} retry={reload} />
      ) : loading && !data ? (
        <Loading />
      ) : !data?.links.length ? (
        query ? (
          <Empty title="Ничего не нашлось" text="Попробуйте другое слово." />
        ) : tab === 'archive' ? (
          <Empty title="Архив пуст" text="Сюда попадают ссылки, которые вы убрали." />
        ) : (
          <Empty title="Ссылок пока нет" text="Вставьте адрес — короткая ссылка будет готова за пару секунд.">
            <button className="btn primary" onClick={() => openNewLink()}>
              Создать первую ссылку
            </button>
          </Empty>
        )
      ) : (
        <div className="table links-table" role="table" aria-label="Ссылки">
          <div className="tr th" role="row">
            <span role="columnheader">Ссылка</span>
            <span role="columnheader">Куда ведёт</span>
            <span role="columnheader">Открытия</span>
            <span role="columnheader">Переходы</span>
            <span role="columnheader">Срок</span>
            <span role="columnheader">
              <span className="sr">Действия</span>
            </span>
          </div>
          {grouped(data.links).map((l) => (
            <div className={`tr ${l.max_opens ? 'is-fuse' : ''} ${l.parent_id ? 'is-sub' : ''}`} role="row" key={l.id}>
              <span role="cell" className="cell-main">
                <a className="mono" href={l.short_url} target="_blank" rel="noopener noreferrer">
                  {l.parent_id ? '↳ ' : ''}/{l.slug}
                </a>
                {l.title && <span className="muted small-text">{l.title}</span>}
                {!!l.has_password && <span className="badge">С паролем</span>}
                {!l.archived_at && !l.parent_id && (
                  <button
                    className="link-btn small-text"
                    onClick={() => openNewLink({ target_url: l.target_url, parent: { id: l.parent_id ?? l.id, slug: l.slug, host: l.host } })}
                  >
                    + Саб-ссылка
                  </button>
                )}
              </span>
              <span role="cell" className="cell-host" title={l.target_url}>
                {l.site_name ? (
                  <>
                    <span className="site-name">{l.site_name}</span>
                    <span className="muted small-text">{l.host}</span>
                  </>
                ) : (
                  l.host
                )}
              </span>
              <span role="cell" data-label="Открытия">
                {l.max_opens ? <OpensMeter max={l.max_opens} used={l.opens} /> : <span className="muted">Без ограничений</span>}
              </span>
              <span role="cell" data-label="Переходы">
                <A href={`/admin/visitors?link_id=${l.id}`}>{l.visits}</A>
              </span>
              <span role="cell" data-label="Срок">
                {fmtLeft(l.expires_at)}
              </span>
              <span role="cell" className="cell-actions">
                <CopyButton text={l.short_url} />
                {l.archived_at ? (
                  <>
                    <button className="btn small" onClick={() => archive(l, false)}>
                      Вернуть
                    </button>
                    <button className="btn small danger" onClick={() => remove(l)}>
                      Удалить
                    </button>
                  </>
                ) : (
                  <button className="btn small quiet" onClick={() => archive(l, true)}>
                    В архив
                  </button>
                )}
                {!l.archived_at && <DeleteSub l={l} />}
              </span>
            </div>
          ))}
        </div>
      )}
    </>
  );
}

// ---------- Посетители ----------

type Visit = {
  id: number;
  ts: number;
  path: string | null;
  ip: string | null;
  country: string | null;
  city: string | null;
  device: string | null;
  os: string | null;
  browser: string | null;
  referrer_host: string | null;
  slug: string | null;
  link_title: string | null;
  site: string | null;
};
type VisitsData = { visits: Visit[]; devices: { k: string; n: number }[]; countries: { k: string; n: number }[]; referrers: { k: string; n: number }[]; total: number };

const dayStart = (d: string) => (d ? Math.floor(new Date(d + 'T00:00').getTime() / 1000) : null);

export function Visitors({ fixedSite, fixedLink }: { fixedSite?: number; fixedLink?: number } = {}) {
  const params = new URLSearchParams(location.search);
  const [linkId, setLinkId] = useState(fixedLink ? String(fixedLink) : (params.get('link_id') ?? ''));
  const [siteId, setSiteId] = useState(fixedLink ? '' : fixedSite ? String(fixedSite) : (params.get('site_id') ?? ''));
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [more, setMore] = useState<Visit[]>([]);
  const [moreDone, setMoreDone] = useState(false);

  const qs = new URLSearchParams();
  if (linkId) qs.set('link_id', linkId);
  if (siteId) qs.set('site_id', siteId);
  if (from) qs.set('from', String(dayStart(from)));
  if (to) qs.set('to', String(dayStart(to)! + 86400));
  const filter = qs.toString();

  const opts = useLoad(() => Promise.all([api<{ links: Link[] }>('/links?tab=all'), api<{ sites: Site[] }>('/sites')]), []);
  const { data, error, loading, reload } = useLoad(() => {
    setMore([]);
    setMoreDone(false);
    return api<VisitsData>(`/visits?${filter}`);
  }, [filter]);
  const journal = [...(data?.visits ?? []), ...more];

  const loadMore = async () => {
    const last = journal[journal.length - 1];
    const r = await api<VisitsData>(`/visits?${filter}&before=${last.id}`);
    setMore((m) => [...m, ...r.visits]);
    if (r.visits.length < 50) setMoreDone(true);
  };

  return (
    <>
      <PageHead title={fixedSite ? 'Статистика' : 'Посетители'}>
        <a className="btn" href={`/admin/api/visits.csv?${filter}`} download="visits.csv">
          Скачать CSV
        </a>
      </PageHead>
      <div className="filters card">
        {!fixedSite && (
          <>
        <label>
          Ссылка
          <select value={linkId} onChange={(e) => (setLinkId(e.target.value), e.target.value && setSiteId(''))}>
            <option value="">Все</option>
            {opts.data?.[0].links.map((l) => (
              <option key={l.id} value={l.id}>
                /{l.slug} {l.title ? `— ${l.title}` : ''}
              </option>
            ))}
          </select>
        </label>
        <label>
          Сайт
          <select value={siteId} onChange={(e) => (setSiteId(e.target.value), e.target.value && setLinkId(''))}>
            <option value="">Все</option>
            {opts.data?.[1].sites
              .filter((s) => s.status !== 'pending')
              .map((s) => (
                <option key={s.id} value={s.id}>
                  {siteName(s)}
                </option>
              ))}
          </select>
        </label>
          </>
        )}
        <label>
          С
          <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
        </label>
        <label>
          По
          <input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
        </label>
      </div>
      {error ? (
        <ErrorBox text={error} retry={reload} />
      ) : loading && !data ? (
        <Loading />
      ) : (
        data && (
          <>
            <div className="grid3">
              <section className="card">
                <h2>Устройства</h2>
                <Bars rows={data.devices} label={(k) => DEVICE[k] ?? 'Неизвестно'} />
              </section>
              <section className="card">
                <h2>Страны</h2>
                <Bars rows={data.countries} label={country} />
              </section>
              <section className="card">
                <h2>Откуда пришли</h2>
                <Bars rows={data.referrers} label={(k) => k || 'Напрямую'} />
              </section>
            </div>
            <section className="card">
              <h2>Журнал визитов {data.total ? <span className="muted">· {data.total}</span> : null}</h2>
              {!journal.length ? (
                <Empty title="Визитов нет" text="За выбранный период никто не заходил." />
              ) : (
                <>
                  <div className="table visits-table" role="table" aria-label="Журнал визитов">
                    <div className="tr th" role="row">
                      <span role="columnheader">Время</span>
                      <span role="columnheader">Куда</span>
                      <span role="columnheader">Откуда</span>
                      <span role="columnheader">Где</span>
                      <span role="columnheader">Устройство</span>
                      <span role="columnheader">IP</span>
                    </div>
                    {journal.map((v) => (
                      <div className="tr" role="row" key={v.id}>
                        <span role="cell">{fmtTime(v.ts)}</span>
                        <span role="cell" className="cell-main">
                          <span className="mono">{v.slug ? '/' + v.slug : `${v.site}${v.path ?? ''}`}</span>
                        </span>
                        <span role="cell" data-label="Откуда">
                          {v.referrer_host || 'Напрямую'}
                        </span>
                        <span role="cell" data-label="Где">
                          {[v.city, country(v.country)].filter(Boolean).join(', ')}
                        </span>
                        <span role="cell" data-label="Устройство">
                          {DEVICE[v.device ?? ''] ?? '—'} · {v.os} · {v.browser}
                        </span>
                        <span role="cell" data-label="IP" className="mono">
                          {v.ip ?? '—'}
                        </span>
                      </div>
                    ))}
                  </div>
                  {journal.length < data.total && !moreDone && (
                    <button className="btn" onClick={loadMore}>
                      Показать ещё
                    </button>
                  )}
                </>
              )}
              <p className="hint">Время показано по часовому поясу вашего браузера.</p>
            </section>
          </>
        )
      )}
    </>
  );
}
