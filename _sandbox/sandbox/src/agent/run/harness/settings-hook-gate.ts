import { dirname, join } from "node:path";
import type { HookCallbackMatcher, HookEvent } from "@anthropic-ai/claude-agent-sdk";
import type { TurnNote } from "@intentic/sandbox-contract/events/transcript";
import { inWorktree, type IsolationPlan, MAIN_MOUNT } from "../../../conversations/worktrees/isolation.js";
import { claudeCliPath } from "../../../engines/claude-sdk.js";
import { gateSettingsHooks, hookSetApproved, HOOKS_HELD_NOTE, SERVERS_HELD_NOTE } from "../../../guard/hooks/hook-approvals.js";
import { CURSOR_HOOKS_HELD_NOTE, CURSOR_SERVERS_OFF_NOTE, cursorProjectHookSet } from "../../../guard/hooks/cursor-project-hooks.js";
import { claudeModuleReader } from "../../../guard/hooks/plugin-modules.js";
import { claudeProjectServers } from "../../../guard/hooks/project-servers.js";
import { hookPlaceOf, type MountedPlugin, settingsHookSet } from "../../../guard/hooks/settings-hooks.js";
import type { TurnPolicy, TurnSpec } from "../../providers/agent-request.js";
import { toolDenied } from "../../tools/tool-allowlist.js";
import { opt } from "../../../opt.js";
import type { AgentMount } from "./agent-mounts.js";

// The file the daemon opens for a path the turn's namespace names: its worktree where the namespace put the root, the
// real root behind MAIN_MOUNT.
const daemonPath =
    (plan: IsolationPlan | undefined) =>
    (path: string): string =>
        plan !== undefined && path.startsWith(`${MAIN_MOUNT}/`) ? join(plan.root, path.slice(MAIN_MOUNT.length + 1)) : inWorktree(path, plan);

interface GatedTurn {
    readonly spec: TurnSpec;
    readonly policy: TurnPolicy;
}

// The turn's plugins whose hooks the owner approves: every mount the image does not ship (settings-hooks.ts says why).
export const gatedPlugins = (mounts: readonly AgentMount[]): MountedPlugin[] =>
    mounts.flatMap((mount): MountedPlugin[] =>
        mount.shipped || mount.origin === "builtin" ? [] : [{ name: mount.owner, from: mount.origin, dir: mount.pluginDir }],
    );

// Whether the turn's role may run no command. A project's MCP server is a command its file starts, so it is one too.
const commandsOff = ({ policy }: GatedTurn): boolean => toolDenied(policy.disallowedTools ?? [], { name: "Bash" });

const withNotes = (spec: TurnSpec, notes: readonly TurnNote[]): TurnSpec => (notes.length === 0 ? spec : { ...spec, notes: [...(spec.notes ?? []), ...notes] });

// A Claude turn's spec and policy with the settings-hook gate applied: a set the owner has not approved in this form
// switches every hook off, plugins' hooks and modules included, starts none of the project's MCP servers, and the message
// says so. `unasked`: the owner's guardrails approve a set the turn finds (`capabilities.extensions` allowed), so it runs
// from this turn on. A role that may run no command has the project's servers off by name, approved or not, which leaves it
// those of its plugins; that is what the role is, so nothing is said.
export const withSettingsHookGate = async (
    historyRoot: string,
    conversationId: string | undefined,
    turn: GatedTurn,
    plugins: readonly MountedPlugin[] = [],
    unasked = false,
): Promise<GatedTurn> => {
    const place = hookPlaceOf(turn.spec.cwd, daemonPath(turn.spec.isolation?.plan), plugins);
    const barred = commandsOff(turn);
    const gate = await gateSettingsHooks(historyRoot, place, conversationId, claudeModuleReader(claudeCliPath()), Date.now(), unasked, barred);
    const notes = [...(gate.held ? [HOOKS_HELD_NOTE] : []), ...(gate.serversHeld && !barred ? [SERVERS_HELD_NOTE] : [])];
    const servers = gate.serversHeld ? { servers: barred ? (gate.set?.servers ?? []) : ("held" as const) } : opt("serversDigest", gate.set?.serversDigest);
    const hooks = gate.held ? { held: true } : { held: false, ...opt("digest", gate.set?.hooksDigest), ...(plugins.length === 0 ? {} : { plugins }) };
    return { spec: withNotes(turn.spec, notes), policy: { ...turn.policy, settingsHooks: { ...hooks, ...servers } } };
};

// A finished turn's policy, for the refresh of its prompt cache: a CLI started later on what the turn was planned with
// (runtimes/claude/claude-warm.ts), its hooks off but with no gate in front of its servers. It starts the ones that turn
// started, and none of the project's where the file or a script has changed since.
export const refreshedPolicy = async ({ spec, policy }: { readonly spec: Pick<TurnSpec, "cwd" | "isolation">; readonly policy: TurnPolicy }): Promise<TurnPolicy> => {
    const { settingsHooks } = policy;
    if (settingsHooks === undefined || settingsHooks.servers === "held") {
        return policy;
    }
    const { digest, names } = await claudeProjectServers(hookPlaceOf(spec.cwd, daemonPath(spec.isolation?.plan)));
    return digest === settingsHooks.serversDigest ? policy : { ...policy, settingsHooks: { ...settingsHooks, servers: names } };
};

// A Cursor turn's spec and policy with its project's hooks and MCP servers gated the same way (cursor-project-hooks.ts): a
// set the owner has not approved in this form keeps Cursor from loading the project's settings this turn
// (`settingsHooks.held`, read by runtimes/cursor/cursor-agent.ts), since Cursor loads either only with the rest of them, and
// the message says so. So does a project with servers under a role that may run no command, whatever was approved: Cursor
// has no switch for the servers alone. `unasked` as above, asked only of a set the owner has not approved. Cursor reads a
// project's files once, as the turn's agent opens on them, so an edit a turn makes to them reaches only later turns, each
// gated again here.
export const withCursorHookGate = async (
    historyRoot: string,
    conversationId: string | undefined,
    turn: GatedTurn,
    unasked: () => boolean = () => false,
): Promise<GatedTurn> => {
    const set = await cursorProjectHookSet(hookPlaceOf(turn.spec.cwd, daemonPath(turn.spec.isolation?.plan)));
    const withoutProject = (note: TurnNote): GatedTurn => ({ spec: withNotes(turn.spec, [note]), policy: { ...turn.policy, settingsHooks: { held: true } } });
    if (set !== undefined && set.servers.length > 0 && commandsOff(turn)) {
        return withoutProject(CURSOR_SERVERS_OFF_NOTE);
    }
    if (set === undefined || (await hookSetApproved(historyRoot, set, conversationId, Date.now(), unasked()))) {
        return turn;
    }
    return withoutProject(CURSOR_HOOKS_HELD_NOTE);
};

// The sources whose edits Claude Code applies mid-session, hooks included: settings files, and skills with their
// frontmatter.
const LIVE_SOURCES = new Set(["user_settings", "project_settings", "skills"]);

const REFUSED =
    "Hooks in Claude Code's settings, skills, subagents or plugins, and the plugins its settings enable, run only once the owner approves them, from the turn after that. This change stays on disk and is not applied in this session.";

// Claude Code applies an edit to its settings or skills in the running session, so a hook written mid-turn would run
// before any gate saw it. The edit is refused unless the hook set comes out as the one this turn started with, read
// with the same mounted plugins; with every hook already off there is nothing to guard. A plugin enabled in settings
// mid-turn moves the set, so it is refused here too. A mounted plugin's own files are not reloaded mid-session: nothing
// in the daemon asks the CLI to reload plugins, and only an interactive session watches its plugin folders (an SDK one
// is not), so an edit to them waits for the next turn's gate. So does one to the project's MCP servers, which the CLI
// starts once, as the session opens (measured 2026-12-29).
export const settingsHookChangeHooks = ({ spec, policy }: GatedTurn): Partial<Record<HookEvent, HookCallbackMatcher[]>> => {
    if (policy.settingsHooks?.held === true) {
        return {};
    }
    const admitted = policy.settingsHooks?.digest;
    const readable = daemonPath(spec.isolation?.plan);
    return {
        ConfigChange: [
            {
                hooks: [
                    async (input) => {
                        if (input.hook_event_name !== "ConfigChange" || !LIVE_SOURCES.has(input.source)) {
                            return {};
                        }
                        // A project file changed wherever the session now stands; everything else is read where it began.
                        const file = input.source === "project_settings" ? input.file_path : undefined;
                        const cwd = file?.endsWith("/.claude/settings.json") === true ? dirname(dirname(file)) : spec.cwd;
                        const set = await settingsHookSet(hookPlaceOf(cwd, readable, policy.settingsHooks?.plugins ?? []));
                        return set?.hooksDigest === admitted ? {} : { decision: "block", reason: REFUSED };
                    },
                ],
            },
        ],
    };
};
