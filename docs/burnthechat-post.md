# Burn The Chat — submission draft (not posted)

> Draft only. Nothing here has been posted. Record the video, fill in the link and the teammates, and post it yourself.

**Name:** Layover — Ask Layover

**One-liner:** When your flight breaks, ask Layover in your own words and get a working screen — your rights, the voucher not to accept, refundable hotels for tonight and your claim letter — built with OpenUI from figures Layover's own code computes.

**Track:** Slow Burn (Application)

**Repo:** https://github.com/gnanam1990/layover

**Video:** _YouTube or Loom link — to add after recording_

**Teammates:** _names and X handles — to add before posting_

## What it does

Layover watches a trip after you pay for it. When a flight is cancelled late at night, the trip page has an **Ask** bar. "Should I take this voucher?" gets a screen, not a chat reply: a warning not to accept the voucher, so you keep your cash refund, and the rights that apply (EU261 / UK261, US DOT, India DGCA). "Where can I stay near the airport?" shows refundable hotels ranked by Layover, next to your trip budget. "Draft my claim" shows the drafted letter and an evidence checklist.

The model only picks and orders components. Every amount, hotel and right comes from Layover's existing rights engine, rescue ranking, claim builder and session budget. Titles and notes must be Layover's own sentences for those facts, so the model cannot state a figure, even in words. A program that fails validation is replaced by a code-built screen, and the page says so. Generated screens cannot book, pay or file anything: the only actions scroll to the existing Tonight card or open the claim screen.

## How OpenUI is used

- One shared spec (`packages/shared/src/openui/spec.ts`) drives the prompt, the `createParser` schema and the React library.
- Streamed OpenUI Lang rendered with `<Renderer>` from `@openuidev/react-lang`; each component binds to facts the server computed.
- `createParser` validation with block, node and size caps; it fails closed on unknown ids, unoffered actions, queries, mutations and state.
- Replay mode (default) needs no key. Live mode calls Thesys from the server only, over HTTPS, with a per-trip and a global rate limit.

## 1-minute video script

| Time | On screen | Voice-over |
| --- | --- | --- |
| 0:00–0:08 | Trip page, flight LH761 Frankfurt → Bengaluru, protected | "Layover watches your trip after you pay. Tonight this flight gets cancelled." |
| 0:08–0:14 | Demo panel: **Cancel flight**; rescue band appears | "The rescue starts on its own, inside the limits I approved once." |
| 0:14–0:26 | Ask "Should I take this voucher?" — DoNotAccept, then RightsCard | "I ask in my own words and get a screen: don't take the voucher, keep the cash refund, here is what EU261 owes me." |
| 0:26–0:38 | Ask "Where can I stay near the airport?" — HotelOptions and SpendMeter | "Hotels near the airport, refundable, ranked by Layover, next to what I have left to spend." |
| 0:38–0:48 | Ask "Draft my claim" — ClaimDraft and EvidenceChecklist; open the claim screen | "My claim letter is drafted with every receipt. I send it myself; Layover never files for me." |
| 0:48–0:55 | Mode label "Replay layout · every figure from Layover"; open **View OpenUI Lang** | "Underneath is OpenUI Lang, checked before it renders. The model picks blocks; code owns every number." |
| 0:55–1:00 | Layover logo | "Layover. Ask a question, get a tool." |

## X post (draft — do not post from here)

> Flight cancelled at 11 pm? Ask Layover in your own words and get a working screen, not a chat reply: the voucher not to take, your EU261/US DOT rights, refundable hotels for tonight and your claim letter.
>
> Built with @openuidev for #BurnTheChat (Slow Burn). The model only arranges components; Layover's code computes every figure.
>
> Repo: https://github.com/gnanam1990/layover
> Video: <YouTube or Loom link>

## Honest limits (say these if asked)

- **Live Thesys mode has not been run against the real API.** It is tested with a fake provider only; the demo and video use replay mode, and the screen says so.
- Replay mode picks the screen with a keyword match on the question; unusual phrasing gets the overview screen.
- The demo trip is synthetic and departs Frankfurt, so the voucher answer shows the EU261 warning. Hotel prices come from the mock merchant.
- The web proxy adds the local token for any caller on the machine; a deployed version needs real authentication in front of it.
