import { action, createLibrary, defineAction, defineComponent } from "@openuidev/lang-core";
import { z } from "zod";

/*
 * The "Ask Layover" vocabulary without renderers. The core server (prompt, parser, validator) and the
 * web app (React renderers in apps/web/lib/openui/library.tsx) both import this one file, so the model,
 * the validator and the browser share one contract.
 *
 * Generated programs carry references only (a flight id, a pack id, a hotel id). Every figure is looked
 * up by the host from facts the rights engine and the existing services computed. No action books, pays
 * or files anything: actions only move the traveler to a fixed screen that already exists.
 */

/** Opens the fixed "Tonight" card on the trip page, where the existing confirm button lives. */
export const openTonightAction = defineAction({
  name: "OpenTonight",
  description: "Scroll to the fixed Tonight card for one hotel. Never books or pays by itself.",
  params: z.object({ hotelId: z.string().describe("A hotel reference from the request") }),
});

/** Opens the fixed claim screen, where the traveler reads, copies or emails the letter themselves. */
export const openClaimAction = defineAction({
  name: "OpenClaim",
  description: "Open the fixed claim screen. Never files or sends the claim.",
  params: z.object({ claimId: z.string().describe("The claim reference from the request") }),
});

export const ASK_ACTIONS = [openTonightAction, openClaimAction];
export const ACTION_NAMES = ["OpenTonight", "OpenClaim"] as const;
export type AskActionName = (typeof ACTION_NAMES)[number];

export const NOTE_TONES = ["info", "warn", "ok"] as const;
export type NoteTone = (typeof NOTE_TONES)[number];

export const MAX_NOTE_CHARS = 160;
export const MAX_TITLE_CHARS = 80;
export const MAX_BLOCKS = 5;

export const noteProps = z.object({
  text: z
    .string()
    .describe("One plain sentence for this traveler, at most 160 characters, no digits, amounts or links"),
  tone: z.enum(NOTE_TONES).optional().describe("info, warn or ok"),
});

export const flightStatusProps = z.object({
  flightId: z.string().describe("The flight reference from the request"),
});

export const rightsCardProps = z.object({
  packIds: z.array(z.string()).describe("Rule pack references from the request, most useful first"),
});

export const doNotAcceptProps = z.object({
  warningId: z.string().describe("The warning reference from the request"),
});

export const hotelOptionsProps = z.object({
  hotelIds: z.array(z.string()).describe("Hotel references from the request, in host rank order"),
  onOpen: action().optional().describe("@OpenTonight with the first hotel reference"),
});

export const claimDraftProps = z.object({
  claimId: z.string().describe("The claim reference from the request"),
  onOpen: action().optional().describe("@OpenClaim with the claim reference"),
});

export const evidenceChecklistProps = z.object({
  evidenceId: z.string().describe("The evidence reference from the request"),
});

export const spendMeterProps = z.object({
  budgetId: z.string().describe("The budget reference from the request"),
});

export const DESCRIPTIONS = {
  Answer: "The single root of an answer. Holds one to five blocks, the most useful one first.",
  Note: "One short sentence of guidance for this traveler. Never repeats figures.",
  FlightStatusCard: "The flight's current state from the airline feed. The host supplies times and delays.",
  RightsCard: "Passenger rights from the rules engine for the listed packs. The host supplies every amount.",
  DoNotAccept: "A warning about something the traveler should not accept, such as a voucher instead of cash.",
  HotelOptions:
    "Refundable hotels near the airport in the host's rank order. Links to the fixed Tonight card.",
  ClaimDraft: "The drafted claim letter. The traveler reads and sends it; Layover never files it.",
  EvidenceChecklist: "What to keep for the claim, and which receipts Layover already holds.",
  SpendMeter: "How much of the approved trip budget is used. The host supplies every amount.",
} as const;

export type ComponentName = keyof typeof DESCRIPTIONS;
export const COMPONENT_NAMES = Object.keys(DESCRIPTIONS) as ComponentName[];

const spec = <P extends z.ZodObject>(name: ComponentName, props: P) =>
  defineComponent({ name, description: DESCRIPTIONS[name], props, component: null });

const NoteSpec = spec("Note", noteProps);
const FlightStatusSpec = spec("FlightStatusCard", flightStatusProps);
const RightsSpec = spec("RightsCard", rightsCardProps);
const DoNotSpec = spec("DoNotAccept", doNotAcceptProps);
const HotelsSpec = spec("HotelOptions", hotelOptionsProps);
const ClaimSpec = spec("ClaimDraft", claimDraftProps);
const EvidenceSpec = spec("EvidenceChecklist", evidenceChecklistProps);
const SpendSpec = spec("SpendMeter", spendMeterProps);

export const answerProps = z.object({
  title: z.string().describe("A short heading that answers the question, no names, digits or amounts"),
  blocks: z
    .array(
      z.union([
        NoteSpec.ref,
        FlightStatusSpec.ref,
        RightsSpec.ref,
        DoNotSpec.ref,
        HotelsSpec.ref,
        ClaimSpec.ref,
        EvidenceSpec.ref,
        SpendSpec.ref,
      ]),
    )
    .describe("One to five blocks in reading order, the most useful first"),
});

const AnswerSpec = spec("Answer", answerProps);

/** Renderer-free library: prompt generation and the JSON schema for the parser. */
export const askSpec = createLibrary({
  root: "Answer",
  components: [
    AnswerSpec,
    NoteSpec,
    FlightStatusSpec,
    RightsSpec,
    DoNotSpec,
    HotelsSpec,
    ClaimSpec,
    EvidenceSpec,
    SpendSpec,
  ],
  actions: ASK_ACTIONS,
});
