import { homeConversationId, isHomeConversationId } from "@intentic/sandbox-contract/ids/conversation-ids";
import type { FleetConfig } from "@intentic/sandbox-contract/schemas/capabilities";
import type { Context } from "hono";
import { stream } from "hono/streaming";
import type { AppEnv } from "../app-env.js";
import type { Services } from "../composition.js";
import { answerResponse, type CliAnswer, cliBody } from "../http/cli-answer.js";
import { z } from "zod";
import { manageDeviceSandbox,heldHostDevices } from "../hosts/device-reports.js";
import { hostSummaries } from "../hosts/host-peer.js";
import { hostRunningSelf } from "../hosts/self-host.js";
import { definitionHardware } from "../definition/definition.js";
import { deviceHardware, lackingHardware } from "../environment/hardware/hardware-needs.js";
import { hostRunningSandbox } from "@intentic/sandbox-contract/schemas/devices";
import { fleetList, fleetProvision, fleetRemove } from "./fleet-client.js";
import { createSandboxThroughFleet, listFleet, removeSandboxThroughFleet } from "./fleet-gate.js";
import { approveMove, busyRefusal, refusalCliAnswer } from "./move-gate.js";
import { moveCliAnswer, type MoveProgress, runMove } from "./move-run.js";
import { moveGateDeps } from "./sandbox-moves.routes.js";
import { soleLiveConversation } from "../conversations/actor/conversation-holdings.js";
import { type TurnStanding, turnStandingOf } from "../conversations/actor/turn-standing.js";
import { turnOperates } from "../auth/scope/turn-reader.js";
import type { AskDeps, OwnersRule } from "../guard/ask-person.js";
import { conversationTainted } from "../guard/turn-taint.js";
import { askDepsOf } from "../conversations/asks/ask-calls.js";
import { defineRawRoutes } from "../http/raw-route-server.js";
import { turnClaimOf, unprovenTurnWords } from "../seams/workload-stamp.js";

/* The `sandboxes` CLI's four routes, scoped to the agent token like the wallet's and the capability ask's. */

// A body field as a non-empty string, or absent: the difference between "" and missing is not one worth carrying past the
// door.
const filled = (value: unknown): string | undefined => (typeof value === "string" && value.trim() !== "" ? value.trim() : undefined);

// Read fresh per call, so connecting or re-connecting the capability applies to the very next command rather than to
// the next boot.
export const fleetEntry = async (services: Services): Promise<FleetConfig | undefined> => {
    const entry = (await services.capabilities.list()).find((capability) => capability.kind === "fleet");
    return entry?.kind === "fleet" ? entry.config : undefined;
};

// Which machines this sandbox can act on. `host`-kind capabilities are the connected computers; `self` is the one
// running this container, when that has already been read (never forced, so a sleeping laptop costs nothing here).
const reachableDevices = async (services: Services): Promise<{ ids: readonly string[]; self: string | undefined }> => ({
    ids: (await services.capabilities.list()).filter((capability) => capability.kind === "device").map((capability) => capability.id),
    self: await hostRunningSelf(services),
});

// A role's shelves, or the reach of the people a conversation works for, can leave the fleet card out of a turn
// (turn-standing.ts): its CLI's routes then refuse that turn too, rather than answering for the sandbox. A shell no
// planned turn owns (a person's own terminal) is answered as before, and the card on every create still stands.
// Undefined lets the call through; otherwise the sentence to refuse it with.
export const fleetWithheld = (fleetId: string | undefined, standing: Pick<TurnStanding, "granted"> | undefined): string | undefined =>
    fleetId === undefined || standing === undefined || standing.granted.includes(fleetId)
        ? undefined
        : `This conversation's turn was not given the "${fleetId}" card: its role leaves the sandbox shelf shut, or the people it ` +
          "works for were not given the owner's account. Nothing was listed or created.";

// The turn a call comes from, when it proves which (seams/workload-stamp.ts): the one its cards are raised in. A name
// without its proof is refused (2026-11-24): believed, it put another conversation's card, and its withholding, in play.
// A shell naming none is held to the one live turn's withholding, as an agent that unset its stamp would be.
const callerTurn = async (services: Services, c: Context<AppEnv>): Promise<{ readonly refused: Response } | { readonly conversationId: string | undefined }> => {
    const claim = turnClaimOf((name) => c.req.header(name));
    if (claim.kind === "unproven") {
        return { refused: c.json({ error: { type: "unproven", message: unprovenTurnWords(claim.named) } }, 403) };
    }
    const conversationId = claim.kind === "proven" ? claim.conversationId : undefined;
    const held = conversationId ?? soleLiveConversation(services.conversations);
    const fleet = (await services.capabilities.list()).find((capability) => capability.kind === "fleet");
    const refused = fleetWithheld(fleet?.id, held === undefined ? undefined : turnStandingOf(services.conversations, held));
    return refused === undefined ? { conversationId } : { refused: c.json({ error: { type: "withheld", message: refused } }, 403) };
};

// A move's body: what to move, where, under which manager, and the agent's case.
const MoveBodySchema = z.object({
    name: z.string().optional().transform(filled),
    to: z.string().optional().transform(filled),
    manager: z.enum(["ic", "compose"]).optional(),
    why: z.string().optional().transform(filled),
});

// A move's answer once it is under way: one JSON object a line, its progress as it comes and its outcome last, so a
// CLI that holds the connection for the hours a copy takes prints where it is rather than nothing. The move runs to its
// end whether or not the CLI is still there: what is written after it went is dropped, where a throw would stop this side
// watching, and close the relay the copy may be going through.
const streamedMove = (c: Context<AppEnv>, run: (onProgress: (progress: MoveProgress) => void) => Promise<CliAnswer>): Response => {
    c.header("content-type", "application/x-ndjson");
    return stream(c, async (out) => {
        const answer = await run((progress) => void out.writeln(JSON.stringify({ progress })));
        // The answer's body is already JSON (cli-answer.ts), carried as it is.
        await out.writeln(`{"status":${answer.status},"answer":${answer.body}}`);
    });
};

// `sandboxes move`: the owner's card, then the move streamed (move-gate.ts, move-run.ts).
const moveRoute =
    (services: Services, asks: AskDeps) =>
    async (c: Context<AppEnv>): Promise<Response> => {
        const turn = await callerTurn(services, c);
        if ("refused" in turn) {
            return turn.refused;
        }
        const body = await cliBody(c, "move", '{"name":"…","to":"…"}');
        if (body instanceof Response) {
            return body;
        }
        const parsed = MoveBodySchema.safeParse(body);
        const { name, to, manager, why } = parsed.success ? parsed.data : {};
        if (name === undefined || to === undefined) {
            return c.json(
                { error: { type: "invalid_request", message: "`name` is the sandbox to move, `to` the computer it goes to, and `manager` (optional) ic or compose" } },
                400,
            );
        }
        // From this daemon, as the editor's door to the same gate has it (sandbox-moves.routes.ts), with the owner's card.
        const gate = { ...asks, ...moveGateDeps(services) };
        const approved = await approveMove(gate, { name, to, manager, why, conversationId: turn.conversationId, signal: c.req.raw.signal });
        if ("status" in approved) {
            return answerResponse(c, approved);
        }
        // One move per sandbox, whichever path started it: a second one approved meanwhile is answered, not run.
        const held = gate.ledger.claim(approved.route);
        if ("busy" in held) {
            return answerResponse(c, refusalCliAnswer(busyRefusal(held.busy)));
        }
        return streamedMove(c, async (onProgress) => {
            try {
                return moveCliAnswer(await runMove(gate, approved.route, { id: approved.id, plan: approved.plan, manager }, onProgress));
            } finally {
                held.release();
            }
        });
    };

// Another maintainer can speak in this home. The pairing is still its owner's.
export const homeCreator = (conversationId: string | undefined, ownerOf: (id: string) => string | undefined): string | undefined => {
    if (conversationId === undefined || !isHomeConversationId(conversationId)) {
        return undefined;
    }
    const owner = ownerOf(conversationId);
    return owner !== undefined && homeConversationId(owner) === conversationId ? owner : undefined;
};

const createSandboxesRoutes = (services: Services) => {
    const deps = {
        token: async () => (await fleetEntry(services))?.token,
        list: (token: string) => fleetList(services.config, token),
        // Asked about for a shell that names no turn, and for an agent whose people do not all run this sandbox.
        createRule: async (conversationId: string | undefined): Promise<OwnersRule> =>
            conversationId !== undefined && (await turnOperates(services, conversationId))
                ? services.guardrails.resolve("sandbox.manage", { tainted: conversationTainted(conversationId), risky: true })
                : { rule: "ask", source: "posture" },
        created: async (sandboxId: string, conversationId: string | undefined) => {
            const owner = homeCreator(conversationId, (id) => services.agents.entry(id)?.social.owner?.email);
            if (owner !== undefined) {
                await services.s2s.core.deps.toConnect.remember(sandboxId, owner)
                    .catch((err: Error) => services.logger.warn({ err, sandboxId }, "fleet: could not remember a pending pairing"));
            }
        },
        removed: (sandboxId: string) => services.s2s.core.deps.toConnect.forget(sandboxId)
            .catch((err: Error) => services.logger.warn({ err, sandboxId }, "fleet: could not forget a pending pairing")),
        provision: (token: string, ask: { name: string; definition?: string }) => fleetProvision(services.config, token, ask),
        devices: () => reachableDevices(services),
        lacks: async (machineId: string, definition: string) => {
            const facts = (await hostSummaries(services)).find((host) => host.id === machineId)?.facts;
            return facts === undefined ? undefined : lackingHardware(definitionHardware(definition), deviceHardware(facts));
        },
        runFlow: (id: string, flow: Parameters<typeof manageDeviceSandbox>[2]) => manageDeviceSandbox(services, id, flow),
        remove: (token: string, sandboxId: string) => fleetRemove(services.config, token, sandboxId),
        runsOn: async (slug: string) => hostRunningSandbox(await heldHostDevices(services), slug),
        selfUrl: () => services.config.sandbox.publicUrl,
        ...askDepsOf(() => services),
    };
    return {
        list: async (c: Context<AppEnv>): Promise<Response> => {
            const turn = await callerTurn(services, c);
            return "refused" in turn ? turn.refused : answerResponse(c, await listFleet(deps));
        },
        create: async (c: Context<AppEnv>): Promise<Response> => {
            const turn = await callerTurn(services, c);
            if ("refused" in turn) {
                return turn.refused;
            }
            const body = await cliBody(c, "create", '{"name":"…"}');
            if (body instanceof Response) {
                return body;
            }
            const { name, on, definition, why } = body;
            const asked = filled(name);
            if (asked === undefined) {
                return c.json({ error: { type: "invalid_request", message: "`name` is what the new sandbox will be called" } }, 400);
            }
            const answer = await createSandboxThroughFleet(deps, {
                name: asked,
                on: filled(on),
                definition: filled(definition),
                why: filled(why),
                conversationId: turn.conversationId,
                signal: c.req.raw.signal,
            });
            return answerResponse(c, answer);
        },
        move: moveRoute(services, deps),
        remove: async (c: Context<AppEnv>): Promise<Response> => {
            const turn = await callerTurn(services, c);
            if ("refused" in turn) {
                return turn.refused;
            }
            const body = await cliBody(c, "remove", '{"name":"…"}');
            if (body instanceof Response) {
                return body;
            }
            const { name, why } = body;
            const asked = filled(name);
            if (asked === undefined) {
                return c.json({ error: { type: "invalid_request", message: "`name` is the sandbox to remove, as `sandboxes ls` names it" } }, 400);
            }
            const answer = await removeSandboxThroughFleet(deps, {
                name: asked,
                why: filled(why),
                conversationId: turn.conversationId,
                signal: c.req.raw.signal,
            });
            return answerResponse(c, answer);
        },
    };
};

// The `sandboxes` CLI: the owner's other sandboxes, and the one door a new one is created through. `/sandboxes`
// rather than `/fleet`, which the conversation-fleet reads already own.
export const sandboxesRawRoutes = defineRawRoutes((services: Services) => {
    const sandboxRoutes = createSandboxesRoutes(services);
    return {
        "GET /sandboxes": sandboxRoutes.list,
        "POST /sandboxes": sandboxRoutes.create,
        "POST /sandboxes/remove": sandboxRoutes.remove,
        "POST /sandboxes/move": sandboxRoutes.move,
    };
});
