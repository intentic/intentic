import { within } from "@intentic/base/async";
import { oneLine } from "@intentic/base/one-line";
import { Refused } from "@intentic/browser/files";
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

// The one refusal of every browser a person works in themselves, so what the shared code refuses (@intentic/browser/files)
// reaches the agent as these do.
export { Refused };

export const PAUSED = `The person paused agents in the Intentic app's browser. Nothing works there until they resume them.`;
export const NOT_A_PAGE = `That tab holds no page you can work on.`;
const STILL_ASKING = `The person has not answered yet: the question is on a card in this conversation. Make the same call again to go on waiting.`;

// A site as a person says it: `github.com`, and with its scheme only where that is not the usual one.
export const shownSite = (site: string): string => site.replace(/^https:\/\//, ``);

// Whether two addresses are the same page: what follows # moves about within one.
const samePage = (a: string, b: string): boolean => a.split(`#`)[0] === b.split(`#`)[0];

// What an agent wants to do on a site, in parts, so whoever asks the person can say it in their own words: a card in a chat
// as its title, the browser itself in the language it is in.
export interface Deed {
    readonly kind: `open` | `read` | `click` | `type` | `choose` | `press` | `secret` | `upload` | `try`;
    // The element it is done to, the option, the key, or the file.
    readonly what?: string;
    // What is typed, how large the file is, or how many minutes a yes to trying scripts holds.
    readonly text?: string;
    // Enter is pressed after it.
    readonly submit?: true;
}

// Quoted for a card's title, which is one line.
export const quoted = (text: string): string => `“${oneLine(text, 60)}”`;

const wordsOf = ({ kind, what = ``, text = ``, submit }: Deed): string => {
    switch (kind) {
        case `open`:
            return `Open`;
        case `read`:
            return `Read`;
        case `click`:
            return `Click ${quoted(what)} on`;
        case `type`:
            return `Type ${quoted(text)} into ${quoted(what)}${submit === true ? ` and press Enter` : ``} on`;
        case `choose`:
            return `Choose ${quoted(what)} on`;
        case `press`:
            return `Press ${what} on`;
        case `secret`:
            return `Type a stored secret on`;
        case `upload`:
            return `Give the file ${quoted(what)} (${text}) to`;
        case `try`:
            return `Run a script it is writing on`;
    }
};

/** A deed as one line for the person: `Click “Star” on github.com`. */
export const titleOf = (deed: Deed, site: string): string =>
    `${wordsOf(deed)} ${shownSite(site)}${deed.kind === `open` || deed.kind === `read` ? ` in your browser` : ``}`;

// Something to ask the person.
export interface Question {
    readonly site: string;
    readonly need: Need;
    readonly deed: Deed;
    // More about it, where the title does not say it all: an address.
    readonly about?: string;
    // Asked every time: a yes to it is for this once, and none given before answers it.
    readonly everyTime?: true;
}

// What stands between an agent and a page, as the tools ask it: a conversation's own cards (`Consent`, below), or what a
// sandbox's agent was let do in the browser (sandbox-consent.ts).
export interface Leave {
    /** Whether `site` may be read, or acted on, without asking. */
    readonly covers: (look: Look, site: string, need: Need) => boolean;
    /** Whether the page a tab stands on may be read without asking. */
    readonly readable: (look: Look, tab: Tab) => boolean;
    /** The page a yes just led to is the person's to have shown. */
    readonly showed: (tab: Tab) => void;
    /** The site of a tab that may be read; throws what to tell the agent where it may not. */
    readonly read: (look: Look, tab: Tab) => Promise<string>;
    /** Comes back once the person said yes; throws what to tell the agent where they did not. */
    readonly ask: (look: Look, question: Question) => Promise<void>;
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
            await this.ask(turn, { site: tab.site, need: `read`, deed: { kind: `read` }, about: tab.url });
            this.showed(tab);
        }
        return tab.site;
    }

    /** Asks the person and answers once they said yes; throws what to tell the agent where they did not. */
    async ask(turn: AskingTurn, question: Question): Promise<void> {
        const title = titleOf(question.deed, question.site);
        const key = JSON.stringify([question.site, question.need, title, question.about, question.everyTime]);
        const refusal = `${turn.run.id} ${key}`;
        if (this.#refused.has(refusal)) {
            throw new Refused(`The person already said no to this: ${title}. Go on without it.`);
        }
        const held = this.#cards.get(key);
        const card = held?.run === turn.run.id ? held : this.#raise(turn, key, title, question);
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
            throw new Refused(`The person said no: ${title}. Do not try another way round it; go on without it.`);
        }
        if (reply.decision !== `always` || question.everyTime === true) {
            return;
        }
        this.#sites.set(question.site, question.need === `act` || this.#sites.get(question.site) === `act` ? `act` : `read`);
        if (reply.keep === true) {
            await this.browser.allow(question.site, question.need);
        }
    }

    #raise(turn: AskingTurn, key: string, title: string, question: Question): Card {
        this.#asked += 1;
        const requestId = `${turn.run.id}-browser-${this.#asked}`;
        const site = shownSite(question.site);
        const event: Extract<AgentEvent, { kind: `permission` }> = {
            kind: `permission`,
            requestId,
            toolName: `Browser`,
            title,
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

/** A conversation's consent, asked in whichever of its turns runs when a call comes. */
export const askedIn = (consent: Consent, turn: () => AskingTurn): Leave => ({
    covers: (look, site, need) => consent.covers(look, site, need),
    readable: (look, tab) => consent.readable(look, tab),
    showed: (tab) => consent.showed(tab),
    read: (look, tab) => consent.read(turn(), look, tab),
    ask: (_look, question) => consent.ask(turn(), question),
});
