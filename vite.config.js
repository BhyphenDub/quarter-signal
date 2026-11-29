import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  const port = env.PORT || '3100';
  return {
    plugins: [react()],
    server: {
      port: 5173,
      strictPort: true,
      // Keep the browser's Host header: the API rejects writes whose Origin does
      // not match it, and the string shorthand would rewrite Host to the target.
      proxy: { '/api': { target: `http://127.0.0.1:${port}`, changeOrigin: false } },
    },
  };
});
