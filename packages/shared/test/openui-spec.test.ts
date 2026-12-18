import { describe, expect, test } from "bun:test";
import {
  ACTION_NAMES,
  COMPONENT_NAMES,
  askSpec,
  claimDraftProps,
  doNotAcceptProps,
  evidenceChecklistProps,
  flightStatusProps,
  hotelOptionsProps,
  noteProps,
  rightsCardProps,
  spendMeterProps,
} from "../src/openui/spec";
import { inHostOrder } from "../src/openui/order";

const cases = [
  {
    name: "Note",
    schema: noteProps,
    ok: { text: "Ask the desk for a hotel first.", tone: "warn" },
    bad: { text: 3 },
  },
  { name: "FlightStatusCard", schema: flightStatusProps, ok: { flightId: "LH761-2026-12-20" }, bad: {} },
  { name: "RightsCard", schema: rightsCardProps, ok: { packIds: ["eu261"] }, bad: { packIds: "eu261" } },
  { name: "DoNotAccept", schema: doNotAcceptProps, ok: { warningId: "voucher" }, bad: { warningId: 1 } },
  {
    name: "HotelOptions",
    schema: hotelOptionsProps,
    ok: { hotelIds: ["fra-airport-inn"] },
    bad: { hotelIds: [1] },
  },
  { name: "ClaimDraft", schema: claimDraftProps, ok: { claimId: "claim" }, bad: { claim: "claim" } },
  { name: "EvidenceChecklist", schema: evidenceChecklistProps, ok: { evidenceId: "evidence" }, bad: {} },
  { name: "SpendMeter", schema: spendMeterProps, ok: { budgetId: "budget" }, bad: { budgetId: null } },
] as const;

describe("OpenUI ask spec", () => {
  for (const c of cases) {
    test(`${c.name} props accept a valid fixture and reject a bad one`, () => {
      expect(c.schema.safeParse(c.ok).success).toBe(true);
      expect(c.schema.safeParse(c.bad).success).toBe(false);
    });
  }

  test("Note tone is limited to info, warn and ok", () => {
    expect(noteProps.safeParse({ text: "Keep receipts.", tone: "shout" }).success).toBe(false);
  });

  test("the library names every component and only the two navigation actions", () => {
    expect(COMPONENT_NAMES).toEqual([
      "Answer",
      "Note",
      "FlightStatusCard",
      "RightsCard",
      "DoNotAccept",
      "HotelOptions",
      "ClaimDraft",
      "EvidenceChecklist",
      "SpendMeter",
    ]);
    expect([...ACTION_NAMES]).toEqual(["OpenTonight", "OpenClaim"]);
    const prompt = askSpec.prompt({ preamble: "test" });
    for (const name of COMPONENT_NAMES) expect(prompt).toContain(name);
    expect(prompt).not.toMatch(/\b(Book|Pay|FileClaim)\(/);
  });

  test("the JSON schema has Answer as its root component", () => {
    const schema = JSON.stringify(askSpec.toJSONSchema());
    expect(schema).toContain("Answer");
    expect(schema).toContain("HotelOptions");
  });
});

describe("inHostOrder (review: the host keeps its own ranking)", () => {
  test("keeps the host's order and drops unknown ids, whatever order the model asked for", () => {
    const hotels = [{ id: "a" }, { id: "b" }, { id: "c" }];
    expect(inHostOrder(hotels, ["c", "a"], (h) => h.id).map((h) => h.id)).toEqual(["a", "c"]);
    expect(inHostOrder(hotels, ["b", "zz"], (h) => h.id).map((h) => h.id)).toEqual(["b"]);
  });
});
