import { randomInt } from "node:crypto";
import {
    type AgentNeed,
    isOpenNeed,
    NEED_WAIT_DEFAULT_S,
    type Need,
    type NeedAnswer,
    type NeedRaise,
    type NeedRaised,
    type NeedSubject,
    type NeedTold,
} from "@intentic/sandbox-contract/schemas/needs";
import type { OrgPolicy } from "@intentic/sandbox-contract/schemas/organisation";
import { DECLINE_NOTE } from "@intentic/sandbox-contract/policy/guardrails/gate-card";
import { needWakePrompt } from "@intentic/sandbox-contract/events/need-wake";
import type { Logger } from "pino";
import type { TurnStanding } from "../conversations/actor/turn-standing.js";
import { NeedRefusal } from "../seams/gates/need-refusal.js";
import { agentHears, type Answerer, isGone, type Met, type NeedKinds, type SecretGiven } from "./need-kinds.js";
import type { NeedsStore } from "./needs-store.js";
import { unaskedApprovals } from "./unasked.js";
import { needHolds } from "./need-holds.js";
import { askedOrg, orgAnswers, type OrgSeams, refuseHeld, takeBack, unasked as unaskedOrg } from "./org-asks.js";
import { openNeedsPasses } from "./check-passes.js";
import { opt } from "../opt.js";

// One lifecycle for every need: raise it from an agent's ask, hold the asking call while
// a person may answer, keep it when they do not, check it against the world while it waits, and tell the conversation
// the moment it is met or declined, whether or not its turn is still running.

// Short, since the agent types it back into `needs cancel`; random, so a restart never reissues an id an old row names.
const ID_SPAN = 36 ** 5;

// Where a raising call's conversation lives and what a person's answer reaches, by the seams composition hands over.
export { onePassAtATime } from "./check-passes.js";

export interface NeedsDeps {
    readonly store: NeedsStore;
    readonly kinds: NeedKinds;
    readonly logger: Pick<Logger, "info" | "warn" | "error">;
    // The conversation a call raises in: the one its shell names, else the sole live one; undefined refuses.
    readonly raisingConversation: (named: string | undefined) => string | undefined;
    readonly standingOf: (conversationId: string) => TurnStanding | undefined;
    // Whether a turn is running on the conversation right now.
    readonly isLive: (conversationId: string) => boolean;
    // Draws the need in the running turn's transcript; a no-op when nothing runs.
    readonly draw: (need: Need) => void;
    // Tells the conversation's card what it still waits on.
    readonly show: (conversationId: string, needs: readonly AgentNeed[]) => void;
    // The owner's devices, when nobody is looking.
    readonly notify: (need: Need) => void;
    // A need stopped waiting: its lock-screen notification is replaced on the devices it showed on, and an ask's card settles.
    readonly settled: (need: Need) => void;
    // Words into the live turn only: false when nothing steerable runs, and then nothing starts.
    readonly steer: (conversationId: string, prompt: string) => Promise<boolean>;
    // Words into the live turn, a turn of their own, or queued behind what runs; undefined when they went nowhere.
    readonly wake: (conversationId: string, prompt: string) => Promise<NeedTold | undefined>;
    // Marks that wake's turn on its way to the conversation until it is given back, so its card does not rest between the
    // need coming off it and the turn that hears of it. Absent: nothing is marked.
    readonly waking?: (conversationId: string) => () => void;
    // Whether a met need continues its conversation by itself (Sandbox ▸ Agent ▸ needs).
    readonly continueWhenMet: () => Promise<boolean>;
    // (2026-12-02) Whether the owner's guardrails say yes to this need without a card: it is raised and drawn as any need is, then carried out as a person's yes would be and
    // recorded as the guardrails' (`approveUnasked`). Absent: never.
    readonly approvesUnasked?: (need: Need, routine: boolean) => boolean | Promise<boolean>;
    // The organisation that holds the section a yes would change, and its admins, who then answer (org-asks.ts). Absent:
    // nothing is held.
    readonly org?: OrgSeams;
    // (2026-12-02) What outside content the conversation's live turn has taken in (guard/turn-taint.ts): stamped on a need
    // that turn raises or asks for again, so the guardrails never answer it without a card later, from a turn that took
    // in nothing (unasked.ts). Absent: nothing is stamped.
    readonly outsideOf?: (conversationId: string) => string | undefined;
    // Stores a secret need's value where its reference resolves (kinds/secret-need.ts `provide`), or with `keepOn` sends
    // it to the keyring on one of the owner's computers and stores nothing here.
    readonly provideSecret: (need: Need, value: string, given?: SecretGiven) => Promise<Met>;
    // Subscribes to a conversation's turn ending; answers the unsubscribe.
    readonly onTurnEnded: (listener: (conversationId: string) => void) => () => void;
    // Runtime domains that mean the world moved (capabilities, grants, a browser's sites): check open needs now.
    readonly subscribeWorldChanges?: (recheck: () => void) => () => void;
    // Called as each open-needs pass begins. `fresh` is true for the boot pass and the fallback timer's, which ask the
    // world again (a browser's sites over its 3 s describe); a pass an event started reads what that event already
    // brought, so it costs no round-trip (2026-10-20).
    readonly beginCheckPass?: (fresh: boolean) => void;
    // compat(state<1.468.0): what a need an older build raised still lacks, added before the boot pass reads it.
    readonly adopt?: () => Promise<void>;
    readonly now?: () => number;
    readonly pollMs?: number;
    readonly newId?: () => string;
}

export interface NeedAskInput {
    readonly raise: NeedRaise;
    // The conversation the calling shell names (its x-intentic-conversation header).
    readonly conversationId: string | undefined;
    // The call's own lifetime; its abort ends the hold, never the need.
    readonly signal: AbortSignal;
}

export interface Needs {
    readonly ask: (input: NeedAskInput) => Promise<NeedRaised>;
    readonly mine: (conversationId: string | undefined) => Promise<readonly Need[]>;
    // `outcome` says why, where the daemon withdraws one itself (a queued call a standing yes ran): the agent's own reason otherwise.
    readonly withdraw: (id: string, conversationId: string | undefined, outcome?: string) => Promise<Need>;
    // The agent closing its own need as met, with what showed it: refused for a need the daemon's checks can see met.
    readonly done: (id: string, conversationId: string | undefined, how: string) => Promise<Need>;
    readonly list: (query: { readonly conversationId?: string | undefined; readonly open?: boolean | undefined }) => Promise<readonly Need[]>;
    readonly get: (id: string) => Promise<Need | undefined>;
    readonly answer: (id: string, answer: NeedAnswer, by: Answerer) => Promise<Need>;
    // A secret's value for a secret need: stored by its kind where the reference resolves it, or kept on the computer
    // `keepOn` names, and the need met.
    readonly provide: (id: string, value: string, by: Answerer, given?: SecretGiven) => Promise<Need>;
    // Something outside changed (a capability saved, a secret added): check open needs now rather than at the next tick.
    // Answers once a check that began after the call has finished.
    readonly recheck: () => Promise<void>;
    // A need the harness saw asked outside the needs door (the person's own browser's `ask_access`): drawn like any
    // other, never held, since the call that asked has its own answer. An open one with the same subject is returned.
    readonly observe: (conversationId: string, subject: NeedSubject, title: string, why?: string) => Promise<Need>;
    // Holds a call up to `ms`, and no longer than `signal`, for the need to settle; answers the need as it then stands.
    readonly hold: (need: Need, ms: number, signal: AbortSignal | undefined) => Promise<Need>;
    // The organisation's policy as it now stands, its admins' answers to what this sandbox asked among it (org-asks.ts).
    readonly orgAnswered: (policy: OrgPolicy | undefined) => Promise<void>;
    // Boot: tell every card what it waits on, deliver answers a restart interrupted, start checking. Answers the stop.
    readonly start: () => () => void;
}

// The need this conversation raised before for the same subject, the newest one `which` takes: what an ask again finds.
const raisedBefore = async (deps: Pick<NeedsDeps, "store" | "kinds">, conversationId: string, subject: NeedSubject, which: (need: Need) => boolean = () => true): Promise<Need | undefined> => {
    const key = deps.kinds[subject.kind].key(subject);
    const same = (need: Need): boolean => need.conversationId === conversationId && need.subject.kind === subject.kind && deps.kinds[need.subject.kind].key(need.subject) === key;
    return (await deps.store.all()).find((need) => same(need) && which(need));
};

// An open need a turn that took in outside content asked for again, stamped with what it took in unless it already was:
// the guardrails never answer a stamped need without a card (unasked.ts), so a later ask from a turn that took in nothing
// does not have what a tainted one proposed approved for it.
const stampOutside = async (store: NeedsStore, need: Need, outside: string | undefined): Promise<Need> =>
    outside === undefined || need.outside !== undefined ? need : ((await store.update(need.id, (current) => ({ ...current, outside }))) ?? need);

// A need as it is first stored: open, with the agent's case clipped, and marked when nobody watched the turn that raised it
// and with what outside content that turn had taken in.
const freshNeed = (fields: {
    readonly id: string;
    readonly at: number;
    readonly conversationId: string;
    readonly subject: NeedSubject;
    readonly title: string;
    readonly why: string | undefined;
    readonly unattended: boolean;
    readonly outside: string | undefined;
    readonly org?: string | undefined;
}): Need => ({
    id: fields.id,
    conversationId: fields.conversationId,
    subject: fields.subject,
    title: fields.title,
    ...opt("why", fields.why === undefined || fields.why === "" ? undefined : fields.why.slice(0, 280)),
    status: "open",
    createdAt: fields.at,
    updatedAt: fields.at,
    ...opt("unattended", fields.unattended ? true : undefined),
    ...opt("outside", fields.outside),
    ...opt("org", fields.org),
});

const agentNeed = (need: Need): AgentNeed => ({ id: need.id, kind: need.subject.kind, title: need.title, status: need.status });

const openAsk = (need: Need, unattended: boolean, kinds: NeedKinds): string => {
    if (need.org !== undefined) {
        return `Asked: ${need.title} (need ${need.id}). ${askedOrg(need.org, need.id)}`;
    }
    return [
        `Asked a person: ${need.title} (need ${need.id}).`,
        unattended
            ? "This turn is unattended, so nobody will answer while it runs."
            : "They have not answered yet.",
        "The answer reaches this conversation by itself. `needs` lists what is still waiting; `needs cancel " +
            `${need.id}\` withdraws it if the task stops needing it.`,
        ...(kinds[need.subject.kind].agentMayClose?.(need) === true
            ? [
                  `Nothing the sandbox checks can see this one fixed: if a person says in the chat that it is (the token updated in place), retry what was refused, and once it works close the card with \`needs done ${need.id} --how "<what you retried and what came back>"\`.`,
              ]
            : []),
    ].join(" ");
};

// What the kind's own words (`wakeWith`) do with the conversation: wake it where they say something; where they say
// nothing of a no, a live turn alone hears the general one, as for any kind.
const ownWake = async (deps: Pick<NeedsDeps, "wake" | "steer">, need: Need, words: string | undefined, general: () => string): Promise<NeedTold | undefined> => {
    if (words !== undefined) {
        return deps.wake(need.conversationId, words);
    }
    return need.status === "declined" && (await deps.steer(need.conversationId, general())) ? "turn" : undefined;
};

// What the boot pass still owes the conversation: a met need nobody told, and a no the kind's own words wake it for (a
// queued call declined with a note) that a restart cut off before it was said. Pure.
const untoldAtBoot = (kinds: NeedKinds, need: Need): boolean =>
    need.told === undefined &&
    agentHears(kinds, need) &&
    (need.status === "met" || (need.status === "declined" && kinds[need.subject.kind].wakeWith?.(need) !== undefined));

// One of the asking conversation's own needs, for the agent to withdraw or close: refused for anyone else's, and for one
// the sandbox raised for a person about this conversation (`tellsAgent`), which the agent never asked and cannot take back.
const ownedBy = async (deps: Pick<NeedsDeps, "store" | "raisingConversation" | "kinds">, id: string, conversationId: string | undefined): Promise<Need> => {
    const need = await deps.store.get(id);
    if (need === undefined) {
        throw new NeedRefusal("not_found", `No need is named "${id}": \`needs\` lists this conversation's.`);
    }
    const asking = deps.raisingConversation(conversationId);
    if (asking !== undefined && need.conversationId !== asking) {
        throw new NeedRefusal("not_yours", `"${id}" was raised by another conversation, so it is not this one's to withdraw.`);
    }
    if (!agentHears(deps.kinds, need)) {
        throw new NeedRefusal("not_yours", `"${id}" is the sandbox's own question to a person, not one this conversation asked, so it is not this one's to withdraw or close.`);
    }
    return need;
};

// What `needs done` closes an open need with: the agent's own sentence, or a refusal where the kind's checks see it met.
const agentsWord = (need: Need, kinds: NeedKinds, how: string): string => {
    if (kinds[need.subject.kind].agentMayClose?.(need) !== true) {
        throw new NeedRefusal(
            "invalid",
            `"${need.id}" closes by itself the moment the sandbox sees it met, so your word cannot close it. If the task no longer needs it, \`needs cancel ${need.id}\` withdraws it.`,
        );
    }
    return `The agent confirmed it works: ${how.trim().replace(/\s+/g, " ").slice(0, 280)}`;
};

// How a no reaches the conversation: steered into a live turn, or, for a kind that wakes on one and for a no nobody here
// gave (`fromOrg`), a turn of its own if none is.
const tellDecline = async (deps: Pick<NeedsDeps, "kinds" | "wake" | "steer">, need: Need, prompt: string, by: Answerer | undefined): Promise<NeedTold | undefined> => {
    if (by?.fromOrg === true || deps.kinds[need.subject.kind].wakesOn === "declined") {
        return deps.wake(need.conversationId, prompt);
    }
    return (await deps.steer(need.conversationId, prompt)) ? "turn" : undefined;
};

export const createNeeds = (deps: NeedsDeps): Needs => {
    const now = deps.now ?? Date.now;
    const newId = deps.newId ?? ((): string => `need-${randomInt(ID_SPAN).toString(36).padStart(5, "0")}`);
    const holds = needHolds();

    // Needs a person's answer is being carried out for: a second answer meanwhile finds the need answered.
    const answering = new Set<string>();

    // Met needs that reach the agent only on a next turn, by conversation, delivered when its current turn ends; `given`
    // gives back the mark of the turn they open.
    const afterTurn = new Map<string, { readonly ids: Set<string>; readonly given: (() => void) | undefined }>();

    const publish = async (conversationId: string): Promise<void> => {
        const open = (await deps.store.all())
            .filter((need) => need.conversationId === conversationId && isOpenNeed(need))
            .sort((left, right) => left.createdAt - right.createdAt);
        deps.show(conversationId, open.map(agentNeed));
    };

    const told = async (need: Need, how: NeedTold | undefined): Promise<void> => {
        if (how !== undefined) {
            await deps.store.update(need.id, (current) => ({ ...current, told: how }));
        }
    };

    const promptOf = (need: Need, outcome: "met" | "declined", met: Met | undefined): string =>
        needWakePrompt({
            outcome,
            id: need.id,
            title: need.title,
            why: need.why,
            result: met?.result ?? need.outcome ?? "",
            use: met?.use ?? [],
        });

    // Whether how a need ended opens a turn of its conversation's own, where none runs to hear it.
    const wakesFor = async (need: Need, by: Answerer | undefined): Promise<boolean> => {
        const { wakeWith, wakesOn } = deps.kinds[need.subject.kind];
        if (!agentHears(deps.kinds, need)) {
            return false;
        }
        if (wakeWith !== undefined) {
            return wakeWith(need) !== undefined;
        }
        if (need.status === "declined") {
            return by?.fromOrg === true || wakesOn === "declined";
        }
        return need.status === "met" && wakesOn !== "declined" && (await deps.continueWhenMet());
    };

    // Tells the conversation how a need ended, when no call is holding for it. A decline only reaches a live turn: a
    // finished conversation is not woken to hear a no somebody gave on its card (`tellDecline`). A need its agent never
    // hears of (`tellsAgent`) stops here, untold.
    const deliver = async (need: Need, met: Met | undefined, by?: Answerer): Promise<void> => {
        if (!agentHears(deps.kinds, need)) {
            return;
        }
        const wakeWith = deps.kinds[need.subject.kind].wakeWith;
        if (wakeWith !== undefined) {
            return told(need, await ownWake(deps, need, wakeWith(need), () => promptOf(need, "declined", undefined)));
        }
        if (need.status === "declined") {
            await told(need, await tellDecline(deps, need, promptOf(need, "declined", undefined), by));
            return;
        }
        if (!(await wakesFor(need, by))) {
            return;
        }
        if (deps.kinds[need.subject.kind].nextTurn(need) && deps.isLive(need.conversationId)) {
            const waiting = afterTurn.get(need.conversationId) ?? { ids: new Set<string>(), given: deps.waking?.(need.conversationId) };
            waiting.ids.add(need.id);
            afterTurn.set(need.conversationId, waiting);
            return;
        }
        const how = await deps.wake(need.conversationId, promptOf(need, "met", met));
        await told(need, how);
    };

    // Settles a need met or declined, whichever door it came through, exactly once.
    const settle = async (id: string, status: "met" | "declined" | "cancelled", outcome: string, by: Answerer | undefined, met?: Met): Promise<Need> => {
        let settled: Need | undefined;
        await deps.store.update(id, (need) => {
            if (!isOpenNeed(need)) {
                return need;
            }
            settled = {
                ...need,
                status,
                outcome,
                updatedAt: now(),
                ...opt("subject", status === "met" ? met?.subject : undefined),
                ...(by?.email === undefined ? {} : { answeredBy: by.email }),
                ...(by?.agent === true ? { byAgent: true, told: "call" as const } : {}),
                // The guardrails answer inside the raising call, which hears the outcome as its answer.
                ...(by?.guardrails === true ? { byGuardrails: true, told: "call" as const } : {}),
            };
            return settled;
        });
        const need = settled ?? (await deps.store.get(id));
        if (need === undefined) {
            throw new NeedRefusal("not_found", `No need is named "${id}".`);
        }
        if (settled === undefined) {
            return need;
        }
        if (status === "cancelled") {
            await deps.kinds[need.subject.kind].withdrawn?.(need);
        }
        if (need.org !== undefined && deps.org !== undefined && by?.fromOrg !== true) {
            // Over here first: the admins are not left with an ask nobody waits on.
            void takeBack(deps.org, need.id, deps.logger);
        }
        // Settled wherever it was answered, so the devices still showing the ask are told it is over.
        deps.settled(need);
        const tells = status !== "cancelled" && by?.agent !== true && by?.guardrails !== true;
        // A read that fails here fails again as it is told, where it is logged.
        const given = tells && (await wakesFor(need, by).catch(() => false)) ? deps.waking?.(need.conversationId) : undefined;
        try {
            await publish(need.conversationId);
            if (holds.settled(need, met)) {
                await told(need, "call");
            } else if (tells) {
                await deliver(need, met, by).catch((error: unknown) => deps.logger.warn({ err: error, need: id }, "needs: could not tell the conversation"));
            }
        } finally {
            given?.();
        }
        return need;
    };

    // What a met need's answer tells the agent, freshly: the kind's own sentence when it can say it, else the stored one.
    const metOf = async (need: Need): Promise<Met> => {
        const checked = await deps.kinds[need.subject.kind].check(need).catch((error: unknown) => {
            deps.logger.warn({ err: error, need: need.id }, "needs: the kind could not say what the met need tells");
            return undefined;
        });
        return checked === undefined || isGone(checked) ? { result: need.outcome ?? "It is done.", use: [] } : checked;
    };

    // Answers whether it left any need open; one being answered meanwhile counts, since its answer may leave it so.
    const checkPass = async (fresh: boolean, heldOut: ReadonlySet<string>): Promise<boolean> => {
        deps.beginCheckPass?.(fresh);
        const open = (await deps.store.all()).filter(isOpenNeed);
        let settled = 0;
        for (const need of open.filter((entry) => !heldOut.has(entry.id))) {
            const checked = await deps.kinds[need.subject.kind].check(need).catch((error: unknown) => {
                deps.logger.warn({ err: error, need: need.id }, "needs: a check failed; it stays open");
                return undefined;
            });
            if (isGone(checked)) {
                await settle(need.id, checked.withdrawn === true ? "cancelled" : "declined", checked.gone, undefined);
            } else if (checked !== undefined) {
                await settle(need.id, "met", checked.result, undefined, checked);
            }
            settled += checked === undefined ? 0 : 1;
        }
        return settled < open.length;
    };

    const passes = openNeedsPasses(deps, checkPass);
    const { checkOpen } = passes;

    const answered = async (need: Need, given?: Met): Promise<NeedRaised> => {
        if (need.status === "met") {
            const met = given ?? (await metOf(need));
            return { state: "met", need, message: [met.result, ...met.use].join(" ") };
        }
        if (need.status === "declined") {
            return {
                state: "refused",
                code: "declined",
                need,
                message: `A person declined: ${need.title}.${need.outcome === undefined ? "" : ` ${need.outcome}`}`,
            };
        }
        return { state: "open", need, message: openAsk(need, false, deps.kinds) };
    };

    // The owner's guardrails answering yes in place of a person (unasked.ts), for a need still on its card.
    const approveUnasked = unaskedApprovals({ ...deps, now, holdOut: passes.holdOut, publish, checkOpen, settle, answered });
    const unaskedFor = async (need: Need): Promise<NeedRaised | undefined> => {
        if (need.status !== "open" || need.org !== undefined || deps.approvesUnasked === undefined) {
            return undefined;
        }
        // What cannot be told routine is not: the card stays up for a person.
        const routine = (await deps.kinds[need.subject.kind].routine?.(need).catch(() => false)) ?? false;
        return (await deps.approvesUnasked(need, routine)) ? approveUnasked(need) : undefined;
    };

    // A need nothing raised yet: stored, drawn, answered by the guardrails where they say yes, else put before its people
    // and held up to `ms` for their answer.
    const raiseNew = async (need: Need, ms: number, signal: AbortSignal): Promise<NeedRaised> => {
        await deps.store.put(need);
        deps.draw(need);
        await publish(need.conversationId);
        // Nobody's devices are told of a need nobody has to answer.
        const unasked = await unaskedFor(need);
        if (unasked !== undefined) {
            return unasked;
        }
        if (need.org === undefined) {
            deps.notify(need);
        }
        // Something may already have met it between resolving and now (the person had the form open).
        void checkOpen();
        const held = await holds.hold(need, ms, signal);
        if (!isOpenNeed(held.need)) {
            return answered(held.need, held.met);
        }
        return { state: "open", need: held.need, message: openAsk(held.need, need.unattended === true, deps.kinds) };
    };

    const ask = async ({ raise, conversationId: named, signal }: NeedAskInput): Promise<NeedRaised> => {
        const conversationId = deps.raisingConversation(named);
        if (conversationId === undefined) {
            return {
                state: "refused",
                code: "no_conversation",
                message: "A need is raised in the conversation this shell belongs to, and none could be found. Nothing was asked.",
            };
        }
        const standing = deps.standingOf(conversationId);
        const handler = deps.kinds[raise.ask.kind];
        const resolved = await handler.resolve(raise.ask, { conversationId, standing });
        if (resolved.kind === "met") {
            return { state: "met", message: resolved.message };
        }
        if (resolved.kind === "refused") {
            return { state: "refused", code: resolved.code, message: resolved.message };
        }
        const earlier = await raisedBefore(deps, conversationId, resolved.subject);
        if (earlier?.status === "declined") {
            return answered(earlier);
        }
        const unattended = standing?.unattended === true;
        // An organisation's admins are asked in this need's place, and nothing waits for them by default.
        const hold = earlier === undefined || !isOpenNeed(earlier) ? await deps.org?.holder(resolved.subject.kind) : undefined;
        const theirs = hold !== undefined || earlier?.org !== undefined;
        const ms = unattended ? 0 : (raise.wait ?? (theirs ? 0 : NEED_WAIT_DEFAULT_S)) * 1_000;
        const outside = deps.outsideOf?.(conversationId);
        if (earlier !== undefined && isOpenNeed(earlier)) {
            // The same ask again: the first one is still up, so this call waits on it rather than raising a second, unless
            // the guardrails now say yes to what it still waits for (never once a tainted turn asked: stampOutside).
            const asked = await stampOutside(deps.store, earlier, outside);
            const held = (await unaskedFor(asked)) ?? (await holds.hold(asked, ms, signal));
            return "state" in held ? held : answered(held.need, held.met);
        }
        const need = freshNeed({ id: newId(), at: now(), conversationId, subject: resolved.subject, title: resolved.title, why: raise.why, unattended, outside, org: hold?.org });
        const failed = hold === undefined ? undefined : await deps.org?.ask(need, hold.section);
        if (hold !== undefined && failed !== undefined) {
            // No card is put up that nobody could approve. One the platform kept all the same is taken back (orgAnswers).
            return { state: "refused", code: "org_held", message: unaskedOrg(hold, failed.refused) };
        }
        return raiseNew(need, ms, signal);
    };

    // A need still waiting, as a person's answer finds it.
    const waiting = async (id: string): Promise<Need> => {
        const need = await deps.store.get(id);
        if (need === undefined) {
            throw new NeedRefusal("not_found", `No need is named "${id}".`);
        }
        if (!isOpenNeed(need)) {
            throw new NeedRefusal("closed", `That need is already ${need.status}: ${need.outcome ?? need.title}.`);
        }
        return need;
    };

    const answer = async (id: string, reply: NeedAnswer, by: Answerer): Promise<Need> => {
        const asked = await waiting(id);
        const refusedBy = await deps.kinds[asked.subject.kind].mayAnswer?.(asked, by);
        if (refusedBy !== undefined) {
            throw new NeedRefusal("forbidden", refusedBy);
        }
        if (reply.kind !== "decline") {
            await refuseHeld(deps.org, asked, by);
        }
        if (answering.has(id)) {
            throw new NeedRefusal("closed", `That need is already answered: ${asked.title}.`);
        }
        answering.add(id);
        try {
            // Read again: another answer may have landed while this one's giver was checked.
            return await carriedOut(await waiting(id), reply, by);
        } finally {
            answering.delete(id);
        }
    };

    const carriedOut = async (need: Need, reply: NeedAnswer, by: Answerer): Promise<Need> => {
        const { id } = need;
        if (reply.kind === "decline") {
            const handler = deps.kinds[need.subject.kind];
            await handler.declined?.(need);
            const note = reply.note?.trim();
            return settle(id, "declined", note === undefined || note === "" ? "" : `${DECLINE_NOTE}${note}`, by);
        }
        // Kept out of check passes while the kind carries it out: a yes that changes the world (a computer's power settings)
        // announces it, and the pass that starts must not settle the need first and lose who answered, as with `provide`.
        const outcome = await passes.holdOut(id, () => deps.kinds[need.subject.kind].answer(need, reply, by));
        if ("refused" in outcome) {
            throw new NeedRefusal("forbidden", outcome.refused);
        }
        if (outcome.status === "working") {
            const moved = await deps.store.update(id, (current) => ({
                ...current,
                status: "working",
                updatedAt: now(),
                ...(outcome.subject === undefined ? {} : { subject: outcome.subject }),
                ...(by.email === undefined ? {} : { answeredBy: by.email }),
            }));
            await publish(need.conversationId);
            void checkOpen();
            return moved ?? need;
        }
        if (outcome.status === "declined") {
            return settle(id, "declined", outcome.result, by);
        }
        return settle(id, "met", outcome.result, by, outcome);
    };

    return {
        ask,
        mine: async (conversationId) => {
            const asking = deps.raisingConversation(conversationId);
            return asking === undefined ? [] : (await deps.store.all()).filter((need) => need.conversationId === asking && agentHears(deps.kinds, need));
        },
        withdraw: async (id, conversationId, outcome) => {
            const need = await ownedBy(deps, id, conversationId);
            if (!isOpenNeed(need)) {
                return need;
            }
            return settle(id, "cancelled", outcome ?? "The agent withdrew it: the task no longer needs it.", undefined);
        },
        done: async (id, conversationId, how) => {
            const need = await ownedBy(deps, id, conversationId);
            return isOpenNeed(need) ? settle(id, "met", agentsWord(need, deps.kinds, how), { email: undefined, agent: true }) : need;
        },
        list: async ({ conversationId, open }) =>
            (await deps.store.all()).filter(
                (need) => (conversationId === undefined || need.conversationId === conversationId) && (open !== true || isOpenNeed(need)),
            ),
        get: (id) => deps.store.get(id),
        answer,
        provide: async (id, value, by, given) => {
            const need = await waiting(id);
            if (need.subject.kind !== "secret") {
                throw new NeedRefusal("invalid", "Only a secret need takes a value.");
            }
            await refuseHeld(deps.org, need, by);
            return passes.holdOut(id, async () => {
                const met = await deps.provideSecret(need, value, given);
                return settle(id, "met", met.result, by, met);
            });
        },
        recheck: checkOpen,
        orgAnswered: orgAnswers({ ...deps, org: deps.org, now, answer, publish }),
        hold: async (need, ms, signal) => (await holds.hold(need, ms, signal)).need,
        observe: async (conversationId, subject, title, why) => {
            const earlier = await raisedBefore(deps, conversationId, subject, isOpenNeed);
            if (earlier !== undefined) {
                return earlier;
            }
            const unattended = deps.standingOf(conversationId)?.unattended === true;
            const need = freshNeed({ id: newId(), at: now(), conversationId, subject, title, why, unattended, outside: deps.outsideOf?.(conversationId) });
            await deps.kinds[subject.kind].raised?.(need);
            await deps.store.put(need);
            deps.draw(need);
            await publish(conversationId);
            deps.notify(need);
            void checkOpen();
            return need;
        },
        start: () => {
            const unsubscribe = deps.onTurnEnded((conversationId) => {
                const owed = afterTurn.get(conversationId);
                if (owed === undefined) {
                    return;
                }
                afterTurn.delete(conversationId);
                void (async () => {
                    for (const id of owed.ids) {
                        const need = await deps.store.get(id);
                        if (need?.status === "met" && need.told === undefined) {
                            await told(need, await deps.wake(conversationId, promptOf(need, "met", await metOf(need))));
                        }
                    }
                })()
                    .catch((error: unknown) => deps.logger.warn({ err: error, conversationId }, "needs: could not continue the conversation"))
                    .finally(owed.given);
            });
            void (async () => {
                await deps.adopt?.();
                const needs = await deps.store.all();
                for (const conversationId of new Set(needs.filter(isOpenNeed).map((need) => need.conversationId))) {
                    await publish(conversationId);
                }
                // Answered while the daemon was down, or met by the restart itself (a rebuild): said now, unless its agent never hears of it.
                for (const need of needs.filter((entry) => untoldAtBoot(deps.kinds, entry))) {
                    await deliver(need, need.status === "met" ? await metOf(need) : undefined);
                }
                await checkOpen();
            })().catch((error: unknown) => deps.logger.error({ err: error }, "needs: the boot pass failed"));
            return passes.watch(unsubscribe);
        },
    };
};
