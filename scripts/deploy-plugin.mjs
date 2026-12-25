import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const srcRoot = path.resolve(__dirname, '..');
const destRoot = path.join(os.homedir(), '.gemini', 'config', 'plugins', 'antigravity-swarm-canvas');

function copyRecursive(src, dst) {
  const st = fs.statSync(src);
  if (st.isDirectory()) {
    fs.mkdirSync(dst, { recursive: true });
    for (const ent of fs.readdirSync(src)) {
      copyRecursive(path.join(src, ent), path.join(dst, ent));
    }
  } else {
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
  }
}

function main() {
  fs.mkdirSync(destRoot, { recursive: true });

  for (const rel of ['plugin.json', 'mcp_config.json', 'package.json', 'package-lock.json', 'canvas.config.example.json', 'assets', 'server', 'dist']) {
    const s = path.join(srcRoot, rel);
    const d = path.join(destRoot, rel);
    if (!fs.existsSync(s)) continue;
    if (fs.existsSync(d)) fs.rmSync(d, { recursive: true, force: true });
    copyRecursive(s, d);
  }

  // Copy node_modules cleanly (exclude esbuild only if absent; fast copy keeps runtime identical)
  const nmSrc = path.join(srcRoot, 'node_modules');
  const nmDst = path.join(destRoot, 'node_modules');
  if (fs.existsSync(nmDst)) {
    console.log('node_modules already present at', nmDst);
  } else {
    console.log('Copying node_modules to', nmDst, '...');
    copyRecursive(nmSrc, nmDst);
  }

  console.log('Deployed antigravity-swarm-canvas to', destRoot);

  // Run smoke test directly against deployed plugin server
  execFileSync(process.execPath, [path.join(srcRoot, 'scripts', 'smoke-test.mjs'), path.join(destRoot, 'server', 'index.mjs')], {
    stdio: 'inherit',
  });
}

main();
