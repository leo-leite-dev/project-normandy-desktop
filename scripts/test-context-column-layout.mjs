import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import process from 'node:process';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const port = '1423';
const origin = `http://127.0.0.1:${port}`;
const vite = spawn(process.execPath, [path.join(root, 'node_modules', 'vite', 'bin', 'vite.js'), '--host', '127.0.0.1', '--port', port, '--strictPort'], { cwd: root, stdio: 'ignore', windowsHide: true });
let browser;

try {
  let ready = false;
  for (let attempt = 0; attempt < 60; attempt += 1) {
    if (vite.exitCode !== null) throw new Error(`Vite encerrou antes da captura (código ${vite.exitCode}).`);
    try { if ((await fetch(origin)).ok) { ready = true; break; } } catch { /* Vite inicializa */ }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  if (!ready) throw new Error('Vite não ficou disponível para verificar a coluna direita.');
  try { browser = await chromium.launch({ headless: true }); }
  catch { browser = await chromium.launch({ headless: true, channel: 'msedge' }); }
  const page = await browser.newPage({ viewport: { width: 1480, height: 940 } });
  await page.goto(`${origin}/?visual-test=activity-monitor&activity-state=running`, { waitUntil: 'networkidle' });
  const layout = await page.evaluate(() => {
    const column = document.querySelector('.context-column');
    const project = column?.querySelector('.project-panel');
    const activity = column?.querySelector('.activity-panel');
    if (!column || !project || !activity) throw new Error('Coluna, Projeto ou Atividades não foi renderizado.');
    const preview = document.createElement('section');
    preview.className = 'panel visual-preview';
    preview.innerHTML = '<header class="visual-preview__header">Prévia</header><div class="visual-preview__body"><div class="layout-test-content"></div></div><footer>ações</footer>';
    column.append(preview);
    for (const area of [project, activity.querySelector('.activity-panel__body'), preview.querySelector('.visual-preview__body')]) {
      if (!area) throw new Error('Uma das áreas não tem uma região de conteúdo rolável.');
      const filler = document.createElement('div');
      filler.style.height = '1200px';
      filler.textContent = 'Conteúdo longo de teste';
      area.append(filler);
    }
    const boxes = [project, activity, preview].map((element) => element.getBoundingClientRect());
    return {
      heights: boxes.map((box) => box.height),
      topGaps: [boxes[1].top - boxes[0].bottom, boxes[2].top - boxes[1].bottom],
      columnHeight: column.getBoundingClientRect().height,
      flex: [project, activity, preview].map((element) => { const style = getComputedStyle(element); return `${style.flex}:${style.minHeight}:${style.maxHeight}`; }),
      scrollable: [project, activity.querySelector('.activity-panel__body'), preview.querySelector('.visual-preview__body')].map((element) => element.scrollHeight > element.clientHeight),
    };
  });
  assert.ok(Math.max(...layout.heights) - Math.min(...layout.heights) <= 2, `áreas não têm alturas iguais: ${layout.heights.join(', ')}; coluna=${layout.columnHeight}; flex=${layout.flex.join(' | ')}`);
  assert.ok(layout.topGaps.every((gap) => gap >= 0), `áreas sobrepostas: ${layout.topGaps.join(', ')}`);
  assert.deepEqual(layout.scrollable, [true, true, true], 'cada área deve ter rolagem própria para conteúdo longo');
  const desktopHeight = Math.round(layout.heights[0]);

  await page.setViewportSize({ width: 430, height: 900 });
  const mobile = await page.evaluate(() => {
    const column = document.querySelector('.context-column');
    const project = column?.querySelector('.project-panel');
    const activity = column?.querySelector('.activity-panel');
    const preview = column?.querySelector('.visual-preview');
    if (!project || !activity || !preview) throw new Error('Áreas da coluna direita ausentes no modo retrato.');
    return {
      heights: [project, activity, preview].map((element) => element.getBoundingClientRect().height),
      scrollable: [project, activity.querySelector('.activity-panel__body'), preview.querySelector('.visual-preview__body')].map((element) => Boolean(element && element.scrollHeight > element.clientHeight)),
    };
  });
  assert.ok(Math.max(...mobile.heights) - Math.min(...mobile.heights) <= 2, `áreas não têm alturas iguais no retrato: ${mobile.heights.join(', ')}`);
  assert.deepEqual(mobile.scrollable, [true, true, true], 'cada área deve continuar rolável no retrato');
  console.log(`3 áreas validadas: ${desktopHeight} px iguais em paisagem e ${Math.round(mobile.heights[0])} px iguais no retrato, com scroll interno.`);
} finally {
  if (browser) await browser.close();
  vite.kill();
}
