// Builds the site: app.js in the project root (for opening index.html locally)
// and a deployable copy in dist/ (index.html, styles.css, app.js).
import { build } from 'esbuild';
import { mkdirSync, copyFileSync } from 'node:fs';

await build({
  entryPoints: ['src/main.jsx'],
  bundle: true,
  format: 'iife',
  jsx: 'automatic',
  minify: true,
  define: { 'process.env.NODE_ENV': '"production"' },
  outfile: 'app.js',
});

mkdirSync('dist', { recursive: true });
for (const f of ['index.html', 'styles.css', 'app.js']) copyFileSync(f, `dist/${f}`);
console.log('Built app.js and dist/');
