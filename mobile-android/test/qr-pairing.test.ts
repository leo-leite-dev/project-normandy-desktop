import assert from 'node:assert/strict';
import test from 'node:test';
import { qrScanFailureMessage, validateScannedInvitation } from '../src/qr-pairing.ts';

const invite = `https://normandy.tailnet.ts.net/pair#bootstrap=${'z'.repeat(43)}`;

test('valida o link HTTPS completo lido pelo scanner antes do pareamento', () => {
  assert.equal(validateScannedInvitation(` ${invite} `), invite);
  assert.throws(() => validateScannedInvitation('https://example.com/pair#bootstrap=invalid'), /domínio Tailscale HTTPS/);
  assert.throws(() => validateScannedInvitation(''), /não encontrou um link/);
});

test('distingue cancelamento e permissão de câmera negada', () => {
  assert.match(qrScanFailureMessage(new Error('Scan cancelled')), /Leitura cancelada/);
  assert.match(qrScanFailureMessage({ message: 'Permission denied', code: 'CAMERA_DENIED' }), /permissão da câmera foi negada/);
  assert.match(qrScanFailureMessage(new Error('scanner failure')), /Não foi possível abrir o leitor/);
});
