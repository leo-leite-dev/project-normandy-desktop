import { useState } from 'react';
import type { OpenCodeFormAnswer, OpenCodeFormAnswerValue, OpenCodeFormField, OpenCodePendingForm } from '../services/opencode-forms';

interface Props {
  form: OpenCodePendingForm;
  connected: boolean;
  canAbortExecution?: boolean;
  onReply: (answer: OpenCodeFormAnswer) => Promise<void>;
  onCancel: () => Promise<void>;
  onAbortExecution?: () => Promise<void>;
}

function requiredFieldReady(field: OpenCodeFormField, value: OpenCodeFormAnswerValue | undefined, custom: string): boolean {
  if (!field.required) return true;
  if (field.type === 'external' || field.type === 'boolean') return value === true;
  if (field.type === 'string') return typeof value === 'string' && value.trim().length > 0;
  if (field.type === 'multiselect') {
    const selected = Array.isArray(value) ? value : [];
    return new Set([...selected, ...(custom.trim() ? [custom.trim()] : [])]).size >= (field.minItems ?? 1);
  }
  return typeof value === 'number' && Number.isFinite(value);
}

function isAnswerValid(fields: OpenCodeFormField[], answers: OpenCodeFormAnswer, customDrafts: Record<string, string>): boolean {
  return fields.every((field) => {
    const value = answers[field.key];
    if (!requiredFieldReady(field, value, customDrafts[field.key] ?? '')) return false;
    if (field.type === 'multiselect' && field.maxItems !== undefined) {
      const selected = Array.isArray(value) ? value : [];
      const custom = customDrafts[field.key]?.trim();
      if (new Set([...selected, ...(custom && !selected.includes(custom) ? [custom] : [])]).size > field.maxItems) return false;
    }
    if (field.type === 'string' && typeof value === 'string' && field.maxLength !== undefined && value.length > field.maxLength) return false;
    return true;
  });
}

export function ChatQuestionForm({ form, connected, canAbortExecution = false, onReply, onCancel, onAbortExecution }: Props) {
  const [answers, setAnswers] = useState<OpenCodeFormAnswer>(() => Object.fromEntries(
    form.fields.flatMap((field) => field.default === undefined ? [] : [[field.key, field.default]]),
  ));
  const [customDrafts, setCustomDrafts] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const locked = busy || !connected;
  const ready = isAnswerValid(form.fields, answers, customDrafts);

  function setAnswer(key: string, value: OpenCodeFormAnswerValue) {
    setAnswers((current) => ({ ...current, [key]: value }));
    setError(null);
  }

  async function reply() {
    if (!ready || locked) return;
    const answer = { ...answers };
    for (const field of form.fields) {
      const custom = customDrafts[field.key]?.trim();
      if (!custom) continue;
      if (field.type === 'multiselect') {
        const selected = Array.isArray(answer[field.key]) ? answer[field.key] as string[] : [];
        answer[field.key] = selected.includes(custom) ? selected : [...selected, custom];
      } else if (field.type === 'string') {
        answer[field.key] = custom;
      }
    }
    setBusy(true);
    setError(null);
    try { await onReply(answer); }
    catch (reason) { setError(reason instanceof Error ? reason.message : 'Não foi possível enviar a resposta. Ela permanece disponível para tentar novamente.'); }
    finally { setBusy(false); }
  }

  async function cancel() {
    if (locked) return;
    setBusy(true);
    setError(null);
    try { await onCancel(); }
    catch (reason) { setError(reason instanceof Error ? reason.message : 'Não foi possível cancelar a pergunta.'); }
    finally { setBusy(false); }
  }

  async function abortExecution() {
    if (locked || !onAbortExecution) return;
    setBusy(true);
    setError(null);
    try { await onAbortExecution(); }
    catch (reason) { setError(reason instanceof Error ? reason.message : 'Não foi possível interromper a execução.'); }
    finally { setBusy(false); }
  }

  return <section className="chat-question" aria-label={`Pergunta pendente: ${form.title}`}>
    <header><strong>O agente precisa de uma resposta</strong><span>mesma execução · {form.id}</span></header>
    <h3 className="chat-question__title">{form.title}</h3>
    {form.fields.map((field) => {
      const value = answers[field.key];
      const label = field.title ?? field.key;
      const customValue = customDrafts[field.key] ?? '';
      if (field.type === 'string' && field.options?.length) {
        return <fieldset className="chat-question__prompt" key={field.key}>
          <legend>{label}{field.required ? ' · obrigatório' : ''}</legend>
          {field.description && <p>{field.description}</p>}
          <div className="chat-question__options" role="group" aria-label={label}>
            {field.options.map((option) => <button type="button" className={`secondary-button${value === option.value ? ' chat-question__option--selected' : ''}`} aria-pressed={value === option.value} disabled={locked} key={option.value} onClick={() => { setCustomDrafts((current) => ({ ...current, [field.key]: '' })); setAnswer(field.key, option.value); }}>
              <strong>{option.label}</strong>{option.description && <small>{option.description}</small>}
            </button>)}
          </div>
          {field.custom && <label className="chat-question__answer"><span>Outra resposta</span><input type="text" maxLength={field.maxLength ?? 1_000} value={customValue} disabled={locked} placeholder={field.placeholder ?? 'Escreva uma alternativa'} onChange={(event) => { const text = event.currentTarget.value; setCustomDrafts((current) => ({ ...current, [field.key]: text })); }} /></label>}
        </fieldset>;
      }
      if (field.type === 'multiselect') {
        const selected = Array.isArray(value) ? value : [];
        return <fieldset className="chat-question__prompt" key={field.key}>
          <legend>{label}{field.required ? ' · obrigatório' : ''}<small>Selecione uma ou mais opções</small></legend>
          {field.description && <p>{field.description}</p>}
          <div className="chat-question__options chat-question__options--multiple">
            {(field.options ?? []).map((option) => <label className="chat-question__choice" key={option.value}>
              <input type="checkbox" checked={selected.includes(option.value)} disabled={locked} onChange={(event) => setAnswer(field.key, event.currentTarget.checked ? [...selected, option.value] : selected.filter((item) => item !== option.value))} />
              <span><strong>{option.label}</strong>{option.description && <small>{option.description}</small>}</span>
            </label>)}
          </div>
          {field.custom && <label className="chat-question__answer"><span>Adicionar resposta personalizada</span><input type="text" maxLength={1_000} value={customValue} disabled={locked} placeholder="Escreva uma alternativa" onChange={(event) => { const text = event.currentTarget.value; setCustomDrafts((current) => ({ ...current, [field.key]: text })); }} /></label>}
        </fieldset>;
      }
      if (field.type === 'boolean' || field.type === 'external') {
        return <label className="chat-question__boolean" key={field.key}>
          <input type="checkbox" checked={value === true} disabled={locked} onChange={(event) => setAnswer(field.key, event.currentTarget.checked)} />
          <span><strong>{label}</strong>{field.description && <small>{field.description}</small>}</span>
        </label>;
      }
      if (field.type === 'number' || field.type === 'integer') {
        return <label className="chat-question__answer" key={field.key}>
          <span>{label}{field.required ? ' · obrigatório' : ''}</span>
          {field.description && <small>{field.description}</small>}
          <input type="number" step={field.type === 'integer' ? 1 : 'any'} value={typeof value === 'number' ? value : ''} disabled={locked} onChange={(event) => {
            const parsed = event.currentTarget.value === '' ? undefined : Number(event.currentTarget.value);
            if (parsed === undefined) setAnswers((current) => { const next = { ...current }; delete next[field.key]; return next; });
            else setAnswer(field.key, parsed);
          }} />
        </label>;
      }
      return <label className="chat-question__answer" key={field.key}>
        <span>{label}{field.required ? ' · obrigatório' : ''}</span>
        {field.description && <small>{field.description}</small>}
        <textarea rows={2} maxLength={field.maxLength ?? 1_000} value={typeof value === 'string' ? value : ''} disabled={locked} placeholder={field.placeholder ?? 'Digite sua resposta'} onChange={(event) => setAnswer(field.key, event.currentTarget.value)} />
      </label>;
    })}
    {error && <p className="chat-question__error" role="alert">{error}</p>}
    {!connected && <p className="chat-question__notice" role="status">Reconectando ao OpenCode. A pergunta permanece pendente e a resposta ainda não foi enviada.</p>}
    <div className="chat-question__actions">
      <button type="button" className="secondary-button" disabled={locked} onClick={() => void cancel()}>{busy ? 'Aguarde…' : 'Cancelar pergunta'}</button>
      {canAbortExecution && onAbortExecution && <button type="button" className="secondary-button chat-question__abort" disabled={locked} onClick={() => void abortExecution()}>{busy ? 'Aguarde…' : 'Interromper execução'}</button>}
      <button type="button" className="primary-button" disabled={locked || !ready} onClick={() => void reply()}>{busy ? 'Enviando resposta…' : 'Responder e continuar'}</button>
    </div>
  </section>;
}
