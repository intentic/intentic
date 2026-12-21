import { readCappedText } from "@intentic/base/capped-read";
import { errorMessage } from "@intentic/base/errors";
import { bodyExcerpt } from "@intentic/base/fetch-json";
import { parseJsonWith } from "@intentic/base/json";
import { z } from "zod";
import type { Config } from "../../config.js";
import { answerJson, RailError } from "./card-rails.js";

/* STRIPE ISSUING, the calls the card rail makes (2026-12-21), over fetch like the hosted plan's client
 * (sandbox/hosted/plan/hosted-plan-stripe.ts) but under the card rail's own key and host (WALLET_CARDS_STRIPE_*). Every
 * failure is a RailError saying whether Stripe refused (nothing was made) or its answer was lost (something may have
 * been, so the caller reconciles under the same idempotency key instead of asking anew). */

// The API version the calls are made under and the real-time authorization answer names (Stripe-Version is required
// there: https://docs.stripe.com/issuing/controls/real-time-authorizations).
export const STRIPE_VERSION = `2025-03-31.basil`;

const CALL_TIMEOUT_MS = 15_000;

const RefusalSchema = z.object({ error: z.object({ message: z.string().optional(), code: z.string().optional() }) });

type Form = ReadonlyArray<readonly [string, string]>;

const failureOf = async (call: string, response: Response): Promise<RailError> => {
    const { text } = await readCappedText(response, 16_384);
    const refusal = parseJsonWith(text, RefusalSchema)?.error;
    const said = refusal?.message ?? refusal?.code;
    const message = said === undefined ? `Stripe ${call} failed (HTTP ${response.status}): ${bodyExcerpt(text)}` : `Stripe refused: ${bodyExcerpt(said)}`;
    // A 5xx may have done the work; a 409 is the same idempotency key still in flight. Anything else 4xx did nothing.
    return new RailError(response.status >= 500 || response.status === 409 ? `uncertain` : `refused`, message, response.status);
};

interface StripeCall<T> {
    readonly method: `GET` | `POST`;
    readonly path: string;
    readonly form?: Form;
    readonly idempotencyKey?: string;
    // What the answer must be, and what it is called in a failure.
    readonly answer: z.ZodType<T>;
    readonly what: string;
}

const send = async <T>(config: Pick<Config, "walletCards">, fetchFn: typeof fetch, call: StripeCall<T>): Promise<T> => {
    const headers = new Headers({ authorization: `Bearer ${config.walletCards.stripeKey}`, "stripe-version": STRIPE_VERSION });
    const init: RequestInit = { method: call.method, headers, signal: AbortSignal.timeout(CALL_TIMEOUT_MS) };
    if (call.form !== undefined) {
        headers.set(`content-type`, `application/x-www-form-urlencoded`);
        init.body = new URLSearchParams(call.form.map(([key, value]) => [key, value])).toString();
    }
    if (call.idempotencyKey !== undefined) {
        headers.set(`idempotency-key`, call.idempotencyKey);
    }
    let response: Response;
    try {
        response = await fetchFn(`${config.walletCards.stripeApiUrl.replace(/\/$/, ``)}${call.path}`, init);
    } catch (error) {
        throw new RailError(`uncertain`, `Stripe could not be reached: ${errorMessage(error)}`);
    }
    if (!response.ok) {
        throw await failureOf(`${call.method} ${call.path}`, response);
    }
    const answer = call.answer.safeParse(await answerJson(response, `Stripe`));
    if (!answer.success) {
        // Stripe answered yes in a shape this client cannot read: whatever it made exists.
        throw new RailError(`uncertain`, `Stripe's ${call.what} was not in the expected shape`);
    }
    return answer.data;
};

// What the card rail reads of an Issuing card. `number` and `cvc` only when asked for with expand[].
const IssuingCardSchema = z.object({
    id: z.string(),
    status: z.string(),
    currency: z.string(),
    last4: z.string(),
    brand: z.string().nullish(),
    exp_month: z.number().int(),
    exp_year: z.number().int(),
    number: z.string().nullish(),
    cvc: z.string().nullish(),
    // Expanded on a card read, the cardholder's name as Stripe holds it (an id alone where it is not).
    cardholder: z
        .union([z.string().transform((): string | undefined => undefined), z.object({ name: z.string().nullish() }).transform((holder) => holder.name ?? undefined)])
        .nullish(),
    spending_controls: z
        .object({ spending_limits: z.array(z.object({ amount: z.number().int(), interval: z.string() })).nullish() })
        .nullish(),
});
export type IssuingCard = z.infer<typeof IssuingCardSchema>;

const CardholderSchema = z.object({
    id: z.string(),
    name: z.string(),
    status: z.string(),
    billing: z.object({ address: z.object({ country: z.string().nullish() }) }).nullish(),
    requirements: z.object({ past_due: z.array(z.string()).nullish() }).nullish(),
});
export type IssuingCardholder = z.infer<typeof CardholderSchema>;

// An answer read for its success alone.
const AnyObjectSchema = z.object({ id: z.string() });

export interface NewIssuingCard {
    readonly cardholder: string;
    readonly currency: string;
    readonly limitMinor: number;
    // The card row's id: the idempotency key and the metadata linking Stripe's card back to it (no personal data).
    readonly cardId: string;
}

export interface CardholderFields {
    readonly name: string;
    readonly email: string;
    readonly phone?: string | undefined;
    readonly firstName: string;
    readonly lastName: string;
    readonly address: {
        readonly line1: string;
        readonly line2?: string | undefined;
        readonly city: string;
        readonly state?: string | undefined;
        readonly postalCode: string;
        readonly country: string;
    };
    // The owner's acceptance of the card issuer's authorized user terms: when, from which address, in which browser.
    readonly terms: { readonly at: Date; readonly ip?: string | undefined; readonly userAgent?: string | undefined };
}

const present = (pairs: ReadonlyArray<readonly [string, string | undefined]>): Form =>
    pairs.filter((pair): pair is readonly [string, string] => pair[1] !== undefined && pair[1] !== ``);

// The cardholder's form, minus `type` and `name`, which only the create takes.
const cardholderForm = (fields: CardholderFields): Form =>
    present([
        [`email`, fields.email],
        [`phone_number`, fields.phone],
        [`billing[address][line1]`, fields.address.line1],
        [`billing[address][line2]`, fields.address.line2],
        [`billing[address][city]`, fields.address.city],
        [`billing[address][state]`, fields.address.state],
        [`billing[address][postal_code]`, fields.address.postalCode],
        [`billing[address][country]`, fields.address.country],
        [`individual[first_name]`, fields.firstName],
        [`individual[last_name]`, fields.lastName],
        [`individual[card_issuing][user_terms_acceptance][date]`, String(Math.floor(fields.terms.at.getTime() / 1000))],
        [`individual[card_issuing][user_terms_acceptance][ip]`, fields.terms.ip],
        [`individual[card_issuing][user_terms_acceptance][user_agent]`, fields.terms.userAgent],
    ]);

export interface IssuingClient {
    // One single-use virtual card: active at once, limited to `limitMinor` over its whole life, and cancelled by Stripe
    // itself after one payment (lifecycle_controls; uncaptured authorizations of at most 1 USD do not count).
    readonly createCard: (card: NewIssuingCard) => Promise<IssuingCard>;
    // The card as Stripe holds it, with its full number and CVC when `details` (the API's expand[]).
    readonly readCard: (id: string, details: boolean) => Promise<IssuingCard>;
    // Permanent: a cancelled card declines every authorization. A card already cancelled counts as done.
    readonly cancelCard: (id: string) => Promise<void>;
    readonly createCardholder: (fields: CardholderFields) => Promise<IssuingCardholder>;
    readonly updateCardholder: (id: string, fields: CardholderFields) => Promise<IssuingCardholder>;
    readonly readCardholder: (id: string) => Promise<IssuingCardholder>;
    // Switches the cardholder's cards off for good (an erased account): Stripe keeps cardholders, it deletes none.
    readonly deactivateCardholder: (id: string) => Promise<void>;
}

export const issuingClient = (config: Pick<Config, "walletCards">, fetchFn: typeof fetch): IssuingClient => {
    const readCard = async (id: string, details: boolean): Promise<IssuingCard> => {
        const expand = details ? `?expand[]=number&expand[]=cvc` : ``;
        return send(config, fetchFn, { method: `GET`, path: `/v1/issuing/cards/${encodeURIComponent(id)}${expand}`, answer: IssuingCardSchema, what: `card` });
    };
    return {
        createCard: (card) =>
            send(config, fetchFn, {
                method: `POST`,
                path: `/v1/issuing/cards`,
                idempotencyKey: card.cardId,
                form: [
                    [`cardholder`, card.cardholder],
                    [`currency`, card.currency],
                    [`type`, `virtual`],
                    [`status`, `active`],
                    [`spending_controls[spending_limits][0][amount]`, String(card.limitMinor)],
                    [`spending_controls[spending_limits][0][interval]`, `all_time`],
                    [`lifecycle_controls[cancel_after][payment_count]`, `1`],
                    [`metadata[intentic_card]`, card.cardId],
                ],
                answer: IssuingCardSchema,
                what: `card`,
            }),
        readCard,
        cancelCard: async (id) => {
            try {
                await send(config, fetchFn, {
                    method: `POST`,
                    path: `/v1/issuing/cards/${encodeURIComponent(id)}`,
                    form: [[`status`, `canceled`]],
                    answer: AnyObjectSchema,
                    what: `card`,
                });
            } catch (error) {
                // Stripe refuses to update a card already cancelled; that is the state asked for.
                if (error instanceof RailError && error.kind === `refused` && (await readCard(id, false)).status === `canceled`) {
                    return;
                }
                throw error;
            }
        },
        createCardholder: (fields) =>
            send(config, fetchFn, {
                method: `POST`,
                path: `/v1/issuing/cardholders`,
                form: [[`type`, `individual`], [`name`, fields.name], ...cardholderForm(fields)],
                answer: CardholderSchema,
                what: `cardholder`,
            }),
        updateCardholder: (id, fields) =>
            send(config, fetchFn, {
                method: `POST`,
                path: `/v1/issuing/cardholders/${encodeURIComponent(id)}`,
                form: cardholderForm(fields),
                answer: CardholderSchema,
                what: `cardholder`,
            }),
        readCardholder: (id) =>
            send(config, fetchFn, { method: `GET`, path: `/v1/issuing/cardholders/${encodeURIComponent(id)}`, answer: CardholderSchema, what: `cardholder` }),
        deactivateCardholder: async (id) => {
            await send(config, fetchFn, {
                method: `POST`,
                path: `/v1/issuing/cardholders/${encodeURIComponent(id)}`,
                form: [[`status`, `inactive`]],
                answer: AnyObjectSchema,
                what: `cardholder`,
            });
        },
    };
};

/* Stripe's cardholder `name`: at most 24 characters and no special characters or numbers
 * (https://docs.stripe.com/api/issuing/cardholders/create). Accents are folded to their letters and everything else
 * that is not a letter or a space dropped; a long name keeps the first name and as much of the last as fits. */
const CARDHOLDER_NAME_MAX = 24;
export const cardholderNameOf = (firstName: string, lastName: string): string => {
    const plain = (text: string): string =>
        text
            .normalize(`NFKD`)
            .replace(/\p{M}/gu, ``)
            .replace(/[^A-Za-z ]/g, ` `)
            .replace(/\s+/g, ` `)
            .trim();
    return `${plain(firstName)} ${plain(lastName)}`.trim().slice(0, CARDHOLDER_NAME_MAX).trim();
};
