import {
    ShareLinkAccessSchema,
    ShareLinkExpirySchema,
    ShareLinkKeeperSchema,
    ShareLinkSourceSchema,
    ShareLinkStateSchema,
    ShareLinkViewerSchema,
    ShareManifestFileSchema,
} from "@intentic/sandbox-contract/schemas/share-link";
import { z } from "zod";
import { defineDocument } from "../store/evolution/documents.js";
import { openDocument } from "../store/open-document.js";

// THE LINKS THIS SANDBOX MADE, WITH THEIR KEYS. A link's secret is the only way to open its copy, and a password share's
// master key the only way to re-seal it without the password, which is never kept: so the whole list lives in the auth
// root, mode 0600, sealed when the sandbox has an at-rest key (store/encryption/at-rest.ts), out of every agent's reach,
// and nothing of it but the link itself (`url`) is ever answered, logged or audited.

const StoredManifestSchema = z.object({
    kind: z.enum(["file", "folder", "conversation"]),
    entry: z.string(),
    // The content key the version's files are sealed under (base64url), and the files by the blobs they are sealed in:
    // what a title or password change re-seals the manifest over, sending no file again.
    key: z.string(),
    files: z.array(ShareManifestFileSchema),
});

const StoredLinkSchema = z.object({
    id: z.string(),
    title: z.string(),
    source: ShareLinkSourceSchema,
    // Absent: the platform, which kept every link before a sandbox could.
    keptBy: ShareLinkKeeperSchema.optional(),
    // The conversation page in `public/` this link took over (share-old-pages.ts), whose address leads to it.
    page: z.string().optional(),
    access: ShareLinkAccessSchema,
    expiry: ShareLinkExpirySchema,
    expiresAt: z.number().nullable(),
    notify: z.boolean(),
    // The origin its keeper makes links on, as its create answered; for one kept here, the sandbox's own address as the
    // list last found it, so a new domain leaves no dead link.
    origin: z.string(),
    // The version its keeper last committed (0 before the first), and the highest one blobs were ever sent for: a blob
    // id is written once, so a retry after a failed upload takes the next one past both.
    version: z.number().int().nonnegative(),
    attempted: z.number().int().nonnegative(),
    state: ShareLinkStateSchema,
    error: z.string().optional(),
    createdAt: z.number(),
    updatedAt: z.number(),
    // Its keeper's counts as it last answered, shown while it cannot be reached.
    bytes: z.number(),
    views: z.number(),
    lastViewedAt: z.number().nullable(),
    viewers: z.array(ShareLinkViewerSchema),
    manifest: StoredManifestSchema.optional(),
    // base64url. The link's secret, and for a password share the master key (secret and password together).
    secret: z.string(),
    masterKey: z.string().optional(),
    // A commit may succeed without its response reaching us. Keep the candidate alongside the current copy until
    // its keeper confirms the version, so even a restart cannot discard the only usable password-derived key.
    pending: z.object({
        version: z.number().int().positive(),
        title: z.string(),
        updatedAt: z.number(),
        manifest: StoredManifestSchema,
        access: ShareLinkAccessSchema,
        masterKey: z.string().optional(),
    }).optional(),
});
export type StoredLink = z.infer<typeof StoredLinkSchema>;

const FileSchema = z.object({ links: z.array(StoredLinkSchema) });

export const shareLinksDocument = defineDocument({
    root: "auth",
    path: "share-links.json",
    schema: FileSchema,
});

export interface ShareLinkStore {
    // Newest first.
    readonly all: () => Promise<StoredLink[]>;
    readonly get: (id: string) => Promise<StoredLink | undefined>;
    // Adds or replaces by id.
    readonly put: (link: StoredLink) => Promise<void>;
    // Changes one link where it still is; a link removed meanwhile stays removed.
    readonly patch: (id: string, change: (link: StoredLink) => StoredLink) => Promise<StoredLink | undefined>;
    readonly remove: (id: string) => Promise<void>;
}

const sorted = (links: readonly StoredLink[]): StoredLink[] => links.toSorted((left, right) => right.createdAt - left.createdAt);

export const fileShareLinkStore = (path: string): ShareLinkStore => {
    const file = openDocument(shareLinksDocument, path, {
        fallback: () => ({ links: [] }),
        mode: 0o600,
        onUnreadable: "refuse",
        atRestPurpose: shareLinksDocument.path,
    });
    return {
        all: async () => sorted((await file.read()).links),
        get: async (id) => (await file.read()).links.find((link) => link.id === id),
        put: async (link) => {
            await file.update((current) => ({ links: [...current.links.filter((entry) => entry.id !== link.id), link] }));
        },
        patch: async (id, change) => {
            let changed: StoredLink | undefined;
            await file.update((current) => ({
                links: current.links.map((link) => {
                    if (link.id !== id) {
                        return link;
                    }
                    changed = change(link);
                    return changed;
                }),
            }));
            return changed;
        },
        remove: async (id) => {
            await file.update((current) => ({ links: current.links.filter((link) => link.id !== id) }));
        },
    };
};
