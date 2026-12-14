import {
    type SharePass,
    SharePassSchema,
    type ShareReportBody,
    SHARE_VIEWER_PATHS,
    type ShareViewerError,
    ShareViewerErrorSchema,
    type ShareViewerStatus,
    ShareViewerStatusSchema,
    shareViewerPath,
} from "@intentic/api-contract/ingress/share-schemas";
import type { z } from "zod";

// The share host's viewer routes (SHARE_VIEWER_PATHS), same-origin. Nothing sent here carries the link's secret,
// except a report whose sender ticked the box that hands it to Intentic's reviewers.

// Why a call did not answer: one of the platform's own codes, or `network` (no answer at all) or `unexpected` (an
// answer this page cannot read).
export type ShareApiFailure = ShareViewerError[`error`] | `network` | `unexpected`;

export class ShareApiError extends Error {
    constructor(
        readonly code: ShareApiFailure,
        // Seconds until another attempt is taken, with `too-many-attempts`.
        readonly retryAfter?: number,
    ) {
        super(`share api: ${code}`);
        this.name = `ShareApiError`;
    }
}

// End exclusive, as ishareChunkSpan gives it.
export interface ByteRange {
    readonly start: number;
    readonly end: number;
}

export interface ShareApi {
    readonly status: () => Promise<ShareViewerStatus>;
    readonly unlock: (check: string) => Promise<SharePass>;
    readonly emailCode: (email: string) => Promise<void>;
    readonly emailVerify: (email: string, code: string) => Promise<SharePass>;
    readonly google: (credential: string) => Promise<SharePass>;
    // A blob's ciphertext, whole or one range of it; the Response is ok (200 or 206) or this throws.
    readonly blob: (blobId: string, options?: { readonly range?: ByteRange; readonly pass?: string; readonly signal?: AbortSignal }) => Promise<Response>;
    readonly report: (body: ShareReportBody) => Promise<void>;
}

// What the routes take, as ShareUnlockBody, ShareEmailCodeBody, ShareEmailVerifyBody, ShareGoogleBody and ShareReportBody
// spell them.
type ViewerBody =
    | { readonly check: string }
    | { readonly email: string; readonly code?: string }
    | { readonly credential: string }
    | ShareReportBody;

const JSON_HEADERS = { "content-type": `application/json`, accept: `application/json` } as const;

// What the client fetches with: the browser's fetch, or a test's stand-in for the share host.
export type ShareFetch = (url: string, init: RequestInit) => Promise<Response>;

export const shareApi = (id: string, fetcher: ShareFetch = (url, init) => globalThis.fetch(url, init)): ShareApi => {
    const path = (route: string, params: Readonly<Record<string, string>> = {}): string => shareViewerPath(route, { id, ...params });

    const send = async (url: string, init: RequestInit): Promise<Response> => {
        let response: Response;
        try {
            response = await fetcher(url, { credentials: `same-origin`, referrerPolicy: `no-referrer`, ...init });
        } catch (error) {
            if (error instanceof Error && error.name === `AbortError`) {
                throw error;
            }
            throw new ShareApiError(`network`);
        }
        if (!response.ok) {
            throw await failureOf(response);
        }
        return response;
    };

    const passOf = async (response: Response): Promise<SharePass> => {
        const pass = await bodyAs(response, SharePassSchema);
        if (pass === undefined) {
            throw new ShareApiError(`unexpected`);
        }
        return pass;
    };

    const post = (url: string, body: ViewerBody): Promise<Response> => send(url, { method: `POST`, headers: JSON_HEADERS, body: JSON.stringify(body) });

    return {
        status: async () => {
            try {
                const response = await send(path(SHARE_VIEWER_PATHS.status), { headers: { accept: `application/json` }, cache: `no-store` });
                const status = await bodyAs(response, ShareViewerStatusSchema);
                if (status === undefined) {
                    throw new ShareApiError(`unexpected`);
                }
                return status;
            } catch (error) {
                // One answer for every share that does not open; a bare 404 or 410 says the same.
                if (error instanceof ShareApiError && (error.code === `not-found` || error.code === `gone`)) {
                    return { state: error.code === `gone` ? `removed` : `unknown` };
                }
                throw error;
            }
        },
        unlock: async (check) => passOf(await post(path(SHARE_VIEWER_PATHS.unlock), { check })),
        emailCode: async (email) => {
            await post(path(SHARE_VIEWER_PATHS.emailCode), { email });
        },
        emailVerify: async (email, code) => passOf(await post(path(SHARE_VIEWER_PATHS.emailVerify), { email, code })),
        google: async (credential) => passOf(await post(path(SHARE_VIEWER_PATHS.google), { credential })),
        blob: (blobId, options = {}) => {
            const headers: Record<string, string> = {};
            if (options.range !== undefined) {
                headers[`range`] = `bytes=${options.range.start}-${options.range.end - 1}`;
            }
            if (options.pass !== undefined) {
                headers[`authorization`] = `Bearer ${options.pass}`;
            }
            const init: RequestInit = { headers };
            if (options.signal !== undefined) {
                init.signal = options.signal;
            }
            return send(path(SHARE_VIEWER_PATHS.blob, { blobId }), init);
        },
        report: async (body) => {
            await post(path(SHARE_VIEWER_PATHS.report), body);
        },
    };
};

const BY_STATUS: ReadonlyMap<number, ShareApiFailure> = new Map([
    [401, `pass-required`],
    [403, `pass-required`],
    [404, `not-found`],
    [410, `gone`],
    [429, `too-many-attempts`],
]);

// A response's JSON body as `schema` reads it, or undefined for a body that is not JSON or not that.
const bodyAs = async <T>(response: Response, schema: z.ZodType<T>): Promise<T | undefined> => {
    // allow(silent-catch): a body that does not parse says no more than a missing one; the status still speaks for it.
    const result = schema.safeParse(await response.json().catch(() => undefined));
    return result.success ? result.data : undefined;
};

// A refusal as its code: the platform words none of them, so the page does. A body that is not one of the codes
// still says something by its status.
const failureOf = async (response: Response): Promise<ShareApiError> => {
    const body = await bodyAs(response, ShareViewerErrorSchema);
    const header = Number(response.headers.get(`retry-after`));
    const headerWait = Number.isFinite(header) && header > 0 ? Math.ceil(header) : undefined;
    if (body !== undefined) {
        return new ShareApiError(body.error, body.retryAfter ?? headerWait);
    }
    return new ShareApiError(BY_STATUS.get(response.status) ?? `unexpected`, headerWait);
};
