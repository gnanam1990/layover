import type { ClaimLetter, Entitlement, Money, Receipt, RightsAssessment, SessionRecord } from "../schemas";

/*
 * The facts an "Ask Layover" answer may show. Core computes them with the existing code (rights engine,
 * option ranking, claim builder, session manager) and streams them to the browser before the program.
 * The model never sees amounts, names or booking references: it only gets the ids below.
 */

export const WARNING_ID = "voucher";
export const CLAIM_ID = "claim";
export const EVIDENCE_ID = "evidence";
export const BUDGET_ID = "budget";

export interface AskFlight {
  id: string;
  code: string;
  from: string;
  to: string;
  schedDepUtc: string;
  state: string;
  depDelayMin: number;
  arrDelayMin: number;
  reasonClass: string | null;
}

export interface AskWarning {
  id: typeof WARNING_ID;
  text: string;
  detail: string;
}

export interface AskHotel {
  id: string;
  name: string;
  distanceKm: number | null;
  rating: number | null;
  price: Money;
  refundable: boolean;
}

export interface AskTonight {
  /** Airport the hotels are near, and the night they are for. */
  origin: string;
  night: string;
  /** The fixed Tonight card is on the trip page (only after a disruption). */
  card: boolean;
  /** Title of the rescue booking, when Layover already booked a hotel. */
  booked: string | null;
  /** Hotel waiting for the traveler's tap on the fixed Tonight card. */
  pendingHotelId: string | null;
}

export interface AskClaim {
  id: typeof CLAIM_ID;
  letter: ClaimLetter;
  entitlements: Entitlement[];
  receipts: Receipt[];
  validated: boolean;
}

export interface AskEvidence {
  id: typeof EVIDENCE_ID;
  items: { text: string; held: boolean }[];
}

export interface AskBudget {
  id: typeof BUDGET_ID;
  session: SessionRecord;
  spent: Money;
}

export interface AskFacts {
  tripId: string;
  flight: AskFlight | null;
  rights: RightsAssessment | null;
  warning: AskWarning | null;
  hotels: AskHotel[];
  tonight: AskTonight | null;
  claim: AskClaim | null;
  evidence: AskEvidence | null;
  budget: AskBudget | null;
}

export type AskMode = "live" | "replay";
export type AskFallback = "provider_unavailable" | "invalid_output";

/** Server-sent events on POST /trips/:id/ask, in this order: facts, delta…, done. */
export type AskEvent =
  /** mode says how to treat the deltas: replay deltas are code-built; live deltas are unvalidated model text. */
  | { event: "facts"; data: { facts: AskFacts; digest: string; mode: AskMode } }
  | { event: "delta"; data: { text: string } }
  | {
      event: "done";
      data: { mode: AskMode; intent: string; program: string; fallback?: AskFallback; errors?: string[] };
    };
