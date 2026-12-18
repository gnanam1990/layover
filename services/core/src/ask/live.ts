import { MAX_PROGRAM_CHARS } from "./program";

/*
 * One streaming OpenAI-compatible chat completion against Thesys (or MODEL_BASE_URL): no tools, no
 * retries, bounded in time and size. It yields text pieces as they arrive. The caller validates the
 * whole program at the end, so nothing here is trusted.
 */

export interface LiveOptions {
  baseUrl: string;
  model: string;
  apiKey: string;
  timeoutMs: number;
  fetch: typeof fetch;
  /** Aborts the upstream request when the traveler's connection goes away. */
  signal?: AbortSignal;
}

/** Program text the model may send (the validator caps the program itself at MAX_PROGRAM_CHARS). */
const MAX_STREAM_CHARS = MAX_PROGRAM_CHARS * 2;
/** Raw bytes the provider may send, metadata and unfinished lines included, before anything is parsed. */
export const MAX_RAW_BYTES = 512 * 1024;

export class ProviderError extends Error {}

type StreamEvent = { kind: "text"; text: string } | { kind: "done" } | { kind: "skip" };

interface ProviderPayload {
  error?: unknown;
  choices?: { delta?: { content?: unknown } }[];
}

function eventOf(line: string): StreamEvent {
  if (!line.startsWith("data:")) return { kind: "skip" };
  const payload = line.slice(5).trim();
  if (payload === "[DONE]") return { kind: "done" };
  if (!payload) return { kind: "skip" };
  let json: ProviderPayload;
  try {
    json = JSON.parse(payload) as ProviderPayload;
  } catch {
    throw new ProviderError("provider sent a malformed stream event");
  }
  if (json.error !== undefined && json.error !== null)
    throw new ProviderError("provider sent an error event");
  const content = json.choices?.[0]?.delta?.content;
  return typeof content === "string" ? { kind: "text", text: content } : { kind: "skip" };
}

/** The bearer token and the traveler's question only ever travel over HTTPS. */
function endpointOf(baseUrl: string): string {
  let url: URL;
  try {
    url = new URL(`${baseUrl.replace(/\/$/, "")}/chat/completions`);
  } catch {
    throw new ProviderError("provider endpoint is not a valid URL");
  }
  if (url.protocol !== "https:") throw new ProviderError("provider endpoint must use https");
  return url.toString();
}

export async function* streamCompletion(
  o: LiveOptions,
  system: string,
  user: string,
): AsyncGenerator<string> {
  const endpoint = endpointOf(o.baseUrl);
  const res = await o.fetch(endpoint, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${o.apiKey}` },
    body: JSON.stringify({
      model: o.model,
      stream: true,
      messages: [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
    }),
    // A redirect would resend the bearer token to a host nobody checked.
    redirect: "error",
    signal: o.signal
      ? AbortSignal.any([AbortSignal.timeout(o.timeoutMs), o.signal])
      : AbortSignal.timeout(o.timeoutMs),
  });
  if (!res.ok) {
    // Close the body we will not read; the HTTP error is what the caller sees, even if this fails.
    await res.body?.cancel().catch(() => undefined);
    throw new ProviderError(`provider status ${res.status}`);
  }
  if (!res.body) throw new ProviderError(`provider status ${res.status}`);
  yield* readStream(res.body);
}

async function* readStream(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let rawBytes = 0;
  let total = 0;
  let atEof = false;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      rawBytes += value?.byteLength ?? 0;
      if (rawBytes > MAX_RAW_BYTES) throw new ProviderError("provider response too large");
      buffer += decoder.decode(value, { stream: !done });
      const lines = buffer.split("\n");
      buffer = done ? "" : (lines.pop() ?? "");
      for (const line of lines) {
        const event = eventOf(line.trim());
        if (event.kind === "done") return;
        if (event.kind !== "text" || !event.text) continue;
        total += event.text.length;
        if (total > MAX_STREAM_CHARS) throw new ProviderError("provider response too large");
        yield event.text;
      }
      if (done) {
        atEof = true;
        // Without the completion marker the program may be a cut-off prefix that still parses.
        throw new ProviderError("provider stream ended early");
      }
    }
  } finally {
    // Stopping before EOF (caller break, error, oversize, completion marker) closes the upstream stream.
    if (!atEof) await reader.cancel().catch(() => undefined);
  }
}
