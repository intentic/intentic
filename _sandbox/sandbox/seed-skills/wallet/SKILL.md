---
name: wallet
description: Pay x402 and MPP endpoints in USDC, or buy at a shop with a one-purchase card the owner approves, via `wallet`. Use on a 402 Payment Required or a card checkout.
---

# The sandbox wallet

This sandbox can hold a USDC balance and spend it on the open web: endpoints that charge per request over
x402 or over MPP, the Machine Payments Protocol (both HTTP 402 + a machine-readable price). You reach it with
the `wallet` command. The wallet's signing key lives with the platform, never in this container: you can ask
for a payment, and nothing you can read or run can move money without the owner's policy allowing it.

A wallet holds USDC on one network, the one its card names: Base (or Base Sepolia, test money) or Solana (or
Solana Devnet, test money). `wallet status` says which. It pays the endpoints that accept USDC on that network.

## Which 402s it pays

- **x402**, v1 and v2, the `exact` scheme in USDC.
- **MPP** (`WWW-Authenticate: Payment …`), one-time charges (`intent="charge"`) by two methods:
  - `usdc`, Circle's USDC method: on Base with an EIP-3009 authorization, or on Solana where the endpoint pays
    the network fee;
  - `solana`, in USDC, where the endpoint pays the network fee (pull mode).

Every other MPP method (`evm`, `tempo`, `stripe`, `card`, Lightning and the rest), MPP sessions and
subscriptions, and a Solana charge that leaves the fee to the payer are refused, naming the method and the
reason. Where one 402 offers both protocols on the wallet's network, it pays x402.

## Commands

```sh
wallet status                                # address, network, balance, what is paid unasked, today's budget
wallet fetch <url> \
    --method POST --body '{"q":"…"}' \
    --max 0.50 \
    --why "one line on why this is worth paying for"
wallet history                               # each payment: amount, host, outcome, transaction
```

`fetch` is an ordinary HTTP fetch that can pay: a free endpoint passes through untouched, and a 402 with an
x402 or MPP challenge starts the payment flow. The response body prints on stdout (composable); the receipt
("paid $0.10, tx …", a 0x hash on Base, a signature on Solana) prints on stderr. Hold the command open: the owner's answer, ~2s of onchain
settlement, and the endpoint's real work all happen inside it. `--max` is your own ceiling for the one
call; use it whenever you have an expectation of what the price should be.

## How consent works: enforced, not promised

`fetch` does not spend on your say-so. The daemon makes the request itself, parses the endpoint's own
challenge, and checks the owner's policy: a hard per-payment ceiling, a daily cap, host lists, and perhaps a daily cap
per conversation. Then their guardrail for payments decides: under Comfort a payment up to their payment
cap, and within what the platform's signer pays without the owner's approval, goes through unasked
(`wallet status` prints the lower of the two as "Paid unasked now"); one above it, or to a host off either
allow list, is queued for the owner: `fetch` answers at once
that nothing was paid and the payment waits for them as a need (price, recipient and host on it, none of it
quotable by you). Carry on with other work or end your turn; their yes wakes this conversation to make
exactly the same request again, which pays once at the price they saw. Under Secure every payment raises
an **approval card in the owner's chat**, which the call waits on, and only their click releases it.
One click covers exactly one payment. Every payment is signed as one transfer that expires within minutes
(an authorization on Base, a transaction on Solana): a refusal before signing spends nothing, but a
signature that has left cannot be called back (`payment_uncertain` below).

What that leaves you:

1. **Ask when it genuinely helps.** Your judgment is the URL, the request body, `--max`, and the one-line
   `--why` the card shows. Prefer free tools when they answer just as well.
2. **Never loop payments.** A declined or expired card answers with a sentence: act on it, don't re-ask.
   Offer the same payment again only when the owner asked you to continue.
3. **Quote prices from the wallet, not from memory.** `wallet status` and the refusal sentences carry the
   real numbers (price, caps, what's left today).
4. **Trust is yours to weigh.** x402 and MPP are pay-then-serve with no refunds: a paid endpoint that answers
   garbage keeps the money. Prefer endpoints the task named or well-known providers; say what you paid and
   what came back.

One thing happens automatically and is worth knowing rather than working around. A turn that has read
anything from outside (a fetched page, a stranger's message) pays nothing unasked for the rest of that turn,
so every payment asks in chat however small: content you read must not be able to spend the owner's money
quietly.

## Refusals you will meet

- `no_wallet`: no wallet is connected; ask with `capabilities request wallet --why "…"`.
- `over_payment_cap` / `over_daily_cap` / `over_conversation_cap`: the owner's numbers said no (the last
  counts this conversation's own spend today); the sentence names them. Relay it, don't work around it.
- `denied_host`: the host is on a deny list, the sandbox's or the platform's.
- `out_of_reach`: this conversation's reach leaves the wallet out; only the owner can widen it.
- `approval_required` / `signer_refused`: the platform's signer, which holds the key, would not sign this
  payment; the sentence carries its reason.
- `no_matching_rail`: the endpoint charges on a network or token this wallet doesn't hold. A wallet pays USDC
  on its one network; where the endpoint accepts USDC on the other (Base or Solana), only the owner can
  switch the wallet's network on its card, and the switched wallet has its own address to fund. Tell them
  which network the endpoint takes; don't ask to switch for a single call. The MPP methods it could not pay
  at all are named beside it.
- `unsupported_protocol`: the endpoint charges only in ways this wallet cannot pay: MPP methods or intents
  other than those above, or an x402 challenge with no `exact` price. The sentence names each one and why.
- `challenge_expired`: the endpoint's MPP price expired while the owner was being asked, and asked again it
  no longer offers that price. Make the request again to see the price now.

Nothing was spent in any of these cases; each refusal says so explicitly. One answer is different:

- `payment_uncertain`: the payment was signed and sent, and the endpoint then failed or stopped answering.
  It may have gone through: the endpoint can still settle it until it expires, within minutes. Do not pay again for the same request; it counts against today's caps until its outcome is
  known, and `wallet history` shows `paid` or `failed` for it within minutes.

## Card purchases at ordinary merchants (2026-12-21)

```sh
wallet card --merchant https://shop.example/checkout --amount 23.40 --currency eur \
    --why "one line: what is being bought and why" [--rail issuing|link]
wallet cards                       # purchases, newest first; the names to type for a card live now
wallet card cancel <purchase>      # give a card up unused
```

A card is made for ONE purchase: that merchant's host, that amount in that currency. Every card purchase
asks the owner, whatever the guardrails let through unasked for x402: a card goes up in their chat with the
merchant's host, amount, currency, rail and your `--why` (or, where their guardrail for payments queues, a
need waits for them, and their yes wakes this conversation to run the same command again). Their approval
is made on the platform, which makes a card that takes at most the amount plus a small buffer, once, and
stops working within minutes (`usableUntil`).

You never see the card. The command answers secret names (`CARD_<purchase>_NUMBER`, `_CVC`, `_EXP` as
MM/YY, `_EXP_MONTH`, `_EXP_YEAR`, `_NAME`) with the last four digits; `type_secret` (where `page`) types each
into the focused checkout field. They are typed only into a page of this sandbox's browser whose address is
on the merchant's host (or a subdomain of it), in this conversation, while the card is live: a command, a
script, the desktop, another site or another conversation is refused. After one is typed, screenshots,
`browser_evaluate`, `browser_run_code_unsafe` and a network request's detail are refused for that browser
until the page loads another document, and snapshots show the card's values masked.

`--amount` is the price as the merchant charges it, in the currency's own decimals (`23.40`, `500` for
yen). The rails: `issuing` is a Stripe Issuing virtual card in the one currency the platform's cards are
in (a purchase in another currency is refused with that currency named); `link` is the owner's own Link
wallet (Link customers in the US and Canada), which asks them a second time in Link's app, so the command
may answer `pending` with Link's approval link and `wallet cards` shows the names once they say yes.
Without `--rail`, Issuing is used where it can take the purchase, else Link. A purchase in US dollars
counts against the wallet's daily cap and the per-conversation cap with today's x402 payments; one in
another currency is not counted.

Card refusals (each says no card was made): `invalid_merchant` (not an https shop host), `invalid_amount`,
`invalid_currency`, `wrong_currency`, `rail_unavailable`, `rail_not_ready` (the owner has not set up a
cardholder or connected Link: they do it on the platform's Wallet page), `cards_unavailable` (this
platform does not make cards), `over_cap`, `denied_host`, `out_of_reach`, `declined`,
`approval_required` (the platform did not accept the owner's approval: expired, or for another purchase).
One answer is different: `uncertain` means the platform did not answer after the owner approved, so
whether a card exists is not known. Do not run the command again; the sandbox asks the platform what it
made, and `wallet cards` shows it, with the names to type if there is a card.
