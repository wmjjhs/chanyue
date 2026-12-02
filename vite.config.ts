// 版权所有：波哥
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';
import { statSync } from 'node:fs';
import packageInfo from './package.json' with { type: 'json' };

const ambienceFiles = ['rain', 'wind', 'stream'].map(kind => `ambience/${kind}.wav`);
const maxCachedBytes = 11000000;

export default defineConfig(({ mode }) => ({
  define: {
    'import.meta.env.VITE_APP_VERSION': JSON.stringify(packageInfo.version),
    'import.meta.env.VITE_BUILD_ID': JSON.stringify(process.env.GITHUB_SHA?.slice(0, 7) ?? new Date().toISOString().slice(0, 16).replace('T', ' ')),
  },
  plugins: [
    react(),
    { name: 'offline-audio-budget', apply: 'build', buildStart() {
      for (const file of ambienceFiles) if (statSync(`public/${file}`).size > maxCachedBytes) throw new Error(`离线资源超出缓存上限：${file}，请先调整缓存预算，不能发布缺失的离线包。`);
    } },
    mode === 'native' ? {
      name: 'native-offline-policy',
      transformIndexHtml() {
        return [{ tag: 'meta', attrs: {
          'http-equiv': 'Content-Security-Policy',
          content: "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; worker-src 'self' blob:; object-src 'none'; base-uri 'self'; form-action 'none'",
        }, injectTo: 'head-prepend' }];
      },
    } : VitePWA({
      registerType: 'prompt',
      injectRegister: 'auto',
      includeAssets: ['icon.svg', 'apple-touch-icon.png'],
      manifest: {
        name: '禅阅 · 让阅读回归宁静',
        short_name: '禅阅',
        description: '多行静读，逐字跟随，留一段与自己相处的时光。',
        lang: 'zh-CN',
        theme_color: '#f7f7f2',
        background_color: '#f7f7f2',
        display: 'standalone',
        start_url: '.',
        scope: '.',
        icons: [
          { src: 'icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' },
          { src: 'apple-touch-icon.png', sizes: '180x180', type: 'image/png', purpose: 'any' },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,mjs,css,html,svg,png,bcmap,pfb,ttf,wasm,wav}'],
        maximumFileSizeToCacheInBytes: maxCachedBytes,
        manifestTransforms: [async entries => {
          for (const file of ambienceFiles) if (!entries.some(entry => entry.url === file)) throw new Error(`预缓存缺少必需环境音：${file}`);
          return { manifest: entries, warnings: [] };
        }],
        navigateFallbackDenylist: [/^\/pdf-assets\//, /^\/ambience\//],
      },
    }),
  ],
  build: { target: ['chrome83', 'safari15'], cssTarget: ['chrome83', 'safari15'], outDir: mode === 'native' ? 'dist-native' : 'dist' },
}));
