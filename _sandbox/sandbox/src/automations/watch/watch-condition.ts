import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { WatchState } from "@intentic/sandbox-contract/schemas/automations";
import { classifyCommand } from "@intentic/sandbox-contract/policy/command-classes";
import { WORKSPACE_ROOT_EXCLUDE_ENV } from "@intentic/sandbox-contract/policy/shell/workspace-root-exclude";
import { wrapOutsideContent } from "@intentic/base/outside-text";
import { oneLine } from "@intentic/base/one-line";
import { REFERENCE_DIR } from "@intentic/workspace-ignore";
import type { Services } from "../../composition.js";
import { statePath } from "../../state-paths.js";
import { runCheck, shellArgv } from "../../workload/run-check.js";
import { type AutomationRecord, sawSame, WATCH_VALUE_MAX, watchDigest } from "../automations-store.js";
import { watchSourceSentence } from "@intentic/sandbox-contract/schemas/automations";
import { opt } from "../../opt.js";
import { checkWatchSource } from "./contributed-check.js";
import { guardCapabilityEnv } from "./guard-env.js";
import { catalogWatchKinds } from "./watch-kinds.js";

// The check in front of every automation that has one, and the only part of a watch that runs while nothing has
// happened: a guard command or a ready-made source (contributed-check.ts), never a model. It decides whether this fire
// goes ahead, remembers what it saw (automations-store.ts recordWatch), and words what it saw for whoever is woken, so
// "Bun 1.4.3 is out" arrives as that sentence rather than as a bare "your guard passed". 2026-10-07: chosen over a
// model that checks on every tick, which made a frequent watch the most expensive thing a sandbox could run while
// nothing happened.

// How long a guard command may run before it counts as failed (skipping the wake).
const GUARD_TIMEOUT_MS = 60_000;
// Output a guard may print per stream; past it the guard fails (execFile's default maxBuffer, which it ran under).
const GUARD_CAPTURE_BYTES = 1024 * 1024;
// How much of a failed guard's words survive into the run's detail: its first lines and its last, since a crash says
// what went wrong at the top (`Error: Cannot find module …`) and a stack trace fills the rest. A tail alone kept only
// the bottom of the trace, so the watch read `oader:1118:27)` and nobody could tell why the check failed.
const DETAIL_HEAD = 600;
const DETAIL_TAIL = 400;
// How much of what a check saw reaches the woken prompt; a page longer than this is summarised by its diff instead.
const OBSERVED_MAX = 12_000;
// Lines of a diff listed on each side before the rest is counted.
const DIFF_LINES = 60;
// Where `fireOn: change` names the outside source of a fetching guard's words.
const GUARD_FETCH = "automation-guard-fetch";

// What a check came to. `go`: fire, with what it saw worded for the wake (absent when it saw nothing worth saying).
// `skip`: record a skipped run saying why, or an errored one when the check could not run as things stand (`broken`: its
// kind's extension is off or gone). `quiet`: nothing moved since last time, which a frequent watch would otherwise write
// into its history every few minutes.
export type ConditionVerdict =
    | { readonly kind: "go"; readonly observed?: string; readonly outside?: string; readonly value?: string; readonly commit?: () => Promise<void> }
    | { readonly kind: "skip"; readonly detail: string; readonly broken?: true }
    | { readonly kind: "quiet"; readonly detail: string };

// What the check is, in a line: the source in its kind's own words, or the guard command itself.
export const conditionLabel = async (services: Services, automation: Pick<AutomationRecord, "source" | "guard">): Promise<string | undefined> =>
    automation.source !== undefined ? watchSourceSentence(automation.source, await catalogWatchKinds(services)) : automation.guard;

// The file a guard may keep between runs; the daemon makes its directory and never reads it.
export const guardStateFile = (root: string, id: string): string => statePath(root, ".intentic/records/automation-state/", id);

const firstLine = (text: string, max = 160): string => oneLine(text.split("\n").find((entry) => entry.trim() !== "") ?? "", max);

// A guard's environment: the daemon's own, what the trigger carried, its state file and last output, and the connector
// credentials an unattended turn of this automation would get (guard-env.ts). Credentials that cannot be resolved are
// left out and logged rather than failing the guard, which may well need none.
const guardEnv = async (services: Services, automation: AutomationRecord, payload: string | undefined): Promise<NodeJS.ProcessEnv> => {
    const capabilities = await guardCapabilityEnv(services, automation).catch((error: unknown) => {
        services.logger.warn(
            { err: error, automation: automation.id },
            "automation guard: connector credentials could not be resolved, it runs without them",
        );
        return {};
    });
    const stateFile = guardStateFile(services.workspace.root, automation.id);
    await mkdir(join(stateFile, ".."), { recursive: true });
    return {
        ...process.env,
        ...capabilities,
        // A guard runs at the workspace root, where refs/ is reference material its scanners skip.
        [WORKSPACE_ROOT_EXCLUDE_ENV]: REFERENCE_DIR,
        AUTOMATION_STATE: stateFile,
        ...(automation.watch?.value !== undefined ? { AUTOMATION_LAST: automation.watch.value } : {}),
        ...(payload !== undefined ? { AUTOMATION_PAYLOAD: payload } : {}),
    };
};

type Checked = { readonly pass: true; readonly output: string } | { readonly pass: false; readonly detail: string; readonly broken?: true };

// Exit 0 passes, with what it printed on stdout; anything else is what it is still waiting for, in its own words.
const runGuard = async (services: Services, automation: AutomationRecord, command: string, payload: string | undefined): Promise<Checked> => {
    const ran = await runCheck({
        argv: shellArgv(command, "sh"),
        cwd: services.workspace.root,
        timeoutMs: GUARD_TIMEOUT_MS,
        env: await guardEnv(services, automation, payload),
        workload: { class: "command" },
        kind: "automation-guard",
        captureBytes: GUARD_CAPTURE_BYTES,
        // Output past the cap fails the guard, as execFile's maxBuffer did.
        killOnOverflow: true,
    });
    if (ran.exitCode === 0 && !ran.truncated) {
        return { pass: true, output: ran.stdout.trim() };
    }
    return { pass: false, detail: headAndTail(`${ran.stderr}${ran.stdout}`.trim()) || (ran.spawnError ?? "") };
};

// Whole when short; otherwise its opening lines and its end, the cut said where it falls.
export const headAndTail = (text: string): string => {
    if (text.length <= DETAIL_HEAD + DETAIL_TAIL) {
        return text;
    }
    const head = text.slice(0, DETAIL_HEAD);
    const cut = head.lastIndexOf("\n");
    const kept = cut > DETAIL_HEAD / 2 ? head.slice(0, cut) : head;
    return `${kept}\n… ${text.length - kept.length - DETAIL_TAIL} characters left out …\n${text.slice(-DETAIL_TAIL)}`;
};

// The line a watch's one-line state shows for a failed check: the one naming the error when there is one (a Node crash
// opens on a loader frame and `throw err;`, with the message lines below), else its first line.
export const failureGist = (detail: string): string =>
    firstLine(detail.split("\n").find((line) => /\b[A-Z]\w*(Error|Exception)\b|^\s*error\b/i.test(line)) ?? detail);

// Lines only on one side, each side listed up to DIFF_LINES: what a reader needs to see what moved, not an edit script.
export const lineDiff = (before: string, after: string): string => {
    const was = new Set(before.split("\n"));
    const now = new Set(after.split("\n"));
    const gone = [...was].filter((line) => !now.has(line) && line.trim() !== "");
    const came = [...now].filter((line) => !was.has(line) && line.trim() !== "");
    const listed = (lines: readonly string[], mark: string): string[] => [
        ...lines.slice(0, DIFF_LINES).map((line) => `${mark} ${line}`),
        ...(lines.length > DIFF_LINES ? [`${mark} … and ${lines.length - DIFF_LINES} more lines`] : []),
    ];
    return [...listed(gone, "-"), ...listed(came, "+")].join("\n");
};

const capped = (text: string): string =>
    text.length <= OBSERVED_MAX ? text : `${text.slice(0, OBSERVED_MAX)}\n… (${text.length - OBSERVED_MAX} more characters)`;

// What the wake is told it saw: the value, or for a change what it was and what it is now. Words from outside are wrapped
// as such, the same envelope a fetching watch check's output gets.
const observedOf = (value: string, previous: string | undefined, outside: string | undefined): string | undefined => {
    const seal = (text: string): string => (outside === undefined ? text : wrapOutsideContent(text, { source: outside }));
    if (previous === undefined) {
        return value === "" ? undefined : seal(capped(value));
    }
    const short = !value.includes("\n") && !previous.includes("\n") && value.length < 300 && previous.length < 300;
    if (short) {
        return `It was: ${seal(previous)}\nIt is now: ${seal(value)}`;
    }
    // Of a long value only its head is remembered, so heads are what is compared; the digest already said it changed,
    // and a change past the head is said as one rather than as an empty diff.
    const diff = lineDiff(previous, previous.length >= WATCH_VALUE_MAX ? value.slice(0, WATCH_VALUE_MAX) : value);
    const changed =
        diff === "" ? `(the change lies past the first ${WATCH_VALUE_MAX} characters, which is as much as is kept to compare)` : seal(capped(diff));
    return `What changed since the last check (- gone, + new):\n${changed}\n\nWhat it sees now:\n${seal(capped(value))}`;
};

// Where a check's words come from when they come from outside: every source fetches; a guard does when the command
// reaches the network, by the same classification a watch check is judged by.
export const conditionOutside = (automation: Pick<AutomationRecord, "source" | "guard">): string | undefined => {
    if (automation.source !== undefined) {
        return `automation-${automation.source.kind}`;
    }
    return automation.guard !== undefined && classifyCommand(automation.guard, { locus: "sandbox" }).includes("network.outbound")
        ? GUARD_FETCH
        : undefined;
};

const remember = (services: Services, id: string, now: number, change: (previous: WatchState | undefined) => Partial<WatchState>): Promise<void> =>
    services.automations.recordWatch(id, (previous) => {
        const { waiting: _waiting, ...kept } = previous ?? { armedAt: now, checkedAt: now };
        return { ...kept, armedAt: previous?.armedAt ?? now, checkedAt: now, ...change(previous) };
    });

// A passed check replayed after a crash may have died just before committing its baseline.
export const rememberFiredCondition = async (services: Services, automation: AutomationRecord, value: string | undefined, now: number): Promise<void> => {
    if (value === undefined) {
        return;
    }
    await remember(services, automation.id, now, (before) => ({
        value, digest: watchDigest(value), firedAt: now,
        changedAt: before !== undefined && sawSame(before, value) ? (before.changedAt ?? now) : now,
    }));
};

// The source's check, or the guard command's, run once.
const runCondition = async (services: Services, automation: AutomationRecord, payload: string | undefined): Promise<Checked> =>
    automation.source !== undefined
        ? await checkWatchSource(services, automation.source, { automation, last: automation.watch?.value })
        : await runGuard(services, automation, automation.guard as string, payload);

// Runs the automation's check, if it has one, and decides. An automation with neither a guard nor a source goes ahead
// with nothing to say, exactly as before watches existed.
export const checkCondition = async (services: Services, automation: AutomationRecord, payload: string | undefined): Promise<ConditionVerdict> => {
    if (automation.source === undefined && automation.guard === undefined) {
        return { kind: "go" };
    }
    const checked = await runCondition(services, automation, payload);
    const now = Date.now();
    // Read fresh rather than off the record the tick handed over: two fires of a busy automation queue behind one
    // another, and the second must compare against what the first just saw.
    const previous = (await services.automations.get(automation.id))?.watch;
    if (!checked.pass) {
        await remember(services, automation.id, now, () => ({ waiting: failureGist(checked.detail) || "the check did not pass" }));
        return { kind: "skip", detail: checked.detail, ...opt("broken", checked.broken) };
    }
    const value = checked.output;
    const outside = conditionOutside(automation);
    const digest = watchDigest(value);
    if (automation.fireOn === "change") {
        if (previous?.value === undefined) {
            await remember(services, automation.id, now, () => ({ value, digest, changedAt: now }));
            return {
                kind: "skip",
                detail: `First check: noted ${firstLine(value) === "" ? "an empty answer" : `"${firstLine(value)}"`} to compare against from now on.`,
            };
        }
        if (sawSame(previous, value)) {
            // Written again with its digest, so a state from before digests were kept compares whole from now on.
            await remember(services, automation.id, now, () => ({ digest }));
            return { kind: "quiet", detail: `Unchanged: still ${firstLine(value) === "" ? "empty" : `"${firstLine(value)}"`}.` };
        }
        const commit = () => remember(services, automation.id, now, () => ({ value, digest, changedAt: now, firedAt: now }));
        const observed = observedOf(value, previous.value, outside);
        return { kind: "go", value, commit, ...(observed === undefined ? {} : { observed }), ...(outside === undefined ? {} : { outside }) };
    }
    const commit = () => remember(services, automation.id, now, (before) => ({
        value,
        digest,
        changedAt: before !== undefined && sawSame(before, value) ? (before.changedAt ?? now) : now,
        firedAt: now,
    }));
    const observed = observedOf(value, undefined, outside);
    return { kind: "go", value, commit, ...(observed === undefined ? {} : { observed }), ...(outside === undefined ? {} : { outside }) };
};

// How long ago, in the unit a person reads it in.
export const sinceLabel = (ms: number): string => {
    const minutes = Math.max(0, Math.round(ms / 60_000));
    if (minutes < 120) {
        return `${minutes}m`;
    }
    const hours = Math.round(minutes / 60);
    return hours < 48 ? `${hours}h` : `${Math.round(hours / 24)}d`;
};
