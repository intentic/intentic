import type { OrgPolicy, OrgSection } from "@intentic/sandbox-contract/schemas/organisation";
import { isOpenNeed, type Need, type NeedAnswer } from "@intentic/sandbox-contract/schemas/needs";
import type { Logger } from "pino";
import { NeedRefusal } from "../seams/gates/need-refusal.js";
import type { OrgAskFailure } from "../system/org-policy-fetch.js";
import { opt } from "../opt.js";
import type { Answerer } from "./need-kinds.js";
import type { NeedsStore } from "./needs-store.js";

/* A NEED WHOSE YES IS THE ORGANISATION'S (2026-12-26). A yes to a tool or a secret changes a section, and where the
 * organisation holds that section nobody here may say it. The agent's ask used to be refused there, which left the person
 * to find an admin and repeat it in their own words. Now the card goes up as any does, marked with whose answer it waits
 * for (`org`), the ask goes to the admins on the platform, and their answer comes back with the policy:
 *   - a no declines the card and wakes the agent, with their words;
 *   - a yes to a tool carries it out, as the yes it is;
 *   - a yes to anything a person here has to finish (a secret's value, which the platform never sees) hands the card to
 *     the people here (`orgAllowed`), and so does the section opening for whatever reason.
 * An admin who works in this sandbox answers on the card, as anyone answers theirs. */

export interface OrgHold {
    readonly org: string;
    readonly section: OrgSection;
}

// The organisation as the needs reach it (needs-slice.ts).
export interface OrgSeams {
    // Who holds the section a yes to this kind would change; undefined where the people here answer.
    readonly holder: (kind: Need["subject"]["kind"]) => Promise<OrgHold | undefined>;
    readonly administers: (email: string) => Promise<boolean>;
    // Puts it before the admins, answering why it could not be.
    readonly ask: (need: Need, section: OrgSection) => Promise<OrgAskFailure | undefined>;
    // Takes back an ask nobody answered, for a need that is over (`takeBack`).
    readonly withdraw: (id: string) => Promise<OrgAskFailure | undefined>;
    // Resolves with the platform's next answer to this sandbox (org-policy.ts).
    readonly heard: () => Promise<void>;
}

// An ask is sent before its card is kept, so one this young may be a card on its way. A platform that hung while it was
// asked keeps the ask too, sometimes after it has answered the taking back, so it is looked for again once this is past.
const CARD_ON_ITS_WAY_MS = 60_000;

/**
 * Takes an ask off the admins' page, and where the platform did not hear it, again once it answers: left there, an
 * admin answers something nobody waits for, and nothing comes of the answer.
 */
export const takeBack = async (org: OrgSeams, id: string, logger: Pick<Logger, "warn">): Promise<void> => {
    let failed = await org.withdraw(id);
    while (failed?.unheard === true) {
        logger.warn({ need: id, refused: failed.refused }, "needs: an ask could not be taken back from the organisation yet");
        // one at a time by design: each try waits for a sign that the platform is back
        await org.heard();
        failed = await org.withdraw(id);
    }
};

// The kinds an admin's yes finishes by itself; any other is handed to the people here to finish.
const DONE_BY_YES: ReadonlySet<Need["subject"]["kind"]> = new Set(["environment"]);

/** Refuses a yes nobody here may give; a no, and what an admin already allowed, are open. */
export const refuseHeld = async (org: OrgSeams | undefined, need: Need, by: Answerer): Promise<void> => {
    const hold = need.orgAllowed === true ? undefined : await org?.holder(need.subject.kind);
    if (hold !== undefined && (by.email === undefined || (await org?.administers(by.email)) !== true)) {
        throw new NeedRefusal("forbidden", `${hold.org} manages this part of the sandbox, so one of its admins answers this`);
    }
};

/** What the asking agent hears of a need its organisation could not be asked about. */
export const unasked = (hold: OrgHold, refused: string): string =>
    `Nothing was asked: ${hold.org} manages this part of the sandbox (${hold.section}), and its admins could not be asked (${refused}). Tell the person what you need and why, so they can pass it on, and carry on without it where you can.`;

export const askedOrg = (org: string, id: string): string =>
    `${org} manages this part of the sandbox, so its admins were asked and may take a while: do not wait for them, and carry on without it where you can. ` +
    `The answer reaches this conversation by itself. \`needs\` lists what is still waiting; \`needs cancel ${id}\` withdraws it if the task stops needing it.`;

export interface OrgAnswersDeps {
    readonly org: OrgSeams | undefined;
    readonly store: NeedsStore;
    readonly logger: Pick<Logger, "warn">;
    readonly now: () => number;
    readonly answer: (id: string, reply: NeedAnswer, by: Answerer) => Promise<Need>;
    readonly publish: (conversationId: string) => Promise<void>;
    readonly notify: (need: Need) => void;
}

/** Brings the open cards in step with each policy that arrives: carries the admins' answers out, and asks for what still has no ask. */
export const orgAnswers = (deps: OrgAnswersDeps): ((policy: OrgPolicy | undefined) => Promise<void>) => {
    // Hands the card to the people here, who are told of it now that they can answer it.
    const release = async (need: Need, allowed: boolean): Promise<void> => {
        const { org: _org, ...freed } = need;
        const handed = await deps.store.update(need.id, (current) => {
            const { org: _held, ...rest } = current;
            return isOpenNeed(current) ? { ...rest, updatedAt: deps.now(), ...opt("orgAllowed", allowed ? true : undefined) } : current;
        });
        await deps.publish(need.conversationId);
        deps.notify(handed ?? freed);
    };
    const carry = async (need: Need, given: NonNullable<OrgPolicy["asks"]>[number]): Promise<void> => {
        const by: Answerer = { email: given.answeredBy, fromOrg: true };
        if (given.answer === "declined") {
            await deps.answer(need.id, { kind: "decline", ...opt("note", given.note) }, by);
            return;
        }
        if (!DONE_BY_YES.has(need.subject.kind)) {
            return release(need, true);
        }
        await deps.answer(need.id, { kind: "approve" }, by).catch(async (error: Error) => {
            // The yes stands whatever stopped it here, so a person can press it again.
            deps.logger.warn({ err: error, need: need.id }, "needs: an organisation admin's yes could not be carried out; the card waits for a person here");
            await release(need, true);
        });
    };
    const askAgain = async (org: OrgSeams, need: Need, hold: OrgHold): Promise<void> => {
        const failed = await org.ask(need, hold.section);
        if (failed === undefined && need.org !== hold.org) {
            await deps.store.update(need.id, (current) => (isOpenNeed(current) ? { ...current, org: hold.org } : current));
            await deps.publish(need.conversationId);
        }
        if (failed !== undefined) {
            deps.logger.warn({ need: need.id, refused: failed.refused }, "needs: the organisation's admins could not be asked");
        }
    };
    const follow = async (org: OrgSeams, need: Need, policy: OrgPolicy | undefined): Promise<void> => {
        const given = policy?.asks?.find((ask) => ask.need === need.id);
        if (need.org !== undefined && given?.answer !== undefined) {
            return carry(need, given);
        }
        const hold = await org.holder(need.subject.kind);
        if (hold === undefined) {
            return need.org === undefined ? undefined : release(need, false);
        }
        // Raised before the organisation took the section, or before its ask was kept: asked now.
        return given === undefined && need.orgAllowed !== true ? askAgain(org, need, hold) : undefined;
    };
    // Takes back an ask before the admins that no card here waits on: one that was over while the platform was away.
    const withoutCard = async (org: OrgSeams, id: string): Promise<void> => {
        const card = await deps.store.get(id);
        if (card === undefined || !isOpenNeed(card)) {
            await takeBack(org, id, deps.logger);
        }
    };
    return async (policy) => {
        const { org } = deps;
        if (org === undefined) {
            return;
        }
        const open = (await deps.store.all()).filter(isOpenNeed);
        for (const { need, answer, at } of policy?.asks ?? []) {
            if (need !== undefined && answer === undefined && !open.some(({ id }) => id === need)) {
                const young = CARD_ON_ITS_WAY_MS - (deps.now() - Date.parse(at));
                setTimeout(() => void withoutCard(org, need), Math.min(Math.max(young, 0), CARD_ON_ITS_WAY_MS)).unref();
            }
        }
        for (const need of open.filter(({ status }) => status === "open")) {
            // one at a time: each may write the same store and wake the same conversation
            await follow(org, need, policy).catch((error: Error) => deps.logger.warn({ err: error, need: need.id }, "needs: an organisation's answer could not be carried out"));
        }
    };
};
