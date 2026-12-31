import { ProjectClaimsSchema } from "@intentic/api-contract/ingress";
import { parseJsonOr } from "@intentic/base/json";
import type { Config } from "../env.config.js";
import { callPlatform } from "./platform-relay.js";

type ClaimedHere = { readonly ok: true; readonly projects: readonly string[] } | { readonly ok: false; readonly status: number; readonly problem: string };

// The projects this sandbox claims, as the platform lists them.
export const claimedHere = async (config: Config): Promise<ClaimedHere> => {
    const answer = await callPlatform(config, { route: "projectsMine", unreached: "nothing was read" });
    const claims = ProjectClaimsSchema.safeParse(parseJsonOr(answer.body, undefined));
    if (answer.status !== 200 || !claims.success) {
        return { ok: false, status: answer.status, problem: `the platform did not list this sandbox's projects (${answer.status}): ${answer.body.slice(0, 300)}` };
    }
    return { ok: true, projects: claims.data.projects };
};
