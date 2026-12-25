import { createHmac } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { readBody, sendJson } from "./http-fake.js";
import { applyItemChanges, checkoutRefusal, id, PERIOD_DAYS, sessionOf, wireSubscription } from "./stripe-fake-wire.js";

// Stand-in for Stripe: the calls the hosted plan makes and the webhooks it listens for, so the money path runs end to
// end with no real account. Not a test of Stripe itself. Wire shapes follow API 2025-03-31.basil: `current_period_end` lives on the item, not the
// subscription.

interface FakeStripeOptions {
    /** What `Authorization: Bearer …` must carry. Anything else is refused the way Stripe refuses it. */
    readonly secretKey: string;
    /** The webhook signing secret (whsec_…), what emitted events are signed with. */
    readonly webhookSecret: string;
    /** Where events are delivered. */
    readonly webhookUrl: string;
    /** How an event reaches the webhook: the api's own `app.request`. */
    readonly deliver: (request: Request) => Promise<Response>;
    /** The one price this "Stripe" holds; any other id is refused the way Stripe refuses one. */
    readonly priceId: string;
    /** What that price charges, in cents. */
    readonly priceCents: number;
}

export interface FakeCustomer {
    readonly id: string;
    readonly email: string;
}

export interface FakeSubscription {
    readonly id: string;
    readonly customer: string;
    status: string;
    cancel_at_period_end: boolean;
    /** Epoch seconds, the item's `current_period_end`. */
    current_period_end: number;
    readonly created: number;
    // One per rung the account holds slots at; a subscription update may add, change or delete any of them.
    items: { readonly id: string; readonly price: string; quantity: number }[];
}

export interface FakeSession {
    readonly id: string;
    readonly url: string;
    readonly client_reference_id: string;
    readonly customer?: string;
    readonly customer_email?: string;
    readonly price: string;
    readonly quantity: number;
    // The `metadata[…]` the platform put on the session (the sandbox a first plan is for), carried to its completed event.
    readonly metadata: Record<string, string>;
    status: "open" | "complete";
}

/** One request the platform made of "Stripe", as the tests assert on it: what was encoded, and with what key. */
interface FakeCall {
    readonly method: string;
    readonly path: string;
    readonly params: Record<string, string>;
    readonly authorized: boolean;
}

type FakeSubscriptionPatch = Partial<Pick<FakeSubscription, "status" | "cancel_at_period_end">>;

interface FakeEmitOptions {
    /** The event's own `created`, the ordering guard's input. Defaults to now. */
    readonly createdAt?: Date;
    /** The signature's timestamp. Defaults to now; the replay-window refusal test moves it. */
    readonly at?: Date;
    /** Signs with another secret, for the refusal test. */
    readonly secret?: string;
}

export interface FakeStripe {
    /** The value for `HOSTED_PLAN_STRIPE_API_URL`: `http://127.0.0.1:<port>/v1`. */
    readonly url: string;
    /** The origin the checkout and portal addresses it hands out are on; nothing serves them. */
    readonly origin: string;
    readonly calls: FakeCall[];
    readonly customers: Map<string, FakeCustomer>;
    readonly subscriptions: Map<string, FakeSubscription>;
    readonly sessions: Map<string, FakeSession>;
    /** Complete a checkout the way a buyer paying does: a customer, a live subscription, and the completed event delivered. */
    complete(sessionId: string): Promise<{ subscription: FakeSubscription; delivered: Response }>;
    /** Change a subscription on "Stripe's" side (a cancel in the portal, a failed charge, a renewal) and deliver the event. */
    update(subscriptionId: string, patch: FakeSubscriptionPatch): Promise<Response>;
    /** Deliver any event, signed. */
    emit(type: string, object: unknown, opts?: FakeEmitOptions): Promise<Response>;
    close(): Promise<void>;
}

const seconds = (date: Date): number => Math.floor(date.getTime() / 1000);

/** Stripe's signature header over a payload: `t=<seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<payload>")>`. */
const signStripePayload = (payload: string, secret: string, at: Date): string => {
    const t = seconds(at);
    return `t=${t},v1=${createHmac("sha256", secret).update(`${t}.${payload}`).digest("hex")}`;
};

// the wire

// Stripe's own refusal envelope, so the client's error reads "Stripe refused: …" here exactly as it would there.
const refuse = (res: ServerResponse, status: number, message: string): void => {
    sendJson(res, status, { error: { type: "invalid_request_error", message } });
};

// the routes

interface Hit {
    readonly req: IncomingMessage;
    readonly res: ServerResponse;
    readonly url: URL;
    readonly match: RegExpExecArray;
    readonly body: string;
}

/* DELETE /v1/customers/{id}, as Stripe answers it: every subscription the customer still has is cancelled at once (and
 * its event delivered), the customer is gone, and its invoices would stay. A customer it does not have is a 404. */
const customerDeletion =
    (customers: Map<string, FakeCustomer>, subscriptions: Map<string, FakeSubscription>, update: FakeStripe["update"]) =>
    async (hit: Hit): Promise<void> => {
        const customerId = hit.match[1] ?? "";
        if (!customers.has(customerId)) {
            return refuse(hit.res, 404, `No such customer: '${customerId}'`);
        }
        for (const subscription of subscriptions.values()) {
            if (subscription.customer === customerId && subscription.status !== "canceled") {
                // one event per subscription, in order
                await update(subscription.id, { status: "canceled" });
            }
        }
        customers.delete(customerId);
        sendJson(hit.res, 200, { id: customerId, object: "customer", deleted: true });
    };

interface Route {
    readonly method: string;
    readonly pattern: RegExp;
    readonly handle: (hit: Hit) => Promise<void> | void;
}

const dispatch = async (routes: readonly Route[], req: IncomingMessage, res: ServerResponse, url: URL): Promise<void> => {
    const method = req.method ?? "GET";
    for (const route of routes) {
        const match = route.pattern.exec(url.pathname);
        if (match !== null && route.method === method) {
            await route.handle({ req, res, url, match, body: await readBody(req) });
            return;
        }
    }
    refuse(res, 404, `Unrecognized request URL (${method}: ${url.pathname})`);
};

export const startFakeStripe = async (options: FakeStripeOptions): Promise<FakeStripe> => {
    const calls: FakeCall[] = [];
    const customers = new Map<string, FakeCustomer>();
    const subscriptions = new Map<string, FakeSubscription>();
    const sessions = new Map<string, FakeSession>();
    let origin = "";

    const emit: FakeStripe["emit"] = async (type, object, opts = {}) => {
        const payload = JSON.stringify({
            id: id("evt"),
            object: "event",
            api_version: "2025-03-31.basil",
            created: seconds(opts.createdAt ?? new Date()),
            livemode: false,
            type,
            data: { object },
        });
        return options.deliver(
            new Request(options.webhookUrl, {
                method: "POST",
                headers: {
                    "content-type": "application/json; charset=utf-8",
                    "stripe-signature": signStripePayload(payload, opts.secret ?? options.webhookSecret, opts.at ?? new Date()),
                },
                body: payload,
            }),
        );
    };

    const customerFor = (session: FakeSession): FakeCustomer => {
        const existing = session.customer === undefined ? undefined : customers.get(session.customer);
        if (existing !== undefined) {
            return existing;
        }
        const customer: FakeCustomer = { id: id("cus"), email: session.customer_email ?? "" };
        customers.set(customer.id, customer);
        return customer;
    };

    const complete: FakeStripe["complete"] = async (sessionId) => {
        const session = sessions.get(sessionId);
        if (session === undefined || session.status === "complete") {
            throw new Error(`fake stripe: no open checkout session ${sessionId}`);
        }
        const customer = customerFor(session);
        const at = seconds(new Date());
        const subscription: FakeSubscription = {
            id: id("sub"),
            customer: customer.id,
            status: "active",
            cancel_at_period_end: false,
            current_period_end: at + PERIOD_DAYS * 86_400,
            created: at,
            items: [{ id: id("si"), price: session.price, quantity: session.quantity }],
        };
        subscriptions.set(subscription.id, subscription);
        session.status = "complete";
        // As Stripe sends it: the session object, its subscription by id, the buyer as client_reference_id.
        const delivered = await emit("checkout.session.completed", {
            id: session.id,
            object: "checkout.session",
            mode: "subscription",
            status: "complete",
            client_reference_id: session.client_reference_id,
            customer: customer.id,
            subscription: subscription.id,
            metadata: session.metadata,
        });
        return { subscription, delivered };
    };

    const update: FakeStripe["update"] = async (subscriptionId, patch) => {
        const subscription = subscriptions.get(subscriptionId);
        if (subscription === undefined) {
            throw new Error(`fake stripe: no subscription ${subscriptionId}`);
        }
        Object.assign(subscription, patch);
        return emit(subscription.status === "canceled" ? "customer.subscription.deleted" : "customer.subscription.updated", wireSubscription(subscription));
    };

    // The API: every call logged with what it encoded and whether it carried the key, refused without it.
    const api =
        (handle: (hit: Hit, params: Record<string, string>) => Promise<void> | void): Route["handle"] =>
        (hit) => {
            const params = Object.fromEntries(new URLSearchParams(hit.body));
            const authorized = hit.req.headers.authorization === `Bearer ${options.secretKey}`;
            calls.push({ method: hit.req.method ?? "GET", path: hit.url.pathname.slice("/v1".length), params, authorized });
            if (!authorized) {
                return refuse(hit.res, 401, "Invalid API Key provided: the key sent does not belong to this account");
            }
            return handle(hit, params);
        };

    const subscriptionOf = (hit: Hit): FakeSubscription | undefined => subscriptions.get(decodeURIComponent(hit.match[1] ?? ""));

    const routes: Route[] = [
        {
            method: "POST",
            pattern: /^\/v1\/checkout\/sessions$/,
            handle: api(({ res }, params) => {
                const refusal = checkoutRefusal(params, customers, options.priceId);
                if (refusal !== undefined) {
                    return refuse(res, 400, refusal);
                }
                const session = sessionOf(params, origin);
                sessions.set(session.id, session);
                sendJson(res, 200, { id: session.id, object: "checkout.session", url: session.url, mode: "subscription", status: "open" });
            }),
        },
        {
            method: "GET",
            pattern: /^\/v1\/prices\/([^/]+)$/,
            handle: api((hit) => {
                const asked = decodeURIComponent(hit.match[1] ?? "");
                return asked === options.priceId
                    ? sendJson(hit.res, 200, {
                          id: asked,
                          object: "price",
                          active: true,
                          livemode: false,
                          unit_amount: options.priceCents,
                          currency: "usd",
                          recurring: { interval: "month", interval_count: 1 },
                      })
                    : refuse(hit.res, 404, `No such price: '${asked}'`);
            }),
        },
        {
            method: "POST",
            pattern: /^\/v1\/billing_portal\/sessions$/,
            handle: api(({ res }, params) => {
                const customer = params["customer"];
                if (customer === undefined || !customers.has(customer)) {
                    return refuse(res, 400, `No such customer: '${customer ?? ""}'`);
                }
                const url = `${origin}/portal/${customer}?return_url=${encodeURIComponent(params["return_url"] ?? "")}`;
                sendJson(res, 200, { id: id("bps"), object: "billing_portal.session", customer, url });
            }),
        },
        {
            method: "GET",
            pattern: /^\/v1\/subscriptions\/([^/]+)$/,
            handle: api((hit) => {
                const subscription = subscriptionOf(hit);
                return subscription === undefined
                    ? refuse(hit.res, 404, `No such subscription: '${hit.match[1]}'`)
                    : sendJson(hit.res, 200, wireSubscription(subscription));
            }),
        },
        {
            method: "DELETE",
            pattern: /^\/v1\/subscriptions\/([^/]+)$/,
            handle: api(async (hit) => {
                const subscription = subscriptionOf(hit);
                if (subscription === undefined) {
                    return refuse(hit.res, 404, `No such subscription: '${hit.match[1]}'`);
                }
                // Stripe cancels at once and tells the webhook later; told first here so a test reads a settled world.
                await update(subscription.id, { status: "canceled" });
                sendJson(hit.res, 200, wireSubscription(subscription));
            }),
        },
        { method: "DELETE", pattern: /^\/v1\/customers\/([^/]+)$/, handle: api(customerDeletion(customers, subscriptions, update)) },
        {
            method: "POST",
            pattern: /^\/v1\/subscriptions\/([^/]+)$/,
            handle: api(async (hit, params) => {
                const subscription = subscriptionOf(hit);
                if (subscription === undefined) {
                    return refuse(hit.res, 404, `No such subscription: '${hit.match[1]}'`);
                }
                // Every `items[n][…]` group in one update, the way Stripe takes them, and the renewal-date end beside them.
                const refused = applyItemChanges(subscription, params);
                if (refused !== undefined) {
                    return refuse(hit.res, 400, refused);
                }
                await update(subscription.id, {});
                sendJson(hit.res, 200, wireSubscription(subscription));
            }),
        },
    ];

    const server: Server = createServer((req, res) => {
        dispatch(routes, req, res, new URL(req.url ?? "/", origin)).catch((error: unknown) => {
            sendJson(res, 500, { error: { message: error instanceof Error ? error.message : String(error) } });
        });
    });

    await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", () => resolve());
    });
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    return {
        url: `${origin}/v1`,
        origin,
        calls,
        customers,
        subscriptions,
        sessions,
        complete,
        update,
        emit,
        close: () =>
            new Promise<void>((resolve, reject) => {
                // close() first, then the keep-alive sockets holding it open: the other order stops bun's listener twice.
                server.close((error) => (error === undefined ? resolve() : reject(error)));
                server.closeAllConnections();
            }),
    };
};
