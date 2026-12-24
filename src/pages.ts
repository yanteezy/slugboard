// Публічні сторінки. Завжди показують назву «Slugboard» і справжній домен призначення.

export const esc = (s: unknown) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

function layout(title: string, body: string, opts: { fuse?: boolean } = {}) {
  return `<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<meta name="referrer" content="same-origin">
<title>${esc(title)} · Slugboard</title>
<link rel="icon" href="/favicon.ico">
<link rel="stylesheet" href="/assets/fonts/fonts.css">
<link rel="stylesheet" href="/assets/public.css">
</head>
<body>
<main class="card${opts.fuse ? ' fuse' : ''}">
<div class="brand"><span class="logo" aria-hidden="true"></span>Slugboard</div>
${body}
</main>
</body>
</html>`;
}

export type LinkView = {
  slug: string;
  target_url: string;
  title: string | null;
  max_opens: number | null;
  opens: number;
  expires_at: number | null;
  password_hash: string | null;
};

export function interstitialPage(link: LinkView, o: { retentionDays: number; error?: string }) {
  const host = new URL(link.target_url).hostname;
  const left = link.max_opens == null ? null : Math.max(0, link.max_opens - link.opens);
  const once = link.max_opens === 1;
  const note =
    left == null ? '' : once ? 'Эта ссылка откроется только один раз.' : `Осталось открытий: ${left}.`;
  return layout(
    'Переход по ссылке',
    `<h1>Переход на другой сайт</h1>
<p class="muted">Ссылка ведёт на</p>
<p class="host">${esc(host)}</p>
${note ? `<p class="note">${esc(note)}</p>` : ''}
<form method="post" action="/${esc(link.slug)}/open">
${
  link.password_hash
    ? `<label for="pw">Пароль</label>
<input id="pw" name="password" type="password" autocomplete="off" required autofocus${o.error ? ' aria-invalid="true" aria-describedby="err"' : ''}>
${o.error ? `<p class="error" id="err" role="alert">${esc(o.error)}</p>` : ''}`
    : ''
}
<button type="submit">Открыть ${esc(host)}</button>
</form>
<p class="small">Собираем время, тип устройства, город и IP-адрес. Записи удаляем через ${o.retentionDays} дн. <a href="/privacy">Подробнее</a></p>`,
    { fuse: left != null },
  );
}

const simple = (title: string, text: string, status: number) =>
  new Response(layout(title, `<h1>${esc(title)}</h1><p class="muted">${esc(text)}</p>`), {
    status,
    headers: { 'content-type': 'text/html; charset=utf-8' },
  });

export const usedPage = () => simple('Ссылка уже использована', 'Эту ссылку можно было открыть ограниченное число раз, и все открытия уже израсходованы. Попросите отправителя прислать новую.', 410);
export const expiredPage = () => simple('Срок действия истёк', 'Эта ссылка больше не работает. Попросите отправителя прислать новую.', 410);
export const notFoundPage = () => simple('Ссылка не найдена', 'Проверьте, правильно ли скопирован адрес. Возможно, ссылку отключили.', 404);
export const tooManyPage = () => simple('Слишком много попыток', 'Подождите несколько минут и попробуйте снова.', 429);

/** Сайт на всю сторінку без переадресації. */
export const framePage = (url: string, title: string) => `<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>${esc(title)}</title>
<link rel="icon" href="/favicon.ico">
<link rel="stylesheet" href="/assets/public.css">
</head>
<body class="framed">
<iframe src="${esc(url)}" title="${esc(title)}" referrerpolicy="no-referrer" allow="fullscreen; clipboard-write; autoplay; geolocation; camera; microphone"></iframe>
</body>
</html>`;

export const privacyPage = (text: string) =>
  layout('Конфиденциальность', `<h1>Конфиденциальность</h1>${text.split(/\n{2,}/).map((p) => `<p>${esc(p)}</p>`).join('')}`);

export const loginPage = (error?: string) =>
  layout(
    'Вход',
    `<h1>Вход в панель</h1>
<form method="post" action="/admin/login">
<label for="key">Ключ входа</label>
<input id="key" name="key" type="password" autocomplete="current-password" required autofocus${error ? ' aria-invalid="true" aria-describedby="err"' : ''}>
${error ? `<p class="error" id="err" role="alert">${esc(error)}</p>` : ''}
<button type="submit">Войти</button>
</form>`,
  );

export const closedPage = () =>
  simple('Панель закрыта', 'Вход в панель ещё не настроен. Настройте вход по инструкции в README и обновите страницу.', 503);
