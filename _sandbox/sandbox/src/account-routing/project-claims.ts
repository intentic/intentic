import type { Config } from "../env.config.js";
import { routeClientOf } from "./route-client.js";

// Who answers for a project on the owner's account, other than this sandbox: nobody, another sandbox (by name, where the
// platform could give one), or unknown with why. Asked after `claimedHere`, so "this sandbox" is already ruled out.
export type ClaimHolder =
    | { readonly state: "none" }
    | { readonly state: "other"; readonly name?: string }
    | { readonly state: "unknown"; readonly reason: string };

export const holderOf = async (config: Config, project: string): Promise<ClaimHolder> => {
    // A report as nobody in particular: the platform searches this sandbox's owner's claims, as it always did.
    const resolved = await routeClientOf({ config }).routeTo({ scope: "report", project });
    if (resolved.ok) {
        return { state: "other", name: resolved.value.name };
    }
    if (resolved.status === 404) {
        return { state: "none" };
    }
    // 409: claimed by a sandbox that has never come online, so the directory has no address (and no name) to give.
    return resolved.status === 409 ? { state: "other" } : { state: "unknown", reason: resolved.message };
};
