import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const webDir = path.join(rootDir, 'web');
const distDir = path.join(rootDir, 'dist');

function compactHtmlTemplate(htmlRaw) {
  const preserved = [];
  const stash = (match) => {
    const token = `__HTML_PRESERVE_${preserved.length}__`;
    preserved.push(match);
    return token;
  };

  // Preserve script, style, pre, and textarea blocks verbatim (keeps placeholders intact).
  let compact = htmlRaw.replace(
    /<(script|style|pre|textarea)\b[^>]*>[\s\S]*?<\/\1>/gi,
    stash,
  );

  // Strip HTML comments outside tags while protecting tags with multi-line quoted attributes.
  compact = compact.replace(
    /<!--[\s\S]*?-->|<(?:"[^"]*"|'[^']*'|[^>"'])*>/g,
    (match) => {
      if (match.startsWith('<!--')) return '';
      if (/"[^"]*\r?\n[^"]*"|'[^']*\r?\n[^']*'/.test(match)) return stash(match);
      return match;
    },
  );

  // Remove leading/trailing indentation and empty lines safely.
  compact = compact
    .split(/\r?\n/)
    .map((line) => line.replace(/^[ \t]+/, '').replace(/[ \t]+$/, ''))
    .filter((line) => line.length > 0)
    .join('\n');

  for (let i = 0; i < preserved.length; i++) {
    compact = compact.replace(`__HTML_PRESERVE_${i}__`, () => preserved[i]);
  }
  return compact;
}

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
  const cssRaw = fs.readFileSync(path.join(webDir, 'styles.css'), 'utf8');
  const cssResult = await esbuild.transform(cssRaw, {
    loader: 'css',
    minify: true,
    legalComments: 'none',
  });
  const cssCode = cssResult.code;

  const htmlRaw = fs.readFileSync(path.join(webDir, 'index.html'), 'utf8');
  const htmlCompact = compactHtmlTemplate(htmlRaw);

  if (!htmlCompact.includes('/*__INLINE_CSS__*/') || !htmlCompact.includes('/*__INLINE_JS__*/')) {
    throw new Error('web/index.html is missing /*__INLINE_CSS__*/ or /*__INLINE_JS__*/ placeholder');
  }

  const safeCss = cssCode.replace(/<\/style/gi, '<\\/style');
  const safeJs = jsCode.replace(/<\/script/gi, '<\\/script');

  const outputHtml = htmlCompact
    .replace('/*__INLINE_CSS__*/', () => safeCss)
    .replace('/*__INLINE_JS__*/', () => safeJs);

  fs.mkdirSync(distDir, { recursive: true });
  const outPath = path.join(distDir, 'app.html');
  fs.writeFileSync(outPath, outputHtml, { encoding: 'utf8' });

  const stats = fs.statSync(outPath);
  const jsBytes = Buffer.byteLength(safeJs, 'utf8');
  const cssBytes = Buffer.byteLength(safeCss, 'utf8');
  const htmlBytes = Math.max(0, stats.size - jsBytes - cssBytes);
  const jsKib = (jsBytes / 1024).toFixed(2);
  const cssKib = (cssBytes / 1024).toFixed(2);
  const htmlKib = (htmlBytes / 1024).toFixed(2);
  const totalKib = (stats.size / 1024).toFixed(2);

  console.log(
    `Built dist/app.html (JS: ${jsKib} KiB, CSS: ${cssKib} KiB, HTML: ${htmlKib} KiB -> Total: ${stats.size} bytes / ${totalKib} KiB)`,
  );

  if (stats.size >= 600 * 1024) {
    console.error(`ERROR: dist/app.html exceeds 600 KiB limit (${totalKib} KiB)`);
    process.exit(1);
  }
}

build().catch((err) => {
  console.error(err);
  process.exit(1);
});
