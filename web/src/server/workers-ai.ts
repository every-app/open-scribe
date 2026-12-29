import { env } from "cloudflare:workers";

export const WORKERS_AI_CHAT_MODEL = "@cf/zai-org/glm-4.7-flash";

interface ChatCompletion {
  response?: string;
  choices?: { message?: { content?: string | null } }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number };
}

interface WorkersAiBinding {
  run(
    model: string,
    input: Record<string, unknown>,
    options?: { websocket: true },
  ): Promise<unknown>;
}

export function workersAiBinding(): WorkersAiBinding | undefined {
  return (env as typeof env & { AI?: WorkersAiBinding }).AI;
}

export async function workersAiChat(
  binding: WorkersAiBinding,
  input: Record<string, unknown>,
): Promise<ChatCompletion> {
  const result = (await binding.run(
    WORKERS_AI_CHAT_MODEL,
    input,
  )) as ChatCompletion;
  if (result.choices || typeof result.response !== "string") return result;
  return { ...result, choices: [{ message: { content: result.response } }] };
}
