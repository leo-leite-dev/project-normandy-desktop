export function redactSensitiveText(text: string): string {
  return text
    .replace(/\b((?:api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|password|secret))\b(\s*[:=]\s*)(["']?)[^\s"',;]+/gi, '$1$2$3[REDACTED]')
    .replace(/\b(authorization\s*[:=]\s*(?:bearer|basic)\s+|bearer\s+)[A-Za-z0-9._~+/-]+=*/gi, '$1[REDACTED]')
    .replace(/\b(?:sk-[A-Za-z0-9_-]{12,}|gh[porus]_[A-Za-z0-9_]{12,}|github_pat_[A-Za-z0-9_]{12,}|xox[bsp]-[A-Za-z0-9-]{12,})\b/gi, '[REDACTED]');
}
