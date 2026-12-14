import { AnthropicBedrock } from '@anthropic-ai/bedrock-sdk';
import Anthropic from '@anthropic-ai/sdk';
import { betaRefusalFallbackMiddleware } from '@anthropic-ai/sdk/lib/middleware';
import { BedrockRuntimeClient, InvokeModelCommand } from '@aws-sdk/client-bedrock-runtime';
import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { Env } from '../../config/env.js';
import { localEmbedding } from './chatbot.logic.js';
import { EMBEDDING_DIMENSIONS } from './chatbot.schema.js';

export const EMBEDDINGS = Symbol('EMBEDDINGS');
export const ANSWERER = Symbol('ANSWERER');

export interface EmbeddingProvider {
  readonly name: string;
  embed(texts: string[], inputType: 'document' | 'query'): Promise<number[][]>;
}

/** Voyage AI embeddings (multilingual), 1024 dimensions. */
export class VoyageEmbeddings implements EmbeddingProvider {
  readonly name: string;
  constructor(
    private readonly apiKey: string,
    private readonly model: string,
  ) {
    this.name = `voyage:${model}`;
  }

  async embed(texts: string[], inputType: 'document' | 'query'): Promise<number[][]> {
    const out: number[][] = [];
    for (let i = 0; i < texts.length; i += 64) {
      const batch = texts.slice(i, i + 64);
      const res = await fetch('https://api.voyageai.com/v1/embeddings', {
        method: 'POST',
        headers: { Authorization: `Bearer ${this.apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ input: batch, model: this.model, input_type: inputType, output_dimension: EMBEDDING_DIMENSIONS }),
        signal: AbortSignal.timeout(60_000),
      });
      if (!res.ok) throw new Error(`Voyage embeddings failed: ${res.status} ${(await res.text()).slice(0, 200)}`);
      const body = (await res.json()) as { data: { index: number; embedding: number[] }[] };
      out.push(...body.data.sort((a, b) => a.index - b.index).map((d) => d.embedding));
    }
    return out;
  }
}

/** Amazon Titan Text Embeddings v2 on Bedrock (multilingual), sized to the vector column. */
export class BedrockTitanEmbeddings implements EmbeddingProvider {
  readonly name: string;
  constructor(
    private readonly client: Pick<BedrockRuntimeClient, 'send'>,
    private readonly modelId: string,
  ) {
    this.name = `bedrock:${modelId}`;
  }

  async embed(texts: string[]): Promise<number[][]> {
    const out: number[][] = Array.from({ length: texts.length });
    // Titan embeds one text per call: run a few in parallel.
    for (let i = 0; i < texts.length; i += 8) {
      await Promise.all(
        texts.slice(i, i + 8).map(async (inputText, j) => {
          const res = await this.client.send(
            new InvokeModelCommand({
              modelId: this.modelId,
              contentType: 'application/json',
              accept: 'application/json',
              body: JSON.stringify({ inputText, dimensions: EMBEDDING_DIMENSIONS, normalize: true }),
            }),
          );
          const body = JSON.parse(new TextDecoder().decode(res.body)) as { embedding: number[] };
          if (body.embedding?.length !== EMBEDDING_DIMENSIONS) throw new Error(`Bedrock embeddings returned ${body.embedding?.length} dimensions`);
          out[i + j] = body.embedding;
        }),
      );
    }
    return out;
  }
}

/** Hashed bag-of-words embeddings for development and tests (no external calls). */
export class LocalEmbeddings implements EmbeddingProvider {
  readonly name = 'local-hash';
  embed(texts: string[]): Promise<number[][]> {
    return Promise.resolve(texts.map((t) => localEmbedding(t)));
  }
}

const bedrockRegion = (config: ConfigService<Env, true>) =>
  config.get('BEDROCK_REGION', { infer: true }) ?? process.env.AWS_REGION ?? config.get('S3_REGION', { infer: true });

export function embeddingProvider(config: ConfigService<Env, true>): EmbeddingProvider {
  if (config.get('AI_PROVIDER', { infer: true }) === 'bedrock' && config.get('NODE_ENV', { infer: true }) !== 'test') {
    return new BedrockTitanEmbeddings(new BedrockRuntimeClient({ region: bedrockRegion(config) }), config.get('BEDROCK_EMBED_MODEL_ID', { infer: true }));
  }
  const key = config.get('VOYAGE_API_KEY', { infer: true });
  if (key) return new VoyageEmbeddings(key, config.get('VOYAGE_MODEL', { infer: true }));
  if (config.get('NODE_ENV', { infer: true }) === 'production') {
    new Logger('Chatbot').error('VOYAGE_API_KEY is not set: retrieval quality will be poor until it is configured');
  }
  return new LocalEmbeddings();
}

// ---------- answers ----------

export interface RetrievedPassage {
  source: string;
  title: string;
  text: string;
}

export type AnswerEvent =
  | { type: 'text'; text: string }
  /** `index` is the 0-based position of the cited passage in the request. */
  | { type: 'citation'; index: number; citedText: string }
  | { type: 'done'; stopReason: string | null; model: string; inputTokens: number; outputTokens: number };

export interface AnswerInput {
  system: string;
  /** Earlier turns as plain text (no citation blocks in user turns). */
  history: { question: string; answer: string }[];
  passages: RetrievedPassage[];
  question: string;
}

export interface Answerer {
  answer(input: AnswerInput, signal?: AbortSignal): AsyncGenerator<AnswerEvent>;
}

/**
 * Claude with the retrieved passages as `search_result` blocks (citations on), adaptive
 * thinking, streaming, and server-side refusal fallback.
 */
export class ClaudeAnswerer implements Answerer {
  /**
   * @param client first-party client, or Bedrock (cast: same beta.messages.stream surface).
   * @param serverFallback server-side refusal fallback; not available on Bedrock, which uses the client middleware.
   */
  constructor(
    private readonly client: Anthropic,
    private readonly model: string,
    private readonly effort: 'low' | 'medium' | 'high',
    private readonly serverFallback = true,
  ) {}

  async *answer(input: AnswerInput, signal?: AbortSignal): AsyncGenerator<AnswerEvent> {
    const history: Anthropic.Beta.Messages.BetaMessageParam[] = input.history.flatMap((h) => [
      { role: 'user' as const, content: h.question },
      { role: 'assistant' as const, content: h.answer },
    ]);
    const stream = this.client.beta.messages.stream(
      {
        model: this.model,
        max_tokens: 16000,
        thinking: { type: 'adaptive' },
        output_config: { effort: this.effort },
        ...(this.serverFallback ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const } : {}),
        system: input.system,
        messages: [
          ...history,
          {
            role: 'user',
            content: [
              ...input.passages.map((p) => ({
                type: 'search_result' as const,
                source: p.source,
                title: p.title,
                content: [{ type: 'text' as const, text: p.text }],
                citations: { enabled: true },
              })),
              { type: 'text' as const, text: input.question },
            ],
          },
        ],
      },
      { signal },
    );
    for await (const event of stream) {
      if (event.type !== 'content_block_delta') continue;
      if (event.delta.type === 'text_delta') yield { type: 'text', text: event.delta.text };
      else if (event.delta.type === 'citations_delta' && event.delta.citation.type === 'search_result_location') {
        yield { type: 'citation', index: event.delta.citation.search_result_index, citedText: event.delta.citation.cited_text };
      }
    }
    const final = await stream.finalMessage();
    yield { type: 'done', stopReason: final.stop_reason, model: final.model, inputTokens: final.usage.input_tokens, outputTokens: final.usage.output_tokens };
  }
}

/**
 * Test double: answers with the first passage and cites it. "[nocite]" in the question
 * answers without citations; "[refuse]" simulates a refusal.
 */
export class ScriptedAnswerer implements Answerer {
  // oxlint-disable-next-line require-yield
  async *answer(input: AnswerInput): AsyncGenerator<AnswerEvent> {
    await Promise.resolve();
    const first = input.passages[0];
    if (input.question.includes('[refuse]')) {
      yield { type: 'text', text: 'Partial' };
      yield { type: 'done', stopReason: 'refusal', model: 'scripted', inputTokens: 1, outputTokens: 1 };
      return;
    }
    yield { type: 'text', text: `According to ${first?.title ?? 'the sources'}: ` };
    if (first && !input.question.includes('[nocite]')) {
      yield { type: 'text', text: first.text.slice(0, 80) };
      yield { type: 'citation', index: 0, citedText: first.text };
    } else {
      yield { type: 'text', text: 'something unsupported.' };
    }
    yield { type: 'done', stopReason: 'end_turn', model: 'scripted', inputTokens: 10, outputTokens: 10 };
  }
}

export function answerer(config: ConfigService<Env, true>): Answerer {
  if (config.get('NODE_ENV', { infer: true }) === 'test') return new ScriptedAnswerer();
  const effort = config.get('CHAT_EFFORT', { infer: true });
  if (config.get('AI_PROVIDER', { infer: true }) === 'bedrock') {
    const fallback = config.get('BEDROCK_FALLBACK_MODEL_ID', { infer: true });
    // Default AWS credential chain (instance role on EC2).
    const client = new AnthropicBedrock({
      awsRegion: bedrockRegion(config),
      ...(fallback ? { middleware: [betaRefusalFallbackMiddleware([{ model: fallback }])] } : {}),
    });
    return new ClaudeAnswerer(client as unknown as Anthropic, config.get('BEDROCK_CHAT_MODEL_ID', { infer: true }), effort, false);
  }
  const apiKey = config.get('ANTHROPIC_API_KEY', { infer: true });
  // Without a key the client falls back to ANTHROPIC_AUTH_TOKEN or an `ant auth login` profile.
  return new ClaudeAnswerer(apiKey ? new Anthropic({ apiKey }) : new Anthropic(), config.get('CHAT_MODEL', { infer: true }), effort);
}
