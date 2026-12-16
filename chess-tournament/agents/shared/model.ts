import { Agent, NullConversationManager } from "@strands-agents/sdk";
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
 * system prompt, and quiet on the console (we do our own logging).
 *
 * History is never trimmed for us: Strands' sliding window drops a message
 * every turn once it's full, which changes the start of every prompt and so
 * defeats Ollama's prompt cache. Call `trimHistory` after each turn instead.
 */
export function chessAgent(systemPrompt: string, options: Options = {}) {
  return new Agent({
    model: ollamaModel(options),
    systemPrompt,
    printer: false,
    conversationManager: new NullConversationManager(),
  });
}

/**
 * Keep the history bounded, but trim it rarely and in bulk: once it grows past
 * `max` messages, cut it back to the latest `max / 2`. Ollama reuses its cache
 * for as long as the prompt only grows at the end, so every turn but the one
 * after a trim starts warm.
 */
export function trimHistory(agent: Agent, max: number) {
  if (agent.messages.length <= max) return;
  let cut = agent.messages.length - Math.floor(max / 2);
  // The history must start with the user's turn.
  while (cut < agent.messages.length && agent.messages[cut]!.role !== "user") {
    cut++;
  }
  agent.messages.splice(0, cut);
}
