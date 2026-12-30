import { rm } from "node:fs/promises";
import { refuseServiceMismatch } from "../access/automation-runs-as.js";
import { type AutomationSaver, refuseForeignExtensionTarget } from "./watch/extension-target.js";
import { type Automation, type AutomationCatalog, mayWait, startsAgent } from "@intentic/sandbox-contract/schemas/automations";
import { cronOptions } from "@intentic/sandbox-contract/time/zone";
import { isBuiltInRole, VISITOR_CHAT_ROLE } from "@intentic/sandbox-contract/schemas/roles";
import { ORPCError } from "@orpc/server";
import { Cron } from "croner";
import { type DoorKind, doorChange } from "../auth/tokens/door-tokens.js";
import type { Services } from "../composition.js";
import { reconcileListenerProcesses } from "../extensions/extension-processes.js";
import { keyedDoorProviders } from "../extensions/backend/public-door-keys.js";
import { ensureVisitorChatRole } from "../roles/visitor-chat.js";
import { automationCatalog, triggerSourceEvents } from "./catalog.js";
import { nextRunOf, zoneOf } from "./schedule-zone.js";
import { sandboxZone } from "../workload/zone-clock.js";
import { parentOfActor } from "../auth/principal.js";
import { checkHostPowerFor } from "../hosts/power/host-power.js";
import { watchSourceProblem } from "./watch/watch-kinds.js";
import { assistantOwner } from "./watch/assistant-target.js";
import { opt } from "../opt.js";
import { servedModelRoles } from "../capabilities/extension-inventory/declared-roles.js";
import { type RungMove, rungMove, withoutAutomationJob } from "./automation-rung.js";
import { guardStateFile } from "./watch/watch-condition.js";
import type { ModelPin } from "@intentic/sandbox-contract/schemas/agent";
import type { SandboxSettings } from "@intentic/sandbox-contract/schemas/settings";
import { setupLadder } from "@intentic/sandbox-contract/models/model-setups";
import { ladderPinsNow } from "../agent/models/role-model.js";
import { automationRevision } from "./automations-store.js";
import { StaleRevision } from "../store/record-revision.js";

// What saving an automation refuses and what it brings into being, shared by the Automations page's upsert route and an
// agent's proposal approved on its card (needs/kinds/automation-need.ts), so the two can never hold an automation to
// different rules. Every refusal is a BAD_REQUEST naming what to change.

// A moment already gone cannot be waited for. Refused at both doors that could arm one — saving a new automation, and
// flipping a spent one back on — since the tick fires an overdue `once` on its next pass, so arming one dated
// yesterday would not "schedule" anything, it would fire on the spot.
export const refusePastMoment = (trigger: Automation["trigger"], now: number): void => {
    if (trigger.kind === "once" && trigger.at <= now) {
        throw new ORPCError("BAD_REQUEST", { message: "that moment has already passed; pick a new one to arm this again" });
    }
};

// An end date already gone ends the automation on the next tick, so saving or re-arming one would only switch it off
// again: refused at the same two doors as a past moment.
export const refusePastEnd = (automation: Pick<Automation, "expiresAt">, now: number): void => {
    if (automation.expiresAt !== undefined && automation.expiresAt <= now) {
        throw new ORPCError("BAD_REQUEST", { message: "its end date has already passed; set a later one, or none" });
    }
};

// The watch fields' rules across fields, which the schema cannot state one field at a time: one check, not two; a
// change needs something to compare; and a conversation must be there to continue. Where a new agent runs is its rung's
// (refuseUnplaceable). The source itself is checked against its kind below (watch-kinds.ts), which needs the installed
// extensions; whether a listener's source may wake anything but a new agent, against the catalogue (refuseUnanswerable).
const refuseMisshapenWatch = (services: Services, automation: Automation): void => {
    if (automation.guard !== undefined && automation.source !== undefined) {
        throw new ORPCError("BAD_REQUEST", {
            message: "give it a guard command or a ready-made source, not both: what the check saw has to mean one thing",
        });
    }
    if (automation.fireOn === "change" && automation.guard === undefined && automation.source === undefined) {
        throw new ORPCError("BAD_REQUEST", { message: "firing only on a change needs a check to compare: give it a guard command or a source" });
    }
    const target = automation.target ?? { kind: "agent" as const };
    if (target.kind === "conversation" && services.agents.entry(target.conversationId) === undefined) {
        throw new ORPCError("BAD_REQUEST", { message: `there is no conversation ${target.conversationId} to continue` });
    }
};

// Whoever writes to a channel, or to a sandbox, waits for the agent their message starts, and nothing else answers them.
// A source nobody writes to (a pipeline, a phone's signals) has nobody waiting, so its events may go anywhere.
const refuseUnanswerable = (automation: Automation, catalog: AutomationCatalog): void => {
    if (automation.trigger.kind !== "listener" || startsAgent(automation)) {
        return;
    }
    const { provider } = automation.trigger;
    if (catalog.sources.find((source) => source.provider === provider)?.unanswered !== true) {
        throw new ORPCError("BAD_REQUEST", {
            message: "an automation that listens for messages answers whoever wrote, so it can only start an agent",
        });
    }
};

// A person's assistant is theirs through their access here: nobody without it has one.
const refuseStrangersAssistant = async (services: Services, automation: Automation): Promise<void> => {
    if (automation.target?.kind === "assistant" && (await assistantOwner(services, automation.target.member)) === undefined) {
        throw new ORPCError("BAD_REQUEST", { message: `${automation.target.member} has no access to this sandbox, so there is no assistant of theirs to tell` });
    }
};

// Which door an automation opens, if any: the kind its credential is filed under (auth/tokens/door-tokens.ts).
// An event trigger is a webhook; an automation on a listener whose extension's public routes take a key from clients with
// no origin (`keyed`, extensions/backend/public-door.routes.ts keyedDoorProviders, 2026-11-26) gets an intake key, the
// bug intake's among them since it moved onto the issues extension's door; everything else has no credential to mint.
export const doorOf = (automation: Automation, keyed: ReadonlySet<string> = new Set()): DoorKind | undefined => {
    if (automation.trigger.kind === "event") {
        return "automation";
    }
    if (automation.trigger.kind !== "listener") {
        return undefined;
    }
    return keyed.has(automation.trigger.provider) ? "intake" : undefined;
};

// Sender rules match `author.id`, so they are only accepted on a listener whose source promised that id is an identity
// it vouches for (TriggerSource.sender); the Visitor chat keeps its own `access` instead, and nothing else has a sender.
const refuseMisplacedSenders = (automation: Automation, catalog: AutomationCatalog): void => {
    if (automation.senders === undefined) {
        return;
    }
    if (automation.trigger.kind !== "listener") {
        throw new ORPCError("BAD_REQUEST", { message: "sender rules only apply to an automation that listens for messages" });
    }
    const { provider } = automation.trigger;
    if (catalog.sources.find((source) => source.provider === provider)?.sender === undefined) {
        throw new ORPCError("BAD_REQUEST", { message: `provider "${provider}" does not identify who is writing, so it cannot carry sender rules` });
    }
};

// Whether any wake of this automation would wear the stock visitor-chat card: its own role, or a sender rule's.
const namesVisitorChat = (automation: Automation): boolean =>
    automation.actsAs === VISITOR_CHAT_ROLE || (automation.senders?.rules.some((rule) => rule.actsAs === VISITOR_CHAT_ROLE) ?? false);

// Every role it names, its own and each sender rule's, must be one a wake can wear: a card, a built-in, or the
// Visitor chat's, which saving brings into being. A name nobody carries would run every fire with no tools and no
// accounts, silently, so it is refused here, where the person choosing it can still pick another.
const refuseUnknownRole = async (services: Services, automation: Automation): Promise<void> => {
    const named = [automation.actsAs, ...(automation.senders?.rules ?? []).map((rule) => rule.actsAs)].filter(
        (id): id is string => id !== undefined && !isBuiltInRole(id) && id !== VISITOR_CHAT_ROLE,
    );
    // Read only when a card is named at all: most automations name none, or a built-in.
    const cards = named.length === 0 ? new Set<string>() : new Set((await services.roles.list()).map((card) => card.id));
    const unknown = named.find((id) => !cards.has(id));
    if (unknown !== undefined) {
        throw new ORPCError("BAD_REQUEST", { message: `no role is called "${unknown}": pick one that exists, Full access, or No accounts` });
    }
};

// Where saving it would put its job (automation-rung.ts), against the settings and jobs as they stand now.
const plannedRung = async (services: Services, automation: Automation, stored: Automation | undefined): Promise<RungMove> => {
    const [settings, known] = await Promise.all([services.sandboxSettings.get(), servedModelRoles(services)]);
    return rungMove(settings, known, automation, stored);
};

type PlacedRung = Extract<RungMove, { kind: "placed" }>;

// A new agent runs on its job's rung: one it names must be there, and a list of its own must find one (2026-12-20).
const refuseUnplaceable = async (services: Services, automation: Automation): Promise<PlacedRung> => {
    const move = await plannedRung(services, automation, await services.automations.get(automation.id));
    if (move.kind !== "placed") {
        throw new ORPCError("BAD_REQUEST", { message: move.reason });
    }
    return move;
};

// The models on the rung saving it puts it on, as that rung stands now: what the service it acts as is held to.
const placedRungModels = async (services: Services, move: PlacedRung): Promise<readonly ModelPin[]> => {
    if (move.setup === undefined) {
        return [];
    }
    const modelSetups = move.write?.modelSetups ?? (await services.sandboxSettings.get()).modelSetups;
    return ladderPinsNow(services, setupLadder({ modelSetups }, move.setup));
};

// A sandbox that sleeps between two looks never hears what its source does not keep, so only events that catch up may wait.
const refuseLostWaiting = (trigger: Extract<Automation["trigger"], { kind: "listener" }>, catalog: AutomationCatalog): void => {
    const source = catalog.sources.find(({ provider }) => provider === trigger.provider);
    if (trigger.maxDelayMinutes === undefined || source === undefined || mayWait(source, trigger.eventType)) {
        return;
    }
    const keeps = source.events.filter((event) => event.catchesUp === true).map((event) => event.value);
    throw new ORPCError("BAD_REQUEST", {
        message:
            keeps.length === 0
                ? `what "${trigger.provider}" sends while the sandbox sleeps is lost, so it cannot wait: leave out the delay`
                : `only ${keeps.join(", ")} from "${trigger.provider}" can wait while the sandbox sleeps: narrow it to that event, or leave out the delay`,
    });
};

// Everything saving an automation refuses, each refusal a BAD_REQUEST naming what to change: shared by the upsert route
// and an approved automation need (needs/kinds/automation-need.ts), so an agent's proposal is held to exactly what the
// Automations page is. `upsert` validates the cron with the scheduler's own parser, so what's accepted is what will fire.
export const refuseInvalidAutomation = async (services: Services, automation: Automation, saver?: AutomationSaver): Promise<void> => {
    refusePastMoment(automation.trigger, Date.now());
    refusePastEnd(automation, Date.now());
    refuseMisshapenWatch(services, automation);
    await refuseStrangersAssistant(services, automation);
    const placed = await refuseUnplaceable(services, automation);
    // A source no enabled extension checks, or whose parameters its kind does not take, would only ever fail.
    const problem = automation.source === undefined ? undefined : await watchSourceProblem(services, automation.source);
    if (problem !== undefined) {
        throw new ORPCError("BAD_REQUEST", { message: problem });
    }
    await refuseForeignExtensionTarget(services, automation, saver);
    await refuseUnknownRole(services, automation);
    await refuseServiceMismatch(services, automation, () => placedRungModels(services, placed));
    if (automation.trigger.kind === "schedule") {
        // Both halves matter: a pattern that won't parse, and one that parses into a moment that can never
        // come (a fixed date in the past, the 30th of February). The second used to be accepted and then sit
        // there reading as armed, since "no next run" is also what a switched-off row shows.
        // Resolved BEFORE the try, which covers the cron parse and nothing else: a settings read that fails
        // means the daemon could not answer, and reporting that as "invalid cron expression" would send the
        // owner to edit a schedule that was never the problem.
        const zone = zoneOf(automation.trigger, await sandboxZone(services));
        let next: Date | null;
        try {
            // In the zone it will actually be fired in, so "never fires" is judged against the same clock the
            // tick uses rather than the container's.
            next = new Cron(automation.trigger.cron, cronOptions(zone)).nextRun();
        } catch {
            throw new ORPCError("BAD_REQUEST", { message: "invalid cron expression" });
        }
        if (next === null) {
            throw new ORPCError("BAD_REQUEST", { message: "that schedule has no next run, so it would never fire" });
        }
    }
    // A listener trigger's provider/eventType are open strings in the schema, validated here against the same
    // catalogue the composer draws from.
    // A source with no event types narrows to none, so the provider is checked first and the event type only
    // when one was named.
    const catalog = await automationCatalog(services);
    if (automation.trigger.kind === "listener") {
        const { provider, eventType } = automation.trigger;
        const events = triggerSourceEvents(catalog).get(provider);
        if (events === undefined) {
            throw new ORPCError("BAD_REQUEST", {
                message: `unknown listener provider "${provider}", install the extension that declares it`,
            });
        }
        if (eventType !== undefined && events.size > 0 && !events.has(eventType)) {
            throw new ORPCError("BAD_REQUEST", { message: `provider "${provider}" has no event type "${eventType}"` });
        }
        refuseLostWaiting(automation.trigger, catalog);
    }
    refuseMisplacedSenders(automation, catalog);
    refuseUnanswerable(automation, catalog);
};

// Saves an automation already checked, and brings into being what it needs: its door's credential, the Visitor chat's
// role, its listener's gateway process. `by` is who is saving it (a member's email, or agent:<id> for a proposal a
// person approved); who it is for is kept from its first save, never taken from what a request sent. So is the sandbox's
// own word that it switched the automation off for failing: an edit that leaves it off keeps it, one that switches it on
// ends it (automations-store.ts switchedTo). With `base`, only while the automation is still stored at that revision
// (StaleRevision otherwise, with nothing written or brought into being); answers the revision it is stored at after.
export const saveAutomation = async (services: Services, sent: Automation, by: string | undefined, base?: string): Promise<string> => {
    const { createdBy: _claimed, quarantined: _marked, ...rest } = sent;
    const stored = await services.automations.get(sent.id);
    // The rung it names, or the list it carries, is the Jobs page's to keep (automation-rung.ts): the record goes without them.
    const planned = await plannedRung(services, rest, stored);
    if (planned.kind !== "placed") {
        throw new ORPCError("BAD_REQUEST", { message: planned.reason });
    }
    const automation: Automation = { ...planned.automation, ...opt("createdBy", stored?.createdBy ?? by), ...opt("quarantined", stored?.quarantined) };
    const revision = await services.automations.upsertAt(automation, base);
    if (planned.write !== undefined) {
        await placeJob(services, sent, stored);
    }
    // The door's credential is minted with the door, never stored in the manifest; a re-post of the same record
    // keeps it, so an edit can't rotate a live credential out from under a shipped caller.
    // A trigger that changed kind drops the credential the old door held.
    // A door file this build cannot read refuses the credential (CONFLICT naming it); the record above is saved.
    // An automation still on a listener keeps an intake key its door had while that door's extension is off (2026-11-26):
    // the key ships inside the owner's apps, and switching the extension on again must not hand them a new one.
    const door = doorOf(automation, await keyedDoorProviders(services));
    const settle = async (kind: DoorKind): Promise<void> => {
        if (kind === door) {
            await services.doorTokens.ensure(kind, automation.id);
        } else if (kind !== "intake" || automation.trigger.kind !== "listener") {
            await services.doorTokens.remove(kind, automation.id);
        }
    };
    await doorChange(Promise.all((["automation", "intake"] as const).map(settle)));
    // A Visitor chat pinned to the Visitor chat role brings that card into being: turnRole denies everything
    // to a named-but-missing card, which would leave a fresh public chat unable to read.
    // Written here so a Visitor chat arriving through any route lands with its role already present; awaited
    // since the wake it bounds can fire the moment this returns.
    if (namesVisitorChat(automation)) {
        await ensureVisitorChatRole(services.roles, services.accessProfiles).catch((error: unknown) =>
            services.logger.warn(
                { err: error, automation: automation.id },
                "visitor chat role not created: the wake it names will be denied everything",
            ),
        );
    }
    // The first enabled listener automation materializes its gateway process; the last one's removal stops it.
    void reconcileListenerProcesses(services);
    checkAutomationPower(services, automation);
    return revision;
};

// What a move changes in the settings: nothing where the job already stands there, or the move was refused.
const settingsOf = (move: RungMove): Partial<SandboxSettings> => (move.kind === "placed" ? (move.write ?? {}) : {});

// Writes where its job runs, worked out again against the settings as they stand at the write, so a page's edit made
// meanwhile is not written over.
const placeJob = async (services: Services, sent: Automation, stored: Automation | undefined): Promise<void> => {
    const known = await servedModelRoles(services);
    await services.sandboxSettings.patch((settings) => settingsOf(rungMove(settings, known, sent, stored)));
};

// A removed automation's job taken off its rung, which would otherwise wait for an automation of the same id. A settings
// file that cannot be written keeps it, said in the log: the automation is gone either way.
export const forgetAutomationJob = async (services: Services, id: string): Promise<void> => {
    try {
        await services.sandboxSettings.patch((settings) => opt("roleSetups", withoutAutomationJob(settings, id)));
    } catch (error) {
        services.logger.warn({ err: error, automation: id }, "automation removed, but its job's rung could not be forgotten");
    }
};

/** Removes one with everything saving it brought into being; false when there is none by that id. */
export const removeAutomation = async (services: Services, id: string): Promise<boolean> => {
    if (!(await services.automations.remove(id))) {
        return false;
    }
    // The door is gone; so is what opened it.
    await doorChange(Promise.all([services.doorTokens.remove("automation", id), services.doorTokens.remove("intake", id)]));
    // And the guard's own memory, which nothing else would ever read again.
    await rm(guardStateFile(services.workspace.root, id), { force: true });
    // And its job's place on the model ladder.
    await forgetAutomationJob(services, id);
    void reconcileListenerProcesses(services);
    return true;
};

// (2026-12-20) THE LISTS OF MODELS AUTOMATIONS CARRIED before they ran on rungs, moved onto rungs once as the daemon
// starts, as a save moves one sent now (automation-rung.ts): the rung already holding exactly that list, or a new one
// named after the automation. The settings are written first: a record whose own write then fails still holds its list,
// runs on it, and finds the same rung at the next start. A record edited meanwhile is left to its own save, which moves
// its list the same way, and one the ladder has no room for keeps its list and runs on it. Fires need not wait for it:
// until its record is written, a wake runs on the list it still holds.
export const moveOwnListsOntoRungs = async (services: Services): Promise<void> => {
    const holding = (await services.automations.list()).filter((automation) => startsAgent(automation) && (automation.models?.length ?? 0) > 0);
    for (const { runs: _runs, watch: _watch, ...record } of holding) {
        const known = await servedModelRoles(services);
        let move: RungMove | undefined;
        await services.sandboxSettings.patch((settings) => {
            move = rungMove(settings, known, record, record);
            return settingsOf(move);
        });
        if (move?.kind !== "placed" || move.setup === undefined) {
            services.logger.warn({ automation: record.id }, "automation keeps its own models: the model ladder has no room for them");
            continue;
        }
        await services.automations.upsertAt(move.automation, automationRevision(record)).catch((error: unknown) => {
            if (!(error instanceof StaleRevision)) {
                throw error;
            }
        });
        services.logger.info({ automation: record.id }, "automation's own models moved onto a rung of the model ladder");
    }
};

// What switching an automation on or off sets going: the first enabled listener automation materializes its gateway
// process and the last one's switch-off stops it; one switched on is checked against the computer's settings as a saved
// one is (below). `before` is the automation as it was before the switch.
export const switchedAutomation = (services: Services, before: Automation | undefined, enabled: boolean): void => {
    void reconcileListenerProcesses(services);
    if (before !== undefined && enabled) {
        checkAutomationPower(services, { ...before, enabled: true });
    }
};

// (2026-11-22) An automation a clock drives (a schedule, a one-time wake) is work booked for later, as a scheduled send
// is: when it is switched on, its next moment is checked against the settings of the computer this sandbox runs on, and
// a card goes up when that computer would sleep through it (hosts/power/host-power.ts). The card goes in the conversation the
// automation belongs to: the one it continues, or else the one that proposed it (`createdBy`, an approved need's). One
// with neither has no conversation to put a card in and is left to the Devices view, which shows the same settings.
// Never waited for, and never a reason a save fails.
const checkAutomationPower = (services: Services, automation: Automation): void => {
    const conversationId = automation.target?.kind === "conversation" ? automation.target.conversationId : parentOfActor(automation.createdBy);
    if (conversationId === undefined || !automation.enabled) {
        return;
    }
    void sandboxZone(services)
        .then(async (zone) => {
            const due = nextRunOf(automation, zone);
            if (due !== undefined) {
                await checkHostPowerFor(services, conversationId, due);
            }
        })
        .catch((error: Error) => services.logger.warn({ err: error, automation: automation.id }, "host power: could not read when the automation next runs"));
};
