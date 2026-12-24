-- Саб-посилання: ведуть туди ж, куди батьківське. Видалення батьківського лишає їх робочими.
ALTER TABLE links ADD COLUMN parent_id INTEGER REFERENCES links(id) ON DELETE SET NULL;
