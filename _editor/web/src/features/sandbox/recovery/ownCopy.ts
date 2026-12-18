import type { SandboxSummary } from "@intentic/api-contract";
import type { RememberedSandbox } from "../../../client/directory/deviceDirectory";

// The handoff a sandbox's own editor copy accepts (_editor/desktop-app/local/copyHandoff.ts). Only the daemon session
// and the remembered row's public facts cross origins; no platform cookie, connect token or account directory does.
export interface OwnCopyHandoff {
    readonly v: 1;
    readonly session: { readonly token: string; readonly expiresAt: number; readonly email: string };
    readonly sandbox: {
        readonly id?: string;
        readonly name?: string;
        readonly tier?: SandboxSummary[`tier`];
    };
}

const base64url = (bytes: Uint8Array): string =>
    btoa(Array.from(bytes, (byte) => String.fromCodePoint(byte)).join(``))
        .replaceAll(`+`, `-`)
        .replaceAll(`/`, `_`)
        .replace(/=+$/u, ``);

/** UTF-8 JSON as unpadded base64url: the exact wire format ic's encoder and the copy's decoder share. */
export const encodeOwnCopyHandoff = (handoff: OwnCopyHandoff): string => base64url(new TextEncoder().encode(JSON.stringify(handoff)));

/** The one-sandbox editor on the daemon itself, opened with this browser's already-held session for that daemon. */
export const ownCopyUrl = (entry: Pick<RememberedSandbox, `daemonUrl` | `id` | `name` | `tier`>, session: OwnCopyHandoff[`session`]): string => {
    const handoff: OwnCopyHandoff = { v: 1, session, sandbox: { id: entry.id, name: entry.name, tier: entry.tier } };
    return `${entry.daemonUrl.replace(/\/+$/u, ``)}/editor/#handoff=${encodeOwnCopyHandoff(handoff)}`;
};
