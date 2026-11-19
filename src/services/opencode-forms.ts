export interface OpenCodeFormOption {
  value: string;
  label: string;
  description?: string;
}

export type OpenCodeFormFieldType = 'string' | 'multiselect' | 'number' | 'integer' | 'boolean' | 'external';

export interface OpenCodeFormField {
  key: string;
  type: OpenCodeFormFieldType;
  title?: string;
  description?: string;
  placeholder?: string;
  required?: boolean;
  options?: OpenCodeFormOption[];
  custom?: boolean;
  minItems?: number;
  maxItems?: number;
  minLength?: number;
  maxLength?: number;
  default?: string | number | boolean | string[];
}

export type OpenCodeFormAnswerValue = string | number | boolean | string[];
export type OpenCodeFormAnswer = Record<string, OpenCodeFormAnswerValue>;

export interface OpenCodePendingForm {
  id: string;
  sessionID: string;
  directory?: string;
  conversationSessionID?: string;
  conversationDirectory?: string;
  title: string;
  fields: OpenCodeFormField[];
  state?: 'pending' | 'answered' | 'cancelled';
}

const MAX_FIELDS = 16;
const MAX_OPTIONS = 32;
const MAX_TEXT_LENGTH = 1_000;

function object(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function boundedString(value: unknown, max = MAX_TEXT_LENGTH): string | undefined {
  if (typeof value !== 'string') return undefined;
  const normalized = value.trim();
  return normalized.length > 0 && normalized.length <= max ? normalized : undefined;
}

function parseOption(value: unknown): OpenCodeFormOption | null {
  const item = object(value);
  const optionValue = boundedString(item?.['value'], 500);
  const label = boundedString(item?.['label'], 300);
  if (!optionValue || !label) return null;
  const description = boundedString(item?.['description'], 500);
  return { value: optionValue, label, ...(description ? { description } : {}) };
}

function parseField(value: unknown): OpenCodeFormField | null {
  const item = object(value);
  const key = boundedString(item?.['key'], 120);
  const type = item?.['type'];
  if (!key || !['string', 'multiselect', 'number', 'integer', 'boolean', 'external'].includes(String(type))) return null;
  const title = boundedString(item?.['title']);
  const description = boundedString(item?.['description']);
  const placeholder = boundedString(item?.['placeholder'], 300);
  const options = Array.isArray(item?.['options'])
    ? item['options'].slice(0, MAX_OPTIONS).flatMap((option): OpenCodeFormOption[] => {
      const parsed = parseOption(option);
      return parsed ? [parsed] : [];
    })
    : undefined;
  if (options && new Set(options.map((option) => option.value)).size !== options.length) return null;
  const minItems = typeof item?.['minItems'] === 'number' && Number.isInteger(item['minItems']) && item['minItems'] >= 0
    ? item['minItems'] : undefined;
  const maxItems = typeof item?.['maxItems'] === 'number' && Number.isInteger(item['maxItems']) && item['maxItems'] >= 0
    ? item['maxItems'] : undefined;
  const minLength = typeof item?.['minLength'] === 'number' && Number.isInteger(item['minLength']) && item['minLength'] >= 0
    ? item['minLength'] : undefined;
  const maxLength = typeof item?.['maxLength'] === 'number' && Number.isInteger(item['maxLength']) && item['maxLength'] >= 0
    ? item['maxLength'] : undefined;
  const defaultValue = item?.['default'];
  const validDefault = typeof defaultValue === 'string' || typeof defaultValue === 'number'
    || typeof defaultValue === 'boolean' || (Array.isArray(defaultValue) && defaultValue.every((entry) => typeof entry === 'string'))
    ? defaultValue as OpenCodeFormAnswerValue : undefined;
  return {
    key,
    type: type as OpenCodeFormFieldType,
    ...(title ? { title } : {}),
    ...(description ? { description } : {}),
    ...(placeholder ? { placeholder } : {}),
    ...(typeof item?.['required'] === 'boolean' ? { required: item['required'] } : {}),
    ...(options ? { options } : {}),
    ...(typeof item?.['custom'] === 'boolean' ? { custom: item['custom'] } : {}),
    ...(minItems !== undefined ? { minItems } : {}),
    ...(maxItems !== undefined ? { maxItems } : {}),
    ...(minLength !== undefined ? { minLength } : {}),
    ...(maxLength !== undefined ? { maxLength } : {}),
    ...(validDefault !== undefined ? { default: validDefault } : {}),
  };
}

export function parseOpenCodeForm(value: unknown, expectedSessionId: string, directory?: string): OpenCodePendingForm | null {
  const form = object(value);
  const id = boundedString(form?.['id'], 160);
  const sessionID = boundedString(form?.['sessionID'], 160);
  const title = boundedString(form?.['title'], 300);
  if (!id?.startsWith('frm_') || !/^[A-Za-z0-9_-]+$/.test(id) || sessionID !== expectedSessionId || !title
    || !Array.isArray(form?.['fields']) || form['fields'].length < 1 || form['fields'].length > MAX_FIELDS) return null;
  const fields = form['fields'].map(parseField);
  if (fields.some((field) => field === null)) return null;
  const keys = fields.map((field) => field!.key);
  if (new Set(keys).size !== keys.length) return null;
  const status = object(form['state'])?.['status'];
  return {
    id,
    sessionID,
    ...(directory ? { directory } : {}),
    title,
    fields: fields as OpenCodeFormField[],
    ...(status === 'pending' || status === 'answered' || status === 'cancelled' ? { state: status } : {}),
  };
}

export function parsePendingOpenCodeForms(value: unknown, expectedSessionId: string, directory?: string): OpenCodePendingForm[] {
  const items = Array.isArray(value) ? value : object(value)?.['data'];
  if (!Array.isArray(items) || items.length > 32) return [];
  return items.flatMap((item): OpenCodePendingForm[] => {
    const form = parseOpenCodeForm(item, expectedSessionId, directory);
    return form && (!form.state || form.state === 'pending') ? [form] : [];
  });
}
