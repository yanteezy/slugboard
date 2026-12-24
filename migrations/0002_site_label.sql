-- Власна назва сайту. Синхронізація Wasmer оновлює name, але label не чіпає.
ALTER TABLE sites ADD COLUMN label TEXT;
