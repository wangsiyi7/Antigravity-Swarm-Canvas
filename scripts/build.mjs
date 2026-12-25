import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const webDir = path.join(rootDir, 'web');
const distDir = path.join(rootDir, 'dist');

async function build() {
  const result = await esbuild.build({
    entryPoints: [path.join(webDir, 'app.js')],
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: 'es2022',
    minify: true,
    legalComments: 'none',
    write: false,
    logLevel: 'warning',
  });

  const jsCode = result.outputFiles[0].text;
  const cssCode = fs.readFileSync(path.join(webDir, 'styles.css'), 'utf8');
  const htmlTemplate = fs.readFileSync(path.join(webDir, 'index.html'), 'utf8');

  const outputHtml = htmlTemplate
    .replace('/*__INLINE_CSS__*/', () => cssCode)
    .replace('/*__INLINE_JS__*/', () => jsCode.replace(/<\/script/gi, '<\\/script'));

  fs.mkdirSync(distDir, { recursive: true });
  const outPath = path.join(distDir, 'app.html');
  fs.writeFileSync(outPath, outputHtml, { encoding: 'utf8' });

  const stats = fs.statSync(outPath);
  const kib = (stats.size / 1024).toFixed(2);
  console.log(`Built ${outPath} (${stats.size} bytes / ${kib} KiB)`);

  if (stats.size >= 600 * 1024) {
    console.error(`ERROR: dist/app.html exceeds 600 KiB limit (${kib} KiB)`);
    process.exit(1);
  }
}

build().catch((err) => {
  console.error(err);
  process.exit(1);
});
