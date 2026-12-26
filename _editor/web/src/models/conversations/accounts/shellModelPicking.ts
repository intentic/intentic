import type { AgentHarness, AgentProvider } from "@intentic/sandbox-contract/schemas/agent";
import type { FixResume } from "@intentic/sandbox-contract/state/fix-attempt-plan";
import { sendableEffort } from "@intentic/sandbox-contract/models/agent-catalog";
import { type AgentRunAllowance, type AgentRunChoice, type ModelPicking, NEW_CHAT_RUN } from "@intentic/ui";
import { t } from "@intentic/ui/i18n";
import { computed, type ComputedRef, effectScope } from "vue";
import { effortLabelOf } from "../../providers/effortScale";
import { type RoleModel, useRoleModel } from "../../providers/roleModel";
import { requestModelPick } from "./hostModelPicker";
import { modelLabelFor } from "../../providers/providerCatalog";
import { rememberedHarnessFor, rememberedModelFor, rememberedProviderFor, turnDefaults } from "../run/turnDefaults";
import { pickUpShort, pickUpWhen } from "../endings/pickUp";
import { runSpentUntil } from "./runServing";

// The shell's implementation of the kit's `ModelPicking`, driving every <AgentRunButton>. `api.models` in
// extension-host/apiImpl.ts is built on this, so a Fix button drawn by an extension and one drawn by the shell
// must answer identically about which model a click spends.

/* A (provider, model) pair, named the way the app names it — the ONE naming rule (providerCatalog.modelLabelFor). */
const namedChoice = (selection: {
    readonly provider: AgentProvider;
    readonly model: string;
    readonly account?: string | undefined;
    readonly harness?: AgentHarness | undefined;
    readonly effort?: string | undefined;
    readonly thinking?: boolean | undefined;
    readonly fast?: boolean | undefined;
    readonly resume?: FixResume | undefined;
}): AgentRunChoice => {
    const { provider, model, account, harness, effort, thinking, fast, resume } = selection;
    const label = effortLabelOf(effort, provider, model, thinking, harness);
    return {
        provider,
        model,
        label: modelLabelFor(provider, model),
        // The verb the panel ended with rides out with the pick; the run it starts is defined by both.
        ...(resume !== undefined ? { resume } : {}),
        ...(account !== undefined ? { account } : {}),
        ...(harness !== undefined ? { harness } : {}),
        ...(effort === undefined || effort === `` ? {} : { effort }),
        ...(label === undefined ? {} : { effortLabel: label }),
        ...(thinking !== undefined ? { thinking } : {}),
        ...(fast !== undefined ? { fast } : {}),
    };
};

// Caches one role's list app-wide: read from a computed or click handler, contexts with no Vue injection of their
// own, via a detached `appScope` so it outlives the first button to unmount. Bounded by the jobs the sandbox and its
// extensions declare (a contributed one, `acceptance-run`, is taken by id like the sandbox's own).
const appScope = effectScope(true);
const entered = new Map<string, RoleModel>();
// `run()` returns undefined only for a stopped scope; this one is never stopped.
const roleModel = (role: string): RoleModel => {
    const held = entered.get(role);
    if (held !== undefined) {
        return held;
    }
    const made = appScope.run(() => useRoleModel(role))!;
    entered.set(role, made);
    return made;
};

// Standing model for one job; falls back to the model a new chat would open on (the remembered pick, resolved against
// what can run) when the job's pin list is empty or its role is unknown to this build: a run starts a conversation of
// its own, so the open chat's model says nothing about it. A surface that sends this along with its press (Pipelines'
// Fix) gets it run by a sandbox with no pin. Effort follows the pin's own thinking via sendableEffort
// (turn-resume.ts): a Max pin with thinking off reads as High, not Max.
const standingChoice = (role: string): AgentRunChoice => {
    const head = roleModel(role).choice.value;
/* THE CHAT FLOOR CONTRIBUTES ITS MODEL AND NOTHING ELSE. */
    if (head === undefined) {
        const provider = rememberedProviderFor();
        return namedChoice({ provider, model: rememberedModelFor(provider) });
    }
/* The picker preserves the entry's configured run settings. */
    return namedChoice({
        provider: head.provider,
        model: head.model,
        effort: sendableEffort(head.effort, head.thinking),
        harness: head.harness,
        thinking: head.thinking,
        fast: head.fast,
    });
};

// What the reader's next new chat opens on, whole (composerSelection.ts `defaults`): a press that belongs to no job starts
// the very chat New agent would, so it says what that one's composer would. On Auto it names no model, as the composer does.
const newChatChoice = (): AgentRunChoice => {
    const provider = rememberedProviderFor();
    const thinking = turnDefaults.thinking.value;
    const choice = namedChoice({
        provider,
        model: rememberedModelFor(provider),
        harness: rememberedHarnessFor(provider),
        effort: sendableEffort(turnDefaults.effort.value, thinking),
        thinking,
    });
    return turnDefaults.auto.value ? { ...choice, label: t(`chat.words.autoLabel`), effortLabel: undefined, auto: true } : choice;
};

// Worked out once for a job, not by each of the run buttons a list has on its rows.
// derived from the sandbox's settings and catalogs, made again when they move; one for each job.
const choices = new Map<string, ComputedRef<AgentRunChoice>>();
export const agentRunChoice = (role: string): AgentRunChoice => {
    const held = choices.get(role) ?? computed(() => (role === NEW_CHAT_RUN ? newChatChoice() : standingChoice(role)));
    choices.set(role, held);
    return held.value;
};

/**
 * What a run started on `choice` at `now` would meet: its allowance spent until a reopen still ahead, worded as the
 * composer's scheduled Send words it ("40m", "21:00"), or undefined when it would go at once. One rule (runServing.ts) for
 * the composer and every run button, so a model the picker stamps "back at 21:00" is one whose press books for 21:00.
 */
export const runAllowance = (
    choice: { readonly provider: string; readonly model: string; readonly account?: string | undefined; readonly harness?: string | undefined },
    now: number,
): AgentRunAllowance | undefined => {
    const at = runSpentUntil(choice, now);
    return at === undefined ? undefined : { reopensAt: at, short: pickUpShort(at, now), when: pickUpWhen(at, now) };
};

export const shellModelPicking = (): ModelPicking => ({
    agentRun: agentRunChoice,
    allowance: runAllowance,
    pick: async (options) => {
        const choice = await requestModelPick({
            ...options,
            provider: options.provider as AgentProvider,
            harness: options.harness as AgentHarness | undefined,
        });
        return choice === undefined ? undefined : namedChoice(choice);
    },
});
