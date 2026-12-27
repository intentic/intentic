import type { Capability } from "@intentic/sandbox-contract/schemas/capabilities";
import { COMMAND_CLASS_LABELS, matchCommand } from "@intentic/sandbox-contract/policy/command-classes";
import type { CommandClass } from "@intentic/sandbox-contract/schemas/command-admission";
import { ProgramArgumentsSchema } from "@intentic/sandbox-contract/policy/device-programs";
import { programInCall } from "@intentic/sandbox-contract/policy/devices/device-tools";
import { hardRuleClasses } from "@intentic/sandbox-contract/policy/safety-policy";
import { PHONE_HEARTBEAT_MS, PHONE_WAKE_WAIT_MS, type PhoneHello, PhoneHelloSchema } from "@intentic/sandbox-contract/protocol/doors/phone-protocol";
import { type PhoneFacts, type PhoneScopes, PhoneScopesSchema, type PhoneSummary } from "@intentic/sandbox-contract/schemas/phone";
import type { phoneContract } from "@intentic/sandbox-contract/contracts/phone.contract";
import { createORPCClient } from "@orpc/client";
import type { ContractRouterClient } from "@orpc/contract";
import { z } from "zod";
import type { Services } from "../composition.js";
import { phoneEnrollmentsDocument, phonePairConsumedDocument } from "../peers/enrollment.js";
import { PEER_BRIDGES, type PeerDoor } from "../peers/peer.js";
import type { PeerHub } from "../peers/peer-hub.js";
import { createPeerRoutes } from "../peers/peer-routes.js";
import type { PeerStore } from "../peers/peer-store.js";
import { sealAnswer } from "../peers/seal-answer.js";
import type { ApkPlaces } from "./apk-tickets.js";
import { PhoneJsonRpcLink } from "./json-rpc-link.js";

// The user's own phone as a peer door, through the Intentic Device app that dials this sandbox and answers
// `phoneContract` as JSON-RPC (json-rpc-link.ts). A phone is asleep most of the time, so this door is the one that can
// wake its peer: a tool call to a phone holding no socket pushes it awake (phone-wake.ts) and waits for it to dial in.
// Screen text, notifications and app names are wrapped as outside content here, not on the phone, so a tampered app
// cannot skip the seal.

export type PhoneClient = ContractRouterClient<typeof phoneContract>;
export interface PhoneAnnounced {
    readonly version: string;
}
export type PhoneHub = PeerHub<PhoneClient, PhoneAnnounced, PhoneFacts, PhoneScopes>;
export type PhoneStore = PeerStore<Record<string, never>>;

// How long `describe` may run before the card falls back to the last answer: a phone on a slow link must not stall it.
const DESCRIBE_TIMEOUT_MS = 3_000;

export const PHONE_PEER: PeerDoor<PhoneHello, PhoneAnnounced, Record<never, never>> = {
    slug: PEER_BRIDGES.phone,
    noun: "phone",
    store: {
        documents: { enrollments: phoneEnrollmentsDocument, consumed: phonePairConsumedDocument },
        key: "phones",
        prefix: "iph_",
        extra: {},
    },
    hub: {
        domain: "phones",
        heartbeatMs: PHONE_HEARTBEAT_MS,
        callTimeoutMs: 10 * 60 * 1000,
        offline: (id) =>
            `"${id}" is asleep and did not come when woken: the phone is switched off, has no signal, or its Intentic Device app is not set up to be woken.`,
    },
    hello: { schema: PhoneHelloSchema, announced: (hello) => ({ version: hello.version }) },
    scopesKind: "phone",
    mcp: { serverName: (id) => `intentic-phone:${id}` },
    expired: "that code has expired: click Connect on the phone's card in your sandbox for a fresh one.",
};

// A tool call as the text it types is read from it. No `id` is asked for: a call that expects no answer types all the same.
const PhoneCallSchema = z.object({
    method: z.literal("tools/call"),
    params: z.object({ name: z.string(), arguments: ProgramArgumentsSchema.catch({}).default({}) }),
});

// The text a call would type into whatever field has focus on the phone, or undefined for any other call.
export const typedOnPhone = (payload: unknown): string | undefined => {
    const call = PhoneCallSchema.safeParse(payload);
    return call.success ? programInCall(call.data.params.name, call.data.params.arguments, "phone")?.commandLine : undefined;
};

// The one check the app cannot make itself: whether typed text is a destructive command, by the same classifier that
// judges a computer's shell (a terminal app on the phone runs what is typed into it). It only tightens: with the card's
// "Destructive actions" switch off such text never crosses; with it on the phone's own rules still decide.
export const phoneTypingRefusal = (phone: string, text: string, scopes: Pick<PhoneScopes, "destructive"> | undefined): string | undefined => {
    if (scopes?.destructive === "on") {
        return undefined;
    }
    const gated: CommandClass[] = matchCommand(text, { locus: "device" })
        .filter((match) => match.live && hardRuleClasses("device").has(match.commandClass))
        .map((match) => match.commandClass);
    if (gated.length === 0) {
        return undefined;
    }
    return (
        `Refused: typed on "${phone}", this would ${gated.map((commandClass) => COMMAND_CLASS_LABELS[commandClass]).join(" and ")}, ` +
        `and the phone's "Destructive actions" switch is off. Only the owner can turn it on: \`capabilities request ${phone} --set destructive=on\` asks them. ` +
        `Do not look for another spelling that gets past it.`
    );
};

const phoneScopesOf = async (services: Pick<Services, "capabilities">, id: string): Promise<PhoneScopes | undefined> => {
    const capability = (await services.capabilities.list()).find((entry) => entry.kind === "phone" && entry.id === id);
    const parsed = capability === undefined ? undefined : PhoneScopesSchema.safeParse(capability.config);
    return parsed?.success === true ? parsed.data : undefined;
};

// The owner's view of their phones: manifest capabilities plus what the hub can say right now, and whether each can be
// woken. Enrollment state (added-but-unpaired vs paired-but-asleep) stays distinguishable through `online`/`lastSeen`.
export const phoneSummaries = async (services: Pick<Services, "capabilities" | "phoneHub" | "phoneWake" | "phones">): Promise<PhoneSummary[]> =>
    await Promise.all(
        (await services.capabilities.list()).flatMap((capability) =>
            capability.kind !== "phone"
                ? []
                : [
                      (async (): Promise<PhoneSummary> => {
                          await services.phoneHub.refresh(capability.id, DESCRIBE_TIMEOUT_MS);
                          const state = services.phoneHub.state(capability.id);
                          return {
                              id: capability.id,
                              platform: capability.config.platform,
                              online: state.online,
                              paired: await services.phones.enrolled(capability.id),
                              wake: await services.phoneWake.state(capability.id, state.facts),
                              ...(state.announced === undefined ? {} : { version: state.announced.version }),
                              ...(state.facts === undefined ? {} : { facts: state.facts }),
                              ...(state.lastSeen === undefined ? {} : { lastSeen: state.lastSeen }),
                          };
                      })(),
                  ],
        ),
    );

// One of the owner's phones as a turn needs to know it: the name its tools are prefixed with, and what it is ("Google
// Pixel 8"), from its last `describe`.
export interface OwnPhone {
    readonly id: string;
    readonly what?: string | undefined;
}

// Granted phone cards, split like browsers by whether they publish tools: `phones` have a tool table (connected now or
// remembered), `unlisted` were added but never paired. A phone asleep in a pocket is a `phones` entry: it is woken on
// its first call.
export interface OwnPhoneReach {
    readonly phones: readonly OwnPhone[];
    readonly unlisted: readonly string[];
}

const listsTools = (known: unknown): boolean => {
    const tools = (known as { readonly tools?: unknown } | undefined)?.tools;
    return Array.isArray(tools) && tools.length > 0;
};

// Reads only what the hub already holds, so composing a turn never waits on a phone.
export const ownPhoneReach = async (
    services: { readonly phoneHub: Pick<PhoneHub, "state" | "online" | "knownTools"> },
    granted: readonly Capability[],
): Promise<OwnPhoneReach | undefined> => {
    const cards = granted.filter((capability) => capability.kind === "phone");
    if (cards.length === 0) {
        return undefined;
    }
    const hub = services.phoneHub;
    const publishing = cards.filter((card) => hub.online(card.id) || listsTools(hub.knownTools(card.id)));
    return {
        phones: publishing.map((card): OwnPhone => {
            const what = hub.state(card.id).facts?.device;
            return { id: card.id, ...(what === undefined ? {} : { what }) };
        }),
        unlisted: cards.filter((card) => !publishing.includes(card)).map((card) => card.id),
    };
};

// Where an APK a call names is read from: the workspace, and the calling conversation's own checkout in place of it.
const apkPlacesOf = (services: Pick<Services, "workspace" | "agents" | "agentWorktrees">, conversationId: string | undefined): ApkPlaces => {
    const root = services.workspace.root;
    return conversationId === undefined || services.agents.entry(conversationId)?.placement.kind !== "worktree"
        ? { root }
        : { root, checkout: { root, worktree: services.agentWorktrees.conversationDir(conversationId), mirrors: [] } };
};

export const phonePeerRoutes = (services: Services) => {
    // Its rules sent and its signals read, once it is greeted and whenever it says there are more (rules/phone-rules.ts).
    const heard = (id: string, work: Promise<void>): void => {
        work.catch((err: Error) => services.logger.warn({ err, id }, "phones: what the phone has to say could not be read; it is asked again as it next connects"));
    };
    return createPeerRoutes(services, PHONE_PEER, {
        store: services.phones,
        hub: services.phoneHub,
        sealAnswer: sealAnswer("phone", PHONE_PEER.noun),
        client: (socket, id) =>
            createORPCClient(new PhoneJsonRpcLink(socket, () => heard(id, services.phoneRules.drain(id)))) as unknown as PhoneClient,
        onConnected: (id, facts) => heard(id, services.phoneRules.connected(id, facts)),
        route: async (id, message, { conversationId }) => await services.apkTickets.route(id, message, () => apkPlacesOf(services, conversationId)),
        wake: { send: (id) => services.phoneWake.send(id), waitMs: PHONE_WAKE_WAIT_MS },
        beforeCall: async (payload, call) => {
            const typed = typedOnPhone(payload);
            if (typed === undefined) {
                return undefined;
            }
            const refusal = phoneTypingRefusal(call.id, typed, await phoneScopesOf(services, call.id));
            return refusal === undefined ? undefined : { refusal };
        },
    });
};
