import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// Адмінка збирається в dist/, файли віддає Worker (/admin/* після перевірки входу, /assets/* публічно).
export default defineConfig({
  root: 'web',
  base: '/',
  plugins: [react()],
  build: { outDir: '../dist', emptyOutDir: true },
});
