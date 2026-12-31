import { servedModelRoles } from "../capabilities/extension-inventory/declared-roles.js";
import { isApprovalRun } from "@intentic/sandbox-contract/policy/approvals-execution";
import { followApprovalFixes } from "../approvals/approval-fixes.js";
import { approvalsExecutorFor } from "../approvals/approvals-executor.js";
import { createAutomationsScheduler } from "../automations/scheduler.js";
import { startAccountOutbox } from "../account-routing/account-outbox.js";
import { registerReportKind } from "../account-routing/messages/report-kind.js";
import { reportIntakeOf } from "../account-routing/messages/report-intake.js";
import { startIdentityDomainChecks } from "../s2s/identity/identity-slice.js";
import { listenerMessageOf } from "../s2s/heard.js";
import { startCopies } from "../copies/copies-slice.js";
import { startS2s } from "../s2s/s2s-slice.js";
import { startS2sDirectory } from "../s2s/directory/directory-slice.js";
import { startContactCalls } from "../links/contacts/contact-calls.js";
import { startSharedFiles } from "../s2s/files/shared-files.js";
import { startContactTasks } from "../links/contacts/contact-tasks.js";
import { dispatchListenerMessage } from "../automations/listeners.js";
import { startPoolSignalsFor } from "../agent/providers/accounts/pool-signals.js";
import { createCiPoller } from "../ci/poller.js";
import { onCiMappingChange } from "../ci/mapping-changes.js";
import { oneMoreAfter } from "../seams/gates/while-holds.js";
import { inBackground } from "../system/background-git.js";
import { moveOwnListsOntoRungs } from "../automations/automation-save.js";
import { catchUpRunWords, keepRunWords } from "../automations/run-words.js";
import { moveRoleListsOntoSetups } from "../roles/role-setup.js";
import { onMachineWoke } from "../seams/sleep/machine-woke.js";
import type { BootPhase } from "./boot-phase.js";

/* WHAT A SANDBOX DOES BY ITSELF FOR ITS PERSON: their automations, the items they approved, main's CI, and what goes to and
   comes from their other sandboxes and contacts. Only the container's own daemon, and never a runner's: the files that
   ask for it (.intentic/config/automations.json, approvals/) are ones the root repo tracks, so a runner's copy of the
   workspace holds its parent's, and an automation due at both would run twice (system/boot/profile.ts). */

type Resident = Pick<BootPhase, "services" | "logger" | "shutdown">;

// The automations pass: on its interval, at each moment it knows is due, and at once when a turn settles (a held wake
// waits for no live turn) or an automation is saved (a moment may fall inside this window).
const startAutomations = ({ services, shutdown }: Resident): void => {
    const scheduler = createAutomationsScheduler(services);
    shutdown.push(() => scheduler.stop());
    inBackground("automations", () => scheduler.start());
    // (2026-12-20) What automations carried before they ran on rungs of the model ladder, moved there once; no fire
    // waits on it, since a record not moved yet runs on the list it still holds (automation-save.ts).
    void inBackground("automations", () => moveOwnListsOntoRungs(services)).catch((error: Error) =>
        services.logger.warn({ err: error }, "automations: their own models were not moved onto rungs this start"),
    );
    // (2026-12-23) And what role cards carried before roles ran on setups; no turn waits on it either (role-setup.ts).
    void inBackground("roles", () => moveRoleListsOntoSetups(services, () => servedModelRoles(services))).catch((error: Error) =>
        services.logger.warn({ err: error }, "roles: their own models were not moved onto model setups this start"),
    );
    // (2026-12-29) What each run came to, in its agent's words, for the runs that ended without them (automations/run-words.ts).
    void inBackground("automations", () => catchUpRunWords(services)).catch((error: Error) =>
        services.logger.warn({ err: error }, "automations: past runs were not told what they came to this start"),
    );
    shutdown.push(services.events.subscribe("run.settled", (settled) => keepRunWords(services, settled)));
    shutdown.push(services.events.subscribe("run.settled", scheduler.nudge));
    shutdown.push(services.automations.onSaved(scheduler.nudge));
};

// The lists worked through in batches (backlogs/): the due ones start, and one held while somebody talked in its chat is
// looked at as that turn ends.
const startBacklogs = ({ services, shutdown }: Resident): void => {
    services.backlogs.start();
    shutdown.push(services.events.subscribe("run.settled", ({ conversationId }) => services.backlogs.turnEnded(conversationId)));
};

// Armed, not polled: the deadline is the item's own scheduledAt on disk, so dropping the timer loses nothing.
const startApprovals = ({ services, logger, shutdown }: Resident): void => {
    const approvalsExecutor = approvalsExecutorFor(services);
    shutdown.push(() => approvalsExecutor.stop());
    const arm = (): void => void approvalsExecutor.arm().catch((error: unknown) => logger.warn({ err: error }, "approvals executor not armed"));
    inBackground("approvals", arm);
    // What waits behind the items a turn was carrying out goes once that turn ends.
    shutdown.push(services.events.subscribe("run.settled", ({ conversationId }) => (isApprovalRun(conversationId) ? arm() : undefined)));
    shutdown.push(followApprovalFixes(services));
    // Its deadline is a timer, which a machine that slept rings late: armed again from the wall clock as it wakes.
    shutdown.push(onMachineWoke(arm));
};

// Main's CI: the hooks its runs report through, and the poller for repos whose CI hook could not be registered; its
// first pass is a silent seed. (2026-11-26) Main's one fix agent is the pipelines extension's, which hears CI on its own
// event stream and resumes itself when its backend starts. The hooks are reconciled again when an account, the repo
// set or a remote moves (ci/mapping-changes.ts), and the poller runs while a pass leaves a repo unwired.
const startCi = ({ services, shutdown }: Resident): void => {
    inBackground("ci-hooks", () => services.ciHooks.start());
    const notice = oneMoreAfter(() =>
        services.ciHooks.noticeChange().catch((error: Error) => services.logger.warn({ err: error }, "ci: hook reconcile failed")),
    );
    shutdown.push(onCiMappingChange(() => void notice()));
    const ciPoller = createCiPoller(services);
    shutdown.push(() => ciPoller.stop());
    inBackground("ci-poller", () => ciPoller.start());
};

// What crosses to the owner's other sandboxes: reports one could not take yet, retried until they land
// (account-routing/account-outbox.ts), the run-outs they met on the accounts this one holds, heard every five minutes
// (agent/providers/accounts/pool-signals.ts), this sandbox's own domains, checked daily (s2s/identity/), and its messages
// to contacts, retried until they land, with every contact told when its key changes (s2s/s2s-slice.ts). A report a
// contact sends goes to the issues inbox as one through the account door does (account-routing/messages/report-kind.ts). What a
// contact sends is heard by automations, through the same listener door as CI, and by nothing else (s2s/heard.ts).
const startAcrossSandboxes = ({ services, shutdown }: Resident): void => {
    // Tasks a contact hands this sandbox and this sandbox's tasks to contacts (links/contacts/), heard before the outbox drains.
    shutdown.push(startContactTasks(services));
    // What a contact's calls answer: records, operating and a task's live view (links/contacts/contact-calls.ts).
    shutdown.push(startContactCalls(services));
    // Files shared between contacts: their `files.*` calls here, a word to each when what it is shared moved, and the
    // mirror of what each contact shares with this sandbox (s2s/files/shared-files.ts).
    shutdown.push(startSharedFiles(services));
    shutdown.push(startAccountOutbox(services));
    shutdown.push(startPoolSignalsFor(services));
    shutdown.push(startIdentityDomainChecks(services));
    shutdown.push(startS2s(services));
    // Copies from another sandbox a restart cut short (copies/engine/target/jobs.ts); the slice stops them with the daemon.
    startCopies(services);
    // This sandbox's listing in the platform's directory, when a person turned it on: its card renewed and announced (s2s/directory/).
    shutdown.push(startS2sDirectory(services));
    services.s2s.core.announceAbout();
    shutdown.push(services.s2sDirectory.listing.onCardChanged(() => services.s2s.core.announceAbout()));
    shutdown.push(registerReportKind(services.s2s, { intake: reportIntakeOf(services), logger: services.logger }));
    shutdown.push(
        services.s2s.onHeard(async (heard) => {
            await dispatchListenerMessage(services, listenerMessageOf(heard, await services.s2s.contacts.list()));
        }),
    );
};

export const startResidentAutomation = ({ role, traits, ...phase }: Resident & Pick<BootPhase, "role" | "traits">): void => {
    if (!role.container || !traits.residentAutomation) {
        return;
    }
    startAutomations(phase);
    startBacklogs(phase);
    phase.services.findings.start();
    startAcrossSandboxes(phase);
    startApprovals(phase);
    startCi(phase);
};
