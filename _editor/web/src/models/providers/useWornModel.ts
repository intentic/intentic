import { type ModelSource, pinnedAccount } from "@intentic/sandbox-contract/models/model-pins";
import { type Role, roleCardLadder, roleModels } from "@intentic/sandbox-contract/schemas/roles";
import type { ModelPin } from "@intentic/sandbox-contract/schemas/agent";
import { type Ref, watchEffect } from "vue";
import type { ComposerSelection } from "../conversations/session/composerSelection";
import { useRoles } from "../sandbox/roles/useRoles";
import { type SandboxSettingsSeam, useSandboxSettings } from "../sandbox/useSandboxSettings";
import { openingPin, readConnectedCatalogs, readLatestCatalogs, roleSources } from "./roleModel";

// (2026-12-23) THE MODEL A ROLE PUTS ON A CHAT: the one its setup opens on now (schemas/roles.ts roleJob, placed on the
// Jobs page), read as the daemon reads it for a turn that names no model. A role on no setup puts none on, and the chat
// keeps the one it has. Picked by hand (paneRole.ts) or by the router (chatRoute.ts), a role is worn the same way.

type Worn = Pick<Role, "id" | "models">;

// What is read to answer it: the settings and cards of the sandbox in front, and the connected models with what each has
// left. Handed in whole by a suite; the app's own otherwise.
export interface WornModelSeam extends Pick<SandboxSettingsSeam, "settings"> {
    readonly roles: Readonly<Ref<readonly Role[]>>;
    readonly sources: Readonly<Ref<readonly ModelSource[]>>;
    /** The first of a setup's models with allowance left now. */
    readonly opening: (chain: readonly ModelPin[]) => ModelPin | undefined;
    readonly readConnected: () => void;
    readonly readLatest: (pins: readonly ModelPin[]) => void;
}

const live = (): WornModelSeam => ({
    settings: useSandboxSettings().settings,
    roles: useRoles().roles,
    sources: roleSources,
    opening: (chain) => openingPin(chain, Date.now()),
    readConnected: readConnectedCatalogs,
    readLatest: readLatestCatalogs,
});

export const useWornModel = ({ settings, roles, sources, opening, readConnected, readLatest }: WornModelSeam = live()) => {
    const stored = () => ({ modelSetups: settings.value?.modelSetups ?? [], roleSetups: settings.value?.roleSetups });

    // A setup nobody edited is worked out from the connected catalogs, and an entry on the latest of its line from its
    // provider's. Both are read once the cards are, so a role put on later answers at once. An effect and not a watch on
    // the cards, since which providers are connected (readConnected) may land after them.
    watchEffect(() => {
        const ladders = settings.value === undefined ? [] : roles.value.map((role) => roleCardLadder(role, stored()));
        if (ladders.some((ladder) => ladder.kind === `preset`)) {
            readConnected();
        }
        readLatest(ladders.flatMap((ladder) => (ladder.kind === `pins` ? ladder.pins : [])));
    });

    /** The model a chat put on this role opens on, or undefined for a role that names none. */
    const modelOf = (role: Worn): ModelPin | undefined => opening(roleModels(role, stored(), sources.value));

    /** Puts the role's model on the chat, answering whether it had one. */
    const wearModelOf = (selection: Pick<ComposerSelection, "apply">, role: Worn): boolean => {
        const pin = modelOf(role);
        if (pin === undefined) {
            return false;
        }
        selection.apply({ kind: `wearModel`, pin });
        // After wearModel, never before: pointing at a provider puts that provider's own remembered account on.
        const account = pinnedAccount(pin);
        if (account !== undefined) {
            selection.apply({ kind: `set`, picks: { account } });
        }
        return true;
    };

    return { modelOf, wearModelOf };
};
