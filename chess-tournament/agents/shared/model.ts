import { OpenAIModel } from "@strands-agents/sdk/models/openai";

// Ollama speaks the OpenAI chat-completions protocol, and the Strands
// TypeScript SDK has no native Ollama provider, so we point the OpenAI
// provider at it.
const OLLAMA_URL = process.env.OLLAMA_URL ?? "http://localhost:11434/v1";

type Options = {
  /** The Ollama model tag, e.g. `qwen3.5:4b`. Each task chooses its own. */
  modelId: string;
  /**
   * qwen3.5 thinks by default, and thinks a lot: ~8,500 hidden tokens (~7
   * minutes locally) before a one-paragraph answer, versus ~5s without. Off
   * unless a task asks for it.
   */
  thinking?: boolean;
};

export function ollamaModel({ modelId, thinking = false }: Options) {
  return new OpenAIModel({
    api: "chat",
    modelId,
    apiKey: "ollama", // Required by the client, ignored by Ollama.
    clientConfig: { baseURL: OLLAMA_URL },
    params: thinking ? {} : { reasoning_effort: "none" },
  });
}
