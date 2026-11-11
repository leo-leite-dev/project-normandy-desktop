export interface OpenCodeQuestionOption {
  label: string;
  description?: string;
}

export interface OpenCodeQuestionPrompt {
  header?: string;
  question: string;
  options: OpenCodeQuestionOption[];
  multiple: boolean;
  custom: boolean;
}

const MAX_QUESTIONS = 8;
const MAX_OPTIONS = 12;
const MAX_LABEL_LENGTH = 500;

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function text(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const normalized = value.trim();
  return normalized.length > 0 && normalized.length <= MAX_LABEL_LENGTH ? normalized : undefined;
}

export function parseOpenCodeQuestions(detail: string | undefined): OpenCodeQuestionPrompt[] {
  if (!detail || detail.length > 8_000) return [];
  let parsed: unknown;
  try { parsed = JSON.parse(detail) as unknown; } catch { return []; }
  const root = record(parsed);
  if (!root || !Array.isArray(root['questions'])) return [];

  return root['questions'].slice(0, MAX_QUESTIONS).flatMap((value): OpenCodeQuestionPrompt[] => {
    const question = record(value);
    const prompt = text(question?.['question']);
    if (!prompt) return [];
    const options = Array.isArray(question?.['options'])
      ? question['options'].slice(0, MAX_OPTIONS).flatMap((option): OpenCodeQuestionOption[] => {
        const item = record(option);
        const label = text(item?.['label']);
        return label ? [{ label, ...(text(item?.['description']) ? { description: text(item?.['description']) } : {}) }] : [];
      })
      : [];
    const header = text(question?.['header']);
    return [{
      question: prompt,
      options,
      multiple: question?.['multiple'] === true,
      custom: question?.['custom'] === true,
      ...(header ? { header } : {}),
    }];
  });
}
