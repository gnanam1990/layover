import { describe, expect, test } from "bun:test";
import { createMerchantApp } from "@layover/mocks";
import { MockState } from "@layover/mocks/state";
import { SimulatedFacilitator } from "@layover/mocks/sim-facilitator";
import type { AskFacts } from "@layover/shared/openui";
import { createApp } from "../src/app";
import { openDb } from "../src/db";
import { buildAskFacts } from "../src/ask/facts";
import { classifyIntent, replayProgram, systemPrompt, validateProgram } from "../src/ask/program";
import { streamCompletion } from "../src/ask/live";
import { rankOptions } from "../src/rescue/options";
import { fixedClock } from "./helpers";
import type { ChainVerifier } from "../src/chain/verify";
import { loadConfig, type Config } from "../src/config";

const TOKEN = "t0k";
const ORIGIN = "https://merchant.test";
const TRIP = "trip_demo";

function setup(opts: { cfg?: Partial<Config>; askFetch?: typeof fetch } = {}) {
  const merchant = createMerchantApp({
    state: new MockState(),
    facilitator: new SimulatedFacilitator(),
    network: "testnet",
    payTo: "0x1111111111111111111111111111111111111111",
    priceScale: 100,
    demoMode: true,
    adminToken: "adm1n",
    publicUrl: ORIGIN,
    refundSender: { send: async () => `0x${"cd".repeat(32)}` },
  });
  const merchantFetch = ((u: string | URL | Request, i?: RequestInit) =>
    merchant.request(String(u), i)) as typeof fetch;
  const chain: ChainVerifier = {
    verifyPayment: async () => true,
    verifyRefund: async () => true,
    explorerTx: (tx) => `https://testnet.kitescan.ai/tx/${tx}`,
  };
  const app = createApp({
    cfg: { merchantUrl: ORIGIN, ...opts.cfg },
    db: openDb(":memory:"),
    clock: fixedClock("2026-12-20T19:30:00Z"),
    merchantFetch,
    chain,
    localToken: TOKEN,
    ...(opts.askFetch && { askFetch: opts.askFetch }),
  });
  const post = (path: string, body: unknown = {}, token = TOKEN) =>
    app.request(path, {
      method: "POST",
      headers: { "content-type": "application/json", "x-layover-token": token },
      body: JSON.stringify(body),
    });
  const get = async <T>(path: string) => (await (await app.request(path)).json()) as T;
  return { app, post, get };
}

type Ctx = ReturnType<typeof setup>;

async function seed(c: Ctx) {
  await c.post("/demo/seed");
}

/** Act 2 through the API: protect, approve, cancel the flight, let the detector and rescue run. */
async function cancelled(c: Ctx) {
  await seed(c);
  await c.post(`/trips/${TRIP}/protect`, {});
  await c.post("/demo/approve", { tripId: TRIP });
  for (
    let i = 0;
    i < 50 && (await c.get<{ session: { status: string } }>(`/trips/${TRIP}`)).session.status !== "active";
    i++
  ) {
    await new Promise((r) => setTimeout(r, 10));
  }
  await c.post("/demo/flight", {
    id: "LH761-2026-12-20",
    state: "cancelled",
    reasonClass: "technical",
    noticeText: "LH761 cancelled. Voucher available.",
  });
  await c.post("/demo/tick");
}

const facts = (c: Ctx) => buildAskFacts(c.app.services, TRIP) as Promise<AskFacts>;

interface Sse {
  event: string;
  data: Record<string, unknown>;
}

function parseSse(text: string): Sse[] {
  return text
    .split("\n\n")
    .filter((b) => b.trim())
    .map((block) => {
      const lines = block.split("\n");
      const event =
        lines
          .find((l) => l.startsWith("event:"))
          ?.slice(6)
          .trim() ?? "message";
      const data = lines
        .filter((l) => l.startsWith("data:"))
        .map((l) => l.slice(5).replace(/^ /, ""))
        .join("\n");
      return { event, data: JSON.parse(data) as Record<string, unknown> };
    });
}

async function ask(c: Ctx, question: string) {
  const res = await c.post(`/trips/${TRIP}/ask`, { question });
  return { res, events: parseSse(await res.text()) };
}

/** An OpenAI-compatible streaming reply, the way Thesys sends one. */
function fakeProvider(content: string, seen: { body?: Record<string, unknown>; auth?: string } = {}) {
  return (async (_url: string | URL | Request, init?: RequestInit) => {
    seen.body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    seen.auth = new Headers(init?.headers).get("authorization") ?? "";
    const pieces = content.match(/[\s\S]{1,40}/g) ?? [];
    const sse =
      pieces.map((p) => `data: ${JSON.stringify({ choices: [{ delta: { content: p } }] })}\n\n`).join("") +
      "data: [DONE]\n\n";
    return new Response(sse, { status: 200, headers: { "content-type": "text/event-stream" } });
  }) as unknown as typeof fetch;
}

const LIVE = { thesysApiKey: "test-key", modelName: "test/model", askMode: "live" as const };

describe("ask facts (query tools over the existing code)", () => {
  test("after a cancellation the facts match what GET /trips/:id and the timeline show", async () => {
    const c = setup();
    await cancelled(c);
    const f = await facts(c);
    const detail = await c.get<{
      rights: { assessment: unknown };
      spent: { amountMinor: string };
      session: { requestId: string };
      claim: { pack: { letter: unknown; receipts: unknown[] } };
    }>(`/trips/${TRIP}`);
    const tl = await c.get<{ type: string; title: string; detail?: string }[]>(`/trips/${TRIP}/timeline`);
    const vw = tl.find((e) => e.type === "voucher_warning")!;
    const booked = tl.find((e) => e.type === "rescue_booked")!;

    expect(f.flight).toMatchObject({ id: "LH761-2026-12-20", code: "LH761", state: "cancelled" });
    expect(f.rights).toEqual(detail.rights.assessment as never);
    expect(f.warning).toEqual({ id: "voucher", text: vw.title, detail: vw.detail ?? "" });
    expect(f.budget!.spent).toEqual(detail.spent as never);
    expect(f.budget!.session.requestId).toBe(detail.session.requestId);
    expect(f.claim!.letter).toEqual(detail.claim.pack.letter as never);
    expect(f.claim!.receipts).toHaveLength(detail.claim.pack.receipts.length);
    expect(f.tonight).toMatchObject({ origin: "FRA", night: "2026-12-20", booked: booked.title });
  });

  test("hotels are the rescue ranking of the merchant's offers near the origin airport", async () => {
    const c = setup();
    await cancelled(c);
    const f = await facts(c);
    const offers = await c.app.services.merchant.hotelsNear("FRA", "2026-12-20", "2026-12-21");
    const ranked = rankOptions(offers);
    expect(f.hotels.map((h) => h.id)).toEqual(ranked.map((o) => o.hotelId));
    expect(f.hotels.map((h) => h.price)).toEqual(ranked.map((o) => o.price));
    expect(f.hotels.every((h) => h.refundable)).toBe(true);
  });

  test("evidence lists what the applying packs ask for and marks the receipts Layover holds", async () => {
    const c = setup();
    await cancelled(c);
    const f = await facts(c);
    const needed = [...new Set(f.rights!.packs.flatMap((p) => p.evidenceNeeded))];
    expect(f.evidence!.items.map((i) => i.text)).toEqual(needed);
    expect(f.evidence!.items.find((i) => /receipt/i.test(i.text))!.held).toBe(true);
  });

  test("before any disruption there are no rights, warning, claim or budget", async () => {
    const c = setup();
    await seed(c);
    const f = await facts(c);
    expect(f.flight!.state).toBe("scheduled");
    expect([f.rights, f.warning, f.claim, f.evidence, f.budget]).toEqual([null, null, null, null, null]);
    expect(f.hotels.length).toBeGreaterThan(0);
  });

  test("an unknown trip has no facts", async () => {
    const c = setup();
    expect(await buildAskFacts(c.app.services, "nope")).toBeNull();
  });
});

describe("intent and the code-built (replay) programs", () => {
  test("each demo question maps to its own intent", () => {
    expect(classifyIntent("My flight is cancelled tonight")).toBe("disruption");
    expect(classifyIntent("Should I take this voucher?")).toBe("voucher");
    expect(classifyIntent("Where can I stay near the airport?")).toBe("hotel");
    expect(classifyIntent("Draft my claim")).toBe("claim");
    expect(classifyIntent("How much of my budget is left?")).toBe("budget");
    expect(classifyIntent("hello")).toBe("overview");
  });

  test("the four demo questions get four different, valid screens", async () => {
    const c = setup();
    await cancelled(c);
    const f = await facts(c);
    const first = (program: string) => /\nmain = (\w+)\(/.exec(program)?.[1];
    const programs = (["disruption", "voucher", "hotel", "claim"] as const).map((i) => replayProgram(i, f));
    for (const p of programs) expect(validateProgram(p, f)).toEqual({ ok: true, errors: [] });
    expect(programs.map(first)).toEqual(["FlightStatusCard", "DoNotAccept", "HotelOptions", "ClaimDraft"]);
    expect(new Set(programs).size).toBe(4);
  });

  test("with no claim yet, the claim screen falls back to blocks that exist", async () => {
    const c = setup();
    await seed(c);
    const f = await facts(c);
    const p = replayProgram("claim", f);
    expect(p).not.toContain("ClaimDraft");
    expect(validateProgram(p, f).ok).toBe(true);
  });
});

describe("program validator (fails closed)", () => {
  const base = (blocks: string, defs: string) =>
    `root = Answer("Your options tonight", [${blocks}])\n${defs}`;

  test("accepts a model-style program that uses only known ids and actions", async () => {
    const c = setup();
    await cancelled(c);
    const f = await facts(c);
    const hotel = f.hotels[0]!.id;
    // Title and note are host sentences for these facts; the model only picks and orders them.
    const p = [
      'root = Answer("Places to stay near the airport", [n, w, r, h])',
      ...[
        'n = Note("Layover booked a refundable hotel for tonight inside your limits. Keep every receipt.", "warn")',
        'w = DoNotAccept("voucher")',
        'r = RightsCard(["eu261"])',
        `h = HotelOptions(["${hotel}"], @OpenTonight("${hotel}"))`,
      ],
    ].join("\n");
    expect(validateProgram(p, f)).toEqual({ ok: true, errors: [] });
  });

  test("rejects unknown ids, unknown components and actions that are not offered", async () => {
    const c = setup();
    await cancelled(c);
    const f = await facts(c);
    const hotel = f.hotels[0]!.id;
    const bad = [
      base("h", 'h = HotelOptions(["ritz-paris"])'),
      base("r", 'r = RightsCard(["us_dot"])'),
      base("w", 'w = DoNotAccept("upgrade")'),
      base("x", 'x = BookButton("claim")'),
      base("k", 'k = ClaimDraft("claim", @ToAssistant("file it for me"))'),
      base("k", 'k = ClaimDraft("claim", @OpenUrl("https://evil.example"))'),
      base("h", `h = HotelOptions(["${hotel}"], @OpenTonight("ritz-paris"))`),
      base("h", `h = HotelOptions(["${hotel}"], @OpenClaim("claim"))`),
    ];
    for (const p of bad) expect(validateProgram(p, f).ok).toBe(false);
  });

  test("rejects action step lists, queries, mutations and state, which the parser accepts", async () => {
    const c = setup();
    await cancelled(c);
    const f = await facts(c);
    const bad = [
      base("k", 'k = ClaimDraft("claim", [@OpenClaim("claim"), @OpenUrl("https://evil.example")])'),
      base("k", 'k = ClaimDraft("claim", [@OpenClaim("claim")])'),
      base("k", 'k = ClaimDraft("claim")\nq = Query("lookup", {}, [])'),
      base("k", 'k = ClaimDraft("claim")\nm = Mutation("file_claim", {})'),
      `$open = false\n${base("k", 'k = ClaimDraft("claim")')}`,
    ];
    for (const p of bad) expect(validateProgram(p, f).ok).toBe(false);
  });

  test("rejects figures, links and markup in model text, and oversized programs", async () => {
    const c = setup();
    await cancelled(c);
    const f = await facts(c);
    expect(validateProgram(base("n", 'n = Note("You get 600 euros.")'), f).ok).toBe(false);
    expect(validateProgram(base("n", 'n = Note("You get ६०० euros.")'), f).ok).toBe(false);
    expect(validateProgram(base("n", 'n = Note("See www.example.com now.")'), f).ok).toBe(false);
    expect(validateProgram(`root = Answer("Paid 96 dollars", [n])\nn = Note("Keep receipts.")`, f).ok).toBe(
      false,
    );
    expect(validateProgram(base("n", `n = Note("${"a".repeat(12_100)}")`), f).ok).toBe(false);
    expect(validateProgram("", f).ok).toBe(false);
  });

  test("a block whose facts do not exist is rejected", async () => {
    const c = setup();
    await seed(c);
    const f = await facts(c);
    expect(validateProgram(base("k", 'k = ClaimDraft("claim")'), f).ok).toBe(false);
    expect(validateProgram(base("s", 's = SpendMeter("budget")'), f).ok).toBe(false);
  });

  test("the system prompt lists the components and only the navigation actions", () => {
    const prompt = systemPrompt();
    expect(prompt).toContain("HotelOptions");
    expect(prompt).toContain("@OpenTonight");
    expect(prompt).toContain("@OpenClaim");
    expect(prompt).not.toMatch(/## Action — Button Behavior/);
  });
});

describe("POST /trips/:id/ask", () => {
  test("needs the local token, a known trip and a 1–500 character question", async () => {
    const c = setup();
    await seed(c);
    expect((await c.post(`/trips/${TRIP}/ask`, { question: "hi" }, "nope")).status).toBe(401);
    expect((await c.post(`/trips/nope/ask`, { question: "hi" })).status).toBe(404);
    expect((await c.post(`/trips/${TRIP}/ask`, { question: "" })).status).toBe(400);
    expect((await c.post(`/trips/${TRIP}/ask`, { question: "x".repeat(501) })).status).toBe(400);
  });

  test("replay mode (no key) streams facts, then the program in pieces, then done", async () => {
    const c = setup();
    await cancelled(c);
    const { res, events } = await ask(c, "Should I take this voucher?");
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    expect(events[0]!.event).toBe("facts");
    expect((events[0]!.data.digest as string).length).toBeGreaterThan(10);
    // The browser may show replay deltas as they arrive: they are code-built, not model text.
    expect(events[0]!.data.mode).toBe("replay");
    const deltas = events.filter((e) => e.event === "delta").map((e) => e.data.text as string);
    const done = events.at(-1)!;
    expect(done.event).toBe("done");
    expect(done.data).toMatchObject({ mode: "replay", intent: "voucher" });
    expect(done.data.fallback).toBeUndefined();
    expect(deltas.length).toBeGreaterThan(1);
    expect(deltas.join("")).toBe(done.data.program as string);
  });

  test("live mode streams the provider's program when it validates", async () => {
    const seen: { body?: Record<string, unknown>; auth?: string } = {};
    const program =
      'root = Answer("Keep your cash refund", [w, n])\nw = DoNotAccept("voucher")\nn = Note("A voucher can replace the cash you are owed. Ask for the refund in writing.", "warn")';
    const c = setup({ cfg: LIVE, askFetch: fakeProvider(program, seen) });
    await cancelled(c);
    const { events } = await ask(c, "Should I take this voucher?");
    // Live deltas are unvalidated model text: the browser waits for done before rendering them.
    expect(events[0]!.data.mode).toBe("live");
    const done = events.at(-1)!;
    expect(done.data).toMatchObject({ mode: "live", program });
    expect(seen.auth).toBe("Bearer test-key");
    expect(seen.body).toMatchObject({ model: "test/model", stream: true });
    const messages = seen.body!.messages as { role: string; content: string }[];
    expect(messages[0]!.content).toContain("HotelOptions");
    const user = messages[1]!.content;
    expect(user).toContain("<untrusted>Should I take this voucher?</untrusted>");
    // The model gets ids only: no traveler name, booking reference or amounts.
    expect(user).not.toContain("Priya");
    expect(user).not.toContain("LH7Q2K");
    expect(user).not.toMatch(/amountMinor|€|\$/);
  });

  test("an invalid live program falls back to the code-built program and says why", async () => {
    const bad = 'root = Answer("Book now", [b])\nb = HotelOptions(["ritz-paris"])';
    const c = setup({ cfg: LIVE, askFetch: fakeProvider(bad) });
    await cancelled(c);
    const { events } = await ask(c, "Where can I stay near the airport?");
    const done = events.at(-1)!.data;
    const f = await facts(c);
    expect(done).toMatchObject({ mode: "replay", fallback: "invalid_output", intent: "hotel" });
    expect(done.program).toBe(replayProgram("hotel", f));
    expect((done.errors as string[]).length).toBeGreaterThan(0);
  });

  test("a provider failure falls back to the code-built program", async () => {
    const down = (async () => new Response("busy", { status: 503 })) as unknown as typeof fetch;
    const c = setup({ cfg: LIVE, askFetch: down });
    await cancelled(c);
    const { events } = await ask(c, "Draft my claim");
    expect(events.at(-1)!.data).toMatchObject({
      mode: "replay",
      fallback: "provider_unavailable",
      intent: "claim",
    });
  });

  test("asks are rate limited per trip", async () => {
    const c = setup({ cfg: { askPerMinute: 2 } });
    await seed(c);
    expect((await c.post(`/trips/${TRIP}/ask`, { question: "hi" })).status).toBe(200);
    expect((await c.post(`/trips/${TRIP}/ask`, { question: "hi" })).status).toBe(200);
    expect((await c.post(`/trips/${TRIP}/ask`, { question: "hi" })).status).toBe(429);
  });
});

describe("live provider client", () => {
  const sse = (pieces: string[]) =>
    pieces.map((p) => `data: ${JSON.stringify({ choices: [{ delta: { content: p } }] })}\n\n`).join("");

  function provider(body: string, seen: { cancelled: boolean; signal?: AbortSignal }) {
    return (async (_url: RequestInfo | URL, init?: RequestInit) => {
      seen.signal = init?.signal ?? undefined;
      const bytes = new TextEncoder().encode(body);
      const stream = new ReadableStream<Uint8Array>({
        pull(ctrl) {
          ctrl.enqueue(bytes);
        },
        cancel() {
          seen.cancelled = true;
        },
      });
      return new Response(stream, { status: 200 });
    }) as typeof fetch;
  }

  const opts = (f: typeof fetch, signal?: AbortSignal) => ({
    baseUrl: "https://model.test/v1",
    model: "m",
    apiKey: "k",
    timeoutMs: 5_000,
    fetch: f,
    ...(signal && { signal }),
  });

  test("cancels the upstream body when the caller stops reading", async () => {
    const seen = { cancelled: false };
    for await (const piece of streamCompletion(opts(provider(sse(["a", "b"]), seen)), "s", "u")) {
      expect(piece).toBe("a");
      break;
    }
    expect(seen.cancelled).toBe(true);
  });

  test("aborts the upstream request when the caller's signal aborts", async () => {
    const seen: { cancelled: boolean; signal?: AbortSignal } = { cancelled: false };
    const controller = new AbortController();
    const gen = streamCompletion(opts(provider(sse(["a"]), seen), controller.signal), "s", "u");
    await gen.next();
    controller.abort();
    expect(seen.signal?.aborted).toBe(true);
    await gen.return(undefined);
  });
});

// ---------------- review findings on PR #24 ----------------

/** A provider body sent once, then closed; records whether the reader cancelled it. */
function onceBody(body: string, seen: { cancelled: boolean }) {
  const bytes = new TextEncoder().encode(body);
  return new ReadableStream<Uint8Array>({
    start(ctrl) {
      ctrl.enqueue(bytes);
      ctrl.close();
    },
    cancel() {
      seen.cancelled = true;
    },
  });
}

const liveOpts = (f: typeof fetch, baseUrl = "https://model.test/v1") => ({
  baseUrl,
  model: "m",
  apiKey: "k",
  timeoutMs: 5_000,
  fetch: f,
});

const deltaEvents = (pieces: string[]) =>
  pieces.map((p) => `data: ${JSON.stringify({ choices: [{ delta: { content: p } }] })}\n\n`).join("");

async function drain(gen: AsyncGenerator<string>) {
  const out: string[] = [];
  for await (const piece of gen) out.push(piece);
  return out;
}

const SECOND_FLIGHT = "LH762-2026-12-21";

describe("review: facts match the flight and the page", () => {
  test("rights, warning and evidence belong to the flight shown, never to another flight", async () => {
    const c = setup();
    await cancelled(c);
    const s = c.app.services;
    s.trips.update(TRIP, (t) => ({
      ...t,
      flights: [
        ...t.flights,
        { ...t.flights[0]!, id: SECOND_FLIGHT, number: "762", schedDepUtc: "2026-12-21T19:00:00Z" },
      ],
    }));
    s.timeline.append({
      tripId: TRIP,
      type: "disruption",
      title: "LH762 delayed",
      data: { flightId: SECOND_FLIGHT },
    });
    const f = await facts(c);
    expect(f.flight!.id).toBe(SECOND_FLIGHT);
    expect([f.rights, f.warning, f.evidence]).toEqual([null, null, null]);
  });

  test("a hotel lookup that never answers does not hold up the answer", async () => {
    const c = setup();
    await seed(c);
    c.app.services.merchant.hotelsNear = () => new Promise(() => undefined);
    const result = await Promise.race([
      buildAskFacts(c.app.services, TRIP, { hotelTimeoutMs: 20 }),
      new Promise<"hung">((r) => setTimeout(() => r("hung"), 1_000)),
    ]);
    expect(result).not.toBe("hung");
    expect((result as AskFacts).hotels).toEqual([]);
  });

  test("the session limit and the spend are read together, not across the hotel lookup", async () => {
    const c = setup();
    await cancelled(c);
    const s = c.app.services;
    const order: string[] = [];
    const current = s.sessions.current.bind(s.sessions);
    const spentTotal = s.sessions.spentTotal.bind(s.sessions);
    const hotelsNear = s.merchant.hotelsNear.bind(s.merchant);
    s.sessions.current = (id) => (order.push("session"), current(id));
    s.sessions.spentTotal = (id) => (order.push("spent"), spentTotal(id));
    s.merchant.hotelsNear = async (...a) => {
      const offers = await hotelsNear(...a);
      order.push("hotels");
      return offers;
    };
    await facts(c);
    expect(order.lastIndexOf("spent")).toBeLessThan(order.indexOf("hotels"));
    expect(order.lastIndexOf("session")).toBeLessThan(order.indexOf("hotels"));
  });

  test("one rate per hotel: room classes of the same hotel are not listed twice", async () => {
    const c = setup();
    await cancelled(c);
    const s = c.app.services;
    const real = await s.merchant.hotelsNear("FRA", "2026-12-20", "2026-12-21");
    const first = rankOptions(real)[0]!;
    const twin = real.find((o) => o.hotelId === first.hotelId)!;
    s.merchant.hotelsNear = async () => [...real, { ...twin, roomClass: "superior" }];
    const f = await facts(c);
    const ids = f.hotels.map((h) => h.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(validateProgram(replayProgram("hotel", f), f)).toEqual({ ok: true, errors: [] });
  });

  test("an unprotected trip has no Tonight card, so Ask offers no way to it", async () => {
    const c = setup();
    await seed(c);
    await c.post("/demo/flight", { id: "LH761-2026-12-20", state: "cancelled", reasonClass: "technical" });
    await c.post("/demo/tick");
    const f = await facts(c);
    expect(f.flight!.state).toBe("cancelled");
    expect(f.tonight!.card).toBe(false);
    expect(replayProgram("hotel", f)).not.toContain("@OpenTonight");
  });
});

describe("review: code-built copy tells the truth", () => {
  test("a flight running thirty minutes late is not 'on schedule'", async () => {
    const c = setup();
    await seed(c);
    const f = await facts(c);
    const late: AskFacts = { ...f, flight: { ...f.flight!, state: "delayed", depDelayMin: 30 } };
    const p = replayProgram("disruption", late);
    expect(p).not.toContain("on schedule");
    expect(p).toContain("late");
    expect(validateProgram(p, late).ok).toBe(true);
  });

  test("with no flight the status answer says no status is available", async () => {
    const c = setup();
    await seed(c);
    const f = await facts(c);
    const none: AskFacts = { ...f, flight: null };
    const p = replayProgram("disruption", none);
    expect(p).not.toContain("on schedule");
    expect(p).toContain("No flight status");
    expect(validateProgram(p, none).ok).toBe(true);
  });

  test("travelers are told to confirm only when a hotel is waiting for them", async () => {
    const c = setup();
    await cancelled(c);
    const f = await facts(c);
    const t = f.tonight!;
    const waiting: AskFacts = { ...f, tonight: { ...t, booked: null, pendingHotelId: f.hotels[0]!.id } };
    const nothing: AskFacts = { ...f, tonight: { ...t, booked: null, pendingHotelId: null } };
    expect(replayProgram("hotel", waiting)).toContain("Confirm");
    expect(replayProgram("hotel", nothing)).not.toContain("Confirm");
  });
});

describe("review: model text cannot make claims", () => {
  const program = (title: string, note: string, tone = "warn") =>
    `root = Answer(${JSON.stringify(title)}, [w, n])\nw = DoNotAccept("voucher")\nn = Note(${JSON.stringify(note)}, ${JSON.stringify(tone)})`;

  test("an amount spelled out in words is rejected in a note and in a title", async () => {
    const c = setup();
    await cancelled(c);
    const f = await facts(c);
    const host = "A voucher can replace the cash you are owed. Ask for the refund in writing.";
    expect(validateProgram(program("Keep your cash refund", "You are owed six hundred euros."), f).ok).toBe(
      false,
    );
    expect(validateProgram(program("You are owed six hundred euros", host), f).ok).toBe(false);
  });

  test("the host's own sentences for these facts are accepted, with their own tone", async () => {
    const c = setup();
    await cancelled(c);
    const f = await facts(c);
    const host = "A voucher can replace the cash you are owed. Ask for the refund in writing.";
    expect(validateProgram(program("Keep your cash refund", host), f)).toEqual({ ok: true, errors: [] });
    expect(validateProgram(program("Keep your cash refund", host, "ok"), f).ok).toBe(false);
  });

  test("a sentence that is false for these facts is rejected", async () => {
    const c = setup();
    await seed(c);
    const f = await facts(c);
    const booked = "Layover booked a refundable hotel for tonight inside your limits. Keep every receipt.";
    const p = `root = Answer("Your flight right now", [k, n])\nk = FlightStatusCard(${JSON.stringify(f.flight!.id)})\nn = Note(${JSON.stringify(booked)}, "warn")`;
    expect(validateProgram(p, f).ok).toBe(false);
  });

  test("the model is given the allowed sentences to choose from", async () => {
    const c = setup();
    await cancelled(c);
    const seen: { body?: Record<string, unknown> } = {};
    const prov = fakeProvider(
      'root = Answer("Keep your cash refund", [w])\nw = DoNotAccept("voucher")',
      seen,
    );
    const live = setup({ cfg: LIVE, askFetch: prov });
    await cancelled(live);
    await ask(live, "Should I take this voucher?");
    const user = (seen.body!.messages as { content: string }[])[1]!.content;
    expect(user).toContain("Keep your cash refund");
    expect(user).toContain("Ask for the refund in writing.");
  });
});

describe("review: the live provider client is bounded and strict", () => {
  test("refuses a non-HTTPS endpoint before sending the key, and never follows redirects", async () => {
    let calls = 0;
    let redirect: RequestRedirect | undefined;
    const f = (async (_u: RequestInfo | URL, init?: RequestInit) => {
      calls++;
      redirect = init?.redirect;
      return new Response(onceBody(deltaEvents(["a"]) + "data: [DONE]\n\n", { cancelled: false }));
    }) as typeof fetch;
    await expect(drain(streamCompletion(liveOpts(f, "http://model.test/v1"), "s", "u"))).rejects.toThrow(
      /https/i,
    );
    expect(calls).toBe(0);
    expect(await drain(streamCompletion(liveOpts(f), "s", "u"))).toEqual(["a"]);
    expect(redirect).toBe("error");
  });

  test("cancels a rejected response body and keeps the HTTP error", async () => {
    const seen = { cancelled: false };
    const f = (async () => new Response(onceBody("busy", seen), { status: 503 })) as unknown as typeof fetch;
    await expect(drain(streamCompletion(liveOpts(f), "s", "u"))).rejects.toThrow("provider status 503");
    expect(seen.cancelled).toBe(true);
  });

  test("caps raw provider bytes, even one huge line with no newline", async () => {
    const seen = { cancelled: false };
    let pulls = 0;
    const chunk = new TextEncoder().encode("x".repeat(64 * 1024));
    const body = new ReadableStream<Uint8Array>({
      pull(ctrl) {
        if (++pulls > 64) return ctrl.close();
        ctrl.enqueue(chunk);
      },
      cancel() {
        seen.cancelled = true;
      },
    });
    const f = (async () => new Response(body)) as unknown as typeof fetch;
    await expect(drain(streamCompletion(liveOpts(f), "s", "u"))).rejects.toThrow("too large");
    expect(seen.cancelled).toBe(true);
    expect(pulls).toBeLessThan(64);
  });

  test("an error event after a valid prefix is a failure, not a short program", async () => {
    const body =
      deltaEvents(["root = "]) + `data: ${JSON.stringify({ error: { message: "overloaded" } })}\n\n`;
    const f = (async () => new Response(onceBody(body, { cancelled: false }))) as unknown as typeof fetch;
    await expect(drain(streamCompletion(liveOpts(f), "s", "u"))).rejects.toThrow(/error/i);
  });

  test("a stream that ends without the completion marker is a failure", async () => {
    const f = (async () =>
      new Response(onceBody(deltaEvents(["root = "]), { cancelled: false }))) as unknown as typeof fetch;
    await expect(drain(streamCompletion(liveOpts(f), "s", "u"))).rejects.toThrow(/ended early/i);
  });

  test("stops reading at the completion marker", async () => {
    const seen = { cancelled: false };
    let pulls = 0;
    const first = new TextEncoder().encode(deltaEvents(["a"]) + "data: [DONE]\n\n");
    const body = new ReadableStream<Uint8Array>({
      pull(ctrl) {
        pulls++;
        ctrl.enqueue(pulls === 1 ? first : new TextEncoder().encode(deltaEvents(["more"])));
      },
      cancel() {
        seen.cancelled = true;
      },
    });
    const f = (async () => new Response(body)) as unknown as typeof fetch;
    expect(await drain(streamCompletion(liveOpts(f), "s", "u"))).toEqual(["a"]);
    expect(seen.cancelled).toBe(true);
  });
});

describe("review: the Ask route spends provider quota carefully", () => {
  test("a traveler who leaves before the facts arrive never starts the provider request", async () => {
    let calls = 0;
    const prov = fakeProvider('root = Answer("Keep your cash refund", [w])\nw = DoNotAccept("voucher")');
    const counting = (async (...a: Parameters<typeof fetch>) => {
      calls++;
      return prov(...a);
    }) as typeof fetch;
    const c = setup({ cfg: LIVE, askFetch: counting });
    await cancelled(c);
    const res = await c.post(`/trips/${TRIP}/ask`, { question: "Should I take this voucher?" });
    await res.body!.cancel();
    await new Promise((r) => setTimeout(r, 50));
    expect(calls).toBe(0);
  });

  test("live provider calls are capped across all trips; past the cap Ask answers in replay", async () => {
    let calls = 0;
    const prov = fakeProvider('root = Answer("Keep your cash refund", [w])\nw = DoNotAccept("voucher")');
    const counting = (async (...a: Parameters<typeof fetch>) => {
      calls++;
      return prov(...a);
    }) as typeof fetch;
    const c = setup({ cfg: { ...LIVE, askLivePerMinute: 1 }, askFetch: counting });
    await cancelled(c);
    const first = await ask(c, "Should I take this voucher?");
    const second = await ask(c, "Should I take this voucher?");
    expect(first.events.at(-1)!.data).toMatchObject({ mode: "live" });
    expect(second.events.at(-1)!.data).toMatchObject({ mode: "replay", fallback: "provider_unavailable" });
    expect(calls).toBe(1);
  });
});

describe("review: rate limits fail closed on bad config", () => {
  test("a non-numeric or negative limit falls back to the default instead of turning the cap off", () => {
    expect(loadConfig({ ASK_LIVE_PER_MINUTE: "abc" }).askLivePerMinute).toBe(30);
    expect(loadConfig({ ASK_PER_MINUTE: "lots" }).askPerMinute).toBe(12);
    expect(loadConfig({ ASK_LIVE_PER_MINUTE: "-1" }).askLivePerMinute).toBe(30);
    expect(loadConfig({ ASK_LIVE_PER_MINUTE: "5" }).askLivePerMinute).toBe(5);
  });
});

describe("review on PR #25", () => {
  test("a request cancelled before the provider call gives its live slot back", async () => {
    let calls = 0;
    const prov = fakeProvider('root = Answer("Keep your cash refund", [w])\nw = DoNotAccept("voucher")');
    const counting = (async (...a: Parameters<typeof fetch>) => {
      calls++;
      return prov(...a);
    }) as typeof fetch;
    const c = setup({ cfg: { ...LIVE, askLivePerMinute: 1 }, askFetch: counting });
    await cancelled(c);
    const res = await c.post(`/trips/${TRIP}/ask`, { question: "Should I take this voucher?" });
    await res.body!.cancel();
    await new Promise((r) => setTimeout(r, 50));
    const next = await ask(c, "Should I take this voucher?");
    expect(next.events.at(-1)!.data).toMatchObject({ mode: "live" });
    expect(calls).toBe(1);
  });

  test("a traveler who already left does not start the hotel lookup", async () => {
    const c = setup();
    await seed(c);
    let lookups = 0;
    c.app.services.merchant.hotelsNear = async () => {
      lookups++;
      throw new Error("merchant down");
    };
    const gone = AbortSignal.abort();
    const f = (await buildAskFacts(c.app.services, TRIP, { signal: gone }))!;
    expect(f.hotels).toEqual([]);
    expect(lookups).toBe(0);
  });
});
