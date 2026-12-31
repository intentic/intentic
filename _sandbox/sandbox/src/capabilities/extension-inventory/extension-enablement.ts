import { join } from "node:path";
import { z } from "zod";
import { fold } from "../../store/evolution/conversions.js";
import { defineDocument } from "../../store/evolution/documents.js";
import type { JsonFile } from "../../store/json-file.js";
import { openDocument } from "../../store/open-document.js";
import { stateRelPath } from "../../state-paths.js";
import { invalidateContributions } from "../contributions.js";

// The owner's per-extension on/off switch (<workspace>/.intentic/config/extension-enablement.json), keyed by the
// manifest-derived extension id (publisher.name), the same key extension-settings.json uses, so the choice
// survives a remove/re-add and the re-clone that is an update. ABSENT MEANS ENABLED: a fresh sandbox has no
// file at all, and an extension that ships in a later image is on the moment it lands rather than waiting for
// an entry to be written for it. One the image carries that is nothing but an app is off instead, until somebody gets it
// (installed-extensions.ts `isApp`).
const FileSchema = z.record(z.string(), z.boolean());
type EnablementFile = z.infer<typeof FileSchema>;

export const extensionEnablementDocument = defineDocument({
    path: stateRelPath(".intentic/config/extension-enablement.json"),
    schema: FileSchema,
    history: [
        // The two boards that became one (2026-12-31): off only for an owner who had switched both off.
        fold("switches Problems as Product health and Operations were", {
            from: ["intentic.product-health", "intentic.operations"],
            into: "intentic.problems",
            applies: (file) => Object.hasOwn(file, "intentic.product-health") || Object.hasOwn(file, "intentic.operations"),
            convert: (were, file) => {
                const now = file["intentic.problems"];
                return typeof now === "boolean" ? now : were["intentic.product-health"] !== false || were["intentic.operations"] !== false;
            },
        }),
    ],
});

// A handle per call: every handle on one path shares its write queue (queueOnFile), so two toggles never read the same
// map and the second erase the first's key.
const enablementFile = (root: string): JsonFile<EnablementFile> =>
    openDocument(extensionEnablementDocument, join(root, extensionEnablementDocument.path), { fallback: () => ({}) });

export const readExtensionEnablement = async (root: string): Promise<EnablementFile> => enablementFile(root).read();

// Each write moves the cached inventory itself, the moment it lands (contributions.ts): the watcher's batch for this
// file comes a debounce later, and a turn composed in between would run on the switch as it was.
export const writeExtensionEnablement = async (root: string, extensionId: string, enabled: boolean): Promise<void> => {
    try {
        await enablementFile(root).update((all) => ({ ...all, [extensionId]: enabled }));
    } finally {
        invalidateContributions();
    }
};

// Drops the key entirely, which is not the same as writing `true`: a removed extension that is installed again later
// must come back on the default (enabled), not on whatever the last owner of that id chose.
export const forgetExtensionEnablement = async (root: string, extensionId: string): Promise<void> => {
    try {
        await enablementFile(root).update((all) => {
            if (!(extensionId in all)) {
                // By reference, so jsonFile skips the write when there is nothing to drop.
                return all;
            }
            const { [extensionId]: _dropped, ...rest } = all;
            return rest;
        });
    } finally {
        invalidateContributions();
    }
};
