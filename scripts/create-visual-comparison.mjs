import fs from 'node:fs/promises';
import process from 'node:process';
import { chromium } from 'playwright';

function arg(name) {
  const index = process.argv.indexOf(name);
  return index < 0 ? undefined : process.argv[index + 1];
}

async function main() {
  const beforeSource = arg('--before-source');
  const before = arg('--before');
  const after = arg('--after');
  const output = arg('--output');
  if (!before || !after || !output) throw new Error('Informe os caminhos das capturas antes, depois e da comparação.');
  if (beforeSource) await fs.copyFile(beforeSource, before);
  const [beforeBytes, afterBytes] = await Promise.all([fs.readFile(before), fs.readFile(after)]);
  const browser = await chromium.launch({ headless: true }).catch(async (error) => {
    if (process.platform !== 'win32') throw error;
    return chromium.launch({ headless: true, channel: 'msedge' });
  });
  try {
    const page = await browser.newPage({ viewport: { width: 2880, height: 940 }, deviceScaleFactor: 1 });
    const beforeUrl = `data:image/png;base64,${beforeBytes.toString('base64')}`;
    const afterUrl = `data:image/png;base64,${afterBytes.toString('base64')}`;
    await page.setContent(`<html><body style="margin:0;background:#07111d;color:#d9edf8;font:600 20px Segoe UI,sans-serif"><main style="display:grid;grid-template-columns:1fr 1fr;gap:0"><figure style="margin:0"><figcaption style="height:40px;padding:10px 16px;box-sizing:border-box;background:#0b2031;letter-spacing:3px">ANTES</figcaption><img src="${beforeUrl}" style="display:block;width:100%;height:auto"></figure><figure style="margin:0"><figcaption style="height:40px;padding:10px 16px;box-sizing:border-box;background:#0b2031;letter-spacing:3px">DEPOIS</figcaption><img src="${afterUrl}" style="display:block;width:100%;height:auto"></figure></main></body></html>`, { waitUntil: 'load' });
    await page.screenshot({ path: output, fullPage: true });
  } finally { await browser.close(); }
}

main().catch((error) => { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1; });
