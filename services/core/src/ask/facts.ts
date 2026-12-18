import {
  AIRPORTS,
  type Flight,
  type NoticeFacts,
  type RightsAssessment,
  type TimelineEvent,
  type Trip,
} from "@layover/shared";
import {
  BUDGET_ID,
  CLAIM_ID,
  EVIDENCE_ID,
  WARNING_ID,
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

/** The same assessment GET /trips/:id returns: the latest rights_assessed event. */
function latestRights(events: TimelineEvent[]): RightsAssessment | null {
  const data = lastOf(events, "rights_assessed")?.data as { assessment?: RightsAssessment } | undefined;
  return data?.assessment ?? null;
}

/** needsVoucherWarning decides; the wording is the rescue's own, so it matches the DoNot banner. */
function warningFact(rights: RightsAssessment | null, notice: NoticeFacts | null): AskWarning | null {
  if (!rights || !needsVoucherWarning(rights, notice)) return null;
  const copy = voucherWarningCopy(rights, notice);
  return { id: WARNING_ID, text: copy.title, detail: copy.detail };
}

/** The rescue's own ranking (refundable only, best score first) of the merchant's offers near the airport. */
async function hotelFacts(s: Services, origin: string, night: string): Promise<AskHotel[]> {
  const offers = await s.merchant.hotelsNear(origin, night, nextDay(night)).catch(() => []);
  return rankOptions(offers).map((o) => ({
    id: o.hotelId,
    name: o.hotelName,
    distanceKm: o.distanceKm ?? null,
    rating: o.rating ?? null,
    price: o.price,
    refundable: o.refundable,
  }));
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
    card: !!disruption,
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

export async function buildAskFacts(s: Services, tripId: string): Promise<AskFacts | null> {
  const trip = s.trips.get(tripId);
  if (!trip) return null;
  const events = s.timeline.list(tripId);
  const disruption = lastOf(events, "disruption");
  const disrupted = (disruption?.data as DisruptionData | undefined)?.flightId;
  const flight = trip.flights.find((f) => f.id === disrupted) ?? trip.flights[0];
  const rights = latestRights(events);
  const notice = (disruption?.data as DisruptionData | undefined)?.facts ?? null;
  const tonight = flight ? tonightFact(s, trip, flight, events, disruption) : null;
  const claim = claimFact(s, tripId);
  const session = s.sessions.current(tripId);
  return {
    tripId,
    flight: flight ? flightFact(flight) : null,
    rights,
    warning: warningFact(rights, notice),
    hotels: tonight ? await hotelFacts(s, tonight.origin, tonight.night) : [],
    tonight,
    claim,
    evidence: evidenceFact(rights, claim),
    budget: session ? { id: BUDGET_ID, session, spent: s.sessions.spentTotal(tripId) } : null,
  };
}
