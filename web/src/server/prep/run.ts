import {
  workersAiBinding,
  workersAiChat,
  WORKERS_AI_CHAT_MODEL,
} from "../workers-ai";
/**
 * The Worker's side of meeting preps: the queue that runs them (a prep takes
 * longer than a request's `waitUntil` may: a minute or two of lookups and a
 * model call), and the calls each run makes through the Gateway on its
 * owner's behalf.
 */
import {
  aiBaseUrl,
  ConfigurationError,
  createGatewayFetch,
  gatewayRefusal,
  integrationFetch,
  integrationStatus,
} from "@every-app/sdk/server";
import { env, waitUntil } from "cloudflare:workers";
import { NOTES_MODEL } from "../notesPrompt";
import { prepare, PrepWriteError, type PrepTools } from "./prepare";
import {
  finishRun,
  pruneResearch,
  researchCache,
  runRow,
  type StartRun,
} from "./preps";
import { RESEARCH_TTL_MS } from "./research";

export interface PrepMessage {
  prepId: string;
  run: string;
}

/** Queue a run; without the queue binding (it should always be there), run it in the background. */
export const startRun: StartRun = async (prepId, run) => {
  const message: PrepMessage = { prepId, run };
  if (env.PREPS) {
    await env.PREPS.send(message);
    return;
  }
  waitUntil(runPrep(message));
};

/** The queue's consumer: one prep per message, never retried (a failed prep says so). */
export async function consumePreps(
  batch: MessageBatch<PrepMessage>,
): Promise<void> {
  for (const message of batch.messages) {
    await runPrep(message.body);
    message.ack();
  }
}

/** Whether Context.dev can be called, and if not, what an admin does. */
async function contextFetch(): Promise<PrepTools["context"]> {
  const unavailable =
    "An admin adds a Context.dev key to the Every App Gateway: everyapp provider add context.";
  try {
    const status = await integrationStatus({
      env,
      provider: "context",
      for: { background: true },
    });
    if (!status.ready) return { unavailable: status.setup ?? unavailable };
    return integrationFetch({
      env,
      provider: "context",
      for: { background: true },
    });
  } catch (error) {
    // Local dev with no CONTEXT_API_KEY in .dev.vars.
    if (error instanceof ConfigurationError) return { unavailable };
    throw error;
  }
}

async function complete({
  messages,
  schema,
}: Parameters<PrepTools["complete"]>[0]) {
  const responseFormat = {
    type: "json_schema",
    json_schema: { name: "meeting_prep", strict: true, schema },
  };
  const binding = workersAiBinding();
  if (binding) {
    const body = await workersAiChat(binding, {
      messages,
      response_format: responseFormat,
    });
    return {
      content: body.choices?.[0]?.message?.content ?? null,
      model: WORKERS_AI_CHAT_MODEL,
      inputTokens: body.usage?.prompt_tokens ?? 0,
      outputTokens: body.usage?.completion_tokens ?? 0,
    };
  }
  const ai = createGatewayFetch({ env, for: { background: true } });
  const response = await ai(`${aiBaseUrl("openai")}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model: NOTES_MODEL,
      messages,
      response_format: responseFormat,
    }),
  });
  const refused = await gatewayRefusal(response);
  if (refused) throw new Error(`${refused.code}: ${refused.message}`);
  if (!response.ok) throw new Error(`OpenAI answered ${response.status}`);
  const body = (await response.json()) as {
    model?: string;
    choices?: { message?: { content?: string | null } }[];
    usage?: { prompt_tokens?: number; completion_tokens?: number };
  };
  return {
    content: body.choices?.[0]?.message?.content ?? null,
    model: body.model ?? NOTES_MODEL,
    inputTokens: body.usage?.prompt_tokens ?? 0,
    outputTokens: body.usage?.completion_tokens ?? 0,
  };
}

/** Write one prep, unless another run took over since it was queued. */
async function runPrep({ prepId, run }: PrepMessage): Promise<void> {
  const row = await runRow(prepId, run);
  if (!row) return;
  try {
    const owner = { orgId: row.orgId, ownerUserId: row.ownerUserId };
    const outcome = await prepare(
      {
        title: row.title,
        startsAt: row.startsAt,
        attendees: row.attendees,
        ownerEmail: row.ownerEmail,
      },
      {
        context: await contextFetch(),
        // The owner's Google connection, which they allowed Scribe to use.
        google: integrationFetch({
          env,
          provider: "google-workspace",
          for: { background: true, userId: row.ownerUserId },
        }),
        // A run has no page to come back to: the page and the API put the
        // connect link on when they read the prep (withConnectUrl).
        connectUrl: null,
        complete,
        cache: researchCache(owner),
      },
    );
    await finishRun(prepId, run, outcome);
    await pruneResearch(
      owner,
      new Date(Date.now() - RESEARCH_TTL_MS).toISOString(),
    );
  } catch (error) {
    console.error("[prep] failed", prepId, error);
    await finishRun(prepId, run, {
      status: "failed",
      error:
        error instanceof PrepWriteError
          ? "The AI's answer couldn't be read."
          : "The prep couldn't be written.",
    });
  }
}
