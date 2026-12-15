// Runs after `expo export -p web`. Copies the Cloudflare Pages routing/header
// rules and PWA manifest/icon into dist/, then patches dist/index.html's
// <head> to link them up — done here rather than via expo-router's +html.tsx
// so it works regardless of the web output mode (single vs static).
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const src = path.join(root, 'web-static');
const dist = path.join(root, 'dist');

if (!fs.existsSync(dist)) {
  console.error('dist/ not found — run `npx expo export -p web` first.');
  process.exit(1);
}

const copied = fs.readdirSync(src);
for (const file of copied) {
  fs.copyFileSync(path.join(src, file), path.join(dist, file));
}

const indexPath = path.join(dist, 'index.html');
let html = fs.readFileSync(indexPath, 'utf8');
let changed = false;

// Without viewport-fit=cover, iOS never reports a non-zero
// env(safe-area-inset-*) - which is exactly what react-native-safe-area-context
// reads on web - so useSafeAreaInsets() silently returns all zeros on the
// Home Screen PWA and any safe-area padding (e.g. the tab bar sitting clear
// of the home indicator) has nothing real to measure.
if (!html.includes('viewport-fit=cover')) {
  html = html.replace(
    /<meta name="viewport" content="[^"]*"\s*\/?>/,
    '<meta name="viewport" content="width=device-width, initial-scale=1, shrink-to-fit=no, viewport-fit=cover" />'
  );
  changed = true;
}

const extraHead = [
  '<link rel="manifest" href="/manifest.json">',
  '<meta name="theme-color" content="#111111">',
  '<meta name="mobile-web-app-capable" content="yes">',
  '<meta name="apple-mobile-web-app-capable" content="yes">',
  '<meta name="apple-mobile-web-app-status-bar-style" content="default">',
  '<link rel="icon" type="image/png" sizes="192x192" href="/icon-192-v2.png">',
  '<link rel="apple-touch-icon" sizes="180x180" href="/apple-touch-icon-v2.png">',
].join('\n    ');

// Versioned favicon so installed desktop windows (Edge --app) and browser
// tabs drop their cached old icon. Replaces Expo's default /favicon.ico link.
if (html.includes('<link rel="icon" href="/favicon.ico" />')) {
  html = html.replace('<link rel="icon" href="/favicon.ico" />', '<link rel="icon" href="/favicon-v2.ico" sizes="any" />');
  changed = true;
}

if (!html.includes('rel="manifest"')) {
  html = html.replace('</head>', `    ${extraHead}\n  </head>`);
  changed = true;
}

if (changed) {
  fs.writeFileSync(indexPath, html);
}

console.log(`Copied ${copied.join(', ')} into dist/ and linked the manifest.`);
