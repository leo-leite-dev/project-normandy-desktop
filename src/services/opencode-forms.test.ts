import { describe, expect, it } from 'vitest';
import { parseOpenCodeForm, parsePendingOpenCodeForms } from './opencode-forms';

const pending = {
  id: 'frm_layout',
  sessionID: 'ses_123',
  title: 'Preferência visual',
  fields: [
    { key: 'layout', type: 'string', title: 'Layout', required: true, options: [{ value: 'compact', label: 'Compacta' }] },
    { key: 'features', type: 'multiselect', title: 'Recursos', options: [{ value: 'nav', label: 'Navegação' }], custom: true },
  ],
};

describe('contrato Forms OpenCode', () => {
  it('valida vínculo de sessão e preserva opções, seleção múltipla e resposta customizada', () => {
    expect(parseOpenCodeForm(pending, 'ses_123')).toMatchObject({
      id: 'frm_layout',
      sessionID: 'ses_123',
      fields: [
        { key: 'layout', type: 'string', options: [{ value: 'compact', label: 'Compacta' }] },
        { key: 'features', type: 'multiselect', custom: true },
      ],
    });
    expect(parseOpenCodeForm(pending, 'ses_other')).toBeNull();
  });

  it('filtra estados resolvidos e rejeita estruturas malformadas ou excessivas', () => {
    expect(parsePendingOpenCodeForms({ data: [pending, { ...pending, id: 'frm_done', state: { status: 'answered' } }] }, 'ses_123'))
      .toHaveLength(1);
    expect(parseOpenCodeForm({ ...pending, fields: [] }, 'ses_123')).toBeNull();
    expect(parseOpenCodeForm({ ...pending, fields: Array.from({ length: 17 }, (_, index) => ({ key: `f${index}`, type: 'string' })) }, 'ses_123'))
      .toBeNull();
  });
});
