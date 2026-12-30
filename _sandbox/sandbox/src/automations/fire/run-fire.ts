import { type ServiceStanding, serviceStanding } from "../../access/service-standing.js";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import { RESTART_LOSSES, RESUME_NOTES, resumeNoteWith, withResumeNote } from "@intentic/sandbox-contract/events/resume";
import { endsTurn } from "@intentic/sandbox-contract/policy/failure-codes";
import { type AutomationApproval, automationJob, type Trigger } from "@intentic/sandbox-contract/schemas/automations";
import type { Services } from "../../composition.js";
import { sessionStart, startsUnder } from "../../guard/actions.js";
import { wakeSourceFor } from "./wake-source.js";
import { fireLatestAt } from "./fire-due.js";
import { nextRunOf } from "../schedule-zone.js";
import { sandboxZone } from "../../workload/zone-clock.js";
import { guard } from "../../guard/guard.js";
import { wrapOutsideContent } from "@intentic/base/outside-text";
import { automationPending, automationQuarantined, turnFinished } from "../../push/notifications.js";
import { pinnedAccount } from "@intentic/sandbox-contract/models/model-pins";
import { cutSessionFor, sessionFor } from "../../conversations/registry/routing.js";
import { type AutomationRecord, consecutiveFailures } from "../automations-store.js";
import { blockWords } from "../../blocks/blocks-service.js";
import { opt, present } from "../../opt.js";
import { TITLE_MAX } from "../../seams/conversation-title.js";
import { tellConversation } from "../watch/assistant-target.js";
import { endedInstead } from "../watch/automation-end.js";
import { runWords } from "../run-words.js";
import { notifyOwner, outsideWakeOf, type TargetOutcome } from "../watch/fire-targets.js";
import { conditionOutside } from "../watch/watch-condition.js";
import { checkFireCondition, clearJournalled, journalledFire } from "../durable/fire-admission.js";
import { type TurnProgressReader, turnProgressReader } from "../../extensions/listener/listener-progress.js";
import { conversationLink } from "../../system/boot/open-in-app.js";
import type { TurnInput } from "../../seams/turn-starter.js";
import { type RunningFire, runningFire } from "../durable/running-fire.js";
import { movesMarked, movesOnward, refusalOf, type WakeRefusal, wakeEnding, wakePostures } from "../wake/wake-fallback.js";
import { turnBreaksOf } from "@intentic/sandbox-contract/schemas/sandbox-mode";
import { mintConversationId, ownOrigin, sessionsGate } from "./fire-sessions.js";
import { fireExtension } from "../../extensions/backend/extension-fires.js";
import type { TurnStream, FireOptions, FireOutcome } from "./fire-options.js";
import { automationAudience, OPERATORS } from "../../push/push-audience.js";
import { pinFields, wakeModel } from "./wake-model.js";

// How much of an event's webhook body reaches the guard's env and the wake prompt.
export const PAYLOAD_MAX = 64_000;

// What the channel hears while its wake waits for a person, and while it waits behind another turn of its automation.
export const HELD_NOTICE = "This needs the owner's approval before I start on it; the answer comes here once they approve it.";

// What the block under the prompt IS, per trigger, since a schedule's payload is its own sessions listing rather than
// anything a sender wrote. A record, not a ternary, so a new trigger has to say what it hands the turn.
const PAYLOAD_HEADING: Record<Trigger["kind"], string> = {
    schedule: "Sessions since the last wake",
    // Carried only by a wake that came due while nothing was running; on time, there is no payload at all.
    once: "About this wake",
    event: "Event payload",
    listener: "Event payload",
    workspace: "Event payload",
};

// Prepended to a streamed wake's prompt so the model doesn't also send the reply itself via a tool.
const STREAM_NOTE =
    "Your reply is delivered to the user live as you type it: just answer normally in plain text. Do NOT send it yourself with any tool (no curl/API post of your reply); use provider send tools only to act elsewhere (react, or post to a different channel).";

// Disables, not deletes, an automation after `automationFailureLimit` consecutive failures, marked as the sandbox's own
// switch-off (Automation.quarantined) so it stays among the failing until somebody switches it back on, which ends the
// mark. Whoever made it hears it once, from the call that moved the switch, so two fires failing together tell nobody
// twice; this moment is told even for a chore whose every failed run is not (notifyWakeSettled), since a job that stops
// without a word reads as one still running. `notifyIfAway`, as a wake's notice is: at a screen, the Automations tile
// badges it. Returns undefined when the guard is off, the streak is short, or the automation changed.
const quarantineIfSpinning = async (services: Services, id: string): Promise<string | undefined> => {
    const { automationFailureLimit } = await services.sandboxSettings.get();
    if (automationFailureLimit <= 0) {
        return undefined;
    }
    const record = await services.automations.get(id);
    if (record === undefined || !record.enabled) {
        return undefined;
    }
    const failures = consecutiveFailures(record.runs);
    if (failures < automationFailureLimit) {
        return undefined;
    }
    if ((await services.automations.setEnabled(id, false, { at: Date.now(), failures })) !== "changed") {
        return undefined;
    }
    services.logger.warn({ automation: id, failures }, "automation disabled after consecutive failures");
    const lastError = record.runs.find((run) => run.outcome === "error")?.detail;
    const to = automationAudience((entry) => services.agents.entry(entry), record.createdBy);
    void services.pushSender.notifyIfAway(automationQuarantined(id, failures, lastError), to);
    return `Disabled after ${failures} consecutive failed runs (automationFailureLimit is ${automationFailureLimit}). Fix the cause and re-enable it.`;
};

// Whether this automation is a watch: something a person asked to hear about when it happens, rather than a chore run on
// a clock. A ready-made source, a change-only check, or a wait for one thing are each that.
const isWatch = (automation: Pick<AutomationRecord, "source" | "fireOn" | "until">): boolean =>
    automation.source !== undefined || automation.fireOn === "change" || automation.until === "first-fire";

// Tells whoever made it (push-audience.ts automationAudience) a one-time wake or a watch is done, the two whose whole
// purpose is to reach a person. Every other kind
// is already answering somebody listening (a visitor, a channel, a webhook's caller) or is a chore nobody asked to hear
// each run of, and a push per fire would make a five-minute poll unbearable. A watch fires only when something
// happened, so it never is one. `notifyIfAway` still holds it if they're here to see the card themselves.
const notifyWakeSettled = (services: Services, automation: AutomationRecord, conversationId: string, failure: string | undefined): void => {
    if (automation.trigger.kind !== "once" && !isWatch(automation)) {
        return;
    }
    const outcome = failure === undefined ? { ok: true } : { ok: false, error: failure };
    const to = automationAudience((id) => services.agents.entry(id), automation.createdBy);
    // A wait for one thing is over and its person asked to hear it; a watch that keeps firing has only run once more.
    const once = automation.trigger.kind === "once" || automation.until === "first-fire";
    void services.pushSender.notifyIfAway(turnFinished(conversationId, automation.note ?? automation.prompt, outcome), to, { weight: outcome.ok && !once ? "news" : "ask" });
};

// What a held wake keeps of the fire that was stopped, so an approved run replays it: the payload and origin, the
// conversation and thread to continue, the role it resolved to. Every field absent rather than undefined, so the
// snapshot only carries what the fire itself did.
const heldWakeSnapshot = (
    automationId: string,
    // Only a pure-countdown hold carries autoRunAfterS; an "ask me" hold never auto-runs.
    autoRunAfterS: number | undefined,
    fire: Pick<AutomationApproval, "payload" | "observed" | "origin" | "inputs" | "title" | "conversationId" | "sessionId" | "thread" | "actsAs" | "runAs">,
): Omit<AutomationApproval, "id"> => ({
    automationId,
    ...opt("autoRunAt", autoRunAfterS === undefined ? undefined : Date.now() + autoRunAfterS * 1_000),
    ...present(fire),
    createdAt: Date.now(),
});

// The heading what the automation's check saw goes under in the woken prompt.
const OBSERVED_HEADING = "What the check saw";

// The trigger's payload under its heading, as any woken turn reads it. A listener payload is wrapped in the
// outside-content envelope here only; guard env and journal keep it raw.
const payloadSection = (automation: AutomationRecord, payload: string | undefined): string | undefined => {
    if (payload === undefined || payload === "") {
        return undefined;
    }
    const sealed = automation.trigger.kind === "listener" ? wrapOutsideContent(payload, { source: automation.trigger.provider }) : payload;
    return `--- ${PAYLOAD_HEADING[automation.trigger.kind]} ---\n${sealed}`;
};

// The prompt as the woken turn reads it: the trigger's payload, what the check saw under its own heading, then a late
// fire's note. What the check saw arrives already wrapped where it came from outside (watch/watch-condition.ts).
export const wakeBody = (automation: AutomationRecord, payload: string | undefined, late: string | undefined, observed?: string): string => {
    const section = payloadSection(automation, payload);
    const told = section === undefined ? automation.prompt : `${automation.prompt}\n\n${section}`;
    const seen = observed === undefined || observed === "" ? told : `${told}\n\n--- ${OBSERVED_HEADING} ---\n${observed}`;
    return late === undefined ? seen : `${seen}\n\n--- ${PAYLOAD_HEADING.once} ---\n${late}`;
};

// Where the session a cut run had reached cannot go on, which the note a cut turn is told leaves out.
const OPENED_FRESH = "The session it was running in could not be continued here, so this is a fresh session.";

// What a fire goes on from when the restart cut its run: the note a conversation's cut turn is told, and nothing on how to
// work. The body follows it as the wake stands now.
const cutNote = (told: string | undefined, continues: boolean): string =>
    resumeNoteWith(RESUME_NOTES.restart, [continues ? undefined : OPENED_FRESH, RESTART_LOSSES, told].filter((part) => part !== undefined && part !== "").join(" "));

// Records a fire that went somewhere other than a new agent, as the run history and the activity feed read every fire.
const recordTargetRun = async (services: Services, automation: AutomationRecord, outcome: TargetOutcome): Promise<void> => {
    await services.automations.recordRun(automation.id, {
        at: Date.now(),
        ...(outcome.ok
            ? { outcome: outcome.carried === true ? "carried" : "completed", ...opt("detail", outcome.detail), ...opt("conversationId", outcome.conversationId) }
            : { outcome: "error", detail: outcome.error }),
    });
    void services.activity
        .append({
            direction: "system",
            type: "automation.run",
            automationIds: [automation.id],
            outcome: outcome.ok ? "ok" : "error",
            ...(outcome.ok ? {} : { error: outcome.error }),
        })
        .catch((error: unknown) => services.logger.warn({ err: error }, "activity append failed"));
};

// What a fire whose target is not a new agent hands on, once it passed its admission, check and holds.
interface Elsewhere {
    readonly observed: string | undefined;
    readonly observedOutside: string | undefined;
    readonly observedValue: string | undefined;
    readonly payload: string | undefined;
    // This fire's own name, and the id its journal row is filed under (the same on a replay).
    readonly fireKey: string;
    readonly fireId: string;
}

// Fires an automation whose target is not a new agent, and records its run: the owner's phone with no model, a
// conversation that already exists, one person's assistant, or an extension's own code through the handler its backend registered
// (extensions/backend/extension-fires.ts). False for a new agent, which the caller starts itself.
const firedElsewhere = async (services: Services, automation: AutomationRecord, fire: Elsewhere): Promise<boolean> => {
    const target = automation.target ?? { kind: "agent" as const };
    switch (target.kind) {
        case "agent":
            return false;
        case "notify":
            await recordTargetRun(services, automation, await notifyOwner(services, automation, fire.observedValue ?? fire.observed));
            return true;
        case "extension": {
            const fired = await fireExtension(services, {
                id: fire.fireId,
                extension: target.extension,
                handler: target.handler,
                automationId: automation.id,
                prompt: automation.prompt,
                payload: fire.payload,
                observed: fire.observedValue ?? fire.observed,
            });
            const carried = fired.outcome === "carried" ? ({ carried: true } as const) : {};
            await recordTargetRun(services, automation, fired.outcome === "error" ? { ok: false, error: fired.detail } : { ok: true, detail: fired.detail, ...carried });
            return true;
        }
        case "conversation":
        case "assistant": {
            // The event that woke it as well as what the check saw, since a source's event is all some of them have to say.
            const text = [payloadSection(automation, fire.payload), fire.observed].filter((part) => part !== undefined && part !== "").join("\n\n");
            const said = { ...opt("text", text === "" ? undefined : text), ...opt("outside", outsideWakeOf(automation, fire.observedOutside, fire.observed)) };
            await recordTargetRun(services, automation, await tellConversation(services, automation, target, "met", said, fire.fireKey));
            return true;
        }
    }
};

// Whoever wrote is told the wake waits for a person, rather than left reading silence as a dead bot, and (2026-11-26)
// which held wake it is and the conversation it runs in once let: a thread's is known before the wake is decided, so the
// sender can link it now.
const announceHeld = (services: Pick<Services, "config">, stream: TurnStream | undefined, id: string, conversationId: string | undefined): void => {
    const link = conversationId === undefined ? undefined : conversationLink(services.config, conversationId);
    stream?.held?.(HELD_NOTICE, { id, ...opt("conversationId", conversationId), ...opt("link", link) });
};

// A wake now waits for a person: said in the activity feed, to the channel, and to whoever can release it, the sandbox's
// owner and maintainers, while they are away.
const tellHeld = (services: Services, { id, trigger, prompt }: AutomationRecord, stream: TurnStream | undefined, wakeId: string, conversationId: string | undefined): void => {
    void services.activity
        .append({ direction: "system", type: "automation.pending", automationIds: [id], ...(trigger.kind === "listener" ? { provider: trigger.provider } : {}) })
        .catch((error: unknown) => services.logger.warn({ err: error }, "activity append failed"));
    announceHeld(services, stream, wakeId, conversationId);
    void services.pushSender.notifyIfAway(automationPending(id, prompt), OPERATORS);
};

// The channel learns which conversation answers it, and where a person opens that, before any of the work.
const announceOpened = (services: Pick<Services, "config">, stream: TurnStream | undefined, conversationId: string): void => {
    stream?.opened?.({ conversationId, ...opt("link", conversationLink(services.config, conversationId)) });
};

// What a live sink hears of one of the turn's frames: the turn's own words (a subagent's narration stays in the
// conversation, not in the reply), and the steps and checklist a channel shows while it waits.
const tellStream = (stream: TurnStream | undefined, progress: TurnProgressReader, event: AgentEvent): void => {
    if (stream === undefined) {
        return;
    }
    if (event.kind === "delta" && event.parentToolUseId === undefined) {
        stream.delta(event.text);
        return;
    }
    const update = progress.read(event);
    if (update === undefined) {
        return;
    }
    if ("step" in update) {
        stream.step?.(update.step);
    } else {
        stream.plan?.(update.plan);
    }
};

// The service a fire acts as, standing; or `skipped`, recorded with why, when it can no longer act (its steward left, it
// or its profile is gone), before any check, hold or model is spent on a run that would reach nothing.
// Undefined for a fire that acts for the owner, as one naming no service does.
const standingOrSkip = async (
    services: Services,
    automationId: string,
    runAs: string | undefined,
    stream: TurnStream | undefined,
): Promise<Extract<ServiceStanding, { ok: true }> | "skipped" | undefined> => {
    if (runAs === undefined) {
        return undefined;
    }
    const standing = await serviceStanding(services, runAs);
    if (standing.ok) {
        return standing;
    }
    await services.automations.recordRun(automationId, { at: Date.now(), outcome: "skipped", detail: standing.reason });
    stream?.failed(standing.reason);
    return "skipped";
};

// The inputs a fire still stands for and the payload it keeps of them; or `skipped`, recorded, when whoever sent it is
// blocked. They may have been since it began to wait, for its turn, for a person or for a restart, so it is asked here,
// where every road to a wake ends.
const stillWantedOrSkip = async (
    services: Pick<Services, "automations" | "blocks">,
    automationId: string,
    broughtBy: readonly string[] | undefined,
    payload: string | undefined,
    stream: TurnStream | undefined,
): Promise<{ readonly inputs: string[] | undefined; readonly capped: string | undefined } | "skipped"> => {
    const wanted = await services.blocks.still(broughtBy ?? [], payload);
    if (wanted.stoppedBy === undefined) {
        return { inputs: wanted.inputs.length === 0 ? undefined : [...wanted.inputs], capped: wanted.payload?.slice(0, PAYLOAD_MAX) };
    }
    await services.automations.recordRun(automationId, { at: Date.now(), outcome: "skipped", detail: `Whoever sent it is blocked: ${blockWords(wanted.stoppedBy)}.` });
    // Whoever waits on a live reply is told it ended, not why.
    stream?.end();
    return "skipped";
};

// Guard, then wake, then record the run; reached only through fireAutomation, which guarantees no two runs on one
// conversation overlap here, and none at all of an automation whose fire runs alone (FireLanes).
export const runFire = async (
    services: Services,
    automation: AutomationRecord,
    {
        payload,
        cleared,
        attempts = 0,
        conversationId: resumedConversationId,
        sessionId: resumedSessionId,
        cut,
        thread,
        lane,
        allowedTools: narrowedTools,
        stream,
        origin,
        inputs: broughtBy,
        title,
        late,
        observed: replayedObservation,
        held,
        admission: admissionEntry,
    }: FireOptions,
): Promise<FireOutcome> => {
    // This fire's own name, for a delivery that must not be mistaken for another fire's.
    const fireKey = held === undefined ? `at-${Date.now()}` : `held-${held}`;
    // The conversation this fire's journal entry is filed under, cleared however the fire ends. A re-fire's is known
    // from the start, since the boot pass spent its entry before firing it: one that ends before journalling anew
    // (skipped, refused, expired) still takes that entry off, rather than leaving it to read as interrupted next boot.
    let journalled = admissionEntry?.id ?? resumedConversationId;
    // That entry once its turn is about to start, kept true while it runs (durable/running-fire.ts).
    let running: RunningFire | undefined;
    // Gives back the mark of a turn its ladder's next rung is about to carry (wake-fallback.ts movesMarked).
    let moved: (() => void) | undefined;
    // Stops listening for how its turn closed, and for a stop on it.
    let unhear: (() => void) | undefined;
    let unobserve: (() => void) | undefined;
    // Closes the sink once, however it ends: some sinks post what they gathered as they close.
    let closed = false;
    const closeStream = (): void => {
        if (!closed) {
            closed = true;
            stream?.end();
        }
    };
    try {
        // Past its end date it does nothing but end: switched off, and whoever it was for told. A held wake already
        // released by a person is theirs to have, so a replay goes ahead.
        if (await endedInstead(services, automation, cleared, stream)) {
            return {};
        }
        const wanted = await stillWantedOrSkip(services, automation.id, broughtBy, payload, stream);
        if (wanted === "skipped") {
            return {};
        }
        const { inputs } = wanted;
        let { capped } = wanted;
        // What the check saw, worded for the wake, and where its words came from when that was outside the sandbox. A
        // replay carries the check that ran when it was held; it does not run again.
        let observed = replayedObservation;
        let observedOutside = replayedObservation === undefined ? undefined : conditionOutside(automation);
        let observedValue: string | undefined = admissionEntry?.observedValue;
        // The role this fire wears and the service it acts as: the sender's lane when someone sent it, else the
        // automation's own. Resolved once here so the hold snapshot and the turn cannot disagree.
        const { actsAs, runAs } = lane ?? automation;
        const standing = await standingOrSkip(services, automation.id, runAs, stream);
        if (standing === "skipped") {
            return {};
        }
        // Admission runs on every fire, even cleared: a deny still refuses; a hold is what `cleared` already answered.
        // A lane's hold only ever adds to the automation's, most-restrictive-wins like the guardrail.
        const requireApproval = automation.requireApproval === true || lane?.requireApproval === true;
        const source = await wakeSourceFor(services, automation.trigger);
        const verdict = guard(sessionStart, {
            source,
            rule: (await services.guardrails.resolve(...startsUnder(source))).rule,
            ...(requireApproval ? { requireApproval } : {}),
            ...opt("holdForSeconds", automation.holdForSeconds),
        });
        if (verdict.effect === "deny") {
            await services.automations.recordRun(automation.id, { at: Date.now(), outcome: "skipped", detail: verdict.reason });
            // A policy refusal is still a reply that never arrives, so it's said to the sink, not left silent.
            stream?.failed(verdict.reason);
            return {};
        }
        if (cleared !== "both") {
            // Sessions gate runs before the guard, cheaper to check; skipped on a re-fire, measuring zero since itself.
            const gate = resumedConversationId === undefined ? sessionsGate(services, automation, PAYLOAD_MAX) : {};
            if ("skipped" in gate) {
                await services.automations.recordRun(automation.id, { at: Date.now(), outcome: "skipped", detail: gate.skipped });
                stream?.failed(gate.skipped);
                return {};
            }
            // The sessions are a gated fire's payload: what woke it, read by the guard and appended under the prompt.
            capped = gate.listing ?? capped;
            // The check: a guard command or a ready-made source, deciding without a model whether anything happened.
            const condition = await checkFireCondition(services, automation, capped, admissionEntry);
            if (condition.kind !== "go") {
                // A quiet check (nothing moved) stays out of the history, which a frequent watch would fill with it; one
                // pressed by hand says it anyway, since "nothing changed" is the answer the button asked for.
                if (condition.kind === "skip" || cleared === "approval") {
                    await services.automations.recordRun(automation.id, {
                        at: Date.now(),
                        // A check that cannot run as things stand (its watch kind's extension is off) is an error, not
                        // a quiet skip: it says so in red until the extension is back.
                        outcome: condition.kind === "skip" && condition.broken === true ? "error" : "skipped",
                        ...(condition.detail !== "" ? { detail: condition.detail } : {}),
                    });
                }
                // A guard refusal is still a reply that never arrives to the sink, so it's said, not left silent.
                stream?.failed(condition.detail || "this automation's guard skipped the run");
                return {};
            }
            observed = condition.observed;
            observedOutside = condition.outside;
            observedValue = condition.value;
            // Holds the wake instead of running; inFlight releases in the finally, so the lock isn't held during the
            // wait.
            if (verdict.effect === "hold" && cleared === undefined) {
                const heldWake = await services.heldWakes.add(
                    heldWakeSnapshot(automation.id, verdict.autoRunAfterS, {
                        payload: capped,
                        observed,
                        origin,
                        inputs,
                        title,
                        conversationId: resumedConversationId,
                        sessionId: resumedSessionId,
                        thread,
                        actsAs,
                        runAs,
                    }),
                    admissionEntry?.id,
                );
                tellHeld(services, automation, stream, heldWake.id, resumedConversationId);
                return {};
            }
        }
        // Somewhere other than a new agent: the owner's phone, a conversation that already exists, an extension's code.
        if (await firedElsewhere(services, automation, { observed, observedOutside, observedValue, payload: capped, fireKey, fireId: journalled ?? fireKey })) {
            return {};
        }
        // What this wake runs on, walked before anything is spent or written down (see `wakeModel`).
        // The automation's own allowlist is the boundary for every door, and whether a safety stop may move the wake onto
        // another model its owner's to switch off (2026-12-01): both are read off the record as it is now rather than as
        // it was when a queued or held fire was set up, so a change takes effect on the very next turn. The record the
        // fire was handed answers once that one is gone. A caller's own list replaces it only where it was given.
        const current = (await services.automations.get(automation.id)) ?? automation;
        const allowedTools = narrowedTools ?? current.allowedTools;
        const chosen = await wakeModel(services, automation, stream, allowedTools);
        if (chosen === undefined) {
            return {};
        }
        const { pin } = chosen;
        // Journals the fire's trigger inputs, not the resolved turn, so a re-fire re-reads a prompt since fixed. The
        // sender's lane, thread and session ride along: without them a stranger a sender rule put on a narrow role
        // would come back after a restart wearing the automation's own, on a conversation its thread no longer knows.
        const conversationId = resumedConversationId ?? admissionEntry?.conversationId ?? mintConversationId(automation.id, Date.now());
        journalled = admissionEntry?.id ?? conversationId;
        running = await runningFire(services, {
            ...admissionEntry,
            ...journalledFire(automation.id, conversationId, attempts, { payload: capped, origin, inputs, title, lane, thread, sessionId: resumedSessionId }),
            state: "running",
            checked: true,
            ...present({ observed, observedValue }),
        });
        const body = wakeBody(automation, capped, late, observed);
        let failure: string | undefined;
        let refusal: WakeRefusal | undefined;
        let runtimeSessionId: string | undefined;
        let closing = "";
        // A rung naming its own account (ModelPinSchema `account`) runs on it, the ladder having stepped over it were it gone
        // or spent. Else, on a list of the automation's own, its account rides only if every entry agrees on provider,
        // meaningless elsewhere; else the sandbox's pick decides.
        const own = automation.models;
        const account =
            pinnedAccount(pin) ?? (automation.account !== undefined && own !== undefined && own.every((rung) => rung.provider === pin.provider) ? automation.account : undefined);
        // A thread's session resumes only on the runtime and account that minted it, judged on the rung this fire resolved to
        // (routing.ts): an automation whose ladder moved to another provider since the last message opens a fresh session
        // seeded from the record, rather than naming one the provider will not hold. A fire whose thread named no session
        // opens a fresh one, as it always did. One whose run the restart cut goes on in the session that run had reached, on
        // the same terms.
        const goesOn = cut === undefined ? sessionFor : cutSessionFor;
        const sessionId =
            resumedSessionId === undefined ? undefined : goesOn(services, { conversationId, agent: pin.provider, harness: pin.harness, account, sessionId: resumedSessionId });
        // STREAM_NOTE is applied here, not folded into `body`, so it belongs to this fire, not the journal entry.
        const asked = stream !== undefined ? `${STREAM_NOTE}\n\n${body}` : body;
        const firedAt = Date.now();
        // Every fire lands in a conversation; a channel or visitor keeps one active, a schedule wake mints a fresh one.
        const turn: TurnInput & { conversationId: string } = {
            prompt: cut === undefined ? asked : withResumeNote(asked, cutNote(cut.told, sessionId !== undefined)),
            ...opt("resume", cut === undefined ? undefined : ("restart" as const)),
            conversationId,
            // Marks nobody is at a composer: the command gate refuses instead of prompting, plan/ask withheld.
            unattended: true,
            // Due now: it waits for memory as long as it is still this slot's run, and not on other turns' leases (fire-due.ts).
            due: { at: firedAt, latestAt: fireLatestAt(firedAt, nextRunOf(automation, await sandboxZone(services))) },
            // Whether a safety stop moves the wake onto another model rather than holding it for a person (2026-12-01).
            ...opt("safeguardFallback", current.safeguardFallback === true ? true : undefined),
            // Names the provider when a listener started this turn, for the guard layer; a check that read the outside
            // world names that instead, since its words are in the prompt; other triggers set nothing.
            ...opt("outsideWake", outsideWakeOf(automation, observedOutside, observed)),
            // Resumes the provider session on a continuing thread; absent on a first turn or any one-off wake.
            ...opt("sessionId", sessionId),
            ...opt("allowedTools", allowedTools && [...allowedTools]),
            // Every wake runs in its own worktree, unconditionally; `origin` says who spoke, not where the turn runs.
            isolated: true,
            ...(origin === undefined
                ? { origin: ownOrigin(automation) }
                : { origin, title: (title ?? `${origin.provider}: ${automation.id}`).slice(0, TITLE_MAX) }),
            // Resolved rung spread verbatim, not through turn-resume's fill step, since this turn walked its ladder.
            ...pinFields(pin),
            // The job it runs as on Sandbox ▸ Agent ▸ Jobs, which its spend is counted under there; routing never reads
            // it here, since the model is already named.
            job: automationJob(automation.id),
            ...opt("account", account),
            // Absence here is deliberate: the resolver reads no pin as no account on an unattended turn, not all.
            ...opt("actsAs", actsAs),
            // Who the turn acts for, and the fence it is born inside: the service's steward held to its profile.
            ...opt("runAs", runAs),
            ...opt("areas", standing?.areas),
            // Nobody presses Send again on a wake: it answers a spent allowance or a stop itself (wake-fallback.ts), on an
            // account the sandbox picked by moving onto another of the provider's first.
            postures: {
                ...wakePostures(turnBreaksOf(await services.sandboxSettings.get()).limit, account !== undefined),
                // Its work waits for a person where the automation says so (conversations/land/kept-separate.ts).
                ...opt("autoLand", current.keepSeparate === true ? false : undefined),
            },
        };
        // The detached run every daemon-started turn takes (a loop's iteration, a spawned child): held by the
        // conversation, so a window opening it attaches to the live rows instead of waiting on a record written only
        // at the end, then opened, folded and recorded by the run itself. Unjournalled: the fire journal above is what
        // a restart re-fires from, and a turn entry beside it could resume the same wake twice. Logged all the same, so the
        // boot has what it had done to put on the record.
        // On the record before the turn starts, since its tools are put together from it: what it was given is what its
        // agent may flag.
        await services.blocks.taken(inputs ?? [], conversationId);
        moved = movesMarked(services.conversations, { conversationId, ladder: chosen.ladder, ran: pin });
        await services.conversations.untilLetGo(conversationId);
        const run = services.turns.run(turn, { logged: true });
        if (run === "busy" || run === "archived") {
            failure = run === "busy" ? "A turn was already running on this conversation." : "The conversation is archived, and only a person reopens it.";
            services.logger.warn({ automation: automation.id, conversationId, refused: run }, "automation turn not started");
        } else {
            const fire = running;
            // A stop is on the row from the press, ahead of the unwind it waits for (turn-doors.ts stopTurn): a restart within
            // it would bring back the wake a person had just stopped. Heard here before the turn has begun, too.
            unobserve = services.conversations.observe((id, event) => {
                if (id === conversationId && event.kind === "stop" && event.ending !== "unsent") {
                    void fire.write({ run: { id: run.id, stopped: true } });
                }
            });
            // Every frame from the first, so taken before anything is awaited.
            const frames = run.frames();
            void fire.write({ run: { id: run.id } });
            announceOpened(services, stream, conversationId);
            const progress = turnProgressReader();
            // Its settle is announced in the breath its frames end, so what it closed on is heard by the time they are read.
            unhear = services.events.subscribe("run.settled", (settled) => {
                closing = settled.run === run.id ? settled.closing : closing;
            });
            // Ends once the turn is on the record.
            for await (const event of frames) {
                if (event.kind === "session") {
                    runtimeSessionId = event.sessionId;
                    await fire.write({ sessionId: event.sessionId });
                }
                if (event.kind === "error" && endsTurn(event.code)) {
                    failure = event.message;
                    refusal = refusalOf(event);
                }
                tellStream(stream, progress, event);
            }
        }
        unobserve?.();
        // Tells the sink the turn failed before it closes, so a dead wake doesn't read as silence.
        if (failure !== undefined) {
            stream?.failed(failure);
        }
        closeStream();
        // The run is over, answered and on the record, so its row goes before anything else is waited for: a restart from here
        // on would run it again. One a refusal ended is owed still until its ladder has found where it goes on, and says so.
        // The turn that carries it on is the turn journal's (fire-resume.ts, cutFiresOf).
        if (failure !== undefined && typeof run !== "string" && movesOnward(refusal, Date.now()) !== undefined) {
            await running.write({ run: { ...running.row().run, id: run.id, refused: true } });
        } else {
            await running.over();
        }
        // A spent allowance its ladder answers moves on now; one a near reset answers goes again then (its postures).
        const ending = await wakeEnding(services, { conversationId, ladder: chosen.ladder, ran: pin }, failure, refusal);
        moved();
        await running.over();
        // Conversation id rides on the run record so a wake that reached a turn is openable with no runtime session.
        await services.automations.recordRun(automation.id, {
            at: Date.now(),
            ...ending.run,
            ...opt("said", ending.run.outcome === "completed" ? runWords(closing) : undefined),
            conversationId,
        });
        // Read after recording so this fire's own outcome is part of the streak the guard weighs. A wake the sandbox
        // carries on by itself has not failed yet, so it never disables its automation.
        const quarantined = ending.failed ? await quarantineIfSpinning(services, automation.id) : undefined;
        notifyWakeSettled(services, automation, conversationId, failure);
        // Runtime session is the activity feed's join key between the trigger and the outbound calls the wake produced.
        void services.activity
            .append({
                direction: "system",
                type: "automation.run",
                automationIds: [automation.id],
                ...(automation.trigger.kind === "listener" ? { provider: automation.trigger.provider } : {}),
                ...opt("sessionId", runtimeSessionId),
                outcome: failure === undefined ? "ok" : "error",
                // Quarantine rides this run's activity row, not a second event; the feed is where someone asks why.
                ...(failure !== undefined ? { error: quarantined === undefined ? failure : `${failure}\n\n${quarantined}` } : {}),
            })
            .catch((error: unknown) => services.logger.warn({ err: error }, "activity append failed"));
        // Handed back so a dispatcher on a continuing thread can resume this session; everyone else ignores it.
        return opt("sessionId", runtimeSessionId);
    } finally {
        moved?.();
        unhear?.();
        unobserve?.();
        // Flush the final buffered text (the deltas after the last rate-limited edit). No-op if nothing streamed.
        closeStream();
        // Clears the journal entry regardless of outcome; only a fire with no end state leaves one, for the boot pass.
        await (running === undefined ? clearJournalled(services, automation.id, journalled) : running.over());
    }
};
