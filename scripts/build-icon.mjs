/**
 * Renders build/icon.svg to build/icon.icns (macOS iconset sizes) and build/icon.png (1024).
 * Uses Playwright's Chromium for SVG rendering and macOS iconutil. Run: node scripts/build-icon.mjs
 */
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from '@playwright/test';

const root = join(import.meta.dirname, '..');
const svg = await readFile(join(root, 'build/icon.svg'), 'utf8');
const iconset = join(root, 'build/icon.iconset');
const SIZES = [16, 32, 128, 256, 512];

const browser = await chromium.launch();
const page = await browser.newPage();
async function render(size) {
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(
    `<html><body style="margin:0;background:transparent">${svg.replace('<svg ', `<svg style="display:block;width:${size}px;height:${size}px" `)}</body></html>`,
  );
  return page.screenshot({ omitBackground: true, type: 'png' });
}

await rm(iconset, { recursive: true, force: true });
await mkdir(iconset, { recursive: true });
for (const size of SIZES) {
  await writeFile(join(iconset, `icon_${size}x${size}.png`), await render(size));
  await writeFile(join(iconset, `icon_${size}x${size}@2x.png`), await render(size * 2));
}
const png1024 = await render(1024);
await writeFile(join(root, 'build/icon.png'), png1024);
await browser.close();

execFileSync('iconutil', ['-c', 'icns', iconset, '-o', join(root, 'build/icon.icns')]);
await rm(iconset, { recursive: true, force: true });
console.log('build/icon.icns and build/icon.png written');
