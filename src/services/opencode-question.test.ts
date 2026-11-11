import { describe, expect, it } from 'vitest';
import { parseOpenCodeQuestions } from './opencode-question';

describe('parseOpenCodeQuestions', () => {
  it('validates the official question payload shape and keeps labels and selection mode', () => {
    expect(parseOpenCodeQuestions(JSON.stringify({ questions: [{
      header: 'Layout', question: 'Qual opção prefere?', multiple: true, custom: false,
      options: [{ label: 'Compacta', description: 'Ocupa menos espaço' }, { label: 'Ampla' }],
    }] }))).toEqual([{
      header: 'Layout', question: 'Qual opção prefere?', multiple: true, custom: false,
      options: [{ label: 'Compacta', description: 'Ocupa menos espaço' }, { label: 'Ampla' }],
    }]);
  });

  it('ignores malformed entries and bounds untrusted content', () => {
    expect(parseOpenCodeQuestions('{')).toEqual([]);
    expect(parseOpenCodeQuestions(JSON.stringify({ questions: [null, { question: 'x'.repeat(501) }, { question: 'Resposta livre', options: [{ label: 'OK' }, {}] }] })))
      .toEqual([{ question: 'Resposta livre', multiple: false, custom: false, options: [{ label: 'OK' }] }]);
    expect(parseOpenCodeQuestions('x'.repeat(8_001))).toEqual([]);
  });
});
