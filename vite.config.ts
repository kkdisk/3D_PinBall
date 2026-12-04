import { defineConfig } from 'vite';

export default defineConfig({
  // 相對路徑：同一份打包可以放在任何子路徑（GitHub Pages 是 /3D_PinBall/）
  base: './',
  server: { host: '127.0.0.1', port: 5173, strictPort: true },
  build: { target: 'es2022', chunkSizeWarningLimit: 4000 },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    testTimeout: 120_000,
  },
} as never);
