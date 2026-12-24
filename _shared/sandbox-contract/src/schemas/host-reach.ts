import { z } from "zod";

/* WHETHER A PERSON AWAY FROM A COMPUTER CAN STILL REACH IT (2026-12-06). host-power.ts asks what a computer's OS does to
   work booked on it. This asks the question a person in the editor asks: if I walk away now, will this computer still
   answer, show me its screen and let me past whatever it puts in front of that screen? omen asked for its PIN after a
   reboot and nothing remote could type it; rog's screen went black whenever its lid was shut. Each of those is one
   setting on the computer, and nothing said so until somebody was locked out.

   The machine agent reads every setting that decides it (machine `reach/`) and reports one CHECK per setting in its
   facts (`DeviceFacts.reach`), `ok` or a `risk` with the agent's own sentence. The Devices page shows them for each
   computer and offers the fix for each: the daemon's `reach.fix` (Full access only) has the agent change them, the
   ones that need an administrator through the lock-screen service's administrator runs, signed by this sandbox, so
   nobody has to be at the computer (or through one UAC prompt there, where that service is not set up yet).

   Check ids are strings, not an enum, so a check a newer agent adds is one more row rather than facts that fail to
   parse; `text` is the agent's own sentence, which a reader shows when it has no words of its own for the id. */

// The ids this build knows, each one setting (or a few that only act together) on the computer.
export const REACH_CHECK = {
    // Sleep or hibernate after a while without input, on mains power, in any power plan (Windows), or the OS suspending
    // itself (Linux). The computer stops answering altogether.
    sleep: "sleep",
    // Closing the lid on mains power sleeps, hibernates or shuts it down.
    lid: "lid",
    // Windows: with the lid closed (or every monitor off or unplugged) no display is left, so a remote screen has nothing
    // to show. A virtual display gives Windows one that is always there.
    lidScreen: "lid-screen",
    // Windows: a virtual display set up before 2026-12-24 paints the mouse pointer into its picture, so a person sees it
    // beside their own. It cuts nobody off, so a risk here names no impact.
    screenPointer: "screen-pointer",
    // Windows: a sign-in is asked for once the screen has been off for a while ("require sign-in on wakeup",
    // "If you've been away"). Linux: the desktop's screen lock after it goes idle.
    wakeLock: "wake-lock",
    // Windows: the machine inactivity limit (a security policy) locks the session after a number of seconds.
    idleLock: "idle-lock",
    // Windows: a screen saver that asks for a sign-in when it ends.
    screenSaverLock: "screen-saver-lock",
    // Windows: Dynamic Lock, which locks the computer when its paired phone goes out of Bluetooth range: exactly when
    // its owner walks away with it.
    dynamicLock: "dynamic-lock",
    // Windows: intentic-remoted's own Windows service (schemas/device-remote.ts), without which a remote screen cannot
    // show or use the lock screen, UAC prompts or Ctrl+Alt+Del.
    lockScreenService: "lock-screen-service",
    // After a restart (Windows Update's included) the computer waits at its sign-in screen for a PIN or password, which a
    // remote screen cannot show before somebody signs in. Windows: AutoAdminLogon with its password in the LSA store.
    // Linux: the display manager's automatic login.
    autoSignIn: "auto-sign-in",
    // Windows: "only allow Windows Hello sign-in for Microsoft accounts" (DevicePasswordLessBuildVersion = 2), which
    // hides the password sign-in and keeps automatic sign-in from working.
    helloOnly: "hello-only",
    // Windows: the boot task that starts the agent with the computer, before anyone signs in, so its commands, files and
    // sandboxes answer after a restart. Fixed by the agent's existing `before-sign-in` op.
    beforeSignIn: "before-sign-in",
} as const;

// How a check's fix is done, which decides what the Devices page offers for it.
// - `user`: the agent changes it as the signed-in person, no prompt (powercfg, the person's own registry).
// - `admin`: it needs an administrator. Through the lock-screen service's administrator runs where that service is set up
//   and trusts this sandbox (no prompt), else through one UAC prompt on the computer.
// - `password`: as `admin`, and it needs the Windows account's password, which the person types in the editor and which
//   is passed to the computer for that one run, never stored by the sandbox.
// - `driver`: as `admin`, and it installs a driver (the virtual display).
// - `service`: the lock-screen service itself, set up through `remote.changeService` (one UAC prompt on the computer).
// - `op`: an agent op the Devices page already runs (DeviceAgentOpSchema), named by `op`.
// - `manual`: nothing here can change it (it needs root, or a policy manages it); `command` is what to run there.
export const ReachFixKindSchema = z.enum(["user", "admin", "password", "driver", "service", "op", "manual"]);
export type ReachFixKind = z.infer<typeof ReachFixKindSchema>;

// What a risk costs a person away from the computer.
// - `offline`: the computer stops answering at all (asleep, shut down, or its agent not started).
// - `locked`: it answers, but its screen waits for a sign-in nobody away from it can give.
// - `screen`: it answers, but there is no screen to show.
export const ReachImpactSchema = z.enum(["offline", "locked", "screen"]);
export type ReachImpact = z.infer<typeof ReachImpactSchema>;

export const ReachCheckSchema = z.object({
    id: z.string().min(1).describe("Which setting (REACH_CHECK), as a string so a newer agent's id still parses."),
    state: z
        .enum(["ok", "risk", "unknown"])
        .catch("unknown")
        .describe("ok: it keeps the computer reachable; risk: it would cut a person off; unknown: it could not be read."),
    impact: ReachImpactSchema.optional().catch(undefined).describe("For a risk: what it costs a person away (offline, locked, screen)."),
    text: z.string().min(1).describe("What it does now, in the agent's words (English), for a reader with none of its own for this id."),
    value: z.string().optional().describe("The setting's present value in a few words (`after 30 minutes`, `sleeps`), where one says it."),
    afterSeconds: z
        .number()
        .int()
        .positive()
        .optional()
        .describe("For a timer: how long without input before it acts, the shortest across power plans."),
    fix: ReachFixKindSchema.optional().catch(undefined).describe("For a risk: how its fix is done. Absent where nothing can be done from here."),
    op: z.string().optional().describe("With fix `op`: the agent op (DeviceAgentOpSchema) that fixes it."),
    command: z.string().optional().describe("With fix `manual`: the command a person runs on that computer."),
    note: z
        .string()
        .optional()
        .describe("What the fix costs, where it costs something: a computer that signs itself in can be used by anyone who opens it."),
});
export type ReachCheck = z.infer<typeof ReachCheckSchema>;

export const HostReachSchema = z.object({
    at: z.number().describe("When the settings were read, in epoch ms."),
    checks: z.array(ReachCheckSchema).describe("Every setting read, ok or not, in the agent's order."),
});
export type HostReach = z.infer<typeof HostReachSchema>;

/** The checks that would cut a person off. Pure. */
export const reachRisks = (reach: Pick<HostReach, "checks"> | undefined): ReachCheck[] =>
    (reach?.checks ?? []).filter((check) => check.state === "risk");

/** The risks `reach.fix` itself changes (not the service, an op, or a command run by hand). Pure. */
export const REACH_FIXED_BY_AGENT: readonly ReachFixKind[] = ["user", "admin", "password", "driver"];
export const reachFixable = (reach: Pick<HostReach, "checks"> | undefined): ReachCheck[] =>
    reachRisks(reach).filter((check) => check.fix !== undefined && REACH_FIXED_BY_AGENT.includes(check.fix));

/* THE FIX, IN TWO DEVICE CALLS (daemon to agent, never a tool). The administrator part runs through the lock-screen
   service only on a grant this sandbox signed over its exact command (policy/admin/admin-grant.ts), and only the agent
   knows that command, so the daemon asks first:
   1. `reachPlan({ checks })`: the agent decides what it would do for those checks and keeps it for five minutes under
      `plan`; `adminCommand` is the exact command text its administrator part would run, absent where none needs one.
   2. The daemon signs a grant over `adminCommand` (where the agent advertises `admin-run`) and calls
      `reachFix({ plan, grant, password })`. The agent does the person-level part itself, then the administrator part
      through the service on that grant, or through one UAC prompt where the service is not there or refuses it, and
      answers each check's outcome with a fresh reading. */

export const REACH_PLAN_TTL_MS = 5 * 60_000;
const CheckIdsSchema = z.array(z.string().min(1).max(64)).min(1).max(32);

export const ReachPlanInputSchema = z.strictObject({ checks: CheckIdsSchema });
export type ReachPlanInput = z.infer<typeof ReachPlanInputSchema>;

export const ReachPlanSchema = z.object({
    plan: z.string().min(1).describe("Stands for what the agent decided, for five minutes."),
    adminCommand: z.string().optional().describe("The exact command text the administrator part runs, which the daemon signs a grant over."),
    needsPassword: z.boolean().describe("Whether the fix needs the Windows account's password (auto sign-in)."),
    skipped: z
        .array(z.object({ id: z.string(), why: z.string() }))
        .describe("Checks asked for that this agent will not change, and why (already ok, unknown id, fixed another way)."),
});
export type ReachPlan = z.infer<typeof ReachPlanSchema>;

export const ReachFixInputSchema = z.strictObject({
    plan: z.string().min(1),
    // The sandbox's signed grant for the plan's adminCommand, as JSON (SignedAdminRunGrantSchema).
    grant: z.string().max(16_384).optional(),
    // The Windows account's password, for auto sign-in alone. Never logged or stored by either side.
    password: z.string().min(1).max(512).optional(),
});
export type ReachFixInput = z.infer<typeof ReachFixInputSchema>;

export const ReachOutcomeSchema = z.object({
    id: z.string(),
    done: z.boolean(),
    error: z.string().optional().describe("Why it was not changed, in a sentence for the person."),
});
export type ReachOutcome = z.infer<typeof ReachOutcomeSchema>;

// Not strict, unlike the inputs: a newer agent saying more is still read by an older daemon.
export const ReachFixResultSchema = z.object({
    outcomes: z.array(ReachOutcomeSchema),
    // How the administrator part ran: through the service with no prompt, through a UAC prompt, or not at all.
    elevation: z.enum(["service", "prompt", "none"]).optional(),
    // The administrator's yes was not given at the UAC prompt, so the administrator part changed nothing.
    declined: z.boolean().optional(),
    // Something only takes effect after a restart or a sign-out (Windows Hello's switch does at the next sign-in).
    restartNeeded: z.boolean().optional(),
    reach: HostReachSchema.optional().describe("The settings read again after the fix."),
});
export type ReachFixResult = z.infer<typeof ReachFixResultSchema>;

// The editor's call to the daemon (Full access only): the device's connection, the checks to fix, and the password
// where a check needs one. The daemon answers the agent's ReachFixResult as it came.
export const ReachFixRequestSchema = z.object({
    device: z.string().min(1),
    checks: CheckIdsSchema,
    password: z.string().min(1).max(512).optional(),
});
export type ReachFixRequest = z.infer<typeof ReachFixRequestSchema>;
