"use client";

import "../lib/openui/privateRenderer";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { Renderer, type ActionEvent } from "@openuidev/react-lang";
import {
  ACTION_NAMES,
  type AskEvent,
  type AskFacts,
  type AskActionName,
  type AskMode,
} from "@layover/shared/openui";
import { AskFactsContext, askLibrary } from "../lib/openui/library";
import { askStream } from "../lib/askStream";
import { ApiError } from "../lib/api";
import { Caption, Card, StatusChip } from "./ui";

/** The four demo questions; any other question works too. */
export const ASK_SUGGESTIONS = [
  "My flight is cancelled tonight",
  "Should I take this voucher?",
  "Where can I stay near the airport?",
  "Draft my claim",
] as const;

type Done = Extract<AskEvent, { event: "done" }>["data"];

const FALLBACK_LABEL: Record<NonNullable<Done["fallback"]>, string> = {
  provider_unavailable: "model unavailable",
  invalid_output: "model output rejected",
};

/** Strips a code fence the model may open with, so the streaming preview can still parse. */
const unfence = (text: string) => text.replace(/^\s*```[^\n]*\n?/, "").replace(/```\s*$/, "");

function modeLabel(done: Done | null) {
  if (!done) return { kind: "watching" as const, text: "Streaming…" };
  if (done.mode === "live")
    return { kind: "protected" as const, text: "Generated live · every figure from Layover" };
  const why = done.fallback ? ` (${FALLBACK_LABEL[done.fallback]})` : " · no model";
  return { kind: "simulated" as const, text: `Replay layout${why} · every figure from Layover` };
}

/** Narrows a renderer event to one of the two navigation actions with its single id; anything else is dropped. */
function toAction(event: ActionEvent): { name: AskActionName; id: string } | null {
  const name = (ACTION_NAMES as readonly string[]).includes(event.type)
    ? (event.type as AskActionName)
    : null;
  const params = (event.params ?? {}) as Record<string, unknown>;
  const id = name === "OpenTonight" ? params.hotelId : params.claimId;
  return name && typeof id === "string" ? { name, id } : null;
}

export function AskBar({ tripId }: { tripId: string }) {
  const router = useRouter();
  const [question, setQuestion] = useState("");
  const [asked, setAsked] = useState<string | null>(null);
  const [facts, setFacts] = useState<AskFacts | null>(null);
  const [mode, setMode] = useState<AskMode | null>(null);
  const [preview, setPreview] = useState("");
  const [done, setDone] = useState<Done | null>(null);
  const [error, setError] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);

  useEffect(() => () => abort.current?.abort(), []);

  async function ask(q: string) {
    const text = q.trim();
    if (!text) return;
    abort.current?.abort();
    const controller = new AbortController();
    abort.current = controller;
    setAsked(text);
    setFacts(null);
    setMode(null);
    setPreview("");
    setDone(null);
    setError(null);
    let gotDone = false;
    try {
      await askStream(
        tripId,
        text,
        {
          onEvent: (e) => {
            if (e.event === "facts") {
              setFacts(e.data.facts);
              setMode(e.data.mode);
            } else if (e.event === "delta") setPreview((p) => p + e.data.text);
            else {
              gotDone = true;
              setDone(e.data);
            }
          },
        },
        controller.signal,
      );
      // A stream that closes without its final event (server stopped, proxy cut it) must not hang the bar.
      if (!gotDone && !controller.signal.aborted) setError("The answer was cut off. Try again.");
    } catch (e) {
      if (controller.signal.aborted) return;
      setError(
        e instanceof ApiError && e.status === 429
          ? "Too many questions. Wait a minute and ask again."
          : "Couldn't reach Layover. Try again.",
      );
    }
  }

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    void ask(question);
  }

  function onAction(event: ActionEvent) {
    // Actions work only on the final, validated program, and they only navigate.
    const action = done ? toAction(event) : null;
    if (!action) return;
    if (action.name === "OpenClaim") {
      router.push(`/trips/${tripId}/claim`);
      return;
    }
    const card = document.getElementById("tonight");
    card?.scrollIntoView({ behavior: "smooth", block: "center" });
    card?.focus({ preventScroll: true });
  }

  const streaming = asked !== null && done === null && error === null;
  // Live deltas are unvalidated model text, so only replay (code-built) deltas render before done.
  const program = done ? done.program : mode === "replay" ? unfence(preview) : "";
  const label = modeLabel(done);

  return (
    <Card aria-label="Ask Layover" className="mb-6">
      <Caption>Ask Layover · OpenUI picks the screen, Layover supplies every fact</Caption>
      <form className="mt-2 flex flex-wrap gap-2" onSubmit={onSubmit}>
        <label htmlFor="ask-question" className="sr-only">
          Ask about your trip
        </label>
        <input
          id="ask-question"
          className="input min-w-[240px] flex-1"
          placeholder="Ask about your flight, a voucher, a hotel or your claim"
          maxLength={500}
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
        />
        <button className="btn btn-primary" type="submit" disabled={!question.trim() || streaming}>
          Ask
        </button>
      </form>
      <div className="mt-3 flex flex-wrap gap-2" aria-label="Example questions">
        {ASK_SUGGESTIONS.map((s) => (
          <button
            key={s}
            type="button"
            className="rounded-pill border border-line-warm bg-white px-3 py-1 text-[14px] text-ink-2 hover:border-olive-600"
            disabled={streaming}
            onClick={() => {
              setQuestion(s);
              void ask(s);
            }}
          >
            {s}
          </button>
        ))}
      </div>
      {error && (
        <p role="alert" className="mt-3 text-danger">
          {error}
        </p>
      )}
      {asked && !error && (
        <div className="mt-4 grid gap-3" aria-live="polite" aria-busy={streaming}>
          <p className="flex flex-wrap items-center gap-2">
            <span className="t-small text-muted">You asked: “{asked}”</span>
            <StatusChip kind={label.kind}>{label.text}</StatusChip>
          </p>
          <div data-testid="ask-answer">
            <AskFactsContext.Provider value={facts}>
              {streaming && !program && <p className="t-small text-muted">Building your answer…</p>}
              {facts && program && (
                <Renderer
                  response={program}
                  library={askLibrary}
                  isStreaming={streaming}
                  onAction={onAction}
                />
              )}
            </AskFactsContext.Provider>
          </div>
          {done && (
            <details className="t-small text-muted">
              <summary className="cursor-pointer">View OpenUI Lang</summary>
              <pre
                data-testid="openui-source"
                className="mono mt-2 overflow-auto whitespace-pre-wrap rounded-input bg-paper-2 p-3"
              >
                {done.program}
              </pre>
            </details>
          )}
        </div>
      )}
    </Card>
  );
}
