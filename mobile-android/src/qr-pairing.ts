import { parseInvitationUrl } from './bridge.ts';

export function validateScannedInvitation(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error('O leitor não encontrou um link no QR Code. Tente novamente ou cole o convite.');
  }
  const invitationUrl = value.trim();
  parseInvitationUrl(invitationUrl);
  return invitationUrl;
}

export function qrScanFailureMessage(error: unknown): string {
  const description = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  const code = typeof error === 'object' && error !== null && 'code' in error
    ? String(error.code)
    : '';
  const detail = `${description} ${code}`;
  if (/cancel|dismiss|abort|closed/i.test(detail)) {
    return 'Leitura cancelada. Nenhum convite foi enviado; você pode tentar novamente ou colar o link.';
  }
  if (/permission|permiss[aã]o|camera|c[aâ]mera|denied|not authorized/i.test(detail)) {
    return 'A permissão da câmera foi negada ou está indisponível. Habilite a câmera nas configurações do Android ou cole o link do convite.';
  }
  return 'Não foi possível abrir o leitor QR. Confira a permissão da câmera ou cole o link do convite.';
}
