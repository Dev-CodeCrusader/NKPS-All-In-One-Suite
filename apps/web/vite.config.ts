import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      registerType: 'prompt', // the app shows an "Update available" prompt instead of silently swapping versions
      includeAssets: ['favicon.svg', 'icons/apple-touch-icon.png'],
      manifest: {
        name: 'NKPS All In One Suite',
        short_name: 'NKPS Suite',
        description: 'School management for N K Public School',
        theme_color: '#0f3d5e',
        background_color: '#f4f6f8',
        display: 'standalone',
        start_url: '/',
        scope: '/',
        icons: [
          { src: 'icons/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        navigateFallback: '/index.html',
        navigateFallbackDenylist: [/^\/\.well-known\//],
        globPatterns: ['**/*.{js,css,html,svg,png,woff2}'],
        // Data and auth always go to the network. Only the app shell is cached.
        runtimeCaching: [],
      },
    }),
  ],
  build: {
    sourcemap: false,
    target: 'es2020',
    rollupOptions: {
      output: {
        // Libraries change rarely, so they stay cached across deploys while only the app code is re-downloaded.
        manualChunks: {
          react: ['react', 'react-dom', 'react-router-dom'],
          supabase: ['@supabase/supabase-js'],
          query: ['@tanstack/react-query'],
        },
      },
    },
  },
  test: {
    environment: 'jsdom',
    include: ['src/**/*.test.{ts,tsx}'],
  },
});
