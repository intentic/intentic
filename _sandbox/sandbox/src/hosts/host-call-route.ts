import { CI_FLEET_STATUS_COMMAND } from "@intentic/sandbox-contract/schemas/ci-fleet";
import {
    type DeviceFacts,
    environmentName,
    HOST_NATIVE_ENVIRONMENT,
    hostConnectionKey,
    machinePresence,
    parseHostConnection,
    userDistrosOf,
} from "@intentic/sandbox-contract/schemas/hosts";
import { z } from "zod";
import type { RpcMessage } from "../agent/tools/turn-mounts.js";
import type { Services } from "../composition.js";
import type { PeerCallOrigin, PeerCallRoute } from "../peers/peer-routes.js";

// A CALL NAMING A DISTRO GOES TO THAT DISTRO WHILE THE WINDOWS SIDE IS DOWN (2026-10-15). A turn mounts one server per
// card, and a card's key is its Windows side, so every call to "rog" went to that one socket. On 10-13 rog's Windows
// agent was uninstalled while the agent in its WSL distro stayed connected, and for two days every call was refused as
// "not connected", `run_command` with `in: "wsl:archlinux"` included, though the agent that IS archlinux held a live
// socket the whole time. So, only while the Windows side holds no socket: a call whose `in` names a distro that does is
// sent to that distro's own agent with `in` dropped (the agent is that environment, and a distro's agent refuses an
// `in` naming a distro), and any other call is refused with the sides that ARE up and how to reach them. While the
// Windows side is up nothing changes: a call crosses into the distro through it, as it always has.
//
// The safety gate then judges the call as it is sent, against the distro's connection. Nothing in it reads a dialect or a
// platform (the classifier reads the command line alone, the switches are the card's whichever side asks), so this only
// makes the card and the safety log name the environment the command runs in.

// A call's `in`, the one argument read here; every other argument goes on exactly as the model sent it.
const CrossingSchema = z.object({ params: z.object({ arguments: z.looseObject({ in: z.string().min(1) }) }) });

/** The side a call's `in` names, as the environment key its enrollment records (`wsl:<distro>`), and the call without it. */
const crossingOf = (message: RpcMessage): { readonly named: string; readonly rest: RpcMessage } | undefined => {
    if (message.params?.["arguments"] === undefined) {
        return undefined;
    }
    const parsed = CrossingSchema.safeParse(message);
    if (!parsed.success) {
        return undefined;
    }
    // The distro's own agent IS that environment, and refuses an `in` naming a distro, so the crossing is dropped.
    const { in: named, ...rest } = parsed.data.params.arguments;
    return { named, rest: { ...message, params: { ...message.params, arguments: rest } } };
};

// THE SANDBOX READS GO TO AN AWAKE DISTRO TOO (2026-11-17). rog's Windows agent was offline overnight while its WSL
// agent stayed up, and an audit of the shinobi-society sandbox found list_sandboxes and inspect_sandbox refused, though
// the distro's agent has the same tools and one Docker engine serves every side: the agent fell back to running `ic
// sandbox inspect` through run_command by hand. These four only read what `ic` reads from that engine, so whichever
// side answers gives the same answer. The ones that change a sandbox stay with the Windows side, whose `ic` keeps the
// ledger and the saved shapes they act on. (2026-11-19) `stack_logs` reads a compose stack's log from that same engine
// by its project name, so it is answered there too. `list_stacks` is not: its `root`, and with it which stacks read as
// deployed here (`managed`), is the answering side's own folder, so a distro would answer differently.
const ENGINE_READS: ReadonlySet<string> = new Set(["list_sandboxes", "inspect_sandbox", "sandbox_logs", "diagnose_sandbox", "stack_logs"]);

const ToolCallSchema = z.object({ params: z.object({ name: z.string() }) });

/** Whether `message` calls a tool that reads the machine's one Docker engine alone, which any side of it can answer. */
const readsEngine = (message: RpcMessage): boolean => {
    const parsed = ToolCallSchema.safeParse(message);
    return parsed.success && ENGINE_READS.has(parsed.data.params.name);
};

const spokenList = (items: readonly string[]): string => (items.length <= 1 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} and ${items.at(-1) ?? ""}`);

/** What the agent reads when the Windows side is down and its call did not name a side that is up. Exported for its test. */
const partlyConnectedRefusal = (card: string, awake: readonly string[], named: string | undefined): string => {
    const names = awake.map(environmentName);
    const crossings = awake.map((environment) => `in: "${environment}"`);
    const down =
        named === undefined
            ? `"${card}" (its Windows side) is not connected right now`
            : `Nothing on "${card}" answers to in: "${named}" right now, and its Windows side is not connected either`;
    const sides = names.length === 1 ? `Its WSL side ${names[0] ?? ""} is` : `Its WSL sides ${spokenList(names)} are`;
    const how = crossings.length === 1 ? `pass ${crossings[0] ?? ""} to run_command to run there` : `pass ${crossings.join(" or ")} to run_command to run in one`;
    return (
        `${down}: its agent there is not running or cannot reach this sandbox. ${sides}: ${how}. ` +
        `The engine reads (${[...ENGINE_READS].join(", ")}) are answered there too; every other tool reaches the Windows side only, so it waits until that side is back.`
    );
};

// AN AGENT'S app_stop SAYS WHOSE IT IS (2026-11-03). The computer records who stopped a program and says it back
// ("stopped by …", programs.ts appStop); a conversation's call carries its id there, whatever `by` the model wrote, so
// an agent reading another's stop knows whose it was. In the owner's shinobi workspace one went hunting through other
// conversations for a stop its own Run job had made, because every stop read "stopped by the agent".
const AppStopCallSchema = z.object({ method: z.literal("tools/call"), params: z.object({ name: z.literal("app_stop"), arguments: z.looseObject({}) }) });

/** The message with an app_stop's `by` set to the conversation it comes from; any other message as it is. */
const stampedStop = (message: RpcMessage, conversationId: string | undefined): RpcMessage => {
    if (message.method !== "tools/call" || message.params?.["name"] !== "app_stop") {
        return message;
    }
    const parsed = AppStopCallSchema.safeParse(message);
    if (!parsed.success) {
        return message;
    }
    const by = conversationId === undefined ? "app_stop from an agent" : `app_stop from conversation ${conversationId}`;
    return { ...message, params: { ...message.params, arguments: { ...parsed.data.params.arguments, by } } };
};

// A WINDOWS COMPUTER'S CI RUNNERS ARE ITS DISTRO'S (2026-12-08). The runners are systemd units, so they live in a WSL
// distro and only that distro's agent can read or drive them; the Windows agent lists the ci_runner tools like any
// other and refused every call with "ask that side of this computer", while a turn mounts the card, whose calls go to
// the Windows side. Six calls in five conversations in two weeks hit that wall (omen), and none could do what it said:
// the tools take no `in`, and before this a call only went to a distro while the Windows side was down. So a ci_runner
// call to a Windows card goes to its connected distro whatever the Windows side is doing: the one there is, or the one
// its `in` names when there are several. With none connected, the agent is told the card's distros and the command
// that reads the same fleet through run_command.
const CI_RUNNER_TOOL = /^ci_runner/u;

/** Whether the card's native side is a Windows computer: it has a distro enrolled, or its agent said so in its facts. */
const isWindowsCard = (facts: DeviceFacts | undefined, recordedDistros: number): boolean =>
    recordedDistros > 0 || facts?.wslDistros !== undefined || /^windows/iu.test(facts?.os ?? "");

/** A WSL `in` by its distro name, case-blind as WSL is, with or without its `wsl:` prefix. */
const distroKey = (named: string): string => named.toLowerCase().replace(/^wsl:/u, "");

/** What the agent reads when a ci_runner call to a Windows card cannot go to one distro. Exported for its test. */
const ciRunnerRefusal = (
    card: string,
    tool: string,
    sides: { readonly connected: readonly string[]; readonly distros: readonly string[]; readonly named: string | undefined },
): string => {
    const where = `"${card}" is a Windows computer: its CI runners are systemd units inside one of its WSL distros, and only that distro's own agent can answer ${tool}.`;
    const connected = sides.connected.map(environmentName);
    if (connected.length > 0) {
        const choices = sides.connected.map((key) => `in: "${key}"`).join(" or ");
        const asked =
            sides.named === undefined
                ? `More than one of them is connected (${spokenList(connected)})`
                : `Nothing on "${card}" answers to in: "${sides.named}"; the distros connected are ${spokenList(connected)}`;
        return `${where} ${asked}: pass ${choices} to ${tool} to say which.`;
    }
    const distros = sides.distros;
    if (distros.length === 0) {
        return `${where} None of its distros has an agent connected to this sandbox, and it lists no distro of its own (wsl -l -q), so there are no runners on it to reach.`;
    }
    const first = distros[0] ?? "";
    const others = distros.length === 1 ? "" : ` (or another of its distros: ${spokenList(distros.slice(1))})`;
    return (
        `${where} None of its distros has an agent connected to this sandbox right now; its distros are ${spokenList(distros)}. ` +
        `Read the runners through its Windows side instead: run_command with in: "wsl:${first}"${others} and the command \`${CI_FLEET_STATUS_COMMAND}\` ` +
        `prints what ci_runners would. Starting, stopping or reading a runner's logs needs that distro's agent connected.`
    );
};

// Where a ci_runner call to a Windows card goes (above); undefined for any other call, and for a card that is not Windows.
const ciRunnerRoute =
    (services: Pick<Services, "hosts" | "hostHub">) =>
    async (id: string, message: RpcMessage): Promise<PeerCallRoute | undefined> => {
        if (message.method !== "tools/call") {
            return undefined;
        }
        const tool = ToolCallSchema.safeParse(message).data?.params.name;
        if (tool === undefined || !CI_RUNNER_TOOL.test(tool)) {
            return undefined;
        }
        const enrolled = await services.hosts.list();
        const own = enrolled.find((entry) => entry.id === id);
        const { card, environment } = own === undefined ? parseHostConnection(id) : { card: own.card, environment: own.environment };
        if (environment !== HOST_NATIVE_ENVIRONMENT) {
            return undefined;
        }
        const recorded = enrolled.filter((entry) => entry.card === card && entry.environment.startsWith("wsl:"));
        const facts = services.hostHub.state(id).facts;
        if (!isWindowsCard(facts, recorded.length)) {
            return undefined;
        }
        const connected = recorded
            .filter((entry) => services.hostHub.online(entry.id))
            .map((entry) => entry.environment)
            .toSorted();
        const crossing = crossingOf(message);
        const chosen =
            crossing === undefined
                ? connected.length === 1
                    ? connected[0]
                    : undefined
                : connected.find((key) => environmentName(key).toLowerCase() === distroKey(crossing.named));
        if (chosen !== undefined) {
            return { id: hostConnectionKey(card, chosen), message: crossing?.rest ?? message };
        }
        // Nothing of the computer answers: the door's own "not connected" stands, as for any other call.
        if (connected.length === 0 && !services.hostHub.online(id)) {
            return undefined;
        }
        const listed = userDistrosOf(facts);
        const distros = [...listed, ...recorded.map((entry) => environmentName(entry.environment)).filter((name) => !listed.includes(name))];
        return { refusal: ciRunnerRefusal(card, tool, { connected, distros, named: crossing?.named }) };
    };

/** The hosts door's `route` (peers/peer-routes.ts): where a call to a card's mount actually goes, and as what. */
export const hostCallRoute = (services: Pick<Services, "hosts" | "hostHub">) => {
    const runners = ciRunnerRoute(services);
    const crossing = crossingRoute(services);
    return async (id: string, asked: RpcMessage, call: PeerCallOrigin = { conversationId: undefined }): Promise<PeerCallRoute | undefined> => {
        const message = stampedStop(asked, call.conversationId);
        return (await runners(id, message)) ?? (await crossing(id, message)) ?? (message === asked ? undefined : { id, message });
    };
};

// Where a call goes while the card's Windows side is down (above).
const crossingRoute =
    (services: Pick<Services, "hosts" | "hostHub">) =>
    async (id: string, message: RpcMessage): Promise<PeerCallRoute | undefined> => {
        // The handshake and the tool list are answered for the card as before; only a call has somewhere else to go.
        if (message.method !== "tools/call" || services.hostHub.online(id)) {
            return undefined;
        }
        const enrolled = await services.hosts.list();
        const own = enrolled.find((entry) => entry.id === id);
        const { card, environment } = own === undefined ? parseHostConnection(id) : { card: own.card, environment: own.environment };
        if (environment !== HOST_NATIVE_ENVIRONMENT) {
            return undefined;
        }
        // The machine's presence as every screen reads it (the contract's `machinePresence`), its native side being this
        // very connection.
        const sides = enrolled
            .filter((entry) => entry.card === card && entry.environment !== HOST_NATIVE_ENVIRONMENT)
            .map((entry) => ({ key: entry.environment, online: services.hostHub.online(entry.id) }));
        const presence = machinePresence([{ key: HOST_NATIVE_ENVIRONMENT, online: false }, ...sides]);
        // Nothing of this computer answers: the door's own "not connected" stands, as it always has.
        if (presence.kind !== "partly") {
            return undefined;
        }
        const crossing = crossingOf(message);
        // WSL's own names are case-blind (`wsl -d ArchLinux` finds archlinux), so a model's spelling is too.
        const side = crossing === undefined ? undefined : presence.awake.find((key) => key.toLowerCase() === crossing.named.toLowerCase());
        if (side !== undefined && crossing !== undefined) {
            return { id: hostConnectionKey(card, side), message: crossing.rest };
        }
        const reader = presence.awake[0];
        if (crossing === undefined && reader !== undefined && readsEngine(message)) {
            return { id: hostConnectionKey(card, reader), message };
        }
        return { refusal: partlyConnectedRefusal(card, presence.awake, crossing?.named) };
    };
