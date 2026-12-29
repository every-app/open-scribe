import {
  workersAiBinding,
  workersAiChat,
  WORKERS_AI_CHAT_MODEL,
} from "./workers-ai";
import {
  aiBaseUrl,
  createGatewayFetch,
  gatewayRefusal,
} from "@every-app/sdk/server";
import { env, waitUntil } from "cloudflare:workers";
import {
  chooseTemplate,
  jottingsText,
  markFailed,
  meetingForNotes,
  rewriteWithTemplate,
  saveNotes,
  transcriptText,
} from "./meetings";
import {
  buildNotesMessages,
  NOTES_MODEL,
  nothingToSummarize,
} from "./notesPrompt";
import { resolveTemplate } from "./templates";
import { splitTitle } from "./titles";
import type { Viewer } from "./viewer";

/**
 * Write the notes from the person's jottings (the outline) and the
 * transcript (the detail) with the meeting's template, and save them.
 * Runs in the background (`waitUntil`) after the Mac app finishes a meeting,
 * or after the owner picks another template (`templateId`, pinned on the
 * meeting only once the notes are saved). `for` is that request, so the
 * Gateway attributes the call to that person. A meeting still named with a
 * stand-in ("Meeting at 9:56 PM") gets a real title from the same answer.
 */
export async function generateNotes(
  request: Request,
  meetingId: string,
  title: string,
  templateId?: string,
): Promise<void> {
  try {
    const template = await resolveTemplate(meetingId, templateId);
    const [transcript, jottings, { attendees, writeTitle }] = await Promise.all(
      [
        transcriptText(meetingId),
        jottingsText(meetingId),
        meetingForNotes(meetingId),
      ],
    );
    if (nothingToSummarize({ transcript, jottings })) {
      await saveNotes(
        meetingId,
        "_No speech was transcribed._",
        NOTES_MODEL,
        template.id,
      );
      return;
    }
    const messages = buildNotesMessages({
      title,
      writeTitle,
      instructions: template.instructions,
      transcript,
      jottings,
      attendees,
    });
    const binding = workersAiBinding();
    const answer = binding
      ? ((
          await workersAiChat(binding, { messages })
        ).choices?.[0]?.message?.content?.trim() ?? "")
      : await openAiNotes(request, messages);
    const { title: newTitle, notes: markdown } = writeTitle
      ? splitTitle(answer)
      : { title: null, notes: answer };
    if (!markdown) throw new Error("The model answered with no notes");
    await saveNotes(
      meetingId,
      markdown,
      binding ? WORKERS_AI_CHAT_MODEL : NOTES_MODEL,
      template.id,
      newTitle,
    );
  } catch (error) {
    console.error("[notes] failed", meetingId, error);
    await markFailed(meetingId);
  }
}

async function openAiNotes(
  request: Request,
  messages: ReturnType<typeof buildNotesMessages>,
): Promise<string> {
  const ai = createGatewayFetch({ env, for: request });
  const response = await ai(`${aiBaseUrl("openai")}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: NOTES_MODEL, messages }),
  });
  const refused = await gatewayRefusal(response);
  if (refused) throw new Error(`${refused.code}: ${refused.message}`);
  if (!response.ok) throw new Error(`OpenAI answered ${response.status}`);
  const body = (await response.json()) as {
    choices?: { message?: { content?: string } }[];
  };
  return body.choices?.[0]?.message?.content?.trim() ?? "";
}

/**
 * Pick the meeting's template (the owner's). A finished meeting's notes are
 * rewritten with it in the background, and the template is pinned only once
 * they are saved, so a failed rewrite keeps the earlier notes and template.
 * A recording one uses it when it ends. Null when not allowed (not the
 * owner's meeting, a template they may not use, or notes being written).
 */
export async function applyTemplate(
  request: Request,
  viewer: Viewer,
  meetingId: string,
  templateId: string | null,
): Promise<{ rewriting: boolean } | null> {
  if (templateId) {
    const meeting = await rewriteWithTemplate(viewer, meetingId, templateId);
    if (meeting) {
      waitUntil(generateNotes(request, meeting.id, meeting.title, templateId));
      return { rewriting: true };
    }
  }
  if (await chooseTemplate(viewer, meetingId, templateId)) {
    return { rewriting: false };
  }
  return null;
}
