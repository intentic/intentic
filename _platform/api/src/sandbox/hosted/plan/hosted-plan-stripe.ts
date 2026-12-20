import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { readCappedText } from "@intentic/base/capped-read";
import { bodyExcerpt } from "@intentic/base/fetch-json";

// Thin typed client for the Stripe operations the hosted plan needs, hand-rolled over fetch rather than the SDK
// (fewer dependencies). The host is config (hostedPlan.stripeApiUrl), never set in production, so tests point this same
// client at a stand-in (@intentic/testing/stripe-fake) and exercise the whole money path.

// What the client needs from the plan's config: the signing key, the host to talk to, and the portal configuration the
// customer portal opens under (empty for the account's default).
export interface StripeClientConfig {
    readonly stripeSecretKey: string;
    readonly stripeApiUrl: string;
    readonly stripePortalConfiguration?: string;
}

// Why a refusal happened, not just that one did: Stripe's `{ error: { message } }` is meant for a person to act on.
// `status` is the HTTP status Stripe answered, absent when the error was made without one.
export class StripeError extends Error {
    readonly status: number | undefined;

    constructor(message: string, status?: number) {
        super(message);
        this.status = status;
    }
}

const RefusalSchema = z.object({ error: z.object({ message: z.string() }) });

const refusal = async (call: string, response: Response): Promise<StripeError> => {
    // Enough for Stripe's structured error envelope, with a ceiling even when a proxy returns a chunked error page.
    const { text: body } = await readCappedText(response, 16_384);
    let said: string | undefined;
    try {
        said = RefusalSchema.parse(JSON.parse(body)).error.message;
    } catch {
        // Not Stripe's envelope (a proxy's HTML page, a truncated body); keep the raw evidence instead.
        said = undefined;
    }
    return new StripeError(said !== undefined ? `Stripe refused: ${bodyExcerpt(said)}` : `Stripe ${call} failed (HTTP ${response.status}): ${bodyExcerpt(body)}`, response.status);
};

// Stripe encodes requests as x-www-form-urlencoded with bracketed nesting; the plan needs only one level, spelled
// literally at each call site.
type StripeForm = Record<string, string>;
const send = async (
    fetchFn: typeof fetch,
    client: StripeClientConfig,
    method: `GET` | `POST` | `DELETE`,
    path: string,
    params?: StripeForm,
): Promise<unknown> => {
    const headers = new Headers({ authorization: `Bearer ${client.stripeSecretKey}` });
    const init: RequestInit = {
        method,
        headers,
        signal: AbortSignal.timeout(30_000),
    };
    if (params !== undefined) {
        headers.set(`content-type`, `application/x-www-form-urlencoded`);
        init.body = new URLSearchParams(params).toString();
    }
    const response = await fetchFn(`${client.stripeApiUrl}${path}`, init);
    if (!response.ok) {
        throw await refusal(`${method} ${path}`, response);
    }
    return response.json();
};

const post = (fetchFn: typeof fetch, client: StripeClientConfig, path: string, params: StripeForm): Promise<unknown> =>
    send(fetchFn, client, `POST`, path, params);

const SessionSchema = z.object({ url: z.url() });

// current_period_end sits top-level or on the first item (top preferred; missing falls back to `now`).
// cancel_at_period_end tracks the portal's cancel. ITEMS, plural: one per rung of the ladder the account holds
// slots at, each with its own price and quantity.
const SubscriptionSchema = z.object({
    id: z.string(),
    customer: z.string(),
    status: z.string(),
    cancel_at_period_end: z.boolean().optional(),
    current_period_end: z.number().optional(),
    items: z
        .object({
            data: z.array(
                z.object({
                    id: z.string().optional(),
                    quantity: z.number().int().optional(),
                    current_period_end: z.number().optional(),
                    price: z.object({ id: z.string() }).optional(),
                }),
            ),
        })
        .optional(),
});

/** One rung's worth of slots as Stripe holds it: the item to address a change to, its price, and how many. */
export interface StripeSubscriptionItem {
    readonly id: string;
    readonly priceId: string;
    readonly quantity: number;
}

export interface StripeSubscription {
    readonly id: string;
    readonly customer: string;
    readonly status: string;
    readonly currentPeriodEnd: Date;
    readonly cancelAtPeriodEnd: boolean;
    // Empty when Stripe's answer carried none, which a trimmed webhook object does; the mirror keeps what it had.
    readonly items: readonly StripeSubscriptionItem[];
}

const toSubscription = (raw: unknown, now: () => Date): StripeSubscription => {
    const parsed = SubscriptionSchema.parse(raw);
    const data = parsed.items?.data ?? [];
    const periodEnd = parsed.current_period_end ?? data[0]?.current_period_end;
    return {
        id: parsed.id,
        customer: parsed.customer,
        status: parsed.status,
        currentPeriodEnd: periodEnd !== undefined ? new Date(periodEnd * 1000) : now(),
        cancelAtPeriodEnd: parsed.cancel_at_period_end ?? false,
        items: data
            .filter((item) => item.id !== undefined && item.price !== undefined)
            .map((item) => ({ id: item.id as string, priceId: (item.price as { id: string }).id, quantity: item.quantity ?? 1 })),
    };
};

// `recurring` is null on a one-off price, which subscription-mode checkout cannot sell; `unit_amount` is null on a
// tiered one, read as zero so it fails the comparison against the advertised price rather than passing unseen.
const PriceSchema = z.object({
    active: z.boolean(),
    livemode: z.boolean(),
    unit_amount: z.number().int().nullable(),
    currency: z.string(),
    recurring: z.object({ interval: z.string() }).nullable().optional(),
});

export interface StripePrice {
    // False for an archived price: Stripe refuses it in checkout, so nobody can subscribe.
    readonly active: boolean;
    // False for a test-mode price: buyers go through checkout and no money moves.
    readonly livemode: boolean;
    // Cents.
    readonly unitAmount: number;
    readonly currency: string;
    // `month`, `year`, …; empty when the price is one-off.
    readonly interval: string;
}

const toPrice = (raw: unknown): StripePrice => {
    const parsed = PriceSchema.parse(raw);
    return {
        active: parsed.active,
        livemode: parsed.livemode,
        unitAmount: parsed.unit_amount ?? 0,
        currency: parsed.currency,
        interval: parsed.recurring?.interval ?? ``,
    };
};

// The subscription id a webhook event names; state is re-read fresh rather than trusted off the event. Undefined for
// any other object shape, read as not for us.
const EventSubscriptionSchema = z.object({ id: z.string(), object: z.literal(`subscription`) });

export const subscriptionIdOfEvent = (raw: unknown): string | undefined => {
    const parsed = EventSubscriptionSchema.safeParse(raw);
    return parsed.success ? parsed.data.id : undefined;
};

export interface StripeGateway {
    // A subscription-mode Checkout Session; answers the browser's redirect URL. clientReferenceId is the platform's
    // user id; customer addresses an existing Stripe customer for one invoice history.
    readonly checkoutSession: (opts: {
        readonly priceId: string;
        readonly clientReferenceId: string;
        readonly customerEmail: string;
        readonly customer?: string;
        readonly successUrl: string;
        readonly cancelUrl: string;
        // Carried on the session to its completed event: which sandbox the first plan is for (hosted-plan.routes.ts).
        readonly metadata?: Readonly<Record<string, string>>;
    }) => Promise<{ url: string }>;
    // Billing Portal session for an existing customer: card, invoices and billing details, under the operator's portal
    // configuration when one is named (plans change per sandbox in the app, so it should offer no plan changes).
    readonly portalSession: (customerId: string, returnUrl: string) => Promise<{ url: string }>;
    // One subscription, read fresh; the webhook handler pulls this after checkout completes.
    readonly subscription: (id: string) => Promise<StripeSubscription>;
    // Cancels at once, for an account being deleted with nobody left to bill; answers the subscription in its final
    // state.
    readonly cancelSubscription: (id: string) => Promise<StripeSubscription>;
    // Deletes a customer for good, for an account being deleted: Stripe drops the saved payment methods and cancels
    // any subscription still on it, and keeps the invoices already issued. Refuses with 404 once it is gone.
    readonly deleteCustomer: (id: string) => Promise<void>;
    /**
     * Sets the plans the subscription bills in one update: an entry naming an existing item changes it (quantity 0
     * deletes it), one naming only a price adds it. Prorated unless `proration` says `none` (a downgrade that waits for
     * the renewal date); `cancelAtPeriodEnd` ends or keeps the subscription at the renewal date in the same write, and
     * may be all the write carries. Answers the subscription as it now stands.
     */
    readonly setItems: (
        id: string,
        items: readonly { readonly itemId?: string; readonly priceId: string; readonly quantity: number }[],
        options?: { readonly proration?: `create_prorations` | `none`; readonly cancelAtPeriodEnd?: boolean },
    ) => Promise<StripeSubscription>;
    // The price the plan is configured to sell, as Stripe holds it; refuses when no such price exists for this key.
    readonly price: (id: string) => Promise<StripePrice>;
}

export const stripeGateway = (client: StripeClientConfig, fetchFn: typeof fetch = fetch, now: () => Date = () => new Date()): StripeGateway => ({
    checkoutSession: async ({ priceId, clientReferenceId, customerEmail, customer, successUrl, cancelUrl, metadata = {} }) =>
        SessionSchema.parse(
            await post(fetchFn, client, `/checkout/sessions`, {
                mode: `subscription`,
                "line_items[0][price]": priceId,
                "line_items[0][quantity]": `1`,
                // Every buyer pays the advertised USD price; Stripe would otherwise convert it to their local currency.
                "adaptive_pricing[enabled]": `false`,
                client_reference_id: clientReferenceId,
                // Stripe refuses both at once: an existing customer is addressed by id, a new one by email.
                ...(customer === undefined ? { customer_email: customerEmail } : { customer }),
                success_url: successUrl,
                cancel_url: cancelUrl,
                ...Object.fromEntries(Object.entries(metadata).map(([key, value]) => [`metadata[${key}]`, value])),
            }),
        ),
    portalSession: async (customerId, returnUrl) => {
        const configuration = client.stripePortalConfiguration ?? ``;
        const named: [string, string][] = configuration === `` ? [] : [[`configuration`, configuration]];
        const form = Object.fromEntries([[`customer`, customerId], [`return_url`, returnUrl], ...named]);
        return SessionSchema.parse(await post(fetchFn, client, `/billing_portal/sessions`, form));
    },
    subscription: async (id) => toSubscription(await send(fetchFn, client, `GET`, `/subscriptions/${encodeURIComponent(id)}`), now),
    cancelSubscription: async (id) => toSubscription(await send(fetchFn, client, `DELETE`, `/subscriptions/${encodeURIComponent(id)}`, {}), now),
    deleteCustomer: async (id) => {
        await send(fetchFn, client, `DELETE`, `/customers/${encodeURIComponent(id)}`, {});
    },
    setItems: async (id, items, options = {}) => {
        const changes = items.flatMap((item, index): [string, string][] => {
            // An existing item is addressed by id and removed with `deleted`; Stripe refuses a price on one that
            // already has it. A new one is addressed by price and can only be added.
            if (item.itemId === undefined) {
                return [
                    [`items[${index}][price]`, item.priceId],
                    [`items[${index}][quantity]`, String(item.quantity)],
                ];
            }
            return item.quantity === 0
                ? [
                      [`items[${index}][id]`, item.itemId],
                      [`items[${index}][deleted]`, `true`],
                  ]
                : [
                      [`items[${index}][id]`, item.itemId],
                      [`items[${index}][quantity]`, String(item.quantity)],
                  ];
        });
        const ending: [string, string][] = options.cancelAtPeriodEnd === undefined ? [] : [[`cancel_at_period_end`, String(options.cancelAtPeriodEnd)]];
        const form = Object.fromEntries([...changes, [`proration_behavior`, options.proration ?? `create_prorations`], ...ending]);
        return toSubscription(await post(fetchFn, client, `/subscriptions/${encodeURIComponent(id)}`, form), now);
    },
    price: async (id) => toPrice(await send(fetchFn, client, `GET`, `/prices/${encodeURIComponent(id)}`)),
});

// How far a webhook's timestamp may drift from now; Stripe's own recommended replay window.
const SIGNATURE_TOLERANCE_S = 300;

// The header's k=v pairs, several values per key (secret rotation puts two v1 entries on one header).
const parseSignatureHeader = (header: string): Map<string, string[]> => {
    const parts = new Map<string, string[]>();
    for (const piece of header.split(`,`)) {
        const [key, value] = piece.split(`=`, 2);
        if (key !== undefined && value !== undefined) {
            parts.set(key.trim(), [...(parts.get(key.trim()) ?? []), value.trim()]);
        }
    }
    return parts;
};

const sameDigest = (candidate: string, expected: string): boolean => {
    const a = Buffer.from(candidate, `utf8`);
    const b = Buffer.from(expected, `utf8`);
    return a.length === b.length && timingSafeEqual(a, b);
};

// Verifies a Stripe-Signature header against the raw body: v1 = HMAC-SHA256(secret, `{t}.{payload}`); any of several v1
// entries may match. Constant-time compare; the timestamp tolerance stops a captured request from replaying forever.
export const verifyStripeSignature = (payload: string, header: string | undefined, secret: string, now: () => Date = () => new Date()): boolean => {
    if (header === undefined || secret === ``) {
        return false;
    }
    const parts = parseSignatureHeader(header);
    const timestamp = Number(parts.get(`t`)?.[0]);
    if (!Number.isFinite(timestamp) || Math.abs(now().getTime() / 1000 - timestamp) > SIGNATURE_TOLERANCE_S) {
        return false;
    }
    const expected = createHmac(`sha256`, secret).update(`${timestamp}.${payload}`).digest(`hex`);
    return (parts.get(`v1`) ?? []).some((candidate) => sameDigest(candidate, expected));
};
