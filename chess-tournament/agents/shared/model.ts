import { Agent } from "@strands-agents/sdk";
import { OpenAIModel } from "@strands-agents/sdk/models/openai";

// Ollama speaks the OpenAI chat-completions protocol, and the Strands
// TypeScript SDK has no native Ollama provider, so we point the OpenAI
// provider at it.
const OLLAMA_URL = process.env.OLLAMA_URL ?? "http://localhost:11434/v1";
const OLLAMA_MODEL = process.env.OLLAMA_MODEL ?? "qwen3.5:9b-q4_K_M";

type Options = {
  /** The Ollama model tag, e.g. `qwen3.5:4b`. Defaults to `$OLLAMA_MODEL`. */
  modelId?: string;
  /**
   * qwen3.5 thinks by default, and thinks a lot: ~8,500 hidden tokens (~7
   * minutes locally) before a one-paragraph answer, versus ~5s without. Off
   * unless a task asks for it.
   */
  thinking?: boolean;
};

export function ollamaModel({
  modelId = OLLAMA_MODEL,
  thinking = false,
}: Options = {}) {
  return new OpenAIModel({
    api: "chat",
    modelId,
    apiKey: "ollama", // Required by the client, ignored by Ollama.
    clientConfig: { baseURL: OLLAMA_URL },
    params: thinking ? {} : { reasoning_effort: "none" },
  });
}

/**
 * An agent for one of the chess tasks: the local model, briefed by the given
 * system prompt, and quiet on the console (we do our own logging). History is
 * the SDK default, a sliding window of the last 40 messages. (Not `pinFirst`,
 * to keep the opening exchange: in SDK 1.23 that stops the window trimming
 * anything at all.)
 */
export function chessAgent(systemPrompt: string, options: Options = {}) {
  return new Agent({
    model: ollamaModel(options),
    systemPrompt,
    printer: false,
  });
}
