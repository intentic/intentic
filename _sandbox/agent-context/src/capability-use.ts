import { mcpServerOf, type ToolKind } from "./tool-calls.js";

// Which of the agent's rarely used capabilities a turn reached for, and what reaching for each cost: what the on-demand
// guidance experiment is judged on (arm-stats.ts guidanceOnDemand). Its arm says these capabilities in one line each and
// sends the agent to the intentic skill for the rest, so what it can move is how a turn fares with a capability it uses,
// never a coding turn's walk to its file. Read off a call's MCP server, its name and a shell command's text, which every
// runtime's tool_call frame carries, so the readings stay runtime-neutral like the rest of turn-metrics.

export const CAPABILITY_FAMILIES = [
    // The sandbox's own browser (`web`), and the signed-in one its accounts drive (`browser`, `accounts`).
    "webBrowser",
    "browserAccounts",
    "desktop",
    // An Electron app attached through the `web` browser (browser_connect); once attached, its driving is web's.
    "appAttach",
    // The daemon's own records (`diagnostics`).
    "diagnostics",
    // A prompt only a person can answer, handed to the owner (`terminal`).
    "terminalHandoff",
    // The owner's computers: the loader (`reach`), the `devices` server, a computer's own server, and the
    // `devices exec|copy` and `gpu-run --on` commands.
    "devices",
    // The owner's own browser, mounted under its card's id (`chrome`).
    "ownBrowser",
    // The owner's computers' sound and cameras: their tools, or the `host-audio` and `host-camera` commands.
    "audio",
    "camera",
] as const;
export type CapabilityFamily = (typeof CAPABILITY_FAMILIES)[number];

// One family's use in one turn, the turn's own agent's calls alone.
export interface CapabilityTally {
    // Calls to its tools or its commands.
    readonly calls: number;
    // Of those, the ones that ended in error, once each.
    readonly failedCalls: number;
    // ToolSearch queries naming its tools before the first of its calls came back without error: what finding it cost.
    // A family that never succeeded counts every one, and one only looked up has these and no calls.
    readonly lookups: number;
}

// By family; a family is present when the turn called it or looked its tools up.
export type CapabilityUse = { readonly [Family in CapabilityFamily]?: CapabilityTally | undefined };

// The servers a turn mounts under a card's id rather than under what they are, which a call's server alone cannot place:
// the owner's computers (a `devices` call is spelled under the computer it went to, tool-calls.ts deviceSpelledName) and
// the owner's own browsers.
export interface PeerServers {
    readonly devices: readonly string[];
    readonly ownBrowsers: readonly string[];
}

// The servers the daemon mounts under fixed names.
const SERVERS: ReadonlyMap<string, CapabilityFamily> = new Map([
    ["web", "webBrowser"],
    ["browser", "browserAccounts"],
    ["accounts", "browserAccounts"],
    ["desktop", "desktop"],
    ["diagnostics", "diagnostics"],
    ["terminal", "terminalHandoff"],
    ["reach", "devices"],
    ["devices", "devices"],
    ["audio", "audio"],
    ["camera", "camera"],
]);

// The `web` browser's tools that attach to an app rather than browse.
const APP_ATTACH_TOOLS: ReadonlySet<string> = new Set(["browser_connect", "browser_disconnect"]);

// A loader mounts a family's tools rather than using them, so its answer does not end the family's lookups: a turn that
// loads the computers and then searches for their tools has looked them up as much as one that only searched.
const LOADERS: ReadonlySet<string> = new Set(["reach"]);

// The words a ToolSearch keyword query loads a family with, as the guidance spells them (`+browser`, `+audio`).
const WORDS: ReadonlyMap<string, CapabilityFamily> = new Map([
    ["browser", "webBrowser"],
    ["accounts", "browserAccounts"],
    ["desktop", "desktop"],
    ["diagnostics", "diagnostics"],
    ["terminal", "terminalHandoff"],
    ["devices", "devices"],
    ["audio", "audio"],
    ["camera", "camera"],
]);

// A command counts at a command's head (the line's start, or after `;`, `&`, `|` or `(`), so searching the tree for its
// name is not a use of it.
const HEAD = String.raw`(?:^|[;&|(\n])\s*(?:sudo\s+)?`;
const COMMANDS: readonly (readonly [RegExp, CapabilityFamily])[] = [
    [new RegExp(String.raw`${HEAD}devices\s+(?:exec|copy)\b`, "u"), "devices"],
    [new RegExp(String.raw`${HEAD}gpu-run\b[^;&|\n]*\s--on\b`, "u"), "devices"],
    [new RegExp(String.raw`${HEAD}host-audio\b`, "u"), "audio"],
    [new RegExp(String.raw`${HEAD}host-camera\b`, "u"), "camera"],
];

const MCP_NAME = /^mcp__(.+?)__(.*)$/su;
// A browser tool's display name (tool-calls.ts browserDisplayName): `Browser connect` for `browser_connect`.
const BROWSER_DISPLAY = /^Browser (.+)$/su;

// Quoted text is an argument, never a command's head: `rg "host-audio|devices exec"` searches for both.
// A double quote nothing closes matches to the end of the command and is put back as it is: were it to fail there
// instead, each escaped quote after it would be tried as an opening one and read to the end again.
const QUOTED = /'[^']*'|"(?:[^"\\]|\\.)*("?)/gsu;

const commandFamilyOf = (command: string): CapabilityFamily | undefined => {
    const unquoted = command.replaceAll(QUOTED, (quoted: string, close: string | undefined) => (close === "" ? quoted : "''"));
    return COMMANDS.find(([pattern]) => pattern.test(unquoted))?.[1];
};

const familyOfServer = (server: string, tool: string, peers: PeerServers | undefined): CapabilityFamily | undefined => {
    if (server === "web" && APP_ATTACH_TOOLS.has(tool)) {
        return "appAttach";
    }
    if (peers?.devices.includes(server) === true) {
        return "devices";
    }
    if (peers?.ownBrowsers.includes(server) === true) {
        return "ownBrowser";
    }
    return SERVERS.get(server);
};

const isPeer = (name: string, peers: PeerServers | undefined): boolean =>
    peers !== undefined && (peers.devices.includes(name) || peers.ownBrowsers.includes(name));

// One term of a query: an `mcp__x__` name or prefix by its server, a bare word by the guidance's words or a peer's name.
const familyOfTerm = (term: string, peers: PeerServers | undefined): CapabilityFamily | undefined => {
    const named = MCP_NAME.exec(term);
    if (named !== null) {
        return familyOfServer(named[1] ?? "", named[2] ?? "", peers);
    }
    return WORDS.get(term.toLowerCase()) ?? (isPeer(term, peers) ? familyOfServer(term, "", peers) : undefined);
};

// Every family a ToolSearch query names: a `select:` list by its tools' servers, a keyword query by its `mcp__x__` terms
// and by the words the guidance loads a family with.
const familiesLookedUp = (query: string, peers: PeerServers | undefined): ReadonlySet<CapabilityFamily> => {
    const trimmed = query.trim();
    const terms = trimmed.startsWith("select:") ? trimmed.slice("select:".length).split(",") : trimmed.split(/\s+/u);
    const families = new Set<CapabilityFamily>();
    for (const raw of terms) {
        const family = familyOfTerm(raw.trim().replace(/^\+/u, ""), peers);
        if (family !== undefined) {
            families.add(family);
        }
    }
    return families;
};

// A call as the ledger needs it; the turn-metrics call facts carry at least this.
export interface CapabilityCallFacts {
    readonly name?: string | undefined;
    readonly category: ToolKind;
    readonly target?: string | undefined;
    readonly server?: string | undefined;
    readonly id?: string | undefined;
}

// The tool an MCP call named, from its raw name or from the browser display name the frames give it.
const toolOf = (name: string): string => {
    const raw = MCP_NAME.exec(name)?.[2];
    if (raw !== undefined) {
        return raw;
    }
    const verb = BROWSER_DISPLAY.exec(name)?.[1];
    return verb === undefined ? name : `browser_${verb.replaceAll(" ", "_")}`;
};

type Step =
    | { readonly kind: "lookup"; readonly query: string }
    | { readonly kind: "call"; readonly id: string | undefined; readonly server: string; readonly tool: string }
    | { readonly kind: "command"; readonly id: string | undefined; readonly family: CapabilityFamily }
    | { readonly kind: "outcome"; readonly id: string; readonly failed: boolean };

export interface CapabilityLedger {
    // One call of the turn's own agent, as it starts.
    readonly call: (call: CapabilityCallFacts) => void;
    // How a call ended; a call fails or succeeds once however many updates say so.
    readonly failed: (id: string) => void;
    readonly completed: (id: string) => void;
    // The turn's use by family, undefined when it reached for none. Read once the turn's peer servers are known, which
    // is why calls are kept in order rather than counted as they come.
    readonly reading: (peers?: PeerServers) => CapabilityUse | undefined;
}

// The Claude Code loop's own tool that loads a deferred tool's schema; turn-metrics counts every call of it.
export const TOOL_LOOKUP = "ToolSearch";

interface Counting {
    calls: number;
    failedCalls: number;
    lookups: number;
}

// What a call is to the ledger: a lookup, a call to an MCP server (placed once peers are known), a capability's command,
// or nothing it reads.
const stepOf = (call: CapabilityCallFacts): Exclude<Step, { readonly kind: "outcome" }> | undefined => {
    const name = call.name ?? "";
    if (name === TOOL_LOOKUP) {
        return call.target === undefined ? undefined : { kind: "lookup", query: call.target };
    }
    const server = call.server ?? mcpServerOf(name);
    if (server !== undefined) {
        return { kind: "call", id: call.id, server, tool: toolOf(name) };
    }
    const family = call.category === "execute" && call.target !== undefined ? commandFamilyOf(call.target) : undefined;
    return family === undefined ? undefined : { kind: "command", id: call.id, family };
};

// The steps in the order they ran, read into families now that the peer servers are known.
const replay = (steps: readonly Step[], peers: PeerServers | undefined): CapabilityUse | undefined => {
    const tallies = new Map<CapabilityFamily, Counting>();
    const tally = (family: CapabilityFamily): Counting => {
        const current = tallies.get(family) ?? { calls: 0, failedCalls: 0, lookups: 0 };
        tallies.set(family, current);
        return current;
    };
    // Families with a call that came back without error, past which a lookup no longer counts.
    const found = new Set<CapabilityFamily>();
    const owners = new Map<string, { readonly family: CapabilityFamily; readonly loader: boolean }>();
    const settled = new Set<string>();
    const lookup = (query: string): void => {
        for (const family of familiesLookedUp(query, peers)) {
            tally(family).lookups += found.has(family) ? 0 : 1;
        }
    };
    const ended = (id: string, failed: boolean): void => {
        const owner = owners.get(id);
        if (owner === undefined || settled.has(id)) {
            return;
        }
        settled.add(id);
        if (failed) {
            tally(owner.family).failedCalls += 1;
        } else if (!owner.loader) {
            found.add(owner.family);
        }
    };
    const called = (id: string | undefined, family: CapabilityFamily | undefined, loader: boolean): void => {
        if (family === undefined) {
            return;
        }
        tally(family).calls += 1;
        if (id !== undefined) {
            owners.set(id, { family, loader });
        }
    };
    for (const step of steps) {
        if (step.kind === "lookup") {
            lookup(step.query);
        } else if (step.kind === "outcome") {
            ended(step.id, step.failed);
        } else if (step.kind === "command") {
            called(step.id, step.family, false);
        } else {
            called(step.id, familyOfServer(step.server, step.tool, peers), LOADERS.has(step.server));
        }
    }
    const use = CAPABILITY_FAMILIES.flatMap((family) => {
        const counted = tallies.get(family);
        return counted === undefined ? [] : [[family, { ...counted }] as const];
    });
    return use.length === 0 ? undefined : Object.fromEntries(use);
};

export const createCapabilityLedger = (): CapabilityLedger => {
    const steps: Step[] = [];
    // Calls that could be a family's, whose outcomes are kept; every other call's outcome says nothing here.
    const kept = new Set<string>();
    const outcome = (id: string, failed: boolean): void => {
        if (kept.has(id)) {
            steps.push({ kind: "outcome", id, failed });
        }
    };
    return {
        call: (call) => {
            const step = stepOf(call);
            if (step === undefined) {
                return;
            }
            if (step.kind !== "lookup" && step.id !== undefined) {
                kept.add(step.id);
            }
            steps.push(step);
        },
        failed: (id) => outcome(id, true),
        completed: (id) => outcome(id, false),
        reading: (peers) => replay(steps, peers),
    };
};
