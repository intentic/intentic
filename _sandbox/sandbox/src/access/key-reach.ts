import type { ControlScope } from "@intentic/sandbox-contract/policy/control-scopes";
import { OWNER_REACH, type Reach } from "../auth/actor.js";
import { opt } from "../opt.js";
import { serviceStanding, type ServiceStandingDeps } from "./service-standing.js";

/* WHAT AN API KEY'S HOLDER MAY SEE AND CHANGE, inside the routes its scope opens (auth/tokens/control-tokens.ts). One that
 * names no bot acts for the owner, whole. One that names a bot reaches what that bot's runs do: its steward's folders held
 * under its shared access's, read on every request, so narrowing either narrows the key at once. (2026-12-28) Before
 * this only the turns such a key started were held to anything, and not to the folders. */

export type KeyReach = { readonly ok: true; readonly reach: Reach } | { readonly ok: false; readonly reason: string };

export const keyReach = async (
    deps: ServiceStandingDeps,
    { scope, runAs }: { readonly scope: ControlScope; readonly runAs?: string | undefined },
): Promise<KeyReach> => {
    if (runAs === undefined) {
        return { ok: true, reach: OWNER_REACH };
    }
    const standing = await serviceStanding(deps, runAs);
    // No email, so no home, private conversation or marker of its steward's; and no hand of its own in the files, which
    // a bot changes through the turns it starts.
    return standing.ok
        ? { ok: true, reach: { tier: scope === "read" ? "viewer" : "collaborator", edits: "none", ...opt("areas", standing.areas) } }
        : { ok: false, reason: standing.reason };
};
