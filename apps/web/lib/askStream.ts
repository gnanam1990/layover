import type { AskEvent } from "@layover/shared/openui";
import { ApiError } from "./api";

/*
 * Reads POST /trips/:id/ask (server-sent events over a POST, so EventSource cannot be used). The
 * Next.js proxy passes the stream through and adds the local token; the browser never holds it.
 */

export interface AskHandlers {
  onEvent: (e: AskEvent) => void;
}

function parseBlock(block: string): AskEvent | null {
  let event = "message";
  const data: string[] = [];
  for (const line of block.split("\n")) {
    if (line.startsWith("event:")) event = line.slice(6).trim();
    else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
  }
  if (!data.length || !["facts", "delta", "done"].includes(event)) return null;
  return { event, data: JSON.parse(data.join("\n")) } as AskEvent;
}

export async function askStream(tripId: string, question: string, h: AskHandlers, signal: AbortSignal) {
  const res = await fetch(`/api/core/trips/${encodeURIComponent(tripId)}/ask`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ question }),
    cache: "no-store",
    signal,
  });
  if (!res.ok || !res.body) {
    const body = (await res.json().catch(() => ({}))) as { error?: string; hint?: string };
    throw new ApiError(res.status, body);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { done, value } = await reader.read();
    buffer += decoder.decode(value, { stream: !done }).replace(/\r\n/g, "\n");
    const blocks = buffer.split("\n\n");
    buffer = done ? "" : (blocks.pop() ?? "");
    for (const block of blocks) {
      const ev = parseBlock(block);
      if (ev) h.onEvent(ev);
    }
    if (done) return;
  }
}
