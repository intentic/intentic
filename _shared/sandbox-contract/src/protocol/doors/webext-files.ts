import { WebExtFileRefusalSchema, WebExtMediaAnswerSchema } from "../../schemas/webext.js";
import { WEBEXT_MEDIA_MAX_BYTES, WEBEXT_MEDIA_NAME_HEADER, WEBEXT_MEDIA_SOURCE_HEADER, webextFileUrl, webextMediaUrl } from "./webext-links.js";

// A browser's half of the two doors files cross by (webext-links.ts webextMediaUrl and webextFileUrl): a file it holds put
// into its sandbox, and a sandbox file collected for a ticket. The extension's own until 2026-12-23, and here since because
// Intentic Browser moves files by the same doors (_devices/host-agents). What is refused comes back as the agent's
// sentence, for each browser to refuse in its own way.

// The sandbox a browser is paired with, as its requests name it.
export interface PairedAt {
    readonly url: string;
    readonly token: string;
}

export type Refusable<T> = ({ readonly ok: true } & T) | { readonly ok: false; readonly message: string };

export interface SavedMedia {
    // Where the file now is in the sandbox, as the agent will read it.
    readonly path: string;
    readonly bytes: number;
    readonly mimeType: string;
}

export interface MediaToSave {
    readonly data: Uint8Array<ArrayBuffer>;
    readonly mimeType: string;
    // A suggested file-name stem, which the sandbox sanitizes.
    readonly name: string;
    // The page's host, which the sandbox's log line names.
    readonly source: string;
}

const NAME_LIMIT = 80;

export const saveToSandbox = async (sandbox: PairedAt, { data, mimeType, name, source }: MediaToSave): Promise<Refusable<SavedMedia>> => {
    const response = await fetch(webextMediaUrl(sandbox.url), {
        method: "POST",
        headers: {
            authorization: `Bearer ${sandbox.token}`,
            "content-type": mimeType,
            [WEBEXT_MEDIA_NAME_HEADER]: encodeURIComponent(name.slice(0, NAME_LIMIT)),
            [WEBEXT_MEDIA_SOURCE_HEADER]: source,
        },
        body: new Blob([data], { type: mimeType }),
        // allow(silent-catch): the refusal below says the sandbox was not reached; the network's own words name nothing to do
    }).catch(() => undefined);
    if (response === undefined) {
        return { ok: false, message: `This browser could not reach the sandbox to hand the file over, so nothing was saved.` };
    }
    // allow(silent-catch): a body that is not JSON is the unreadable answer refused just below, with its status
    const answer = WebExtMediaAnswerSchema.safeParse(await response.json().catch(() => undefined));
    if (!answer.success) {
        return { ok: false, message: `The sandbox did not take the file (${response.status}), so nothing was saved.` };
    }
    return answer.data;
};

export interface Collected {
    readonly data: Uint8Array<ArrayBuffer>;
    readonly name: string;
    readonly mimeType: string;
}

const nameSaid = (header: string | null): string => {
    try {
        return decodeURIComponent(header ?? "file") || "file";
        // allow(silent-catch): a name that does not decode is replaced by "file", which is what the person is shown
    } catch {
        return "file";
    }
};

// The file for `ticket`, from the sandbox that minted it, on this browser's own token.
export const collectFromSandbox = async (sandbox: PairedAt, ticket: string): Promise<Refusable<{ readonly file: Collected }>> => {
    const response = await fetch(webextFileUrl(sandbox.url), {
        method: "POST",
        headers: { authorization: `Bearer ${sandbox.token}`, "content-type": "application/json" },
        body: JSON.stringify({ ticket }),
        // allow(silent-catch): the refusal below says the sandbox was not reached; the network's own words name nothing to do
    }).catch(() => undefined);
    if (response === undefined) {
        return { ok: false, message: `This browser could not reach the sandbox to collect the file, so nothing was attached.` };
    }
    if (!response.ok) {
        // allow(silent-catch): a body that is not JSON is the unreadable refusal below, with its status
        const refusal = WebExtFileRefusalSchema.safeParse(await response.json().catch(() => undefined));
        return refusal.success
            ? refusal.data
            : { ok: false, message: `The sandbox did not hand the file over (${response.status}), so nothing was attached.` };
    }
    const data = new Uint8Array(await response.arrayBuffer());
    if (data.byteLength > WEBEXT_MEDIA_MAX_BYTES) {
        return { ok: false, message: `That file is larger than the ${WEBEXT_MEDIA_MAX_BYTES / 1_048_576} MB a page takes from the sandbox.` };
    }
    return {
        ok: true,
        file: {
            data,
            name: nameSaid(response.headers.get(WEBEXT_MEDIA_NAME_HEADER)),
            mimeType: response.headers.get("content-type") ?? "application/octet-stream",
        },
    };
};
