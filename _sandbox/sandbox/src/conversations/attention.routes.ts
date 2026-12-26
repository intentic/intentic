import { agentsContract } from "@intentic/sandbox-contract/contracts/agents.contract";
import { EVERYONES, fleetAttention, needsReader } from "@intentic/sandbox-contract/models/board/places";
import type { Reader } from "@intentic/sandbox-contract/schemas/agent-people";
import { tierAtLeast } from "@intentic/sandbox-contract/schemas/shared";
import { turnWorking } from "@intentic/sandbox-contract/models/agent-standing";
import { implement } from "@orpc/server";
import type { OrpcContext } from "../app-env.js";
import { framedSummary, theirs } from "../auth/fleet-scope.js";
import { heldWakesShown } from "../automations/held-wakes-shown.js";
import type { Services } from "../composition.js";
import { homeConversationOf } from "./home/home-conversation.js";
import { standingsForRead } from "./standings-read.js";

// `GET /agents/attention`: the two counts the desktop app's status bar reads over the loopback port (`ic sandbox
// attention`), by the board's own rules (the contract's models/board/places.ts `fleetAttention`), for the owner (the
// route's floor). `GET /agents/attention/mine` is every member's own share of it, which a sandbox's icon in the master
// view and on a phone wears: what waits on the caller by the count the Agents tile inside that sandbox draws
// (`needsReader`), and which of their own conversations work. Both count over what the caller's board is sent, framed and
// narrowed by the same functions, so no icon can disagree with the lane it leads to. Until 2026-12-26 the second counted
// only conversations the caller answers for, so a failed run of an automation, which nobody does, stood on the tile inside
// and on no icon outside. `GET /agents/home` is the caller's home conversation (home/home-conversation.ts).
// Beside agents.routes.ts rather than in it: router.ts merges these with home/home-fresh.routes.ts into the `agents` group.
export const createAttentionRoutes = (services: Pick<Services, "agents" | "heldWakes" | "auth">) => {
    const i = implement(agentsContract).$context<OrpcContext>();
    // What this caller's board is drawn from: the cards `list` sends them and the held wakes `pendingList` does. As `list`
    // does, a roster read refreshes the standings it counts.
    const boardOf = async (caller: OrpcContext["identity"]) => {
        await standingsForRead(services.agents);
        return {
            agents: services.agents.list().flatMap((agent) => framedSummary(caller, agent) ?? []),
            held: (await heldWakesShown(services, caller)).wakes,
        };
    };
    return {
        attention: i.attention.handler(async ({ context }) => {
            const { agents, held } = await boardOf(context.identity);
            return fleetAttention(agents, held);
        }),
        attentionMine: i.attentionMine.handler(async ({ context }) => {
            const caller = context.identity;
            const { agents, held } = await boardOf(caller);
            // No identity is the loopback owner, who answers for the whole sandbox.
            const reader: Reader = caller === undefined ? EVERYONES : { email: caller.email, operates: tierAtLeast(caller.tier, "maintainer") };
            return {
                needsYou: needsReader(agents, held, reader),
                working: agents.filter((agent) => turnWorking(agent) && (caller === undefined || theirs(caller, agent))).length,
            };
        }),
        home: i.home.handler(({ context }) => homeConversationOf(services, context)),
    };
};
