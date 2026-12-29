import type { ModelRole } from "@intentic/sandbox-contract/models/model-roles";
import type { SandboxSettings } from "@intentic/sandbox-contract/schemas/settings";
import { noteAudit } from "../audit/audit-http.js";
import { settingsDiff } from "../audit/settings-diff.js";
import { opt } from "../opt.js";
import { saveSettings, type SettingsSaver } from "./save-settings.js";

/**
 * Moves jobs on the model ladder for a request that is no save of the settings: refused where the organisation pinned them
 * and audited, as a save is. `placed` answers undefined where nothing is to move, and is asked again as it is written.
 */
export const savePlacement = async (
    services: SettingsSaver,
    placed: (settings: SandboxSettings) => Record<ModelRole, string> | undefined,
): Promise<{ readonly settings: SandboxSettings; readonly moved: boolean }> => {
    const stands = await services.sandboxSettings.get();
    if (placed(stands) === undefined) {
        return { settings: stands, moved: false };
    }
    const { before, after } = await saveSettings(services, (settings) => opt("roleSetups", placed(settings)));
    noteAudit({ details: { changed: settingsDiff(before, after) } });
    return { settings: after, moved: true };
};
