import { defineConfig } from 'astro/config';
import solid from '@astrojs/solid-js';

// GitHub Pages: SITE_URL is the origin, BASE_PATH the repo sub-path ("/" for a custom domain).
export default defineConfig({
  site: process.env.SITE_URL || 'https://adibas03.github.io',
  base: process.env.BASE_PATH ?? '/jobstead-web',
  integrations: [solid()],
  build: { inlineStylesheets: 'auto' },
});
