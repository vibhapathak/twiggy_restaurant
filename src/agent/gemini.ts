/** A small streaming client for Gemini's generateContent REST API. No SDK, so every request is visible here. */
import { setTimeout as sleep } from 'node:timers/promises';
import { config } from '../config.js';
import { AppError } from '../errors.js';

export interface Part {
  text?: string; thought?: boolean; thoughtSignature?: string;
  functionCall?: { id?: string; name: string; args?: Record<string, unknown> };
  functionResponse?: { id?: string; name: string; response: Record<string, unknown> };
}
export interface Content { role: 'user' | 'model'; parts: Part[] }
export interface Usage { input_tokens: number; output_tokens: number }
export interface FunctionDeclaration { name: string; description?: string; parameters?: unknown }

/** Gemini accepts a subset of JSON Schema, so keep only the keys it knows. */
export function toGeminiSchema(schema: any): any {
  const out: any = {};
  for (const key of ['type', 'description', 'enum', 'required', 'minimum', 'maximum']) if (schema[key] !== undefined) out[key] = schema[key];
  if (schema.properties) out.properties = Object.fromEntries(Object.entries(schema.properties).map(([k, v]) => [k, toGeminiSchema(v)]));
  if (schema.items) out.items = toGeminiSchema(schema.items);
  return out;
}

async function openStream(body: unknown) {
 // const models = [config.gemini.model, config.gemini.model, config.gemini.fallbackModel || config.gemini.model];
  const models = [config.gemini.model, config.gemini.fallbackModel || config.gemini.model, config.gemini.model];
  let lastStatus = 0;
  for (const [attempt, model] of models.entries()) {
    if (attempt) await sleep(1500 * 3 ** (attempt - 1));
    let res: Response;
    try {
      res = await fetch(`${config.gemini.baseUrl}/models/${model}:streamGenerateContent?alt=sse`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-goog-api-key': config.gemini.apiKey },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(30_000),
      });
    } catch (error) {
      console.error('[gemini] request failed', (error as Error).message);
      continue;
    }
    if (res.ok && res.body) return res.body;
    lastStatus = res.status;
    console.error(`[gemini] ${model} answered ${res.status}: ${(await res.text()).slice(0, 400)}`);
    if (res.status !== 429 && res.status < 500) break;
  }
  if (lastStatus === 429) throw new AppError('MODEL_BUSY', 'Genie has hit its AI usage limit. Wait a minute and send that again.', {}, 503);
  throw new AppError('MODEL_UNAVAILABLE', 'Genie can\'t reach its AI model right now. Your cart is safe; try again shortly.', { status: lastStatus }, 503);
}

export async function streamGemini(
  input: { system: string; contents: Content[]; tools: FunctionDeclaration[] }, onText: (delta: string) => void,
): Promise<{ parts: Part[]; usage: Usage }> {
  if (!config.gemini.apiKey) throw new AppError('NO_API_KEY', 'Genie needs a Gemini key. Set GEMINI_API_KEY and restart.', {}, 503);
  const stream = await openStream({
    systemInstruction: { parts: [{ text: input.system }] },
    contents: input.contents,
    tools: [{ functionDeclarations: input.tools }],
    generationConfig: config.gemini.thinkingLevel ? { thinkingConfig: { thinkingLevel: config.gemini.thinkingLevel } } : {},
  });

  const parts: Part[] = [];
  const usage: Usage = { input_tokens: 0, output_tokens: 0 };
  const handle = (line: string) => {
    if (!line.startsWith('data:')) return;
    const chunk = JSON.parse(line.slice(5));
    if (chunk.usageMetadata) {
      usage.input_tokens = chunk.usageMetadata.promptTokenCount ?? 0;
      usage.output_tokens = (chunk.usageMetadata.candidatesTokenCount ?? 0) + (chunk.usageMetadata.thoughtsTokenCount ?? 0);
    }
    for (const part of (chunk.candidates?.[0]?.content?.parts ?? []) as Part[]) {
      if (part.text && !part.thought) onText(part.text);
      const last = parts.at(-1);
      // Join plain text pieces. Parts carrying a thought signature must go back to Gemini unchanged.
      const plain = (p?: Part) => p?.text !== undefined && !p.thought && !p.thoughtSignature && !p.functionCall;
      if (plain(part) && plain(last)) last!.text += part.text!;
      else parts.push(part);
    }
  };
  let buffer = '';
  const decoder = new TextDecoder();
  try {
    for await (const bytes of stream as unknown as AsyncIterable<Uint8Array>) {
      buffer += decoder.decode(bytes, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop()!;
      lines.forEach(handle);
    }
    handle(buffer);
  } catch (error) {
    console.error('[gemini] stream broke', (error as Error).message);
    throw new AppError('MODEL_UNAVAILABLE', 'Genie\'s reply was cut off. Your cart is safe; send that again.', {}, 503);
  }
  return { parts, usage };
}
