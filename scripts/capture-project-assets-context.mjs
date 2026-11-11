import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const output = join(process.env.TEMP ?? process.env.TMP ?? root, 'normandy-assets-context.png');
const port = '1424';
const origin = `http://127.0.0.1:${port}`;
const edge = join(process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', 'Microsoft', 'Edge', 'Application', 'msedge.exe');
const vite = spawn(process.execPath, [join(root, 'node_modules', 'vite', 'bin', 'vite.js'), '--host', '127.0.0.1', '--port', port, '--strictPort'], { cwd: root, stdio: 'ignore', windowsHide: true });
let browser;
try {
  await mkdir(dirname(output), { recursive: true });
  let ready = false;
  for (let attempt = 0; attempt < 60; attempt += 1) {
    if (vite.exitCode !== null) throw new Error(`Vite encerrou antes da captura (código ${vite.exitCode}).`);
    try { if ((await fetch(origin)).ok) { ready = true; break; } } catch { /* Vite inicializa */ }
    await delay(250);
  }
  if (!ready) throw new Error('Vite não ficou disponível para captura do Contexto.');
  browser = await chromium.launch({ executablePath: edge, headless: true });
  const page = await browser.newPage({ viewport: { width: 1480, height: 940 }, deviceScaleFactor: 1 });
  await page.goto(`${origin}/?native-test-project=C%3A%5CProjetos%5Cassets-fixture`, { waitUntil: 'networkidle' });
  const folder = page.getByRole('button', { name: /Assets do Projeto \d+ arquivo/ });
  await folder.waitFor();
  await folder.click();
  await page.getByText(/biblioteca local fica disponível no aplicativo desktop/).waitFor();
  const position = await page.locator('.project-panel').evaluate((panel) => {
    const section = panel.querySelector('.project-assets');
    const instructions = panel.querySelector('.project-panel__instructions');
    const sessions = panel.querySelector('.section-label');
    return { sectionIndex: [...panel.children].indexOf(section), instructionsIndex: [...panel.children].indexOf(instructions), sessionsIndex: [...panel.children].indexOf(sessions) };
  });
  if (!(position.instructionsIndex < position.sectionIndex && position.sectionIndex < position.sessionsIndex)) {
    throw new Error(`Assets do Projeto fora da posição solicitada: ${JSON.stringify(position)}`);
  }
  await page.screenshot({ path: output, fullPage: true, animations: 'disabled' });
  console.log(`Captura da UI Contexto criada em ${output}; Assets do Projeto está entre AGENTS.md e Sessões recentes.`);
} finally {
  if (browser) await browser.close();
  vite.kill();
}
