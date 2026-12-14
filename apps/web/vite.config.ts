import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  build: {
    // Three.js + Rapier are large; split them so first paint stays fast.
    rollupOptions: {
      output: {
        manualChunks: {
          three: ['three'],
          physics: ['@react-three/rapier', '@dimforge/rapier3d-compat'],
        },
      },
    },
  },
});
