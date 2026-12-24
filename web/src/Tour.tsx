import { useEffect, useState } from 'react';

const KEY = 'tour-done';

const STEPS: { sel?: string; title: string; text: string }[] = [
  { title: 'Добро пожаловать!', text: 'Это Slugboard. За минуту покажем, где что находится. Обучение можно пропустить и пройти снова в «Настройках».' },
  { sel: '.new-btn, .fab', title: 'Новая ссылка', text: 'Нажмите сюда и вставьте адрес сайта — короткая ссылка сразу создастся и скопируется. Ещё проще: нажмите Ctrl+V в любом месте панели.' },
  { sel: 'nav a[href="/admin/"]', title: 'Обзор', text: 'Главная страница: сколько было переходов сегодня и за последние 14 дней.' },
  { sel: 'nav a[href="/admin/links"]', title: 'Ссылки', text: 'Все ваши ссылки. Кнопка «Копировать» — чтобы отправить ссылку кому-нибудь.' },
  { sel: 'nav a[href="/admin/visitors"]', title: 'Посетители', text: 'Кто и когда заходил: время, город, устройство и IP-адрес. Можно скачать таблицей.' },
  { sel: 'nav a[href="/admin/sites"]', title: 'Сайты', text: 'Ваши сайты плитками. Большая цифра — число визитов. Нажмите на плитку, чтобы открыть подробную статистику сайта.' },
  { sel: 'nav a[href="/admin/settings"]', title: 'Настройки', text: 'Подключение Wasmer, срок хранения статистики, кнопка «Стереть посетителей» и выход.' },
  { title: 'Готово!', text: 'Начните с кнопки «Новая ссылка».' },
];

/** Покрокові підказки при першому вході. Повторити: window.dispatchEvent(new Event('tour')). */
export function Tour() {
  const [step, setStep] = useState<number | null>(() => (localStorage.getItem(KEY) ? null : 0));

  useEffect(() => {
    const again = () => setStep(0);
    window.addEventListener('tour', again);
    return () => window.removeEventListener('tour', again);
  }, []);

  const s = step == null ? null : STEPS[step];
  useEffect(() => {
    if (!s?.sel) return;
    const els = [...document.querySelectorAll<HTMLElement>(s.sel)];
    els.forEach((e) => e.classList.add('tour-hi'));
    return () => els.forEach((e) => e.classList.remove('tour-hi'));
  }, [s]);

  if (step == null || !s) return null;
  const close = () => (localStorage.setItem(KEY, '1'), setStep(null));
  const last = step === STEPS.length - 1;
  return (
    <>
      {!s.sel && <div className="tour-dim" onClick={close} />}
      <section className="tour" role="dialog" aria-modal="false" aria-labelledby="tour-title">
        <p className="tour-count">
          Шаг {step + 1} из {STEPS.length}
        </p>
        <h2 id="tour-title">{s.title}</h2>
        <p>{s.text}</p>
        <div className="row">
          {!last && (
            <button className="btn quiet" onClick={close}>
              Пропустить
            </button>
          )}
          <span className="grow" />
          {step > 0 && (
            <button className="btn" onClick={() => setStep(step - 1)}>
              Назад
            </button>
          )}
          <button className="btn primary" autoFocus onClick={() => (last ? close() : setStep(step + 1))}>
            {last ? 'Начать' : 'Дальше'}
          </button>
        </div>
      </section>
    </>
  );
}
