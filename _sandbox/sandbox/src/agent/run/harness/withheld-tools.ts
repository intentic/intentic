import type { Capability } from "@intentic/sandbox-contract/schemas/capabilities";
import type { RolePowers } from "@intentic/sandbox-contract/schemas/roles";

// The Claude Code built-ins withheld from every turn on that loop, ahead of what the turn's own policy withholds.

// CLI scheduling tools are dead here (the process dies at turn end); automations and the watch tools replace them.
const CLI_SCHEDULER_TOOLS = ["ScheduleWakeup", "CronCreate", "CronDelete", "CronList"];

// Built-ins the sandbox already answers with its own tool, or that cannot work here. Each one's schema rides every
// request, tool search or not, since that defers MCP tools only: these six were ~26k characters (~9k tokens) of every
// prompt, and over 164 sessions in the 21 days to 2026-11-17 not one of them was called.
//   Monitor          run_in_background and mcp__subagents__wait in the turn, mcp__watch__start after it; dies with the CLI
//   Workflow         mcp__subagents__workflow takes the same script, on any provider, with its children on the board
//   ListAgents       the `agents` CLI; SendMessage stays, since resuming an in-process helper goes through it
//   EnterWorktree,   every conversation already works in a worktree of its own, and the sandbox refuses worktree moves
//   ExitWorktree
//   RemoteTrigger    claude.ai routines; automations are this sandbox's
const CLI_SHADOWED_TOOLS = ["Monitor", "Workflow", "ListAgents", "EnterWorktree", "ExitWorktree", "RemoteTrigger"];

// Built-in subagent types that cannot help here, each a line of the Agent tool's listing on every request: the status
// line one configures a terminal UI no turn here draws. A rule naming one type leaves the Agent tool and the rest listed.
const CLI_SHADOWED_AGENTS = ["Agent(statusline-setup)"];

// The CLI's question tool, whose schema (~5.3k characters) rode every request beside the `ui` server's ask (~1.1k) that
// already answered it. The runner mounts `ui` on every turn it offers tools and aliases this name to `mcp__ui__ask`
// (claude-code-runner.ts toolAliases), so a call by the old name, from a skill, the guidance or the CLI's own plan-mode
// reminder (which names it whether listed or not), still reaches the card. The CLI matches a --disallowedTools rule by
// the name alone, expanding aliases only for rules from settings files, so this never refuses `mcp__ui__ask`.
const CARD_SHADOWED_TOOLS = ["AskUserQuestion"];

// The review card's tool, kept only for a turn that runs a review (review-findings.ts reviewTurn).
const REVIEW_TOOLS = ["ReportFindings"];

// CLI skills with no daemon equivalent, off for the model and the slash menu alike (settings skillOverrides): loop and
// schedule need a live process, keybindings-help and update-config target the CLI's own UI, plugin-authoring writes mods
// whose panes and status lines nothing draws under the Agent SDK, fewer-permission-prompts tunes prompts a
// bypassPermissions turn never shows, and init writes a CLAUDE.md where the daemon composes AGENTS.md. Each one listed
// rides every request's skills list (2026-11-30: those last two were 260 characters of it).
export const HIDDEN_SKILLS: Readonly<Record<string, "off">> = Object.fromEntries(
    ["loop", "schedule", "keybindings-help", "update-config", "plugin-authoring", "fewer-permission-prompts", "init"].map((name) => [name, "off"]),
);

/* THE PRODUCT'S OWN SKILLS, LISTED ONLY WHERE THEY CAN WORK (2026-12-01). The seeded skills (seed-skills, baked to
   ~/.claude/skills) ride every request's skills list, and several are about something a sandbox may not have: a fresh one
   with no account carried `links` (now `contacts`), `wallet` and `fleet` (~1.2k characters) in every request, none of which could do
   anything there. Each is decided per turn from what the daemon already holds (the harness arm denies the ones out of
   reach, harness-plan.ts, and the runner hides every seeded skill denied), so one hidden here is listed again on the
   first turn after its capability appears. Every fact read is one the owner changes (a card added, the sandbox connected
   to its account) or the role decides, never who is watching, so a conversation's list does not flap between turns, and
   a change costs only the CLI's skill-listing attachment, which sits after the system prompt. */

// What a turn holds, as the seeded skills need it.
export interface SkillReach {
    // The capability cards this turn was granted: the role's narrowed manifest (roles.ts roleCapabilities).
    readonly granted: readonly Pick<Capability, "kind">[];
    readonly powers: Pick<RolePowers, "shell" | "files" | "delegate" | "sandbox">;
    // Whether this sandbox is connected to its owner's account (a platform and a connect token): a person signs in, so
    // work may be handed on as them, contacts and links can be made, and the owner's card can mint a fleet token.
    readonly platform: boolean;
    // Whether this turn mounted a linked sandbox's or a contact's tool server (agent/tools/turn-tools.ts).
    readonly guests: boolean;
}

const holds = (reach: SkillReach, kind: Capability["kind"]): boolean => reach.granted.some((capability) => capability.kind === kind);

// Each seeded skill that needs something, and what. `capabilities`, `environment`, `wallet` and `fleet` are driven by a
// command (`capabilities request`, `environment propose`, `wallet`, `sandboxes`), so a role without the shell has no use
// for them; `panels` writes a repo's run targets and operator app. A skill not named here is listed on every turn.
const SKILL_NEEDS = {
    capabilities: (reach) => reach.powers.shell,
    environment: (reach) => reach.powers.shell,
    panels: (reach) => reach.powers.files === "write",
    // A contact or an older linked sandbox to reach, or an account to reach one as the person (or forward their message);
    // and a way to reach it: handing work on, or the shell its `contacts send` and `report` run in.
    contacts: (reach) => (reach.powers.delegate || reach.powers.shell) && (reach.guests || reach.platform || holds(reach, "link")),
    // The fleet card's provisioning token, or the account whose owner can mint one (the skill teaches asking for it).
    fleet: (reach) => reach.powers.shell && reach.powers.sandbox && (reach.platform || holds(reach, "fleet")),
    // A wallet the owner added: without one, every `wallet fetch` refuses before it pays anything.
    wallet: (reach) => reach.powers.shell && holds(reach, "wallet"),
} as const satisfies Readonly<Record<string, (reach: SkillReach) => boolean>>;

const isSeeded = (name: string): name is keyof typeof SKILL_NEEDS => Object.hasOwn(SKILL_NEEDS, name);

/** The seeded skills this turn has no use for, as the denials the harness arm adds to its policy (`Skill(<name>)`). */
export const skillsOutOfReach = (reach: SkillReach): string[] =>
    Object.entries(SKILL_NEEDS)
        .filter(([, needs]) => !needs(reach))
        .map(([name]) => `Skill(${name})`);

// The seeded skills a turn's denied list names, whoever denied them: this reach, its role (a wallet or fleet card it was
// not given) or the reach of what it acts for. Each is left out of the list rather than offered and refused. Only the
// seeded ones: an account's skill, denied to the No accounts role an unwatched turn wears, would come and go between a
// conversation's watched and unwatched turns, rewriting the listing each time.
export const seededSkillsDenied = (denied: readonly string[] = []): string[] =>
    denied.flatMap((rule) => /^Skill\((.+)\)$/.exec(rule)?.slice(1, 2) ?? []).filter(isSeeded);

/** The CLI's per-skill listing overrides for a turn: the skills hidden from every turn, and the seeded ones it may not use. */
export const skillOverridesOf = (denied: readonly string[] = []) => ({
    ...HIDDEN_SKILLS,
    ...Object.fromEntries(denied.map((name) => [name, "off" as const])),
});

// Plan tools and the question card stay, on an unattended turn too: their cards wait for the owner like every other.
export const withheldTools = (policyDisallowed: readonly string[] = [], review = false): string[] => [
    ...new Set([
        ...CLI_SCHEDULER_TOOLS,
        ...CLI_SHADOWED_TOOLS,
        ...CLI_SHADOWED_AGENTS,
        ...CARD_SHADOWED_TOOLS,
        ...(review ? [] : REVIEW_TOOLS),
        ...policyDisallowed,
    ]),
];
