import { json } from "./api";
import { workersAiBinding } from "./workers-ai";

export async function openTranscriptionStream(
  request: Request,
): Promise<Response> {
  const ai = workersAiBinding();
  if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
    return json({ error: "websocket_required" }, 426);
  }
  if (!ai) return json({ error: "realtime_unavailable" }, 503);
  const language = new URL(request.url).searchParams.get("language");
  if (language && !/^[a-z]{2,3}(?:-[a-zA-Z]{2,4})?$/.test(language)) {
    return json({ error: "invalid_language" }, 400);
  }
  const response = await ai.run(
    "@cf/deepgram/nova-3",
    {
      encoding: "linear16",
      sample_rate: "24000",
      channels: "1",
      interim_results: "true",
      endpointing: "false",
      ...(language ? { language } : {}),
    },
    { websocket: true },
  );
  if (!(response instanceof Response) || !response.webSocket) {
    return json({ error: "realtime_unavailable" }, 502);
  }
  const upstream = response.webSocket;
  const sockets = new WebSocketPair();
  const client = sockets[1];
  upstream.accept();
  client.accept();

  const pending: {
    id: string | null;
    deadline: ReturnType<typeof setTimeout>;
  }[] = [];
  let text = "";
  let interim = "";
  let sequence = 0;
  let closed = false;
  const send = (event: object) => {
    if (!closed) client.send(JSON.stringify(event));
  };
  const close = () => {
    if (closed) return;
    closed = true;
    for (const turn of pending) clearTimeout(turn.deadline);
    if (client.readyState === WebSocket.OPEN)
      client.close(1011, "Transcription stream ended");
    if (upstream.readyState === WebSocket.OPEN) upstream.close(1000);
  };
  for (const socket of [client, upstream]) {
    socket.addEventListener("close", close);
    socket.addEventListener("error", close);
  }
  client.addEventListener("message", ({ data }) => {
    if (typeof data !== "string" || data.length > 512 * 1024) return close();
    try {
      const event = JSON.parse(data);
      switch (event.type) {
        case "session.update":
          send({ type: "session.updated" });
          break;
        case "input_audio_buffer.append":
          if (typeof event.audio !== "string") return close();
          upstream.send(
            Uint8Array.from(atob(event.audio), (byte) => byte.charCodeAt(0)),
          );
          break;
        case "input_audio_buffer.commit": {
          if (pending.length >= 16) return close();
          const id = String(++sequence);
          pending.push({ id, deadline: setTimeout(close, 2500) });
          send({ type: "input_audio_buffer.committed", item_id: id });
          upstream.send(JSON.stringify({ type: "Finalize" }));
          break;
        }
        case "input_audio_buffer.clear":
          if (pending.length >= 16) return close();
          pending.push({ id: null, deadline: setTimeout(close, 2500) });
          upstream.send(JSON.stringify({ type: "Finalize" }));
          break;
      }
    } catch {
      close();
    }
  });
  upstream.addEventListener("message", ({ data }) => {
    if (typeof data !== "string") return;
    try {
      const result = JSON.parse(data);
      if (result.type !== "Results") return;
      const transcript = result.channel?.alternatives?.[0]?.transcript;
      if (typeof transcript === "string") {
        if (result.is_final) {
          if (transcript) text = [text, transcript].filter(Boolean).join(" ");
          interim = "";
        } else {
          interim = transcript;
        }
      }
      if (!result.from_finalize) {
        const id = pending.length ? pending[0]?.id : String(sequence + 1);
        if (id && (text || interim))
          send({
            type: "scribe.transcription.snapshot",
            item_id: id,
            transcript: [text, interim].filter(Boolean).join(" "),
          });
        return;
      }
      const turn = pending.shift();
      if (turn) clearTimeout(turn.deadline);
      const id = turn?.id;
      if (id)
        send({
          type: "conversation.item.input_audio_transcription.completed",
          item_id: id,
          transcript: [text, interim].filter(Boolean).join(" "),
        });
      text = "";
      interim = "";
    } catch {
      close();
    }
  });
  return new Response(null, { status: 101, webSocket: sockets[0] });
}
