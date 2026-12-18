import {
  AIRPORTS,
  type Flight,
  type NoticeFacts,
  type Offer,
  type RightsAssessment,
  type TimelineEvent,
  type Trip,
} from "@layover/shared";
import {
  BUDGET_ID,
  CLAIM_ID,
  EVIDENCE_ID,
  WARNING_ID,
  type AskBudget,
  type AskClaim,
  type AskEvidence,
  type AskFacts,
  type AskFlight,
  type AskHotel,
  type AskTonight,
  type AskWarning,
} from "@layover/shared/openui";
import type { Services } from "../services";
import { localDate, needsVoucherWarning } from "../rights/engine";
import { rankOptions } from "../rescue/options";
import { voucherWarningCopy } from "../rescue/orchestrator";

/*
 * The query tools behind "Ask Layover". Each one is a thin call into code that already exists and
 * returns plain JSON with ids. Nothing here asks a model: these are the only facts an answer may show.
 */

interface DisruptionData {
  flightId?: string;
  facts?: NoticeFacts | null;
  nightDate?: string;
}

const lastOf = (events: TimelineEvent[], type: TimelineEvent["type"]) =>
  [...events].reverse().find((e) => e.type === type);

const nextDay = (date: string) => {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
};

function flightFact(f: Flight): AskFlight {
  return {
    id: f.id,
    code: `${f.carrier}${f.number}`,
    from: f.from,
    to: f.to,
    schedDepUtc: f.schedDepUtc,
    state: f.status?.state ?? "scheduled",
    depDelayMin: f.status?.depDelayMin ?? 0,
    arrDelayMin: f.status?.arrDelayMin ?? 0,
    reasonClass: f.status?.reasonClass ?? null,
  };
}

/**
 * The latest assessment for the flight Ask shows. Another flight's assessment never stands in for it:
 * until this flight's is ready there are no rights, warning or evidence to show.
 */
function rightsFor(events: TimelineEvent[], flightId: string | undefined): RightsAssessment | null {
  if (!flightId) return null;
  for (const e of [...events].reverse()) {
    if (e.type !== "rights_assessed") continue;
    const assessment = (e.data as { assessment?: RightsAssessment } | undefined)?.assessment;
    if (assessment?.flightId === flightId) return assessment;
  }
  return null;
}

/** needsVoucherWarning decides; the wording is the rescue's own, so it matches the DoNot banner. */
function warningFact(rights: RightsAssessment | null, notice: NoticeFacts | null): AskWarning | null {
  if (!rights || !needsVoucherWarning(rights, notice)) return null;
  const copy = voucherWarningCopy(rights, notice);
  return { id: WARNING_ID, text: copy.title, detail: copy.detail };
}

/** How many hotels Ask lists, and how long it waits for the merchant before answering without them. */
const HOTEL_COUNT = 3;
export const HOTEL_LOOKUP_MS = 2_500;

export interface AskFactsOptions {
  /** Deadline for the optional hotel lookup; on timeout Ask answers with no hotels. */
  hotelTimeoutMs?: number;
  /** The traveler left: stop waiting for the hotel lookup. */
  signal?: AbortSignal;
}

/** Resolves with `fallback` when `work` takes longer than `ms`, fails, or `signal` aborts first. */
function bounded<T>(work: Promise<T>, fallback: T, ms: number, signal?: AbortSignal): Promise<T> {
  return new Promise<T>((resolve) => {
    const finish = (value: T) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", stop);
      resolve(value);
    };
    const stop = () => finish(fallback);
    const timer = setTimeout(stop, ms);
    // Handlers first: a lookup that fails after we stopped waiting must not become an unhandled rejection.
    work.then(finish, stop);
    if (signal?.aborted) return stop();
    signal?.addEventListener("abort", stop, { once: true });
  });
}

/**
 * The rescue's own ranking (refundable only, best score first) of the merchant's offers near the airport,
 * one rate per hotel: the merchant sends one offer per room class, and Ask shows hotels, not rooms.
 */
async function hotelFacts(
  s: Services,
  origin: string,
  night: string,
  o: AskFactsOptions,
): Promise<AskHotel[]> {
  if (o.signal?.aborted) return [];
  const lookup = s.merchant.hotelsNear(origin, night, nextDay(night));
  const offers = await bounded(lookup, [], o.hotelTimeoutMs ?? HOTEL_LOOKUP_MS, o.signal);
  const best = new Map<string, Offer>();
  for (const offer of rankOptions(offers, offers.length)) {
    if (!best.has(offer.hotelId)) best.set(offer.hotelId, offer);
  }
  return [...best.values()].slice(0, HOTEL_COUNT).map((offer) => ({
    id: offer.hotelId,
    name: offer.hotelName,
    distanceKm: offer.distanceKm ?? null,
    rating: offer.rating ?? null,
    price: offer.price,
    refundable: offer.refundable,
  }));
}

/** The trip page shows the fixed Tonight card only in the protected dashboard's rescue view. */
function tonightCardShown(trip: Trip, s: Services, disruption: TimelineEvent | undefined): boolean {
  const isProtected = trip.status === "protected" || s.sessions.current(trip.id)?.status === "active";
  return !!disruption && isProtected;
}

function tonightFact(
  s: Services,
  trip: Trip,
  flight: Flight,
  events: TimelineEvent[],
  disruption: TimelineEvent | undefined,
): AskTonight {
  const tz = AIRPORTS[flight.from]?.tz ?? "UTC";
  const data = disruption?.data as DisruptionData | undefined;
  return {
    origin: flight.from,
    night: data?.nightDate ?? localDate(flight.schedDepUtc, tz),
    card: tonightCardShown(trip, s, disruption),
    booked: lastOf(events, "rescue_booked")?.title ?? null,
    pendingHotelId: s.rescue.pendingFor(trip.id)?.options[0]?.hotelId ?? null,
  };
}

function claimFact(s: Services, tripId: string): AskClaim | null {
  const pack = s.claims.latest(tripId);
  if (!pack) return null;
  return {
    id: CLAIM_ID,
    letter: pack.letter,
    entitlements: pack.entitlements,
    receipts: pack.receipts,
    validated: pack.validated,
  };
}

/** What the applying packs ask the traveler to keep; receipts are "held" once Layover has paid one. */
function evidenceFact(rights: RightsAssessment | null, claim: AskClaim | null): AskEvidence | null {
  if (!rights) return null;
  const needed = [...new Set(rights.packs.flatMap((p) => p.evidenceNeeded))];
  const hasReceipts = (claim?.receipts.length ?? 0) > 0;
  return {
    id: EVIDENCE_ID,
    items: needed.map((text) => ({ text, held: hasReceipts && /receipt/i.test(text) })),
  };
}

export async function buildAskFacts(
  s: Services,
  tripId: string,
  options: AskFactsOptions = {},
): Promise<AskFacts | null> {
  const trip = s.trips.get(tripId);
  if (!trip) return null;
  const events = s.timeline.list(tripId);
  const disruption = lastOf(events, "disruption");
  const disrupted = (disruption?.data as DisruptionData | undefined)?.flightId;
  const flight = trip.flights.find((f) => f.id === disrupted) ?? trip.flights[0];
  const rights = rightsFor(events, flight?.id);
  const notice = (disruption?.data as DisruptionData | undefined)?.facts ?? null;
  const tonight = flight ? tonightFact(s, trip, flight, events, disruption) : null;
  const claim = claimFact(s, tripId);
  // The limit and the spend are read together, before any await, as GET /trips/:id/session does.
  const session = s.sessions.current(tripId);
  const budget: AskBudget | null = session
    ? { id: BUDGET_ID, session, spent: s.sessions.spentTotal(tripId) }
    : null;
  const hotels = tonight ? await hotelFacts(s, tonight.origin, tonight.night, options) : [];
  return {
    tripId,
    flight: flight ? flightFact(flight) : null,
    rights,
    warning: warningFact(rights, notice),
    hotels,
    tonight,
    claim,
    evidence: evidenceFact(rights, claim),
    budget,
  };
}
