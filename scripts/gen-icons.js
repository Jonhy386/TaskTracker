// Icon generator ("Stack" icon, Dec 2026): three rounded bars on near-black,
// the top one in coral = one task done. Run: node scripts/gen-icons.js
// Writes Expo assets/ and the PWA icons in web-static/ (versioned file names
// so iOS and browsers don't keep showing a cached old icon).
const sharp = require('sharp');
const path = require('path');

const BG = '#111111';
const ACCENT = '#FF6B4A';
const IDLE = '#2C2C2E';

const BARS =
  `<rect x="232" y="272" width="560" height="120" rx="60" fill="${ACCENT}" />` +
  `<rect x="232" y="452" width="560" height="120" rx="60" fill="${IDLE}" />` +
  `<rect x="232" y="632" width="560" height="120" rx="60" fill="${IDLE}" />`;
const BARS_MONO =
  '<rect x="232" y="272" width="560" height="120" rx="60" fill="white" />' +
  '<rect x="232" y="452" width="560" height="120" rx="60" fill="white" fill-opacity="0.45" />' +
  '<rect x="232" y="632" width="560" height="120" rx="60" fill="white" fill-opacity="0.45" />';

const svg = (inner) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024">${inner}</svg>`;
const withBg = svg(`<rect width="1024" height="1024" fill="${BG}" />${BARS}`);
// Maskable/adaptive icons get cropped to ~80%, so shrink the mark into the safe zone.
const withBgSafe = svg(`<rect width="1024" height="1024" fill="${BG}" /><g transform="translate(102 102) scale(0.8)">${BARS}</g>`);
const markOnly = svg(`<g transform="translate(102 102) scale(0.8)">${BARS}</g>`);
const monoOnly = svg(`<g transform="translate(102 102) scale(0.8)">${BARS_MONO}</g>`);
const bgOnly = svg(`<rect width="1024" height="1024" fill="${BG}" />`);

const root = path.join(__dirname, '..');

async function render(svgText, size, dir, file) {
  await sharp(Buffer.from(svgText)).resize(size, size).png().toFile(path.join(root, dir, file));
  console.log('wrote', `${dir}/${file}`, `${size}x${size}`);
}

async function main() {
  await render(withBg, 1024, 'assets', 'icon.png');
  await render(withBg, 1024, 'assets', 'splash-icon.png');
  await render(withBg, 48, 'assets', 'favicon.png');
  await render(markOnly, 512, 'assets', 'android-icon-foreground.png');
  await render(bgOnly, 512, 'assets', 'android-icon-background.png');
  await render(monoOnly, 432, 'assets', 'android-icon-monochrome.png');

  await render(withBg, 512, 'web-static', 'icon.png'); // used by push notifications (sw.js)
  await render(withBg, 180, 'web-static', 'apple-touch-icon-v2.png');
  // iOS also probes these root paths when the <link> tag isn't picked up.
  await render(withBg, 180, 'web-static', 'apple-touch-icon.png');
  await render(withBg, 180, 'web-static', 'apple-touch-icon-precomposed.png');
  await render(withBg, 192, 'web-static', 'icon-192-v2.png');
  await render(withBg, 512, 'web-static', 'icon-512-v2.png');
  await render(withBgSafe, 512, 'web-static', 'icon-maskable-512-v2.png');
  // web-static/favicon-v2.ico comes from: node scripts/gen-ico.js web-static/favicon-v2.ico
}

main();
