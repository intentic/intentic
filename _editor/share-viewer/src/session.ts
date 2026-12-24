import type { SharePass, ShareReportBody, ShareViewerStatus } from "@intentic/api-contract/ingress/share-schemas";
import {
    base64UrlToBytes,
    bytesToBase64Url,
    ISHARE_PASSWORD_SALT_BYTES,
    ishareMasterKey,
    isharePasswordCheck,
    isharePasswordKey,
} from "@intentic/sandbox-contract/protocol/crypto/ishare";
import type { ShareManifest, ShareManifestFile } from "@intentic/sandbox-contract/schemas/share-link";
import { shallowRef, type ShallowRef } from "vue";
import { ShareApiError, type ShareApi, shareApi } from "./api";
import { type BlobReader, filesReader, OpenError, type OpenProgress, openFile, openManifest } from "./open";

// One visit to one share: what the platform says of it, the wall between the visitor and its manifest, and every file
// opened so far. The link's secret and the keys made from it live in this closure and nowhere else; a reload starts
// again from the fragment.

export type LiveStatus = Extract<ShareViewerStatus, { state: `live` }>;
export type Sender = LiveStatus[`sender`];

export type ViewerState =
    | { readonly kind: `loading` }
    | { readonly kind: `closed`; readonly why: `expired` | `removed` | `held` | `unknown` }
    // No answer from the share host at all.
    | { readonly kind: `unreachable` }
    | { readonly kind: `password`; readonly sender: Sender }
    // `again`: a pass ran out while the page was open.
    | { readonly kind: `sign-in`; readonly sender: Sender; readonly googleClientId: string | null; readonly again: boolean }
    | { readonly kind: `opening`; readonly sender: Sender }
    // The manifest did not open under this link's key: the key was changed on the way.
    | { readonly kind: `damaged`; readonly sender?: Sender }
    | { readonly kind: `open`; readonly sender: Sender; readonly manifest: ShareManifest };

// How an attempt at a wall ended, for the wall to word.
export type WallOutcome =
    | { readonly ok: true }
    | { readonly ok: false; readonly code: `wrong-password` | `wrong-code` | `not-invited` | `network` | `unexpected` }
    | { readonly ok: false; readonly code: `too-many-attempts`; readonly retryAfter?: number };

export interface ShareSession {
    readonly id: string;
    readonly state: ShallowRef<ViewerState>;
    // Whether a report has anyone to go to: a copy the sandbox keeps itself has no one behind it but its sender.
    readonly reports: boolean;
    readonly start: () => Promise<void>;
    readonly unlock: (password: string, onProgress: (fraction: number) => void) => Promise<WallOutcome>;
    readonly emailCode: (email: string) => Promise<WallOutcome>;
    readonly emailVerify: (email: string, code: string) => Promise<WallOutcome>;
    readonly google: (credential: string) => Promise<WallOutcome>;
    // A file's plaintext, opened once and kept for the visit.
    readonly file: (file: ShareManifestFile, onProgress?: OpenProgress) => Promise<Uint8Array>;
    // The link's secret as a report carries it, when the visitor chooses to include it.
    readonly report: (body: Omit<ShareReportBody, `secret`>, includeKey: boolean) => Promise<void>;
}

type WallFailure = Exclude<WallOutcome, { readonly ok: true }>;

const failureOf = (error: ShareApiError): WallFailure => {
    switch (error.code) {
        case `too-many-attempts`:
            return error.retryAfter === undefined ? { ok: false, code: error.code } : { ok: false, code: error.code, retryAfter: error.retryAfter };
        case `wrong-password`:
        case `wrong-code`:
        case `not-invited`:
        case `network`:
            return { ok: false, code: error.code };
        default:
            return { ok: false, code: `unexpected` };
    }
};

// A wall's call, its refusal turned into an outcome the wall words; anything else is a fault and still throws.
const attempt = async <T>(call: () => Promise<T>): Promise<{ readonly ok: true; readonly value: T } | WallFailure> => {
    try {
        return { ok: true, value: await call() };
    } catch (error) {
        if (error instanceof ShareApiError) {
            return failureOf(error);
        }
        throw error;
    }
};

class Visit implements ShareSession {
    readonly state = shallowRef<ViewerState>({ kind: `loading` });
    private live: LiveStatus | undefined;
    private reader: BlobReader | undefined;
    // A password share's check, kept so a pass that runs out is renewed without asking again.
    private check: string | undefined;
    private readonly opened = new Map<string, Promise<Uint8Array>>();

    constructor(
        private readonly link: { readonly id: string; readonly secret: Uint8Array },
        private readonly api: ShareApi,
    ) {}

    get id(): string {
        return this.link.id;
    }

    get reports(): boolean {
        return this.live?.reports !== false;
    }

    private get sender(): Sender {
        return this.live?.sender ?? { name: ``, email: null };
    }

    private get linkMaster(): Uint8Array {
        return ishareMasterKey({ id: this.link.id, secret: this.link.secret });
    }

    readonly start = async (): Promise<void> => {
        this.opened.clear();
        this.live = undefined;
        this.reader = undefined;
        this.check = undefined;
        this.state.value = { kind: `loading` };
        let status: ShareViewerStatus;
        try {
            status = await this.api.status();
        } catch (error) {
            if (error instanceof ShareApiError) {
                this.state.value = { kind: `unreachable` };
                return;
            }
            throw error;
        }
        if (status.state !== `live`) {
            this.state.value = { kind: `closed`, why: status.state };
            return;
        }
        this.live = status;
        if (status.gate === `password`) {
            this.state.value = { kind: `password`, sender: status.sender };
        } else if (status.gate === `sign-in`) {
            this.state.value = { kind: `sign-in`, sender: status.sender, googleClientId: status.googleClientId, again: false };
        } else {
            await this.openWith(this.linkMaster, undefined);
        }
    };

    // With a key and (on a gated share) a pass: the manifest, and the share is open.
    private async openWith(master: Uint8Array, pass: SharePass | undefined): Promise<void> {
        const manifestId = pass?.manifest ?? this.live?.manifest ?? undefined;
        this.opened.clear();
        this.reader = undefined;
        const reader = pass === undefined ? { api: this.api, key: master } : { api: this.api, key: master, pass: pass.pass };
        if (manifestId === undefined) {
            this.state.value = { kind: `closed`, why: `unknown` };
            return;
        }
        this.state.value = { kind: `opening`, sender: this.sender };
        try {
            const manifest = await openManifest(reader, manifestId);
            this.reader = filesReader(reader, manifest);
            this.state.value = { kind: `open`, sender: this.sender, manifest };
        } catch (error) {
            if (error instanceof OpenError) {
                this.state.value = { kind: `damaged`, sender: this.sender };
            } else if (error instanceof ShareApiError) {
                // A gate, the live version or an expiry may have changed since status(). Retry from status.
                this.state.value = { kind: `unreachable` };
            } else {
                throw error;
            }
        }
    }

    readonly unlock = async (password: string, onProgress: (fraction: number) => void): Promise<WallOutcome> => {
        const salt = base64UrlToBytes(this.live?.passwordSalt ?? ``);
        if (salt?.length !== ISHARE_PASSWORD_SALT_BYTES) {
            return { ok: false, code: `unexpected` };
        }
        const passwordKey = await isharePasswordKey({ id: this.link.id, password, salt, onProgress });
        const check = bytesToBase64Url(isharePasswordCheck(this.link.id, passwordKey));
        const answer = await attempt(() => this.api.unlock(check));
        if (!answer.ok) {
            return answer;
        }
        this.check = check;
        await this.openWith(ishareMasterKey({ id: this.link.id, secret: this.link.secret, passwordKey }), answer.value);
        return { ok: true };
    };

    readonly emailCode = async (email: string): Promise<WallOutcome> => {
        const answer = await attempt(() => this.api.emailCode(email));
        return answer.ok ? { ok: true } : answer;
    };

    readonly emailVerify = (email: string, code: string): Promise<WallOutcome> => this.signedIn(() => this.api.emailVerify(email, code));

    readonly google = (credential: string): Promise<WallOutcome> => this.signedIn(() => this.api.google(credential));

    private async signedIn(call: () => Promise<SharePass>): Promise<WallOutcome> {
        const answer = await attempt(call);
        if (!answer.ok) {
            return answer;
        }
        await this.openWith(this.linkMaster, answer.value);
        return { ok: true };
    }

    // A pass that ran out mid-visit: a password share renews it from the kept check; a sign-in share asks again.
    private async renewPass(): Promise<boolean> {
        if (this.check !== undefined && this.reader !== undefined) {
            const pass = await this.api.unlock(this.check);
            this.reader = { ...this.reader, pass: pass.pass };
            return true;
        }
        if (this.live?.gate === `sign-in`) {
            this.state.value = { kind: `sign-in`, sender: this.live.sender, googleClientId: this.live.googleClientId, again: true };
        }
        return false;
    }

    readonly file = (entry: ShareManifestFile, onProgress?: OpenProgress): Promise<Uint8Array> => {
        const known = this.opened.get(entry.blob);
        if (known !== undefined) {
            return known;
        }
        const job = this.openOne(entry, onProgress === undefined ? {} : { onProgress });
        this.opened.set(entry.blob, job);
        // A failed open is not kept, so the visitor can try again.
        job.catch(() => {
            if (this.opened.get(entry.blob) === job) {
                this.opened.delete(entry.blob);
            }
        });
        return job;
    };

    private async openOne(entry: ShareManifestFile, options: { readonly onProgress?: OpenProgress }): Promise<Uint8Array> {
        if (this.reader === undefined) {
            throw new OpenError(`sealed`);
        }
        try {
            return await openFile(this.reader, entry, options);
        } catch (error) {
            if (error instanceof ShareApiError && error.code === `pass-required` && (await this.renewPass())) {
                return openFile(this.reader, entry, options);
            }
            throw error;
        }
    }

    readonly report = async (body: Omit<ShareReportBody, `secret`>, includeKey: boolean): Promise<void> => {
        await this.api.report(includeKey ? { ...body, secret: bytesToBase64Url(this.link.secret) } : body);
    };
}

export const createShareSession = (link: { readonly id: string; readonly secret: Uint8Array }, api: ShareApi = shareApi(link.id)): ShareSession =>
    new Visit(link, api);
