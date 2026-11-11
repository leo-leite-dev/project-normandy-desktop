import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig(({ mode }) => ({
  plugins: [react()],
  define: { __NORMANDY_DESKTOP2__: JSON.stringify(mode === 'desktop2') },
  clearScreen: false,
  server: {
    host: '127.0.0.1',
    port: 1420,
    strictPort: true,
    watch: { ignored: ['**/src-tauri/**', '**/.opencode-v2.2.5/**'] },
  },
  envPrefix: ['VITE_', 'TAURI_ENV_*'],
}));
