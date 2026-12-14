import { InvokeModelCommand } from '@aws-sdk/client-bedrock-runtime';
import type { ConfigService } from '@nestjs/config';
import { describe, expect, it, vi } from 'vitest';
import type { Env } from '../../config/env.js';
import { BedrockTitanEmbeddings, ClaudeAnswerer, LocalEmbeddings, ScriptedAnswerer, answerer, embeddingProvider } from './chatbot.providers.js';
import { EMBEDDING_DIMENSIONS } from './chatbot.schema.js';

const config = (values: Partial<Record<keyof Env, unknown>>) =>
  ({ get: (key: keyof Env) => values[key] }) as unknown as ConfigService<Env, true>;

describe('BedrockTitanEmbeddings', () => {
  it('embeds each text with Titan at the column dimension, keeping order', async () => {
    const send = vi.fn((cmd: InvokeModelCommand) => {
      const { inputText, dimensions } = JSON.parse(cmd.input.body as string) as { inputText: string; dimensions: number };
      const embedding = Array.from({ length: dimensions }, () => inputText.length);
      return Promise.resolve({ body: new TextEncoder().encode(JSON.stringify({ embedding })) });
    });
    const provider = new BedrockTitanEmbeddings({ send } as never, 'amazon.titan-embed-text-v2:0');
    const texts = Array.from({ length: 10 }, (_, i) => 'x'.repeat(i + 1));
    const out = await provider.embed(texts);
    expect(send).toHaveBeenCalledTimes(10);
    expect((send.mock.calls[0]![0] as InvokeModelCommand).input.modelId).toBe('amazon.titan-embed-text-v2:0');
    expect(out.map((v) => v[0])).toEqual(texts.map((t) => t.length));
    expect(out[0]).toHaveLength(EMBEDDING_DIMENSIONS);
    expect(provider.name).toBe('bedrock:amazon.titan-embed-text-v2:0');
  });

  it('rejects a dimension mismatch', async () => {
    const send = () => Promise.resolve({ body: new TextEncoder().encode(JSON.stringify({ embedding: [1, 2] })) });
    await expect(new BedrockTitanEmbeddings({ send } as never, 'm').embed(['a'])).rejects.toThrow(/dimensions/);
  });
});

describe('provider selection', () => {
  it('uses Bedrock when AI_PROVIDER=bedrock outside tests', () => {
    const c = config({ AI_PROVIDER: 'bedrock', NODE_ENV: 'production', BEDROCK_REGION: 'eu-north-1', BEDROCK_EMBED_MODEL_ID: 'amazon.titan-embed-text-v2:0', BEDROCK_CHAT_MODEL_ID: 'eu.anthropic.claude-opus-5-5', BEDROCK_FALLBACK_MODEL_ID: 'eu.anthropic.claude-opus-4-8', CHAT_EFFORT: 'low' });
    expect(embeddingProvider(c)).toBeInstanceOf(BedrockTitanEmbeddings);
    expect(answerer(c)).toBeInstanceOf(ClaudeAnswerer);
  });

  it('keeps local test doubles in tests', () => {
    const c = config({ AI_PROVIDER: 'bedrock', NODE_ENV: 'test' });
    expect(embeddingProvider(c)).toBeInstanceOf(LocalEmbeddings);
    expect(answerer(c)).toBeInstanceOf(ScriptedAnswerer);
  });
});
