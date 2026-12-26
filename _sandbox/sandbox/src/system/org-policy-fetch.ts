import type { Config } from "../env.config.js";
import type { OrgAskBody } from "@intentic/api-contract/ingress";
import type { OrgPolicyFetch } from "../org/org-policy.js";
import { errorMessage } from "@intentic/base/errors";
import { callIngress } from "./platform-client.js";

// Asks the platform this sandbox is registered with, over its connect token. Only a 200 is an answer; anything else is
// undefined, which the holder reads as "keep what is held".
export const platformOrgPolicyFetch =
    (config: Config): OrgPolicyFetch =>
    async (ask, signal) => {
        const answer = await callIngress(config, { route: "orgPolicy", input: ask, signal });
        return answer.status === 200 ? answer.data : undefined;
    };

// Somebody pressed a button and watches it: a platform this slow is said to be away, rather than after the minute other
// calls give it.
const ASK_IDLE_MS = 10_000;

// Why something could not be put before the organisation's admins; undefined once it is. `unheard` where the platform
// never answered, so it may have kept the ask all the same.
export interface OrgAskFailure {
    readonly refused: string;
    readonly unheard?: true;
}
export type OrgAskSend = (body: OrgAskBody) => Promise<OrgAskFailure | undefined>;

export const platformOrgAsk =
    (config: Config): OrgAskSend =>
    async (body) => {
        if (config.platform.url === "" || config.connectToken === "") {
            return { refused: "this sandbox is not registered with a platform" };
        }
        try {
            const { status, refusal } = await callIngress(config, { route: "orgAsk", input: body, idleMs: ASK_IDLE_MS });
            return status === 200 ? undefined : { refused: refusal ?? `the platform answered HTTP ${status}` };
        } catch (error) {
            return { refused: errorMessage(error), unheard: true };
        }
    };
