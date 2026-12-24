import { join } from "node:path";
import type { OwnDomain } from "@intentic/sandbox-contract/ids/own-domain";
import { z } from "zod";
import { defineDocument } from "../evolution/documents.js";
import { openDocument } from "../open-document.js";
import { readJsonMarkerSync } from "../plain-files/json-marker.js";

/* THE DOMAIN OF ITS OWNER'S THIS SANDBOX ANSWERS AT (2026-12-24), besides its own address. The owner sets it on the
 * platform, which checks it and orders its certificate, and the sandbox hears it on an accepted announce. Kept here, so
 * a restart while the platform is down goes on answering at it. Read by what classifies a host: netd, which is handed it
 * in its listen config (bootstrap/netd-door.ts), and the preview guard (auth/previews/preview-guard.ts). It sits in
 * store/ because system/ (the announce) writes it and auth/ reads it, and either importing the other would close a
 * cycle. */

const OwnDomainSchema = z.object({ domain: z.string().min(1).max(253).nullable() });
export const ownDomainDocument = defineDocument({
    root: "history",
    path: "own-domain.json",
    // The platform names the target its own when it first announces.
    portability: "identity",
    schema: OwnDomainSchema,
});

export interface OwnDomainHolder {
    // The domain with this sandbox's id; undefined without one, and for a sandbox with no minted id to stand beside.
    readonly current: () => OwnDomain | undefined;
    // What an announce named, null for none; every hourly one names it again, so only a change is written and told.
    readonly learn: (domain: string | null) => Promise<void>;
    readonly onChange: (listener: () => void) => () => void;
}

export const holdOwnDomain = (historyRoot: string, sandboxId: string | undefined): OwnDomainHolder => {
    const path = join(historyRoot, ownDomainDocument.path);
    const listeners = new Set<() => void>();
    let domain = historyRoot === "" ? null : (readJsonMarkerSync(path, OwnDomainSchema)?.domain ?? null);
    return {
        current: () => (domain === null || sandboxId === undefined ? undefined : { domain, sandboxId }),
        learn: async (named) => {
            if (named === domain) {
                return;
            }
            domain = named;
            for (const listener of listeners) {
                listener();
            }
            await openDocument(ownDomainDocument, path, { fallback: () => ({ domain: null }) }).update(() => ({ domain: named }));
        },
        onChange: (listener) => {
            listeners.add(listener);
            return () => void listeners.delete(listener);
        },
    };
};
