import { execFileSync } from 'node:child_process';
import { freemem, totalmem } from 'node:os';
import { chromium } from 'playwright';

const cdpPort = Number(process.argv[2] ?? '9354');
const appPid = Number(process.argv[3]);
const label = process.argv[4] ?? 'run';
const freshLoad = process.argv[5] === 'fresh';
const targetFreeGiB = Number(process.argv[6] ?? '0');
if (!Number.isInteger(cdpPort) || cdpPort < 1 || cdpPort > 65_535 || !Number.isInteger(appPid) || appPid < 1) {
  throw new Error('Uso: node scripts/lazy-loading-profile.mjs <porta-CDP> <pid-app-qa> <label> [fresh] [target-free-GiB]');
}
let pressureBuffer;
if (targetFreeGiB > 0) {
  const targetBytes = targetFreeGiB * 1_073_741_824;
  const bytesToReserve = Math.floor(freemem() - targetBytes);
  if (bytesToReserve < 64 * 1_048_576 || bytesToReserve > 1_600 * 1_048_576) {
    throw new Error('O alvo de RAM livre está fora da margem segura de pressão para este ensaio.');
  }
  pressureBuffer = Buffer.alloc(bytesToReserve, 1);
  if (freemem() < targetBytes - 128 * 1_048_576) {
    throw new Error('A pressão de memória ultrapassou a margem segura; ensaio interrompido.');
  }
}

const memoryAndCpu = () => {
  const result = execFileSync('powershell.exe', [
    '-NoLogo', '-NoProfile', '-NonInteractive', '-Command',
    `$all = @(Get-CimInstance Win32_Process); $ids = [System.Collections.Generic.HashSet[int]]::new(); [void]$ids.Add(${appPid}); $changed = $true; while ($changed) { $changed = $false; foreach ($item in $all) { if ($ids.Contains([int]$item.ParentProcessId) -and $item.Name -ne 'opencode.exe' -and $ids.Add([int]$item.ProcessId)) { $changed = $true } } }; $items = @(Get-Process -Id @($ids) -ErrorAction SilentlyContinue); [pscustomobject]@{ ProcessIds = @($items.Id); WorkingSetBytes = ($items | Measure-Object WorkingSet64 -Sum).Sum; PrivateBytes = ($items | Measure-Object PrivateMemorySize64 -Sum).Sum; CpuSeconds = ($items | Measure-Object CPU -Sum).Sum } | ConvertTo-Json -Compress`,
  ], { encoding: 'utf8', windowsHide: true, timeout: 5_000 });
  return JSON.parse(result);
};

const browser = await chromium.connectOverCDP(`http://127.0.0.1:${cdpPort}`);
try {
  const page = browser.contexts().flatMap((context) => context.pages()).find((candidate) => candidate.url().startsWith('http://127.0.0.1:1464'));
  if (!page) throw new Error('A janela da instância Tauri QA isolada não foi encontrada no CDP.');
  if (freshLoad) await page.reload();
  await page.getByRole('navigation', { name: 'Navegação principal' }).waitFor();
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Performance.enable');
  const sections = ['Chat', 'Projeto', 'Sessões', 'Modelos 3D', 'Espelho Vivo', 'QA Visual', 'Configurações'];
  const measurements = [];
  await page.waitForTimeout(3_000);
  for (const section of sections) {
    const button = page.getByRole('navigation', { name: 'Navegação principal' }).getByRole('button', { name: section });
    const startMemory = memoryAndCpu();
    const startMetrics = await cdp.send('Performance.getMetrics');
    const startMetricMap = Object.fromEntries(startMetrics.metrics.map(({ name: metricName, value }) => [metricName, value]));
    const assetsBefore = await page.evaluate(() => [...new Set(performance.getEntriesByType('resource')
      .filter((entry) => entry.name.includes('/src/components/') && /\.(tsx?|jsx?)(\?|$)/.test(entry.name))
      .map((entry) => entry.name.split('?')[0]))]);
    const startedAt = Date.now();
    await button.click();
    await page.waitForFunction((name) => document.querySelector('[aria-label="Navegação principal"] [aria-current="page"]')?.textContent?.trim() === name, section);
    const navReadyMs = Date.now() - startedAt;
    await page.waitForTimeout(2_000);
    const metrics = await cdp.send('Performance.getMetrics');
    const endMemory = memoryAndCpu();
    const metricMap = Object.fromEntries(metrics.metrics.map(({ name: metricName, value }) => [metricName, value]));
    const scripts = await page.evaluate((loadedBefore) => performance.getEntriesByType('resource')
      .filter((entry) => entry.name.includes('/src/components/') && /\.(tsx?|jsx?)(\?|$)/.test(entry.name))
      .filter((entry) => !loadedBefore.includes(entry.name.split('?')[0]))
      .map((entry) => ({ name: entry.name.split('/').at(-1).split('?')[0], transferBytes: entry.transferSize, durationMs: Number(entry.duration.toFixed(1)) })),
    assetsBefore);
    measurements.push({
      section,
      navReadyMs,
      workingSetMiB: Number((endMemory.WorkingSetBytes / 1_048_576).toFixed(1)),
      privateMiB: Number((endMemory.PrivateBytes / 1_048_576).toFixed(1)),
      cpuDeltaMs: Number(((endMemory.CpuSeconds - startMemory.CpuSeconds) * 1_000).toFixed(1)),
      jsHeapMiB: Number((metricMap.JSHeapUsedSize / 1_048_576).toFixed(1)),
      domNodes: metricMap.Nodes,
      taskDurationMs: Number(((metricMap.TaskDuration - startMetricMap.TaskDuration) * 1_000).toFixed(1)),
      scriptDurationMs: Number(((metricMap.ScriptDuration - startMetricMap.ScriptDuration) * 1_000).toFixed(1)),
      scriptAssets: scripts,
    });
  }
  await page.getByRole('navigation', { name: 'Navegação principal' }).getByRole('button', { name: 'Chat' }).click();
  await page.waitForTimeout(1_000);
  console.log(JSON.stringify({
    label, appPid, cdpPort,
    systemMemoryMiB: { total: Number((totalmem() / 1_048_576).toFixed(0)), freeAtMeasurementStart: Number(((freemem() + (pressureBuffer?.byteLength ?? 0)) / 1_048_576).toFixed(0)), freeDuringMeasurement: Number((freemem() / 1_048_576).toFixed(0)) },
    sections: measurements,
  }, null, 2));
  await cdp.detach();
} finally {
  await browser.close();
}
