import { errorMessage } from "@intentic/base/errors";
import { z } from "zod";
import type { Config } from "../../config.js";
import { answerJson, RailError } from "./card-rails.js";

/* LINK, the calls the card rail makes (2026-12-21): the device sign-in on Link's login host and the agent spend
 * requests on its API host. Stripe documents the spend requests for Link's own CLI and SDK
 * (https://docs.stripe.com/agentic-commerce/agents/link-agent-wallet) and, for hosted agents, an authorization-code
 * OAuth flow with a confidential client; the device endpoints used here (/device/code, /device/token, /device/revoke)
 * are what Stripe's link-cli and OpenBot call, read from their source, not from Stripe's API reference. */

const CALL_TIMEOUT_MS = 15_000;
const DEVICE_GRANT = `urn:ietf:params:oauth:grant-type:device_code`;
const LINK_SCOPE = `userinfo:read payment_methods.agentic`;
const CLIENT_HINT = `Intentic`;
// Paths on Link's login host (LINK_LOGIN_URL), not this app's pages.
const DEVICE = {
    code: `/device/code`, // allow(route-literal): Link's own endpoint on its login host
    token: `/device/token`, // allow(route-literal): Link's own endpoint on its login host
    revoke: `/device/revoke`, // allow(route-literal): Link's own endpoint on its login host
} as const;

const text = z.string().min(1).optional().catch(undefined);
const seconds = z
    .union([z.number().finite(), z.string().regex(/^\d+$/u).transform(Number)])
    .optional()
    .catch(undefined);

// Every answer of the login host: an OAuth error, a device code, or tokens.
const OAuthAnswerSchema = z.object({
    error: text,
    error_description: text,
    device_code: text,
    verification_uri_complete: text,
    user_code: text,
    expires_in: seconds,
    interval: seconds,
    access_token: text,
    refresh_token: text,
});
type OAuthAnswer = z.infer<typeof OAuthAnswerSchema>;

export interface LinkDeviceCode {
    readonly deviceCode: string;
    readonly verificationUrl: string;
    readonly userCode?: string | undefined;
    readonly expiresInS: number;
    readonly intervalS: number;
}

export interface LinkTokens {
    readonly accessToken: string;
    // Seconds the access token lasts, when Link says.
    readonly expiresInS?: number | undefined;
    // Link rotates refresh tokens: every answer carries a new one and the one sent stops working.
    readonly refreshToken?: string | undefined;
}

// A device sign-in's poll: still waiting (`slow_down` asks for a longer interval), ended, or tokens.
export type DevicePoll =
    | { readonly kind: `pending`; readonly slowDown: boolean }
    | { readonly kind: `denied` }
    | { readonly kind: `expired` }
    | { readonly kind: `tokens`; readonly tokens: LinkTokens };

// One API answer: a 2xx read as the call's schema, or the status and Link's own words for a refusal.
export type LinkAnswer<T> = { readonly ok: true; readonly status: number; readonly data: T } | { readonly ok: false; readonly status: number; readonly error: string };

// A JSON body as the API takes it.
export type LinkBody = Readonly<Record<string, string | number | boolean>>;

const tokensOf = (answer: OAuthAnswer): LinkTokens => {
    if (answer.access_token === undefined) {
        throw new RailError(`uncertain`, `Link's sign-in answered without an access token`);
    }
    return { accessToken: answer.access_token, expiresInS: answer.expires_in, refreshToken: answer.refresh_token };
};

const oauthWords = (answer: OAuthAnswer): string => [answer.error, answer.error_description].filter((part) => part !== undefined).join(`: `);

// Link's error envelope, `{ error: "…" }` or `{ error: { message, code, param } }`, as a few words.
const WordedErrorSchema = z.object({ error: z.string() }).transform(({ error }) => error);
const StructuredErrorSchema = z
    .object({ error: z.object({ message: z.string().optional(), code: z.string().optional(), param: z.string().optional() }) })
    .transform(({ error }) => [error.code, error.message, error.param].filter((part) => part !== undefined).join(`: `));
const LinkErrorSchema = z.union([WordedErrorSchema, StructuredErrorSchema]);

export interface LinkCall<T> {
    readonly method: `GET` | `POST`;
    readonly path: string;
    readonly body?: LinkBody;
    readonly answer: z.ZodType<T>;
}

export interface LinkClient {
    readonly deviceCode: (connectionLabel: string) => Promise<LinkDeviceCode>;
    readonly pollDevice: (deviceCode: string) => Promise<DevicePoll>;
    // New tokens for a refresh token, or `rejected` when Link no longer accepts it (invalid_grant: disconnected).
    readonly refresh: (refreshToken: string) => Promise<LinkTokens | `rejected`>;
    readonly revoke: (token: string) => Promise<void>;
    // One call to the API under an access token: GET, or POST with a JSON body.
    readonly api: <T>(accessToken: string, call: LinkCall<T>) => Promise<LinkAnswer<T>>;
}

// One form POST to Link's login host and its OAuth answer: an OAuth error is an answer, a reply lost is uncertain.
const postLoginForm = async (link: Config["link"], fetchFn: typeof fetch, form: { readonly path: string; readonly fields: Record<string, string> }): Promise<OAuthAnswer> => {
    const { path, fields } = form;
    let response: Response;
    try {
        response = await fetchFn(`${link.loginUrl.replace(/\/$/, ``)}${path}`, {
            method: `POST`,
            headers: { accept: `application/json`, "content-type": `application/x-www-form-urlencoded` },
            body: new URLSearchParams(fields).toString(),
            signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
        });
    } catch (error) {
        throw new RailError(`uncertain`, `Link could not be reached (${path}): ${errorMessage(error)}`);
    }
    const answer = OAuthAnswerSchema.safeParse(await answerJson(response, `Link`));
    if (!answer.success) {
        throw new RailError(response.status >= 500 ? `uncertain` : `refused`, `Link's ${path} answered HTTP ${response.status} in no shape this client reads`, response.status);
    }
    if (!response.ok && answer.data.error === undefined) {
        if (response.status >= 500) {
            throw new RailError(`uncertain`, `Link's ${path} answered HTTP ${response.status}`, response.status);
        }
        return { ...answer.data, error: `HTTP ${response.status}` };
    }
    return answer.data;
};

export const linkClient = (config: Pick<Config, "link">, fetchFn: typeof fetch): LinkClient => {
    const apiBase = config.link.apiUrl.replace(/\/$/, ``);
    const postForm = (path: string, fields: Record<string, string>) => postLoginForm(config.link, fetchFn, { path, fields });
    const clientId = config.link.clientId;
    return {
        deviceCode: async (connectionLabel) => {
            const answer = await postForm(DEVICE.code, { client_id: clientId, scope: LINK_SCOPE, connection_label: connectionLabel, client_hint: CLIENT_HINT });
            if (answer.error !== undefined) {
                throw new RailError(`refused`, `Link refused the sign-in: ${oauthWords(answer)}`);
            }
            const { device_code: deviceCode, verification_uri_complete: verificationUrl, expires_in: expiresInS } = answer;
            if (deviceCode === undefined || verificationUrl === undefined || !verificationUrl.startsWith(`https://`) || expiresInS === undefined) {
                throw new RailError(`refused`, `Link's sign-in answered without a code, an https page to open, or an expiry`);
            }
            return { deviceCode, verificationUrl, userCode: answer.user_code, expiresInS, intervalS: Math.max(1, answer.interval ?? 5) };
        },
        pollDevice: async (deviceCode) => {
            const answer = await postForm(DEVICE.token, { grant_type: DEVICE_GRANT, device_code: deviceCode, client_id: clientId });
            switch (answer.error) {
                case undefined:
                    return { kind: `tokens`, tokens: tokensOf(answer) };
                case `authorization_pending`:
                    return { kind: `pending`, slowDown: false };
                case `slow_down`:
                    return { kind: `pending`, slowDown: true };
                case `access_denied`:
                case `authorization_failed`:
                    return { kind: `denied` };
                case `expired_token`:
                    return { kind: `expired` };
                default:
                    throw new RailError(`refused`, `Link's sign-in failed: ${oauthWords(answer)}`);
            }
        },
        refresh: async (refreshToken) => {
            const answer = await postForm(DEVICE.token, { grant_type: `refresh_token`, refresh_token: refreshToken, client_id: clientId });
            if (answer.error === `invalid_grant`) {
                return `rejected`;
            }
            if (answer.error !== undefined) {
                throw new RailError(`refused`, `Link refused to refresh the sign-in: ${oauthWords(answer)}`);
            }
            return tokensOf(answer);
        },
        revoke: async (token) => {
            const answer = await postForm(DEVICE.revoke, { client_id: clientId, token });
            if (answer.error !== undefined) {
                throw new RailError(`refused`, `Link refused to revoke the sign-in: ${oauthWords(answer)}`);
            }
        },
        api: async (accessToken, call) => {
            const headers = new Headers({ accept: `application/json`, authorization: `Bearer ${accessToken}` });
            const init: RequestInit = { method: call.method, headers, signal: AbortSignal.timeout(CALL_TIMEOUT_MS) };
            if (call.body !== undefined) {
                headers.set(`content-type`, `application/json`);
                init.body = JSON.stringify(call.body);
            }
            let response: Response;
            try {
                response = await fetchFn(`${apiBase}${call.path}`, init);
            } catch (error) {
                throw new RailError(`uncertain`, `Link could not be reached (${call.path}): ${errorMessage(error)}`);
            }
            const json = await answerJson(response, `Link`);
            if (!response.ok) {
                const refusal = LinkErrorSchema.safeParse(json);
                return { ok: false, status: response.status, error: refusal.success && refusal.data !== `` ? refusal.data : `HTTP ${response.status}` };
            }
            const data = call.answer.safeParse(json);
            if (!data.success) {
                // Link answered yes in a shape this client cannot read: whatever it made exists.
                throw new RailError(`uncertain`, `Link's answer to ${call.method} ${call.path} was not in the expected shape`);
            }
            return { ok: true, status: response.status, data: data.data };
        },
    };
};

// A refusal as a RailError: a 5xx may have done the work; any 4xx did not.
export const linkFailure = (what: string, answer: { readonly status: number; readonly error: string }): RailError =>
    new RailError(answer.status >= 500 ? `uncertain` : `refused`, `Link refused ${what}: ${answer.error}`, answer.status);

/* What the card rail reads of Link's answers (Stripe's link-cli SDK types, 2026-12-21). */

export const PaymentDetailsSchema = z.object({
    payment_details: z.array(z.object({ id: z.string().min(1), is_default: z.boolean().nullish() })),
});

// A spend request's statuses: created and pending_approval wait for the owner; requires_action waits for them to act
// in Link; approved carries a card; submitted and succeeded follow a purchase; denied, expired, canceled, failed end it.
export const SpendRequestSchema = z.object({
    id: z.string().min(1),
    status: z.string(),
    amount: z.number().int().nullish(),
    currency: z.string().nullish(),
    merchant_url: z.string().nullish(),
    credential_type: z.string().nullish(),
    approval_url: z.string().nullish(),
    card: z
        .object({
            number: z.string().regex(/^\d{12,19}$/u),
            cvc: z.string().nullish(),
            brand: z.string().nullish(),
            exp_month: z.coerce.number().int().min(1).max(12),
            exp_year: z.coerce.number().int(),
            valid_until: z.string().nullish(),
            billing_address: z.object({ name: z.string().nullish() }).nullish(),
        })
        .nullish(),
});
export type SpendRequest = z.infer<typeof SpendRequestSchema>;

export const ApprovalLinkSchema = z.object({ approval_link: z.string() });
export const UserInfoSchema = z.object({ email: z.string().nullish() });
