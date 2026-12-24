-- Візит за коротким посиланням тепер може належати й сайту: обидва поля можуть бути заповнені.
CREATE TABLE visits_new (
  id INTEGER PRIMARY KEY,
  ts INTEGER NOT NULL DEFAULT (unixepoch()),
  link_id INTEGER REFERENCES links(id) ON DELETE CASCADE,
  site_id INTEGER REFERENCES sites(id) ON DELETE CASCADE,
  path TEXT,
  visitor_hash TEXT NOT NULL,
  ip TEXT,
  country TEXT,
  city TEXT,
  device TEXT,
  os TEXT,
  browser TEXT,
  referrer_host TEXT,
  CHECK (link_id IS NOT NULL OR site_id IS NOT NULL)
);
INSERT INTO visits_new (id, ts, link_id, site_id, path, visitor_hash, ip, country, city, device, os, browser, referrer_host)
  SELECT v.id, v.ts, v.link_id, COALESCE(v.site_id, l.site_id), v.path, v.visitor_hash, v.ip, v.country, v.city, v.device, v.os, v.browser, v.referrer_host
  FROM visits v LEFT JOIN links l ON l.id = v.link_id;
DROP TABLE visits;
ALTER TABLE visits_new RENAME TO visits;
CREATE INDEX visits_ts ON visits(ts);
