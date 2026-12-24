-- Повні IP-адреси замість скорочених (вимогу змінено власником панелі).
ALTER TABLE visits RENAME COLUMN ip_short TO ip;
