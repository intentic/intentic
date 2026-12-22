import type { FleetPressure } from "@intentic/sandbox-contract/schemas/offload";
import type { Options } from "@anthropic-ai/claude-agent-sdk";
import type { AgentCapabilities } from "@intentic/sandbox-contract/models/agent-runtimes";
import type { SystemPromptMode } from "@intentic/sandbox-contract/schemas/settings";
import { HARNESS_PROFILE_SETTINGS, type HarnessProfile } from "@intentic/sandbox-contract/models/harness/harness-profile";
import type { TurnNote } from "@intentic/sandbox-contract/events/transcript";
import type { HostDeviceReach } from "../../hosts/self-host.js";
import type { OwnBrowserReach } from "../../webext/webext-peer.js";
import type { OwnPhoneReach } from "../../phones/phone-peer.js";
import { ROLE_NOTE_TITLE } from "../../roles/roles.js";
import { claudeCodeRuntime, GUIDANCE_TITLE, type GuidanceFacts, guidanceSplit } from "./guidance.js";
import { type ClaudeSdk, sdk } from "../../engines/claude-sdk.js";
import { heldServerNames } from "../run/harness/devices-on-demand.js";
import { ANONYMOUS_BROWSER_SERVER } from "../../browser/tools/browser-servers.js";
import { intenticSystemPrompt } from "./intentic-prompt.js";
import type { TurnPolicy, TurnSpec, TurnTools } from "../providers/agent-request.js";
import { MEMORY_NOTE_TITLE } from "../../sessions/vocabulary/prompt-envelope.js";
import { opt } from "../../opt.js";
import { BUILTIN_SKILLS_ROOT } from "../../store/loaded-skills.js";
import type { NightNow } from "../night/night-hours.js";
import type { GuardrailPosture } from "@intentic/sandbox-contract/schemas/guardrails";

// Three modes: `intentic` and `claude` share the same appends over a different base; `custom` replaces the prompt
// outright, nothing added. AgentCapabilities.instructions ("replace"/"append"/"none") decides how each of the six
// runtimes takes what is composed here. Everything is placed most-shared-first: what every conversation of the sandbox is
// told alike (the base, the guidance's shared paragraphs), then what can differ between two of them (the rest of the
// guidance, the role note, the owner's rules), so a new conversation reads the shared prefix from the provider's cache
// instead of writing it again (sdkSystemPrompt). The guidance itself is written in guidance.ts; this module only places it.

// The whole base prompt of a turn that cannot carry the loop's own: a harness profile that runs lean (contract
// models/harness/harness-profile.ts), or a window too small for the instructions (window/context-trim.ts decides when),
// held under 600 tokens (window/lean-prompt.test.ts). It says only what a turn cannot work out from its own tools: where it
// is, that a person reads the reply, what needs that person's word, and that anything past files and the shell is a CLI.
// Each CLI it names is in the image (the same test reads bin/), and it stands in for this product's guidance, which
// such a turn is not sent: the last line is where the rest is read when a task needs it.
export const LEAN_PROMPT = [
    "You are a coding agent working in a sandbox, on the files of this workspace. A person reads your reply.",
    "Committing, pushing, publishing, sending, paying and deleting need the person's explicit request.",
    [
        "Everything past files and the shell is a shell command, each with `--help`:",
        "- `agents`: the other conversations in this workspace.",
        "- `secrets`: stored credentials, by name. Never ask for a secret's value in the chat.",
        "- `capabilities`: ask the owner to connect an account, a tool or a machine the task needs.",
        "- `environment`: ask for a system package the sandbox lacks.",
        "- `diagnostics`: the sandbox's own records, for when the sandbox itself misbehaves.",
    ].join("\n"),
    `Intentic itself (a panel, a setting, how this sandbox works) is documented in ${BUILTIN_SKILLS_ROOT}/intentic/SKILL.md.`,
].join("\n\n");

export interface TurnPromptInput {
    // `instructions` decides what may be placed; `runtime` decides if harness guidance already wraps it.
    readonly capabilities: AgentCapabilities;
    // SandboxSettings.systemPromptMode: which base this turn runs on.
    readonly mode: SystemPromptMode;
    // SandboxSettings.systemPrompt: the owner's text, meaningful only under "custom".
    readonly systemPrompt: string;
    // Rides the system append, even under a stable prompt, since a role doesn't change mid-session and changing it
    // mints a new prefix anyway. A runtime with no system seam sends it through the user message instead; a custom
    // prompt drops it like everything else appended.
    readonly roleNote?: string;
    // The workspace's own standing instructions (workspace-memory.ts), composed here rather than left to the runtime's
    // discovery. Same seams as the role note, and the one thing a custom prompt does NOT drop: "nothing added" is
    // about this product's guidance, and these are the owner's own rules.
    readonly memoryNote?: string;
    // What the model's declared window will not pay for (context-trim.ts). Structural rather than that module's own
    // type, so the prompt keeps no dependency on the decision that produced it — and so the decision can keep naming
    // its titles from here without the two importing each other.
    readonly trim?: PromptTrim;
}

// The prompt-side pieces a small window takes, as booleans rather than a tier: this module applies a decision, it does
// not re-make one.
export interface PromptTrim {
    // This product's own guidance paragraphs, both where the harness composes them and where they ride the append.
    readonly guidance: boolean;
    // The base prompt itself, swapped for LEAN_PROMPT: for a small window only on a runtime that replaces, for a lean
    // profile appended where the runtime cannot (in place of the guidance it goes without).
    readonly base: boolean;
}

export interface TurnPromptPlacement {
    // Owner's replacement under "custom"; undefined means the turn keeps whichever base it already had.
    readonly systemPrompt?: string;
    // What the daemon adds to that base. Undefined ⇒ nothing to add (or nothing may be added).
    readonly systemAppend?: string;
    // Notes that couldn't ride a system prompt, carried on the request's own notes (AgentRequest.notes) in read order;
    // a runtime with no system seam sends the role note through here.
    readonly userNotes?: readonly TurnNote[];
}

// Joined in the order given, absent and empty pieces alike falling out, so each branch below reads as the ORDER it
// wants rather than as three spread-ternaries carrying it.
const joined = (parts: readonly (string | undefined)[]): string => parts.filter((part) => part !== undefined && part !== "").join("\n\n");

// The same list as notes, titled. Title and text travel as a pair so a note can never arrive under another's heading.
const titled = (entries: readonly (readonly [string, string | undefined])[]): TurnNote[] =>
    entries.flatMap(([title, text]) => (text === undefined ? [] : [{ title, text }]));

// A runtime with no system seam at all (ACP): the owner's prompt is not applied and the composer discloses that
// (limitationsOf), rather than quietly pasting it into the user message. The role note and the workspace's standing
// instructions still have to arrive, so they go through the user message instead.
const messageNotes = (roleNote: string | undefined, memoryNote: string | undefined): TurnPromptPlacement => {
    const userNotes = titled([
        // Who the turn is acting as comes first, as it does in the preamble: it decides what the rest is for.
        [ROLE_NOTE_TITLE, roleNote],
        [MEMORY_NOTE_TITLE, memoryNote],
    ]);
    return userNotes.length === 0 ? {} : { userNotes };
};

// An absent trim read as one that takes nothing, so every branch below tests a plain boolean rather than an optional
// chain per piece.
const TAKES_NOTHING: PromptTrim = { guidance: false, base: false };

// The whole prompt, where something replaces the composed one: the owner's own text under `custom`, or the lean prompt
// a window too small for the loop's instructions, or a profile that runs lean, leaves room for. `custom` is tested first and wins over a
// trim, because the owner's words are not this product's to shorten — a small window still takes the guidance and the
// optional notes around it, just never the text the owner typed.
//
// The two pieces riding on the trimmed prompt, and why they survive a trim that takes everything else: the role
// decides what the turn may DO, and the owner's rules are the owner's own words.
const ownPrompt = ({ mode, systemPrompt, roleNote, memoryNote }: TurnPromptInput): string =>
    mode === "custom" ? joined([systemPrompt, memoryNote]) : joined([LEAN_PROMPT, roleNote, memoryNote]);

// Where that replacement can go. On a runtime that can only add, it is appended since the base can't be dropped
// anyway; "" with no memory on a replacing runtime is a legal, deliberate empty prompt.
const replacing = (own: string, instructions: AgentCapabilities["instructions"]): TurnPromptPlacement =>
    instructions === "replace" ? { systemPrompt: own } : own === "" ? {} : { systemAppend: own };

// Decides where each composed piece goes. One function because the destinations are one decision: a note on the user
// message must not also ride the append, and a custom prompt removes both choices at once.
export const turnPromptPlacement = (input: TurnPromptInput): TurnPromptPlacement => {
    const { capabilities, mode, roleNote, memoryNote } = input;
    const { instructions } = capabilities;
    const trim = input.trim ?? TAKES_NOTHING;

    if (instructions === "none") {
        return messageNotes(roleNote, memoryNote);
    }

    // A small window sets `trim.base` only for a replacing runtime, since on one that can only append there is no base
    // to swap; a lean profile sets it for both, and `replacing` appends where it cannot replace. Which is why a trimmed
    // turn and a custom prompt take the same exit.
    if (mode === "custom" || trim.base) {
        return replacing(ownPrompt(input), instructions);
    }

    const append = joined([
        // This product's guidance is not placed here for any runtime: it is composed from what the turn mounted, which
        // only exists once an arm has mounted it (sdkSystemPrompt for the Claude Code loop, withRuntimeGuidance below for
        // every other, called from planTurn).
        roleNote,
        // Last, so the owner's rules sit closest to the conversation. Editing them mid-session mints a new prefix, the
        // same cost as changing the role, which is why neither is held back by a stable prompt.
        memoryNote,
    ]);
    return append === "" ? {} : { systemAppend: append };
};

export interface SdkSystemPromptInput {
    readonly mode: SystemPromptMode;
    // The turn's model, which decides the variant of Claude Code's preset the intentic base is cut from.
    readonly model?: string;
    // The owner's text, under "custom". It is then the whole prompt and every field below is moot.
    readonly custom: string | undefined;
    // What the turn composed for a built-in base (turnPromptPlacement's systemAppend).
    readonly append: string | undefined;
    // Nobody is watching: drop the interactive guidance, which describes widgets such a turn cannot use.
    readonly unattended: boolean;
    // A turn of a conversation another one spawned (TurnSpec.spawnDepth above 0): not told that nobody is watching, the
    // one volatile entry it changes. The stable guidance reads as its parent's; what it is told instead rides its brief's
    // note (child-preamble.ts).
    readonly spawned?: boolean;
    // The on-demand guidance arm (decide/experiments.ts guidanceOnDemand): a rarely needed capability's paragraph is one
    // line pointing at the intentic skill's reference.
    readonly onDemand?: boolean;
    // The owner's night hours, where they were in force as the turn was planned (agent/night).
    readonly night?: NightNow | undefined;
    // The owner's standing go-ahead, where the turn was planned with it (decide/proceed.ts).
    readonly proceed?: boolean;
    // The owner's guardrail posture as the turn was planned (docs/architecture/guardrails.md).
    readonly posture?: GuardrailPosture;
    // The sandbox runs hands-off (TurnPolicy.handsOff): its landing paragraph says work ships by itself.
    readonly handsOff?: boolean;
    // Enforced screenshot path (the browser router places every written file there), stated as fact, not convention.
    readonly browserOutputDir: string | undefined;
    // Whether an account stands behind the routed browser, so the browser sentence can name it. The `mcp__browser__`
    // schemas are deferred now, so this sentence is what tells a turn they exist.
    readonly browserAccounts?: boolean;
    // Whether the credential-free `web` browser is the `browser` server's default (a role without the browser shelf has
    // only the accounts behind it); absent reads as there.
    readonly anonymousBrowser?: boolean;
    // The servers the turn starts without, each loaded by `mcp__reach__<name>` (run/harness/devices-on-demand.ts).
    readonly reachLoaders?: readonly string[];
    // Whether turn-plan mounted the diagnostics server (withheld from a role whose files power is `none`); the
    // sentence rides only where it's loadable.
    readonly diagnostics?: boolean;
    // Whether the `audio` server is mounted (a computer this turn may reach can be heard); its paragraph rides only then.
    readonly audio?: boolean;
    // Whether the `camera` server is mounted (a computer this turn may reach can lend its cameras); its paragraph rides only then.
    readonly camera?: boolean;
    // Whether the turn mounted the sandbox's own desktop; its sentence rides only then.
    readonly desktop?: boolean;
    // Whether the page tools ride the `ui` server (settings `chatPages`); their sentence rides only then.
    readonly pages?: boolean;
    // False where the `watch` server is withheld (a spawned child, a bot without the shell), `later` where it takes no check
    // (a role without the shell); absent reads as mounted.
    readonly watch?: boolean | "later";
    // Whether agent.ts mounted the terminal hand-off server (attended, tmux wrapper on); the sentence rides only where
    // it's loadable.
    readonly terminal?: boolean;
    // The devices this turn can act on; absent or `ids: []` ⇒ no sentence about running things out there at all.
    readonly hostDevices?: HostDeviceReach | undefined;
    // The owner's own browsers granted this turn: `browsers` get the connected paragraph, `unlisted` the absent one.
    readonly ownBrowsers?: OwnBrowserReach | undefined;
    // The owner's own phones granted this turn: `phones` get the connected paragraph, `unlisted` the unpaired one.
    readonly ownPhones?: OwnPhoneReach | undefined;
    // While this sandbox is full and a runner is calm, the machines with room: one volatile paragraph, absent otherwise.
    readonly fleetPressure?: FleetPressure | undefined;
    // What the model's window will not pay for; carried this far so the composed prompt and the disclosed one shed the
    // same pieces.
    readonly trim?: PromptTrim;
    // The volatile guidance (who is watching, what of the owner's is online) rides the turn's message, not this block.
    readonly stable?: boolean;
    // Whether connected tools' schemas wait behind ToolSearch this turn (TurnPolicy.toolSearch); absent reads as deferred.
    readonly deferredTools?: boolean;
}

// The turn fields the composed prompt reads, in the groups the request holds them in, so both readers — the adapter that
// sends the prompt and the disclosure that shows it (prompt-disclosure.ts) — map a request one way.
export interface PromptRequest {
    readonly spec: Pick<
        TurnSpec,
        | "model"
        | "systemPromptMode"
        | "systemPrompt"
        | "systemAppend"
        | "contextTrim"
        | "stablePrompt"
        | "guidanceOnDemand"
        | "spawnDepth"
        | "harnessProfile"
    >;
    readonly policy: Pick<TurnPolicy, "unattended" | "night" | "proceed" | "posture" | "handsOff" | "toolSearch">;
    readonly tools: Pick<
        TurnTools,
        | "browserOutputDir"
        | "browserAccounts"
        | "browserPorts"
        | "desktop"
        | "diagnostics"
        | "audio"
        | "camera"
        | "hostDevices"
        | "ownBrowsers"
        | "ownPhones"
        | "fleetPressure"
        | "pages"
        | "watch"
        | "remote"
        | "sdkServers"
    >;
}

const nonEmpty = (names: readonly string[]): readonly string[] | undefined => (names.length === 0 ? undefined : names);

// Whether the routed browser has any account behind it, deciding if the system prompt names that server at all.
const holdsBrowserAccounts = (accounts: Record<string, string> | undefined): boolean => Object.keys(accounts ?? {}).length > 0;

// Whether the terminal hand-off server is mounted, kept as one predicate so the mount and its prompt sentence never
// drift; off without the tmux wrapper, and on a harness profile that offers the core tools alone (contract
// models/harness/harness-profile.ts). An unattended turn keeps it: the hand-off waits for the owner like a card.
export const terminalMounted = (tmuxEnabled: boolean, profile?: HarnessProfile): boolean =>
    tmuxEnabled && HARNESS_PROFILE_SETTINGS[profile ?? "strong"].tools !== "core";

// One request, one prompt input: the mapping every caller shares, so a field read differently by two of them can't
// make the prompt shown disagree with the prompt sent.
export const promptInputOf = ({ spec, policy, tools }: PromptRequest, terminal: boolean): SdkSystemPromptInput => ({
    mode: spec.systemPromptMode ?? "intentic",
    ...(spec.model === undefined ? {} : { model: spec.model }),
    custom: spec.systemPrompt,
    append: spec.systemAppend,
    unattended: policy.unattended === true,
    ...opt("spawned", (spec.spawnDepth ?? 0) > 0 ? true : undefined),
    ...opt("onDemand", spec.guidanceOnDemand),
    ...opt("night", policy.night),
    ...opt("proceed", policy.proceed),
    ...opt("posture", policy.posture),
    ...opt("handsOff", policy.handsOff),
    browserOutputDir: tools.browserOutputDir,
    browserAccounts: holdsBrowserAccounts(tools.browserAccounts),
    // Read off the ports the browser stack reserved: no port map at all says nothing either way, and reads as mounted.
    ...opt("anonymousBrowser", tools.browserPorts === undefined ? undefined : tools.browserPorts[ANONYMOUS_BROWSER_SERVER] !== undefined),
    ...opt("reachLoaders", nonEmpty(heldServerNames(tools))),
    desktop: tools.desktop === true,
    diagnostics: tools.diagnostics === true,
    ...opt("audio", tools.audio),
    ...opt("camera", tools.camera),
    pages: tools.pages !== undefined,
    ...opt("watch", tools.watch),
    terminal,
    hostDevices: tools.hostDevices,
    ownBrowsers: tools.ownBrowsers,
    ownPhones: tools.ownPhones,
    ...opt("fleetPressure", tools.fleetPressure),
    ...(spec.contextTrim === undefined ? {} : { trim: spec.contextTrim }),
    stable: spec.stablePrompt === true,
    // Only an explicit `true` turns the CLI's tool search on: a routed provider on this loop (undefined) runs without it.
    deferredTools: policy.toolSearch === true,
});

// What the Claude Code loop's guidance is composed from, read off the prompt input: one mapping, so a test reading the
// paragraphs by id reads the ones the block is made of.
export const harnessGuidanceFacts = ({
    unattended,
    spawned,
    onDemand,
    night,
    proceed,
    posture,
    handsOff,
    browserOutputDir,
    browserAccounts,
    anonymousBrowser,
    reachLoaders,
    desktop,
    diagnostics,
    audio,
    camera,
    pages,
    watch,
    terminal,
    hostDevices,
    ownBrowsers,
    ownPhones,
    fleetPressure,
    deferredTools = true,
}: Omit<SdkSystemPromptInput, "mode" | "model" | "custom" | "append" | "trim" | "stable">): GuidanceFacts => ({
    runtime: claudeCodeRuntime(deferredTools),
    unattended,
    ...opt("spawned", spawned),
    ...opt("onDemand", onDemand),
    night,
    ...opt("proceed", proceed),
    ...opt("posture", posture),
    ...opt("handsOff", handsOff),
    browserOutputDir,
    browserAccounts: browserAccounts === true,
    ...opt("anonymousBrowser", anonymousBrowser),
    ...opt("reachLoaders", reachLoaders),
    desktop: desktop === true,
    diagnostics: diagnostics === true,
    ...opt("audio", audio),
    ...opt("camera", camera),
    pages: pages === true,
    ...opt("watch", watch),
    terminal: terminal === true,
    hostDevices,
    ownBrowsers,
    ownPhones,
    ...opt("fleetPressure", fleetPressure),
});

// This product's guidance block, then whatever the turn composed, in two runs: what every conversation of the sandbox is
// told alike (the block's shared paragraphs) and what can differ between two of them (its other paragraphs, then the
// role note and the owner's rules the append carries). Shared by both built-in bases, so they differ only in the base
// itself; a window with no room for the guidance drops the whole block, never a paragraph at a time.
export const harnessGuidanceRuns = ({
    append,
    trim,
    stable = false,
    ...facts
}: Omit<SdkSystemPromptInput, "mode" | "model" | "custom">): { readonly shared: string[]; readonly conversation: string[] } => {
    const guidance = trim?.guidance === true ? undefined : guidanceSplit(harnessGuidanceFacts(facts), stable);
    return {
        shared: guidance === undefined ? [] : [guidance.shared],
        conversation: [...(guidance?.conversation === undefined ? [] : [guidance.conversation]), ...(append === undefined ? [] : [append])],
    };
};

// The same runs as one list, in the order sent: what a reader that shows the prompt as text joins (prompt-disclosure.ts).
export const harnessGuidance = (input: Omit<SdkSystemPromptInput, "mode" | "model" | "custom">): string[] => {
    const { shared, conversation } = harnessGuidanceRuns(input);
    return [...shared, ...conversation];
};

// The Agent SDK's marker between a custom prompt's static prefix and its per-session rest (SYSTEM_PROMPT_DYNAMIC_BOUNDARY,
// a standalone element of a `string[]` prompt), read off the copy this turn runs: a copy without it gets one string.
const cacheBoundary = (): string | undefined => (sdk() as Partial<ClaudeSdk>).SYSTEM_PROMPT_DYNAMIC_BOUNDARY;

// The intentic prompt as the CLI is handed it: the shared run, the SDK's boundary, then the conversation's own run. The
// CLI (2.1.347, measured 2026-12-15) sends each side as a system block of its own, the elements of a side joined by a
// blank line, with a cache breakpoint on both (the shared one scoped global where it takes the base URL for Anthropic's).
// A request's tools come before both, so a conversation with another's tools whose own run differs (another drawn arm,
// another role) still reads the shared run from the entry the other wrote: 2,065 more tokens read than with the prompt in
// one block, which read only the tools and the CLI's one-line identity block (docs/ops/provider-conformance.md).
const splitAtCacheBoundary = (shared: readonly string[], conversation: readonly string[]): string | string[] => {
    const boundary = cacheBoundary();
    return boundary === undefined || conversation.length === 0 ? [...shared, ...conversation].join("\n\n") : [...shared, boundary, ...conversation];
};

/** A composed prompt as the model reads it: the blocks of a split one joined, without the SDK's boundary marker. */
export const systemPromptText = (prompt: string | readonly string[]): string =>
    typeof prompt === "string" ? prompt : prompt.filter((part) => part !== cacheBoundary()).join("\n\n");

// A string, or a `string[]` split at the SDK's cache boundary, replaces Claude Code's preset outright (the SDK's
// documented behaviour): how both `intentic` and `custom` are carried, though only intentic's is followed by harness
// guidance and split. The object form keeps the preset and hands guidance to the CLI's own `append` instead, which the CLI
// sends as a block after the preset's. `cwd` only says where the intentic base's probe is spawned.
export const sdkSystemPrompt = async (
    { mode, model, custom, ...extras }: SdkSystemPromptInput,
    cwd: string,
): Promise<NonNullable<Options["systemPrompt"]>> => {
    // A trimmed base takes the same exit as the owner's own prompt: `custom` carries the paragraph turnPromptPlacement
    // composed in place of the loop's instructions, role and owner's rules already on it, and this product adds
    // nothing to either.
    if (mode === "custom" || extras.trim?.base === true) {
        // "" is a legal custom prompt (the owner emptied the box): no system prompt, not a fallback to a default.
        return custom ?? "";
    }
    if (mode === "intentic") {
        const { shared, conversation } = harnessGuidanceRuns(extras);
        return splitAtCacheBoundary([(await intenticSystemPrompt(cwd, model)).text, ...shared], conversation);
    }
    return { type: "preset", preset: "claude_code", append: harnessGuidance(extras).join("\n\n") };
};

// This product's guidance for a runtime other than the Claude Code loop, placed once its arm has mounted what the
// guidance describes (guidance/runtime-guidance.ts composes it from those mounts). The same seams the role note
// takes: ahead of everything on the system append where the runtime has one, and on the opening message of a session
// where it has none (ACP), since such a session keeps its history and would otherwise carry a copy per turn. The
// volatile half (who is watching, what of the owner's is online) rides the message under a stable prompt, as the
// Claude Code loop's does. A custom prompt and a window too small for the guidance take none of it.
export const withRuntimeGuidance = (
    spec: TurnSpec,
    capabilities: AgentCapabilities,
    guidance: string,
    surroundings: TurnNote | undefined,
): TurnSpec => {
    if (
        capabilities.runtime === "claude-code" ||
        spec.systemPromptMode === "custom" ||
        spec.contextTrim?.guidance === true ||
        spec.contextTrim?.base === true
    ) {
        return spec;
    }
    const tail = surroundings === undefined ? [] : [surroundings];
    if (capabilities.instructions === "none") {
        const notes = spec.notes ?? [];
        // After the role note when there is one: who the turn acts as decides what the rest is for.
        const at = notes[0]?.title === ROLE_NOTE_TITLE ? 1 : 0;
        const opening = spec.sessionId === undefined ? [{ title: GUIDANCE_TITLE, text: guidance }] : [];
        return { ...spec, notes: [...notes.slice(0, at), ...opening, ...notes.slice(at), ...tail] };
    }
    return {
        ...spec,
        systemAppend: joined([guidance, spec.systemAppend]),
        ...opt("notes", tail.length === 0 ? undefined : [...(spec.notes ?? []), ...tail]),
    };
};
