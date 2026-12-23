# How a chat decides what to show

The sandbox should decide what a chat shows and which buttons work, and a window should only draw it.

This is a proposal from 23 December 2026. Two pieces already work, both on the agent card: `next` says what happens by itself, and `press` says what Continue does.

## What goes wrong

![Fixes by cause, before and after 3 November](chat-state/causes.svg)

Windows and cards disagreed far less once the sandbox sent one answer. What remains is mostly bad facts, such as a refusal filed against the wrong account, or one that nothing ended. A single decision would repeat those in every window, so facts come first.

The counts come from commits found by keyword and sorted by hand, so read them as proportions.

## Five rules

1. **A fact names its account and model, its source, and what ends it.** Extend `provider-refusals.ts`, where the first two are optional and `horizon()` works out the end later.
2. **One function decides.** `chatState()` returns one situation, its offers and at most one clock.
3. **A press names its offer.** If that offer is gone, nothing runs and the window gets the current ones. Stop already names its run this way.
4. **A pick stays unconfirmed until the sandbox takes it.** Provider, account and model move together.
5. **A window adds only what it alone knows:** the draft, unconfirmed picks, the connection, and a press on its way.

![Who decides, today and proposed](chat-state/flow.svg)

## Seven situations

![Each situation, its buttons, and how a chat moves between them](chat-state/situations.svg)

After a limit, Continue books the reset and the chat is Waiting. A usage reading only chooses the default press. It never refuses one.

A test should walk every combination and find one situation, at most one default press, and never Stop beside Continue.

## Order of work

| Step | Adds | Deletes |
| --- | --- | --- |
| 1. Pin | A table test of today's buttons, and a log line when window and card disagree | Nothing |
| 2. Facts | Rule 1, required on every refusal | `horizon()`, `model-refusals.json` |
| 3. Offers | `chatState()` on the card | `pickUpView`, `withCardBooking`, `wakesHeldUntil`, the polling in `TurnFailures` |
| 4. Presses | One route that takes an offer | The two-step Continue in `turnClient.ts` |
| 5. Picks | One command for all three | `accountPicked`, `unmoved`, `lastSend`, `leavesRecorded` |

Sandboxes too old to send offers go through one adapter file, deleted when their support ends.
