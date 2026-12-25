// Render the same book as the inline launch screen, without shipping an icon library.
import { readFile, writeFile } from 'node:fs/promises';
import { chromium } from '@playwright/test';

const web = new URL('../apps/web/', import.meta.url);
const html = await readFile(new URL('index.html', web), 'utf8');
const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  await page.setContent(html.match(/<svg\b[^]*?<\/svg>/)[0]);
  for (const variant of [180, 192, 512, 'maskable']) {
    const data = await page.evaluate(async (variant) => {
      const svg = document.querySelector('svg').cloneNode(true);
      if (variant === 'maskable' || variant === 180)
        svg.querySelector('rect').removeAttribute('rx');
      if (variant === 'maskable')
        svg.querySelector('g').setAttribute('transform', 'translate(10 10) scale(.8)');
      const size = variant === 'maskable' ? 512 : variant;
      svg.setAttribute('width', size);
      svg.setAttribute('height', size);
      const image = new Image();
      image.src = 'data:image/svg+xml,' + encodeURIComponent(svg.outerHTML);
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = size;
      canvas.getContext('2d').drawImage(image, 0, 0);
      return canvas.toDataURL().split(',')[1];
    }, variant);
    await writeFile(
      new URL(`public/icons/dooknow-${variant}.png`, web),
      Buffer.from(data, 'base64'),
    );
  }
} finally {
  await browser.close();
}
