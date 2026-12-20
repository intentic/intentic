import { conversationReader, registryProvenance } from "../auth/scope/conversation-reader.js";
import { type Automation, AutomationSchema, type AutomationSummary } from "@intentic/sandbox-contract/schemas/automations";
import type { AutomationConflict } from "@intentic/sandbox-contract/schemas/automation-revisions";
import { STALE_WRITE } from "@intentic/sandbox-contract/schemas/revisions";
import { automationsContract } from "@intentic/sandbox-contract/contracts/automations.contract";
import type { Zone } from "@intentic/sandbox-contract/time/zone";
import { implement, ORPCError } from "@orpc/server";
import { rm } from "node:fs/promises";
import { doorChange, listedDoorToken } from "../auth/tokens/door-tokens.js";
import { keyedDoorProviders } from "../extensions/backend/public-door-keys.js";
import { operatorHere } from "../auth/operator.js";
import { requireMaintainer } from "../auth/owner-gates.js";
import type { Services } from "../composition.js";
import type { OrpcContext } from "../app-env.js";
import { reconcileListenerProcesses } from "../extensions/extension-processes.js";
import { automationCatalog } from "./catalog.js";
import { doorOf, refuseInvalidAutomation, refusePastEnd, refusePastMoment, saveAutomation, switchedAutomation } from "./automation-save.js";
import { callingExtensionIdentity } from "../extensions/runtime/calling-extension.js";
import { type AutomationRecord, automationRevision } from "./automations-store.js";
import { StaleRevision, staleCurrent } from "../store/record-revision.js";
import { opt } from "../opt.js";
import { nextRunOf, sandboxZone } from "./schedule-zone.js";
import { declineHeldWake, withdrawApprovalPush } from "./held-wake-answers.js";
import { HeldWakeNotApproved } from "./held-wakes-store.js";
import { fireAutomation, recordHeldWake, runHeldWake } from "./fire/automation-fire.js";
import { forgetHeldWake } from "./durable/fire-admission.js";
import { ManifestUnreadableError } from "../store/json-file.js";
import { checkWatchSource } from "./watch/contributed-check.js";
import { guardStateFile } from "./watch/watch-condition.js";
import { watchSourceProblem } from "./watch/watch-kinds.js";
import { noteUsage } from "../product-usage/usage-tally.js";
import type { SetupSettings } from "@intentic/sandbox-contract/models/model-setups";
import { automationSetup, withoutAutomationJob } from "./automation-rung.js";
import { settingsDocument } from "../settings/settings-store.js";
import { versionedSettingsWrite } from "../seams/config-commits/settings-versions.js";

// The listed record, with its door's credential attached for an operator only; a viewer or a `read` control token sees
// the list but never the firing string.
// Minted here if the door has none yet, so an automation declared before the store existed gets its URL the first time
// an operator looks.
// Its rung is read off the Jobs page's placements (automation-rung.ts); one still running on a list of its own has none.
const listed = async (
    services: Services,
    automation: AutomationRecord,
    operator: boolean,
    sandbox: Zone,
    keyed: ReadonlySet<string>,
    settings: SetupSettings,
): Promise<AutomationSummary> => {
    const nextRun = nextRunOf(automation, sandbox);
    const door = doorOf(automation, keyed);
    const setup = automation.models === undefined ? automationSetup(settings, automation) : undefined;
    const summary: AutomationSummary = {
        ...automation,
        revision: automationRevision(automation),
        ...(nextRun !== undefined ? { nextRun } : {}),
        ...opt("setup", setup),
    };
    if (!operator || door === undefined) {
        return summary;
    }
    // Absent when the door file cannot be read: the row lists without its URL rather than failing the whole list.
    const token = await listedDoorToken(services.doorTokens, door, automation.id);
    if (token === undefined) {
        return summary;
    }
    return door === "automation" ? { ...summary, webhookToken: token } : { ...summary, ingestKey: token };
};

// Every automation as listed. One read of the clock, the doors and the settings for the whole list, so every row's
// countdown is measured against the same clock.
const listedAll = async (services: Services, operator: boolean): Promise<AutomationSummary[]> => {
    const sandbox = await sandboxZone(services);
    const keyed = await keyedDoorProviders(services);
    const settings = await services.sandboxSettings.get();
    return await Promise.all((await services.automations.list()).map((automation) => listed(services, automation, operator, sandbox, keyed, settings)));
};

// A removed automation's job taken off its rung, which would otherwise wait for an automation of the same id, committed
// as a settings page's own write is (settings-versions.ts). A settings file that cannot be written keeps it, said in the
// log: the automation is gone either way.
const forgetJob = async (services: Services, id: string): Promise<void> => {
    try {
        if (withoutAutomationJob(await services.sandboxSettings.get(), id) === undefined) {
            return;
        }
        await versionedSettingsWrite(services, [settingsDocument.path], `Settings: automation ${id} removed from its rung`, async () => {
            const settings = await services.sandboxSettings.get();
            const roleSetups = withoutAutomationJob(settings, id);
            if (roleSetups !== undefined) {
                await services.sandboxSettings.set({ ...settings, roleSetups });
            }
        });
    } catch (error) {
        services.logger.warn({ err: error, automation: id }, "automation removed, but its job's rung could not be forgotten");
    }
};

// The owner's yes, then the release it lets out, journalled as a queued fire before the hold is taken out
// (held-wakes-store.ts), so a restart in between still runs it.
const approveAndRelease = async (services: Services, id: string, by: string | undefined) =>
    (await services.heldWakes.approve(id, by)) ? services.heldWakes.release(id, (wake) => recordHeldWake(services, wake)) : undefined;

// Saved from the revision the automation was read at, when the save names one (schemas/revisions.ts): one that moved
// since (another window's edit, the sandbox switching it off) is refused with how it stands now.
const savedAt = async (services: Services, automation: Automation, by: string | undefined, base: string | undefined, conflict: (refusal: { data: AutomationConflict }) => Error): Promise<string> => {
    try {
        return await saveAutomation(services, automation, by, base);
    } catch (error) {
        if (error instanceof StaleRevision) {
            throw conflict({ data: { reason: STALE_WRITE, ...opt("current", staleCurrent(error, AutomationSchema)) } });
        }
        throw error;
    }
};

// The automations manifest routes. `upsert` validates the cron with the scheduler's own parser, so what's accepted here
// is exactly what will fire.
export const createAutomationsRoutes = (services: Services) => {
    const i = implement(automationsContract).$context<OrpcContext>();
    return {
        list: i.list.handler(async ({ context }) => ({ automations: await listedAll(services, operatorHere(services, context)) })),
        catalog: i.catalog.handler(async () => await automationCatalog(services)),
        check: i.check.handler(async ({ input }) => {
            const problem = await watchSourceProblem(services, input.source);
            if (problem !== undefined) {
                throw new ORPCError("BAD_REQUEST", { message: problem });
            }
            const checked = await checkWatchSource(services, input.source);
            return checked.pass ? { pass: true, saw: checked.output } : { pass: false, saw: checked.detail };
        }),
        // Who has written to a source, admitted or not; the picker offers these by name and stores the id.
        senders: i.senders.handler(async ({ input }) => ({ senders: await services.senders.list(input.provider) })),
        upsert: i.upsert.handler(async ({ input: { revision: base, ...input }, context, errors }) => {
            // An extension's own token saves as that extension (automation-save.ts, its own target), never a person.
            const extension = await callingExtensionIdentity(services, (name) => context.headers.get(name));
            await refuseInvalidAutomation(services, input, { extension });
            const revision = await savedAt(services, input, extension === undefined ? context.identity?.email : `extension:${extension}`, base, errors.CONFLICT);
            return { ok: true as const, revision };
        }),
        setEnabled: i.setEnabled.handler(async ({ input }) => {
            const existing = await services.automations.get(input.id);
            if (existing !== undefined && input.enabled) {
                refusePastMoment(existing.trigger, Date.now());
                refusePastEnd(existing, Date.now());
            }
            if ((await services.automations.setEnabled(input.id, input.enabled)) === "missing") {
                throw new ORPCError("NOT_FOUND", { message: "no automation with that id" });
            }
            switchedAutomation(services, existing, input.enabled);
            return { ok: true } as const;
        }),
        remove: i.remove.handler(async ({ input }) => {
            if (!(await services.automations.remove(input.id))) {
                throw new ORPCError("NOT_FOUND", { message: "no automation with that id" });
            }
            // The door is gone; so is what opened it.
            await doorChange(Promise.all([services.doorTokens.remove("automation", input.id), services.doorTokens.remove("intake", input.id)]));
            // And the guard's own memory, which nothing else would ever read again.
            await rm(guardStateFile(services.workspace.root, input.id), { force: true });
            // And its job's place on the model ladder.
            await forgetJob(services, input.id);
            void reconcileListenerProcesses(services);
            return { ok: true } as const;
        }),
        // A fresh credential for the door, the old one retired in the same write; the answer to a leaked URL.
        rotateToken: i.rotateToken.handler(async ({ input }) => {
            const automation = await services.automations.get(input.id);
            if (automation === undefined) {
                throw new ORPCError("NOT_FOUND", { message: "no automation with that id" });
            }
            const door = doorOf(automation, await keyedDoorProviders(services));
            if (door === undefined) {
                throw new ORPCError("BAD_REQUEST", { message: "this automation opens no door: nothing outside the sandbox reaches it, so there is no token to rotate" });
            }
            return { token: await doorChange(services.doorTokens.rotate(door, automation.id)) };
        }),
        // Run now: fires the real path and runs the guard, skips only approval, and works even when switched off.
        run: i.run.handler(async ({ input }) => {
            const automation = await services.automations.get(input.id);
            if (automation === undefined) {
                throw new ORPCError("NOT_FOUND", { message: "no automation with that id" });
            }
            if (automation.trigger.kind === "listener") {
                throw new ORPCError("BAD_REQUEST", {
                    message: `A ${automation.trigger.provider} automation can only be fired by a real message, send one to test it.`,
                });
            }
            // Retired by hand exactly as the tick would retire it. "Fires once" has to hold however it was set off, or
            // pressing play on a reminder gives you the reminder now AND again at its moment.
            if (automation.trigger.kind === "once") {
                await services.automations.setEnabled(automation.id, false);
            }
            void fireAutomation(services, automation, { cleared: "approval" }).catch((error: unknown) =>
                services.logger.error({ err: error, automation: automation.id }, "by-hand automation run failed"),
            );
            return { ok: true } as const;
        }),
        // The readable holds, and the names of any file in the queue this build cannot read: reported, never dropped.
        // A held wake carries the message that woke it: listed only to those who may read the conversation it continues.
        pendingList: i.pendingList.handler(async ({ context }) => {
            const { wakes, unreadable } = await services.heldWakes.read();
            const reads = conversationReader(context.identity, registryProvenance(services.agents));
            return { approvals: wakes.filter((wake) => reads(wake.conversationId)), unreadable };
        }),
        // Approve a held wake: run it now with its snapshotted payload (the guard already ran when it was held); then
        // drop the queue entry. The owner's yes is recorded against the hold before it leaves and checked as it does
        // (held-wakes-store.ts), and only a person's session gives it: a program approving its own wake is the very thing
        // the hold exists to stop.
        // Detached like the /fire webhook: the turn outlives this request.
        approve: i.approve.handler(async ({ input, context }) => {
            await requireMaintainer(services, context.headers, "only the owner or a maintainer, signed in, can release a held wake; a program's token cannot");
            const pending = await approveAndRelease(services, input.id, context.identity?.email).catch((error: unknown) => {
                    // A hold this build cannot read is never run on a guess at what it snapshotted; the message names the file.
                    if (error instanceof ManifestUnreadableError || error instanceof HeldWakeNotApproved) {
                        throw new ORPCError("CONFLICT", { message: error.message });
                    }
                    throw error;
                });
            // Only the caller whose release took the entry runs it: a second approval, or the countdown release, already did.
            if (pending === undefined) {
                throw new ORPCError("NOT_FOUND", { message: "no pending approval with that id" });
            }
            noteUsage(services, "heldWakes.approved");
            const automation = await services.automations.get(pending.automationId);
            // The ask is answered, so it comes off the lock screen whatever happens next.
            void withdrawApprovalPush(services, pending.automationId);
            if (automation === undefined) {
                await forgetHeldWake(services, pending.id);
                throw new ORPCError("NOT_FOUND", { message: "the automation for that approval no longer exists" });
            }
            // Everything the hold snapshotted rides runHeldWake, the same release the scheduler's countdown scan uses.
            // So the two paths out of the queue cannot drift.
            void runHeldWake(services, automation, pending).catch((error: unknown) =>
                services.logger.error({ err: error, automation: automation.id }, "approved automation run failed"),
            );
            return { ok: true } as const;
        }),
        // Reject a held wake: it never runs, and everyone it was waiting on hears so (held-wake-answers.ts). Read before
        // the remove, which only says whether this caller took it, so the answer knows whose it was.
        reject: i.reject.handler(async ({ input }) => {
            const pending = await services.heldWakes.get(input.id);
            if (!(await services.heldWakes.remove(input.id))) {
                throw new ORPCError("NOT_FOUND", { message: "no pending approval with that id" });
            }
            noteUsage(services, "heldWakes.rejected");
            if (pending !== undefined) {
                await declineHeldWake(services, pending);
            }
            return { ok: true } as const;
        }),
    };
};
