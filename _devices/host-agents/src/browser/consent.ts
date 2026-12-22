import { within } from "@intentic/base/async";
import type { AgentEvent } from "@intentic/sandbox-contract/events/agent-events";
import type { AgentReply } from "@intentic/sandbox-contract/schemas/providers/plan-limits";
import type { Run } from "../run.js";
import type { AppBrowser, Look, Need, Tab } from "./app.js";

// THE PERSON'S YES, SITE BY SITE. Nothing on a page is read or touched before they said so, on a card in the conversation
// whose agent asks. Three sizes of yes, narrowest first:
// - once: this page read, or this one action done and the page it leaves read;
// - for the conversation: the site read, or read and acted on, until this process ends;
// - always: kept by the browser itself (the app's agent_access.rs), where the person also sees it and takes it back.
// What deals in passwords, money or deletion is asked about every time, whatever was allowed before.
//
// A harness gives a tool only so long to answer. A card still open when that time is up stays open: the agent is told to
// call again, and the same call finds the same card, or the answer given to it meanwhile.

/** A refusal in words the agent can act on. */
export class Refused extends Error {}

export const PAUSED = `The person paused agents in Intentic Browser. Nothing works there until they resume them.`;
export const NOT_A_PAGE = `That tab holds no page you can work on.`;
const STILL_ASKING = `The person has not answered yet: the question is on a card in this conversation. Make the same call again to go on waiting.`;

// A site as a person says it: `github.com`, and with its scheme only where that is not the usual one.
export const shownSite = (site: string): string => site.replace(/^https:\/\//, ``);

// Whether two addresses are the same page: what follows # moves about within one.
const samePage = (a: string, b: string): boolean => a.split(`#`)[0] === b.split(`#`)[0];

// Something to ask the person.
export interface Question {
    readonly site: string;
    readonly need: Need;
    // The whole question, as the card's title.
    readonly title: string;
    // More about it, where the title does not say it all: an address.
    readonly about?: string;
    // Asked every time: a yes to it is for this once, and none given before answers it.
    readonly everyTime?: true;
}

interface Card {
    readonly run: string;
    readonly reply: Promise<Extract<AgentReply, { kind: `permission` }> | undefined>;
}

// The turn that asks: where its cards are drawn, and what ends it.
export interface AskingTurn {
    readonly run: Run;
    readonly stop: () => void;
}

export class Consent {
    // What was allowed for this conversation, by site.
    readonly #sites = new Map<string, Need>();
    // The page of a tab the person let be read once, by tab.
    readonly #pages = new Map<number, string>();
    // Cards asked and not yet taken by a call, by question.
    readonly #cards = new Map<string, Card>();
    // What was refused, by run and question: not asked again in that turn.
    readonly #refused = new Set<string>();
    #asked = 0;

    constructor(
        private readonly browser: AppBrowser,
        // How long one call may wait on the person.
        private readonly patienceMs: () => number,
    ) {}

    /** Whether `site` may be read, or acted on, without asking. */
    covers(look: Look, site: string, need: Need): boolean {
        const held = new Set([look.sites[site], this.#sites.get(site)]);
        return held.has(`act`) || (need === `read` && held.has(`read`));
    }

    /** Whether the page a tab stands on may be read without asking. */
    readable(look: Look, tab: Tab): boolean {
        const page = this.#pages.get(tab.id);
        return tab.site !== null && (this.covers(look, tab.site, `read`) || (page !== undefined && samePage(page, tab.url)));
    }

    /** The page a yes just led to is the person's to have shown: it stays readable while the tab stands on it. */
    showed(tab: Tab): void {
        this.#pages.set(tab.id, tab.url);
    }

    /** The site of a tab that may be read, asking the person first where they have not said. */
    async read(turn: AskingTurn, look: Look, tab: Tab): Promise<string> {
        if (tab.site === null) {
            throw new Refused(NOT_A_PAGE);
        }
        if (!this.readable(look, tab)) {
            await this.ask(turn, { site: tab.site, need: `read`, title: `Read ${shownSite(tab.site)} in your browser`, about: tab.url });
            this.showed(tab);
        }
        return tab.site;
    }

    /** Asks the person and answers once they said yes; throws what to tell the agent where they did not. */
    async ask(turn: AskingTurn, question: Question): Promise<void> {
        const key = JSON.stringify([question.site, question.need, question.title, question.about, question.everyTime]);
        const refusal = `${turn.run.id} ${key}`;
        if (this.#refused.has(refusal)) {
            throw new Refused(`The person already said no to this: ${question.title}. Go on without it.`);
        }
        const held = this.#cards.get(key);
        const card = held?.run === turn.run.id ? held : this.#raise(turn, key, question);
        const reply = await within(card.reply, this.patienceMs(), `waiting` as const, { unref: true });
        if (reply === `waiting`) {
            throw new Refused(STILL_ASKING);
        }
        if (question.need === `act` && this.#cards.get(key) !== card) {
            // Another call asking the same took the answer: a yes to one action is not a yes to doing it twice.
            return this.ask(turn, question);
        }
        this.#cards.delete(key);
        if (reply === undefined) {
            throw new Refused(`The turn ended before the person answered.`);
        }
        if (reply.decision === `deny`) {
            this.#refused.add(refusal);
            if (reply.feedback === undefined) {
                turn.stop();
            }
            throw new Refused(`The person said no: ${question.title}. Do not try another way round it; go on without it.`);
        }
        if (reply.decision !== `always` || question.everyTime === true) {
            return;
        }
        this.#sites.set(question.site, question.need === `act` || this.#sites.get(question.site) === `act` ? `act` : `read`);
        if (reply.keep === true) {
            await this.browser.allow(question.site, question.need);
        }
    }

    #raise(turn: AskingTurn, key: string, question: Question): Card {
        this.#asked += 1;
        const requestId = `${turn.run.id}-browser-${this.#asked}`;
        const site = shownSite(question.site);
        const event: Extract<AgentEvent, { kind: `permission` }> = {
            kind: `permission`,
            requestId,
            toolName: `Intentic Browser`,
            title: question.title,
        };
        if (question.about !== undefined) {
            event.description = question.about;
        }
        if (question.everyTime === true) {
            event.alwaysAsks = true;
        } else {
            const what = question.need === `act` ? `click and type on ${site}` : `read ${site}`;
            event.alwaysLabel = `Let it ${what} in this conversation`;
            event.keepLabel = `Always let agents ${what}`;
        }
        const reply = turn.run.park(requestId).then((answer) => {
            const said = answer?.kind === `permission` ? answer : undefined;
            turn.run.publish(said === undefined ? { kind: `resolved`, requestId } : { kind: `resolved`, requestId, reply: said });
            return said;
        });
        turn.run.publish(event);
        const card = { run: turn.run.id, reply };
        this.#cards.set(key, card);
        return card;
    }
}
