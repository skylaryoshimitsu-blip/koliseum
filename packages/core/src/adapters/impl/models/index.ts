/** Builds the adapter a provider's row asks for. */

import type { ModelProtocol, ModelsAdapter } from "../../models.ts";
import { AnthropicModels } from "./anthropic.ts";
import { OpenAiChatModels } from "./openai-chat.ts";
import { OpenAiResponsesModels } from "./openai-responses.ts";

export interface ModelsAdapterOptions {
  baseUrl: string;
  apiKey: string;
  fetch?: typeof globalThis.fetch;
}

const ADAPTERS: Record<ModelProtocol, new (options: ModelsAdapterOptions) => ModelsAdapter> = {
  "anthropic": AnthropicModels,
  "openai-responses": OpenAiResponsesModels,
  "openai-chat": OpenAiChatModels,
};

export function createModelsAdapter(
  protocol: ModelProtocol, options: ModelsAdapterOptions,
): ModelsAdapter {
  const Adapter = ADAPTERS[protocol];
  if (!Adapter) throw new Error(`no adapter for the ${protocol} protocol`);
  return new Adapter(options);
}
