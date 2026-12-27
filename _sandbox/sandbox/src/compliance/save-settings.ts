import { ORPCError } from "@orpc/server";
import type { SandboxSettings } from "@intentic/sandbox-contract/schemas/settings";
import { settingsPinRefusal } from "./org-pins.js";
import type { Services } from "../composition.js";
import { ManifestUnreadableError } from "../store/json-file.js";
import type { SettingsWrite } from "../settings/settings-store.js";
import { reconcileBakedSkills } from "../settings/skills.js";

export type SettingsSaver = Pick<Services, "sandboxSettings" | "orgPolicy" | "audit" | "logger" | "files" | "workspace">;

/** Saves some settings, whoever asks: refused where the organisation pinned them, and what they decide brought in step. */
export const saveSettings = async (
    services: SettingsSaver,
    change: (current: SandboxSettings) => Partial<SandboxSettings>,
): Promise<SettingsWrite> => {
    // A save that would undo what the sandbox's organisation pinned is refused with the items named, rather than
    // stored pinned and leaving the page showing a value that did not stick (org-pins.ts).
    const stands = await services.sandboxSettings.get();
    const pinned = await settingsPinRefusal(services.orgPolicy, { ...stands, ...change(stands) });
    if (pinned !== undefined) {
        throw new ORPCError("FORBIDDEN", { message: pinned.error, data: pinned });
    }
    const written = await services.sandboxSettings.patch(change).catch((error: unknown) => {
        // The owner's file to fix, not a server fault: the message names it and what this build could not read.
        if (error instanceof ManifestUnreadableError) {
            throw new ORPCError("CONFLICT", { message: error.message });
        }
        throw error;
    });
    // Converges the baked tools with the new list for the next turn; a failed write only warns, the save still
    // succeeds.
    if (change(written.before).skills !== undefined) {
        await reconcileBakedSkills(services, written.after.skills).catch((error: unknown) =>
            services.logger.warn({ err: error }, "skill reconcile failed"),
        );
    }
    // The audit block saved here is the one the trail's own check (audit-service.ts) need not report as changed behind
    // its back.
    await services.audit.adoptSettings(written.after.audit);
    return written;
};
