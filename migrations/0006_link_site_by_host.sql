-- Посилання на свої сайти, створені вручну, прив'язуємо до сайту за доменом.
UPDATE links SET site_id = (
  SELECT h.site_id FROM site_hosts h
  WHERE h.host = lower(substr(substr(target_url, instr(target_url, '://') + 3), 1, instr(substr(target_url, instr(target_url, '://') + 3) || '/', '/') - 1))
) WHERE site_id IS NULL;
