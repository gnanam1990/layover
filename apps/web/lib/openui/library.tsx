"use client";

import "./privateRenderer";
import { createContext, useContext } from "react";
import { createLibrary, defineComponent, useTriggerAction } from "@openuidev/react-lang";
import {
  ASK_ACTIONS,
  DESCRIPTIONS,
  answerProps,
  claimDraftProps,
  doNotAcceptProps,
  evidenceChecklistProps,
  flightStatusProps,
  hotelOptionsProps,
  noteProps,
  rightsCardProps,
  spendMeterProps,
  type AskFacts,
  type NoteTone,
} from "@layover/shared/openui";
import { DoNotBanner, RightsPanel } from "../../components/rights";
import { SpendMeter as SpendMeterCard } from "../../components/trip";
import { Caption, Card, StatusChip } from "../../components/ui";
import { claimValueText, dateTime, money } from "../format";

/*
 * React renderers for the "Ask Layover" spec (packages/shared/src/openui/spec.ts). Generated programs
 * carry ids only; every component looks its figures up in AskFactsContext, which core computed with the
 * existing rights engine, ranking, claim builder and session manager. Components that already exist on
 * the trip page (RightsPanel, DoNotBanner, SpendMeter) are reused as they are.
 */

export const AskFactsContext = createContext<AskFacts | null>(null);
const useFacts = () => useContext(AskFactsContext);

const TONE: Record<NoteTone, { mark: string; className: string }> = {
  info: { mark: "i", className: "border-line-warm bg-paper-2 text-ink-2" },
  warn: { mark: "!", className: "border-amber-500 bg-[#FFF8EC] text-ink" },
  ok: { mark: "✓", className: "border-olive-600 bg-olive-50 text-ink" },
};

const Answer = defineComponent({
  name: "Answer",
  description: DESCRIPTIONS.Answer,
  props: answerProps,
  component: function AnswerView({ props, renderNode }) {
    return (
      <section className="grid gap-3" aria-label={props.title}>
        <h3 className="t-h2">{props.title}</h3>
        {renderNode(props.blocks)}
      </section>
    );
  },
});

const Note = defineComponent({
  name: "Note",
  description: DESCRIPTIONS.Note,
  props: noteProps,
  component: function NoteView({ props }) {
    const tone = TONE[props.tone ?? "info"];
    return (
      <p className={`flex items-start gap-2 rounded-input border-l-4 p-3 ${tone.className}`}>
        <span aria-hidden className="mono w-4 text-center font-bold">
          {tone.mark}
        </span>
        <span>{props.text}</span>
      </p>
    );
  },
});

function flightChip(state: string, delay: number) {
  if (state === "cancelled") return <StatusChip kind="error">Cancelled</StatusChip>;
  if (state === "delayed" || delay > 0) return <StatusChip kind="action">Delayed +{delay} min</StatusChip>;
  return <StatusChip kind="neutral">{state === "scheduled" ? "On time" : state}</StatusChip>;
}

const FlightStatusCard = defineComponent({
  name: "FlightStatusCard",
  description: DESCRIPTIONS.FlightStatusCard,
  props: flightStatusProps,
  component: function FlightStatusView({ props }) {
    const f = useFacts()?.flight;
    if (!f || f.id !== props.flightId) return null;
    return (
      <Card aria-label="Flight status">
        <Caption>Flight status · airline feed</Caption>
        <p className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1">
          <span className="mono font-medium text-ink">{f.code}</span>
          <span className="text-ink-2">
            {f.from} → {f.to}
          </span>
          <span className="t-small text-muted">{dateTime(f.schedDepUtc)}</span>
          {flightChip(f.state, f.depDelayMin)}
        </p>
        {f.reasonClass && <p className="t-small mt-2 text-muted">Stated cause: {f.reasonClass}</p>}
      </Card>
    );
  },
});

const RightsCard = defineComponent({
  name: "RightsCard",
  description: DESCRIPTIONS.RightsCard,
  props: rightsCardProps,
  component: function RightsCardView({ props }) {
    const rights = useFacts()?.rights;
    if (!rights) return null;
    const packs = props.packIds
      .map((id) => rights.packs.find((p) => p.pack === id))
      .filter((p): p is NonNullable<typeof p> => !!p);
    if (!packs.length) return null;
    return <RightsPanel assessment={{ ...rights, packs }} />;
  },
});

const DoNotAccept = defineComponent({
  name: "DoNotAccept",
  description: DESCRIPTIONS.DoNotAccept,
  props: doNotAcceptProps,
  component: function DoNotAcceptView({ props }) {
    const w = useFacts()?.warning;
    if (!w || w.id !== props.warningId) return null;
    return <DoNotBanner text={w.text} detail={w.detail} />;
  },
});

const HotelOptions = defineComponent({
  name: "HotelOptions",
  description: DESCRIPTIONS.HotelOptions,
  props: hotelOptionsProps,
  component: function HotelOptionsView({ props }) {
    const facts = useFacts();
    const trigger = useTriggerAction();
    if (!facts) return null;
    const hotels = props.hotelIds
      .map((id) => facts.hotels.find((h) => h.id === id))
      .filter((h): h is NonNullable<typeof h> => !!h);
    const tonight = facts.tonight;
    return (
      <Card aria-label="Hotels near the airport">
        <Caption>Refundable hotels near {tonight?.origin ?? "the airport"} · ranked by Layover</Caption>
        {tonight?.booked && <p className="mt-2 font-medium text-ink">{tonight.booked}</p>}
        <ul className="mt-2 divide-y divide-line">
          {hotels.map((h) => (
            <li key={h.id} className="flex flex-wrap items-center gap-3 py-2">
              <span className="font-medium text-ink">{h.name}</span>
              {h.distanceKm !== null && <span className="t-small text-muted">{h.distanceKm} km</span>}
              {h.rating !== null && <span className="t-small text-muted">{h.rating}★</span>}
              <span className="mono text-ink">{money(h.price)}</span>
              {h.refundable && <StatusChip kind="neutral">Free cancellation</StatusChip>}
            </li>
          ))}
        </ul>
        <p className="t-small mt-2 text-muted">
          Prices from the hotel merchant. Layover pays only inside the limits you approved, on the Tonight
          card.
        </p>
        {props.onOpen && tonight?.card && (
          <button
            type="button"
            className="btn btn-secondary mt-3"
            onClick={() => trigger("OpenTonight", undefined, props.onOpen)}
          >
            Go to the Tonight card
          </button>
        )}
      </Card>
    );
  },
});

const ClaimDraft = defineComponent({
  name: "ClaimDraft",
  description: DESCRIPTIONS.ClaimDraft,
  props: claimDraftProps,
  component: function ClaimDraftView({ props }) {
    const claim = useFacts()?.claim;
    const trigger = useTriggerAction();
    if (!claim || claim.id !== props.claimId) return null;
    const value = claimValueText(claim);
    const preview = claim.letter.body.split("\n").slice(0, 12).join("\n");
    return (
      <Card aria-label="Claim letter draft">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Caption>Claim letter · draft</Caption>
          <StatusChip kind={claim.validated ? "protected" : "action"}>
            {claim.validated ? "Every amount checked" : "Template letter"}
          </StatusChip>
        </div>
        <p className="mt-2 font-medium text-ink">{claim.letter.subject}</p>
        {value && <p className="mono t-small mt-1 text-brown-700">{value}</p>}
        <pre
          tabIndex={0}
          aria-label="Letter preview"
          className="mono t-small mt-3 max-h-56 overflow-auto whitespace-pre-wrap rounded-input bg-paper-2 p-3 text-ink-2"
        >
          {preview}
        </pre>
        <p className="t-small mt-2 text-muted">
          Drafted, not filed. You read it and send it yourself. Not legal advice.
        </p>
        {props.onOpen && (
          <button
            type="button"
            className="btn btn-secondary mt-3"
            onClick={() => trigger("OpenClaim", undefined, props.onOpen)}
          >
            Open the claim
          </button>
        )}
      </Card>
    );
  },
});

const EvidenceChecklist = defineComponent({
  name: "EvidenceChecklist",
  description: DESCRIPTIONS.EvidenceChecklist,
  props: evidenceChecklistProps,
  component: function EvidenceView({ props }) {
    const facts = useFacts();
    const ev = facts?.evidence;
    if (!ev || ev.id !== props.evidenceId) return null;
    const receipts = facts?.claim?.receipts ?? [];
    return (
      <Card aria-label="Evidence to keep">
        <Caption>Keep for your claim</Caption>
        <ul className="mt-2 space-y-1">
          {ev.items.map((item) => (
            <li key={item.text} className="flex items-start gap-2 text-ink-2">
              <span aria-hidden className={item.held ? "text-olive-700" : "text-muted"}>
                {item.held ? "✓" : "○"}
              </span>
              <span>
                {item.text}
                {item.held && <span className="t-small text-muted"> · Layover holds {receipts.length}</span>}
              </span>
            </li>
          ))}
        </ul>
      </Card>
    );
  },
});

const SpendMeter = defineComponent({
  name: "SpendMeter",
  description: DESCRIPTIONS.SpendMeter,
  props: spendMeterProps,
  component: function SpendMeterView({ props }) {
    const b = useFacts()?.budget;
    if (!b || b.id !== props.budgetId) return null;
    return <SpendMeterCard session={b.session} spent={b.spent} />;
  },
});

export const askLibrary = createLibrary({
  root: "Answer",
  components: [
    Answer,
    Note,
    FlightStatusCard,
    RightsCard,
    DoNotAccept,
    HotelOptions,
    ClaimDraft,
    EvidenceChecklist,
    SpendMeter,
  ],
  actions: ASK_ACTIONS,
});
