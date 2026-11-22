import { openCode, type ModelSelection } from './opencode';
import type { OpenCodeSession } from '../types';

type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };
type JsonObject = { [key: string]: JsonValue };
type JsonSchema = { [key: string]: JsonValue };

const originalArtifacts = import.meta.glob<string>([
  '/references/normandy-5b-ai-paint/staging/run-20-real-paint-plan-first-call/schemas/*.json',
  '/references/normandy-5b-ai-paint/staging/run-20-real-paint-plan-first-call/prompt/*.md',
  '/references/normandy-5b-ai-paint/staging/run-20-real-paint-plan-first-call/input/request.json',
], { eager: true, query: '?raw', import: 'default' });

const inputSchemaText = originalArtifacts['/references/normandy-5b-ai-paint/staging/run-20-real-paint-plan-first-call/schemas/paint-prompt-input.schema.json'] ?? null;
const outputSchemaText = originalArtifacts['/references/normandy-5b-ai-paint/staging/run-20-real-paint-plan-first-call/schemas/paint-plan-output.schema.json'] ?? null;
const interpreterPrompt = originalArtifacts['/references/normandy-5b-ai-paint/staging/run-20-real-paint-plan-first-call/prompt/paint-plan-interpreter-prompt.md'] ?? null;
const preparedRequestText = originalArtifacts['/references/normandy-5b-ai-paint/staging/run-20-real-paint-plan-first-call/input/request.json'] ?? null;

function parseSchemaArtifact(text: string | null): JsonSchema | null {
  if (text === null) return null;
  try {
    const value: unknown = JSON.parse(text);
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as JsonSchema : null;
  } catch {
    return null;
  }
}

function parseRequestArtifact(text: string | null): JsonObject | null {
  if (text === null) return null;
  try {
    const value: unknown = JSON.parse(text);
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as JsonObject : null;
  } catch {
    return null;
  }
}

const inputSchema = parseSchemaArtifact(inputSchemaText);
const outputSchema = parseSchemaArtifact(outputSchemaText);
const preparedRequest = parseRequestArtifact(preparedRequestText);
const paintPlanArtifactsAvailable = Boolean(inputSchema && outputSchema && interpreterPrompt?.trim() && preparedRequest);
const paintPlanArtifactsUnavailableError = 'Os artefatos originais do experimento 5B.2.1C estão ausentes ou inválidos. Restaure-os localmente; nenhum pedido foi enviado.';

interface PaintPlanInput {
  schemaVersion: 'normandy.paint-input.v1';
  language: 'pt-BR';
  prompt: string;
  images: JsonValue[];
}

export interface PaintPlanExperimentResult {
  sessionId: string;
  userMessageId: string;
  assistantMessageId: string;
  providerId: string;
  modelId: string;
  variant: string | null;
  responseText: string;
  parsedResponse: JsonValue | null;
  validation: PaintPlanValidationResult;
}

export interface PaintPlanValidationResult {
  valid: boolean;
  errors: string[];
}

const supportedSchemaKeywords = new Set([
  '$defs', '$ref', '$schema', 'additionalProperties', 'anyOf', 'const', 'enum', 'exclusiveMinimum', 'items',
  'maxItems', 'maxLength', 'maximum', 'minLength', 'minimum', 'pattern', 'properties', 'required', 'title', 'type',
]);

function assertSupportedSchema(schema: JsonSchema): void {
  for (const [keyword, value] of Object.entries(schema)) {
    if (!supportedSchemaKeywords.has(keyword)) throw new Error(`Validador local não oferece suporte ao keyword JSON Schema ${keyword}.`);
    if ((keyword === '$defs' || keyword === 'properties') && value !== null && !Array.isArray(value) && typeof value === 'object') {
      for (const child of Object.values(value)) {
        if (child !== null && !Array.isArray(child) && typeof child === 'object') assertSupportedSchema(child as JsonSchema);
      }
    } else if (keyword === 'items' && value !== null && !Array.isArray(value) && typeof value === 'object') {
      assertSupportedSchema(value as JsonSchema);
    } else if (keyword === 'anyOf' && Array.isArray(value)) {
      for (const child of value) if (child !== null && !Array.isArray(child) && typeof child === 'object') assertSupportedSchema(child as JsonSchema);
    }
  }
  if (schema.additionalProperties !== undefined && schema.additionalProperties !== false) {
    throw new Error('Validador local exige additionalProperties:false quando essa opção é declarada.');
  }
}

if (inputSchema) assertSupportedSchema(inputSchema);
if (outputSchema) assertSupportedSchema(outputSchema);

export function paintPlanExperimentArtifactsAvailableLocally(): boolean {
  return paintPlanArtifactsAvailable;
}

function asObject(value: JsonValue, context: string): JsonObject {
  if (value === null || Array.isArray(value) || typeof value !== 'object') {
    throw new Error(`${context} deve ser um objeto JSON.`);
  }
  return value;
}

function resolveReference(root: JsonSchema, reference: string): JsonSchema | null {
  if (!reference.startsWith('#/')) return null;
  let current: JsonValue = root;
  for (const part of reference.slice(2).split('/').map((segment) => segment.replaceAll('~1', '/').replaceAll('~0', '~'))) {
    if (current === null || Array.isArray(current) || typeof current !== 'object') return null;
    current = current[part] ?? null;
  }
  return current !== null && !Array.isArray(current) && typeof current === 'object' ? current : null;
}

function validateValue(value: JsonValue, schema: JsonSchema, root: JsonSchema, path: string, errors: string[]): void {
  const reference = schema.$ref;
  if (typeof reference === 'string') {
    const target = resolveReference(root, reference);
    if (!target) errors.push(`${path}: referência de schema não resolvida (${reference}).`);
    else validateValue(value, target, root, path, errors);
  }

  if ('const' in schema && !Object.is(value, schema.const)) errors.push(`${path}: valor diferente da constante exigida.`);
  if (Array.isArray(schema.enum) && !schema.enum.some((item) => Object.is(item, value))) errors.push(`${path}: valor fora do enum permitido.`);

  if (Array.isArray(schema.anyOf)) {
    const validBranch = schema.anyOf.some((branch) => {
      if (branch === null || Array.isArray(branch) || typeof branch !== 'object') return false;
      const branchErrors: string[] = [];
      validateValue(value, branch as JsonSchema, root, path, branchErrors);
      return branchErrors.length === 0;
    });
    if (!validBranch) errors.push(`${path}: não corresponde a nenhuma alternativa anyOf.`);
  }

  const expectedType = schema.type;
  if (typeof expectedType === 'string') {
    const typeMatches = expectedType === 'null' ? value === null
      : expectedType === 'array' ? Array.isArray(value)
        : expectedType === 'object' ? value !== null && !Array.isArray(value) && typeof value === 'object'
          : expectedType === 'integer' ? typeof value === 'number' && Number.isInteger(value)
            : typeof value === expectedType;
    if (!typeMatches) {
      errors.push(`${path}: tipo inválido; esperado ${expectedType}.`);
      return;
    }
  }

  if (typeof value === 'string') {
    const length = Array.from(value).length;
    if (typeof schema.minLength === 'number' && length < schema.minLength) errors.push(`${path}: texto menor que minLength.`);
    if (typeof schema.maxLength === 'number' && length > schema.maxLength) errors.push(`${path}: texto maior que maxLength.`);
    if (typeof schema.pattern === 'string' && !new RegExp(schema.pattern).test(value)) errors.push(`${path}: texto não corresponde ao pattern.`);
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) errors.push(`${path}: número não finito.`);
    if (typeof schema.minimum === 'number' && value < schema.minimum) errors.push(`${path}: valor abaixo de minimum.`);
    if (typeof schema.maximum === 'number' && value > schema.maximum) errors.push(`${path}: valor acima de maximum.`);
    if (typeof schema.exclusiveMinimum === 'number' && value <= schema.exclusiveMinimum) errors.push(`${path}: valor não é maior que exclusiveMinimum.`);
  }
  if (Array.isArray(value)) {
    if (typeof schema.maxItems === 'number' && value.length > schema.maxItems) errors.push(`${path}: array maior que maxItems.`);
    if (schema.items !== null && !Array.isArray(schema.items) && typeof schema.items === 'object') {
      value.forEach((item, index) => validateValue(item, schema.items as JsonSchema, root, `${path}[${index}]`, errors));
    }
  }
  if (value !== null && !Array.isArray(value) && typeof value === 'object') {
    const required = Array.isArray(schema.required) ? schema.required.filter((item): item is string => typeof item === 'string') : [];
    for (const key of required) if (!(key in value)) errors.push(`${path}.${key}: campo obrigatório ausente.`);

    const properties = schema.properties !== null && !Array.isArray(schema.properties) && typeof schema.properties === 'object'
      ? schema.properties as JsonObject : {};
    for (const [key, propertySchema] of Object.entries(properties)) {
      if (key in value && propertySchema !== null && !Array.isArray(propertySchema) && typeof propertySchema === 'object') {
        validateValue(value[key]!, propertySchema as JsonSchema, root, `${path}.${key}`, errors);
      }
    }
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(value)) if (!(key in properties)) errors.push(`${path}.${key}: propriedade adicional não permitida.`);
    }
  }
}

export function validatePaintPlanJson(text: string): PaintPlanValidationResult {
  if (!outputSchema) {
    return { valid: false, errors: [paintPlanArtifactsUnavailableError] };
  }
  let parsed: JsonValue;
  try {
    parsed = JSON.parse(text) as JsonValue;
  } catch (reason) {
    return { valid: false, errors: [`JSON inválido: ${reason instanceof Error ? reason.message : String(reason)}`] };
  }
  const errors: string[] = [];
  validateValue(parsed, outputSchema, outputSchema, '$', errors);
  return { valid: errors.length === 0, errors };
}

function buildExperimentPrompt(): string {
  if (!paintPlanArtifactsAvailable || !inputSchema || !outputSchema || !interpreterPrompt || !preparedRequest
    || !inputSchemaText || !outputSchemaText) {
    throw new Error(paintPlanArtifactsUnavailableError);
  }
  const input = asObject(preparedRequest, 'Pedido preparado');
  if (input.language !== 'pt-BR' || typeof input.prompt !== 'string' || !Array.isArray(input.images)) {
    throw new Error('O pedido preparado não possui os campos esperados; nenhuma sessão foi criada.');
  }
  const payload: PaintPlanInput = {
    schemaVersion: 'normandy.paint-input.v1',
    language: input.language,
    prompt: input.prompt,
    images: input.images,
  };
  const inputErrors: string[] = [];
  validateValue(payload as unknown as JsonValue, inputSchema, inputSchema, '$', inputErrors);
  if (inputErrors.length > 0) throw new Error(`O pedido preparado não valida contra seu schema: ${inputErrors.join(' ')}`);

  return [
    'EXPERIMENTO 5B.2.1C — chamada texto-only, isolada em uma sessão OpenCode dedicada.',
    'Interprete o pedido usando somente as entradas abaixo. Não execute pintura, ferramentas, edição de arquivos, bake ou exportação. Não invoque a ferramenta question/Forms; esta etapa exige apenas uma resposta estruturada. Nenhuma imagem foi fornecida; não faça inferência visual. Responda com um único objeto JSON, sem Markdown, que valide integralmente contra o schema de saída. A autorização de pintura deve permanecer negada e a aprovação humana obrigatória.',
    'INSTRUÇÕES DO INTERPRETADOR:', interpreterPrompt.trim(),
    'PEDIDO DE ENTRADA (schema normandy.paint-input.v1):', JSON.stringify(payload, null, 2),
    'SCHEMA JSON DE ENTRADA:', inputSchemaText.trim(),
    'SCHEMA JSON DE SAÍDA (normandy.paint-plan.v1):', outputSchemaText.trim(),
  ].join('\n\n');
}

function parseSendResponse(response: unknown): { sessionId: string; userMessageId: string; assistantMessageId: string; text: string } {
  if (response === null || Array.isArray(response) || typeof response !== 'object') throw new Error('OpenCode retornou uma resposta fora do formato esperado.');
  const data = response as { info?: unknown; parts?: unknown };
  if (data.info === null || Array.isArray(data.info) || typeof data.info !== 'object') throw new Error('OpenCode não confirmou os metadados da resposta.');
  const info = data.info as { id?: unknown; parentID?: unknown; sessionID?: unknown };
  const parts = Array.isArray(data.parts) ? data.parts : [];
  const text = parts.flatMap((part) => {
    if (part === null || Array.isArray(part) || typeof part !== 'object') return [];
    const item = part as { type?: unknown; text?: unknown };
    return item.type === 'text' && typeof item.text === 'string' ? [item.text] : [];
  }).join('\n');
  if (typeof info.id !== 'string' || typeof info.parentID !== 'string' || typeof info.sessionID !== 'string' || !text.trim()) {
    throw new Error('OpenCode não retornou os IDs das mensagens/sessão e uma resposta de texto completa.');
  }
  return { sessionId: info.sessionID, userMessageId: info.parentID, assistantMessageId: info.id, text };
}

export async function runPaintPlanExperiment(
  personal: boolean,
  projectDirectory: string,
  model: ModelSelection,
  onSessionCreated: (session: OpenCodeSession) => void,
): Promise<PaintPlanExperimentResult> {
  if (!model.providerID.trim() || !model.modelID.trim()) throw new Error('Selecione explicitamente um modelo antes de iniciar o experimento.');
  if (!personal && !projectDirectory.trim()) throw new Error('Selecione um projeto antes de criar a sessão dedicada de interpretação.');
  const requestText = buildExperimentPrompt();

  const session = personal ? await openCode.personalCreateSession() : await openCode.createSession(projectDirectory);
  if (!session.id?.trim()) throw new Error('OpenCode não retornou o ID da sessão dedicada. Nenhuma inferência foi iniciada.');
  onSessionCreated(session);

  const rawResponse = personal
    ? await openCode.personalSend(session.id, requestText, model, [], null, null, false)
    : await openCode.send(projectDirectory, session.id, requestText, model, [], null);
  const response = parseSendResponse(rawResponse);
  if (response.sessionId !== session.id) throw new Error('A resposta do OpenCode pertence a uma sessão diferente da sessão dedicada; o resultado foi rejeitado.');

  const validation = validatePaintPlanJson(response.text);
  let parsedResponse: JsonValue | null = null;
  try { parsedResponse = JSON.parse(response.text) as JsonValue; } catch { /* validation carries the parse error */ }

  return {
    ...response,
    providerId: model.providerID,
    modelId: model.modelID,
    variant: model.variant ?? null,
    responseText: response.text,
    parsedResponse,
    validation,
  };
}
