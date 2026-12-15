import type { Services } from "../../composition.js";
import { subscribeWorkspaceChanges } from "../../workspace/watch/workspace-watch.js";
import { filesCallHandlers } from "./files-calls.js";
import { createFilesHints } from "./files-hints.js";
import { fileHashes } from "./files-listing.js";

/* FILES SHARED BETWEEN CONTACTS, both sides as the daemon runs them (2026-12-14). Sharing: the `files.*` calls served on
 * the calls door (files-calls.ts), and `files.changed` sent to each contact whose shared folders moved (files-hints.ts).
 * Mirroring: each contact's mirror kept (mirrors.ts), synced a second after that contact says its files moved. The design
 * and its invariants: docs/architecture/links.md#shared-files. */

type SharingServices = Pick<Services, "s2s" | "workspace" | "areas" | "textSearch" | "files" | "workspaceWritten" | "history" | "audit" | "events" | "logger" | "config">;

// The mirroring side: `files.changed` heard, and every mirror kept.
const startMirroring = (services: Pick<Services, "s2s" | "contactMirrors">): (() => void) => {
    const unregister = services.s2s.kinds.register("files.changed", async ({ contact }) =>
        contact === undefined
            ? { refused: "not_contact", error: "only a contact says its files moved" }
            : { stored: true, after: async () => services.contactMirrors.request(contact.id) },
    );
    const stopMirrors = services.contactMirrors.start();
    return () => {
        unregister();
        stopMirrors();
    };
};

/** Serves `files.*`, tells contacts when what they are shared moved, and keeps every contact's mirror; answers the stop. */
export const startSharedFiles = (services: SharingServices & Pick<Services, "contactMirrors">): (() => void) => {
    const stopMirroring = startMirroring(services);
    const root = services.workspace.root;
    const stopServing = services.s2s.calls.door.serve(
        filesCallHandlers({
            root,
            areas: async () => services.areas.list(),
            listing: { root, rgPath: services.config.rgPath === "" ? undefined : services.config.rgPath, hashes: fileHashes() },
            textSearch: services.textSearch,
            trash: async (abs, path) => services.files.trash.put(abs, path),
            wrote: (absPaths) => {
                services.workspaceWritten(absPaths);
                services.history.notifyUserWrite();
            },
            audit: (event) => services.audit.record(event),
            logger: services.logger,
        }),
    );
    const hints = createFilesHints({ contacts: services.s2s.contacts, outbox: services.s2s.outbox, logger: services.logger });
    const told = (sending: Promise<void>): void => {
        void sending.catch((error: Error) => services.logger.warn({ err: error }, "contact: telling contacts their shared files moved failed"));
    };
    const unsubscribes = [
        subscribeWorkspaceChanges((paths) => told(hints.changed(paths))),
        services.events.subscribe("access.revoked", ({ email }) => told(hints.personChanged(email))),
    ];
    return () => {
        stopMirroring();
        stopServing();
        hints.stop();
        for (const unsubscribe of unsubscribes) {
            unsubscribe();
        }
    };
};
