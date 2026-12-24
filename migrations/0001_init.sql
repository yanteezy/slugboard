-- Сайти: власні (Wasmer, скрипт, вручну).
CREATE TABLE sites (
  id INTEGER PRIMARY KEY,
  host TEXT NOT NULL,                       -- головна адреса для показу
  name TEXT,
  source TEXT NOT NULL CHECK (source IN ('wasmer', 'script', 'manual')),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'hidden')),
  external_id TEXT UNIQUE,                  -- id застосунку у Wasmer
  is_new INTEGER NOT NULL DEFAULT 0,        -- позначка «Новый»
  missing INTEGER NOT NULL DEFAULT 0,       -- «Нет в Wasmer»
  auto_link_done INTEGER NOT NULL DEFAULT 0,-- автоматичне посилання вже створювали
  last_seen_at INTEGER,                     -- останній візит зі скрипта (оновлюється не частіше разу на годину)
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
);

-- Усі адреси сайту: *.wasmer.app, власні домени, домен зі скрипта. /c шукає сайт тут.
CREATE TABLE site_hosts (
  host TEXT PRIMARY KEY,
  site_id INTEGER NOT NULL REFERENCES sites(id) ON DELETE CASCADE
) WITHOUT ROWID;

CREATE TABLE links (
  id INTEGER PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  target_url TEXT NOT NULL,
  title TEXT,
  max_opens INTEGER CHECK (max_opens IS NULL OR max_opens > 0), -- NULL: без ліміту
  opens INTEGER NOT NULL DEFAULT 0,
  expires_at INTEGER,                        -- unix, секунди; NULL: безстроково
  confirm INTEGER NOT NULL DEFAULT 0,
  password_salt TEXT,
  password_hash TEXT,
  site_id INTEGER REFERENCES sites(id) ON DELETE SET NULL,
  archived_at INTEGER,
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  -- посилання з лімітом завжди з проміжною сторінкою
  CHECK (max_opens IS NULL OR confirm = 1)
);

CREATE TABLE visits (
  id INTEGER PRIMARY KEY,
  ts INTEGER NOT NULL DEFAULT (unixepoch()),
  link_id INTEGER REFERENCES links(id) ON DELETE CASCADE,
  site_id INTEGER REFERENCES sites(id) ON DELETE CASCADE,
  path TEXT,
  visitor_hash TEXT NOT NULL,
  ip_short TEXT,
  country TEXT,
  city TEXT,
  device TEXT,
  os TEXT,
  browser TEXT,
  referrer_host TEXT,
  CHECK ((link_id IS NULL) <> (site_id IS NULL))
);
-- Єдиний індекс на visits: кожен зайвий індекс множить записані рядки.
CREATE INDEX visits_ts ON visits(ts);

CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);

-- Обмеження спроб (вхід, паролі посилань). Ключі містять хеш IP, а не сам IP.
CREATE TABLE throttle (
  key TEXT PRIMARY KEY,
  n INTEGER NOT NULL,
  reset_at INTEGER NOT NULL
) WITHOUT ROWID;
