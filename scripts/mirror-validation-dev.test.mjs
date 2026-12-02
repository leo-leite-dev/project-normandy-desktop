import { describe, expect, it } from 'vitest';
import {
  createMirrorValidationEnvironment,
  createMirrorValidationPlan,
  findFreeLoopbackPort,
} from './mirror-validation-dev.mjs';

describe('isolamento da validação Tauri DEV do Espelho', () => {
  it('atribui identificador de perfil e Vite exclusivos sem fundir configs de outro flavor', () => {
    const plan = createMirrorValidationPlan({
      runId: '20261112fixture01',
      vitePort: 31_457,
      webviewDebugPort: 39_257,
      tempRoot: 'C:\\temporary-fixtures',
    });

    expect(plan.identifier).toBe('com.normandy.desktop.dev.mirrorvalidation20261112fixture01');
    expect(plan.identifier).not.toContain('desktop.3d');
    expect(plan.devUrl).toBe('http://127.0.0.1:31457');
    expect(plan.tauriConfig.build.devUrl).toBe(plan.devUrl);
    expect(plan.tauriConfig.build.beforeDevCommand).toContain('--port 31457 --strictPort');
    expect(plan.cargoTargetDir).toContain('20261112fixture01');
    expect(plan.webviewDataDir).toContain('20261112fixture01');
  });

  it('não herda configuração Tauri ou porta CDP fixa de outra janela', () => {
    const plan = createMirrorValidationPlan({
      runId: 'fixedtest01', vitePort: 31_457, webviewDebugPort: 39_257,
      tempRoot: 'C:\\temporary-fixtures',
    });
    const environment = createMirrorValidationEnvironment({
      TAURI_CONFIG: 'tauri.dev.3d.conf.json',
      TAURI_CLI_PORT: '1423',
      TAURI_DEV_URL: 'http://127.0.0.1:1423',
      CARGO_TARGET_DIR: 'C:\\shared-target',
      WEBVIEW2_USER_DATA_FOLDER: 'C:\\profile-3d\\EBWebView',
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-port=9223',
      OPENCODE_CONFIG_CONTENT: '{"provider":"3d-worktree"}',
      OPENAI_API_KEY: 'fixture-secret-not-logged',
    }, plan);

    expect(environment.TAURI_CONFIG).toBeUndefined();
    expect(environment.TAURI_CLI_PORT).toBeUndefined();
    expect(environment.TAURI_DEV_URL).toBeUndefined();
    expect(environment.CARGO_TARGET_DIR).toContain('fixedtest01');
    expect(environment.WEBVIEW2_USER_DATA_FOLDER).toContain('fixedtest01');
    expect(environment.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS).toContain('--remote-debugging-port=39257');
    expect(environment.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS).not.toContain('9223');
    expect(environment.OPENCODE_CONFIG_CONTENT).toBeUndefined();
    expect(environment.OPENAI_API_KEY).toBeUndefined();
  });

  it('reserva portas loopback distintas para Vite e depuração WebView2', async () => {
    const vitePort = await findFreeLoopbackPort();
    const debuggerPort = await findFreeLoopbackPort([vitePort]);
    expect(vitePort).toBeGreaterThan(0);
    expect(debuggerPort).toBeGreaterThan(0);
    expect(debuggerPort).not.toBe(vitePort);
  });

  it('rejeita um identificador que poderia reutilizar um perfil de produto', () => {
    expect(() => createMirrorValidationPlan({
      runId: '3d-profile', vitePort: 31_457, webviewDebugPort: 39_257,
      tempRoot: 'C:\\temporary-fixtures',
    })).toThrow('identificador e as portas');
  });
});
