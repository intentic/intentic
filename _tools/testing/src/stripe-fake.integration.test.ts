import { type FakeStripe, startFakeStripe } from "./stripe-fake.js";

// What the platform's hosted-plan tier trusts this stand-in to refuse and cascade as Stripe does.

const SECRET_KEY = `sk_test_fake`;

let stripe: FakeStripe;
let delivered: { type: string; object: unknown }[];

beforeEach(async () => {
    delivered = [];
    stripe = await startFakeStripe({
        secretKey: SECRET_KEY,
        webhookSecret: `whsec_fake`,
        webhookUrl: `https://api.test/hosted-plan/webhook`,
        priceId: `price_1`,
        priceCents: 2_000,
        deliver: async (request) => {
            const { type, data } = (await request.json()) as { type: string; data: { object: unknown } };
            delivered.push({ type, object: data.object });
            return new Response(`{}`);
        },
    });
});

afterEach(() => stripe.close());

const checkout = (over: Record<string, string> = {}, key = SECRET_KEY): Promise<Response> =>
    fetch(`${stripe.url}/checkout/sessions`, {
        method: `POST`,
        headers: { authorization: `Bearer ${key}` },
        body: new URLSearchParams({
            mode: `subscription`,
            "line_items[0][price]": `price_1`,
            client_reference_id: `user-1`,
            customer_email: `buyer@example.com`,
            success_url: `https://app.test/`,
            cancel_url: `https://app.test/`,
            ...over,
        }),
    });

it(`cancels a deleted customer's live subscription with it, and refuses a second delete as missing`, async () => {
    const { id } = (await (await checkout()).json()) as { id: string };
    const { subscription } = await stripe.complete(id);
    expect(delivered).toEqual([{ type: `checkout.session.completed`, object: expect.objectContaining({ client_reference_id: `user-1`, subscription: subscription.id }) }]);
    const remove = () => fetch(`${stripe.url}/customers/${subscription.customer}`, { method: `DELETE`, headers: { authorization: `Bearer ${SECRET_KEY}` } });
    expect((await remove()).status).toBe(200);
    expect(delivered.at(-1)).toMatchObject({ type: `customer.subscription.deleted`, object: { id: subscription.id, status: `canceled` } });
    expect((await remove()).status).toBe(404);
});

it.each([
    [`a wrong key`, {}, `sk_test_somebody_else`, 401, `Invalid API Key`],
    [`a price it does not hold`, { "line_items[0][price]": `price_2` }, SECRET_KEY, 400, `No such price`],
    [`both a customer and an email`, { customer: `cus_1` }, SECRET_KEY, 400, `only specify one of these parameters`],
] as const)(`refuses a checkout with %s in Stripe's own envelope`, async (_what, over, key, status, message) => {
    const response = await checkout(over, key);
    expect(response.status).toBe(status);
    expect(await response.json()).toEqual({ error: { type: `invalid_request_error`, message: expect.stringContaining(message) } });
});
