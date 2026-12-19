import fs from 'fs';
import path from 'path';
import { execSync } from 'child_process';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const mobileDir = path.resolve(__dirname, '..');
const rootDir = path.resolve(mobileDir, '..');
const wwwDir = path.join(mobileDir, 'www');

// 1. Recreate clean www/ directory
fs.rmSync(wwwDir, { recursive: true, force: true });
fs.mkdirSync(wwwDir, { recursive: true });

// 2. Copy core web files
const filesToCopy = ['manifest.json', 'monetization-config.js', 'privacy.html', 'sw.js'];
for (const f of filesToCopy) {
  const src = path.join(rootDir, f);
  if (fs.existsSync(src)) {
    fs.copyFileSync(src, path.join(wwwDir, f));
  }
}

// 3. Copy icons/ folder
const iconsSrc = path.join(rootDir, 'icons');
const iconsDst = path.join(wwwDir, 'icons');
if (fs.existsSync(iconsSrc)) {
  fs.cpSync(iconsSrc, iconsDst, { recursive: true });
}

// 4. Build offline Tailwind CSS from root index.html so Android APK works 100% offline!
const tailwindInput = path.join(mobileDir, 'tailwind-input.css');
const tailwindConfig = path.join(mobileDir, 'tailwind.config.cjs');
const tailwindOutput = path.join(wwwDir, 'tailwind-offline.css');

fs.writeFileSync(tailwindInput, '@tailwind base;\n@tailwind components;\n@tailwind utilities;\n');
fs.writeFileSync(
  tailwindConfig,
  `module.exports = {\n  content: [${JSON.stringify(path.join(rootDir, 'index.html').replace(/\\/g, '/'))}],\n  theme: { extend: {} },\n  plugins: []\n};\n`
);

let html = fs.readFileSync(path.join(rootDir, 'index.html'), 'utf8');
try {
  execSync(`npx tailwindcss -c "${tailwindConfig}" -i "${tailwindInput}" -o "${tailwindOutput}" --minify`, {
    cwd: mobileDir,
    stdio: 'pipe'
  });
  // Swap CDN Tailwind script for compiled offline stylesheet in mobile bundle ONLY
  html = html.replace(
    '<script src="https://cdn.tailwindcss.com"></script>',
    '<link rel="stylesheet" href="./tailwind-offline.css" />'
  );
  console.log('[mobile build] Compiled offline Tailwind CSS successfully.');
} catch (err) {
  console.warn('[mobile build] Tailwind CLI unavailable, keeping CDN fallback:', err.message);
}

// Inject Capacitor bridge script reference if needed & write www/index.html
fs.writeFileSync(path.join(wwwDir, 'index.html'), html, 'utf8');
console.log('[mobile build] Ready at mobile/www/');
