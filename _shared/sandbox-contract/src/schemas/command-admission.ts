import { z } from "zod";

// The class of thing asking to start a session, by which its guardrail is looked up; derived daemon-side, never sent by a
// client. Chat and loops are absent since both begin with the owner's own click.
export const WakeSourceSchema = z.enum(["schedule", "event", "listener", "webchat", "issues", "contact", "workspace", "workflow"]);
export type WakeSource = z.infer<typeof WakeSourceSchema>;
// Let it run, hold it for approval, or refuse it: the words the public-office preset proposes a guardrail in.
export const AdmissionRuleSchema = z.enum(["allow", "hold", "deny"]);
export type AdmissionRule = z.infer<typeof AdmissionRuleSchema>;
// Where a command would run; the same string means different things on each machine (rm -rf /usr is recoverable here,
// fatal on a laptop). Read with a locus (command-classes.ts CommandContext); callers must state one rather than
// default.
export const CommandLocusSchema = z.enum([
    // This sandbox's own shell: a disposable container, /work a git worktree, /history every other agent's.
    "sandbox",
    // One of the owner's own computers, reached through the machine agent. Nothing here is disposable.
    "device",
]);
export type CommandLocus = z.infer<typeof CommandLocusSchema>;
// What kind of thing a shell command is, the command gate's key space under the admission floor; gates one command
// inside an already-running session. Six classes, chosen because each is hard or impossible to undo somewhere.
export const CommandClassSchema = z.enum([
    // Rewrites or discards committed work: force-push, hard reset, force-delete a branch, clean -f, filter-branch.
    "git.destructive",
    // Moves a checkout to another branch. Only ever matches in a tree the conversation SHARES with its owner: inside
    // its own copy a conversation may stand where it likes, and the drift that causes is reported, not refused.
    "git.branch-switch",
    // Recursive-force deletion (`rm -rf`), and its spelling in a script (`fs.rm(p, { recursive: true })`).
    "files.destructive",
    // State nothing recovers at this locus; which roots count (/, /history in the sandbox) depends on the locus.
    "system.destructive",
    // A container volume or its data; the sandbox's blast radius (nested engine) differs sharply from a device's.
    "container.state",
    // Reads credential material: a secret reference, or a file confirmed to actually hold one.
    "secrets.access",
    // Publishes outward and irreversibly: npm/pnpm/yarn/cargo publish, gh release create, docker push.
    "package.publish",
    // A network program (curl, nc, ssh, scp, …) or interpreter one-liner aimed at a non-loopback or run-time-built
    // destination, the general exfiltration channel under the per-provider guardrails.
    "network.outbound",
]);
export type CommandClass = z.infer<typeof CommandClassSchema>;
// The sources the owner's own setup wakes, each an item of the guardrails' `work.starts`; every other one a stranger
// reaches, and answers to `outside.strangers` (schemas/guardrails.ts).
export const OWN_WAKE_SOURCES = ["listener", "event", "schedule", "workspace", "workflow"] as const satisfies readonly WakeSource[];
export type OwnWakeSource = (typeof OWN_WAKE_SOURCES)[number];
/** Whether a wake source is the owner's own rather than a stranger's. Pure. */
export const isOwnWakeSource = (source: string): source is OwnWakeSource => (OWN_WAKE_SOURCES as readonly string[]).includes(source);
