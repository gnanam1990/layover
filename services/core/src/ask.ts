import { createHash } from "node:crypto";
import type { Hono } from "hono";
import { streamSSE, type SSEStreamingApi } from "hono/streaming";
import { z } from "zod";
import type { AskFacts, AskFallback, AskMode } from "@layover/shared/openui";
import type { Services } from "./services";
import { buildAskFacts } from "./ask/facts";
import { streamCompletion } from "./ask/live";
import {
  classifyIntent,
  extractProgram,
  modelInput,
  replayProgram,
  systemPrompt,
  validateProgram,
  type Intent,
} from "./ask/program";

/*
 * POST /trips/:id/ask — "Ask Layover". Streams server-sent events:
 *   facts  { facts, digest }   every figure the answer may show, computed by existing code
 *   delta  { text }            pieces of the OpenUI Lang program as they arrive
 *   done   { mode, intent, program, fallback?, errors? }   the validated program to render
 * Live mode asks Thesys to pick and order components. Replay mode (no key) streams the code-built
 * program. A provider failure or an invalid program falls back to the code-built program, labelled.
 */

const AskBody = z.object({ question: z.string().trim().min(1).max(500) });
const MINUTE_MS = 60_000;

export interface AskDeps {
  /** Provider fetch; tests pass a fake. */
  fetch?: typeof fetch;
}

interface Done {
  mode: AskMode;
  intent: Intent;
  program: string;
  fallback?: AskFallback;
  errors?: string[];
}

const digestOf = (facts: AskFacts) => createHash("sha256").update(JSON.stringify(facts)).digest("hex");

/** Splits a program into lines (newlines kept) so the screen streams in statement by statement. */
const pieces = (program: string) => program.split(/(?<=\n)/);

interface RateLimiter {
  /** Takes one slot for `key`; false when the minute's slots are used up. */
  take(key: string): boolean;
  /** Gives back the newest slot, for work that was reserved but never started. */
  giveBack(key: string): void;
}

function rateLimiter(perMinute: number): RateLimiter {
  const hits = new Map<string, number[]>();
  return {
    take(key) {
      const now = Date.now();
      const recent = (hits.get(key) ?? []).filter((t) => now - t < MINUTE_MS);
      if (recent.length >= perMinute) return false;
      hits.set(key, [...recent, now]);
      return true;
    },
    giveBack(key) {
      hits.set(key, (hits.get(key) ?? []).slice(0, -1));
    },
  };
}

async function streamReplay(stream: SSEStreamingApi, program: string, delayMs: number) {
  for (const text of pieces(program)) {
    if (stream.aborted) return;
    await stream.writeSSE({ event: "delta", data: JSON.stringify({ text }) });
    if (delayMs > 0) await stream.sleep(delayMs);
  }
}

/** Streams the model's pieces through, then validates the whole program against the facts. */
async function streamLive(
  stream: SSEStreamingApi,
  s: Services,
  deps: AskDeps,
  question: string,
  intent: Intent,
  facts: AskFacts,
  signal: AbortSignal,
): Promise<Done> {
  const fallback = replayProgram(intent, facts);
  let text = "";
  try {
    const live = streamCompletion(
      {
        baseUrl: s.cfg.modelBaseUrl,
        model: s.cfg.modelName,
        apiKey: s.cfg.thesysApiKey ?? "",
        timeoutMs: s.cfg.modelTimeoutMs,
        fetch: deps.fetch ?? fetch,
        signal,
      },
      systemPrompt(),
      modelInput(question, intent, facts),
    );
    for await (const piece of live) {
      if (stream.aborted) break;
      text += piece;
      await stream.writeSSE({ event: "delta", data: JSON.stringify({ text: piece }) });
    }
  } catch (e) {
    console.error("[ask] provider failed:", e instanceof Error ? e.message : "unknown");
    return { mode: "replay", intent, program: fallback, fallback: "provider_unavailable" };
  }
  const program = extractProgram(text);
  const check = validateProgram(program, facts);
  return check.ok
    ? { mode: "live", intent, program }
    : { mode: "replay", intent, program: fallback, fallback: "invalid_output", errors: [...check.errors] };
}

/** Every live provider call shares one budget, whichever trip asks (the per-trip limit alone does not cap it). */
const ALL_TRIPS = "*";

export function mountAsk(app: Hono, s: Services, deps: AskDeps = {}) {
  const allow = rateLimiter(s.cfg.askPerMinute);
  const allowLive = rateLimiter(s.cfg.askLivePerMinute);
  const liveConfigured = s.cfg.askMode === "live" && !!s.cfg.thesysApiKey && !!s.cfg.modelName;

  app.post("/trips/:id/ask", async (c) => {
    const id = c.req.param("id");
    const { question } = AskBody.parse(await c.req.json().catch(() => ({})));
    if (!s.trips.get(id)) return c.json({ error: "not_found" }, 404);
    if (!allow.take(id))
      return c.json({ error: "rate_limited", hint: "Too many questions. Wait a minute." }, 429);
    const facts = await buildAskFacts(s, id, { signal: c.req.raw.signal });
    if (!facts) return c.json({ error: "not_found" }, 404);
    const intent = classifyIntent(question);
    const digest = digestOf(facts);
    const capped = liveConfigured && !allowLive.take(ALL_TRIPS);
    const live = liveConfigured && !capped;
    c.header("X-Facts-Digest", digest);
    c.header("X-Mode", live ? "live" : "replay");
    return streamSSE(c, async (stream) => {
      // Registered before the first write: a traveler who leaves during it must not start a provider call.
      const upstream = new AbortController();
      stream.onAbort(() => upstream.abort());
      const mode = live ? "live" : "replay";
      await stream.writeSSE({ event: "facts", data: JSON.stringify({ facts, digest, mode }) });
      if (stream.aborted || upstream.signal.aborted) {
        // No provider call will start, so the shared live slot goes back for the next traveler.
        if (live) allowLive.giveBack(ALL_TRIPS);
        return;
      }
      let done: Done;
      if (live) {
        done = await streamLive(stream, s, deps, question, intent, facts, upstream.signal);
      } else {
        const program = replayProgram(intent, facts);
        done = capped
          ? { mode: "replay", intent, program, fallback: "provider_unavailable" }
          : { mode: "replay", intent, program };
        await streamReplay(stream, done.program, s.cfg.askDelayMs);
      }
      if (!stream.aborted) await stream.writeSSE({ event: "done", data: JSON.stringify(done) });
    });
  });
}
