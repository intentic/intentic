import { oneLine } from "@intentic/base/one-line";
import type { PressRoute } from "@intentic/sandbox-contract/protocol/agent-presses";
import type { AskWords } from "@intentic/sandbox-contract/schemas/queued-need";
import { z } from "zod";

/* WHAT A CARD SAYS OF AN ACTION AN AGENT ASKED FOR (manage-gate.ts), read off the action's own route: its summary is the
   question, what it was given and the first sentence of what it does are under it. Nothing here comes from the agent but its
   inputs, which are quoted, and its case, which is said to be its case; both are flattened to plain visible text first, so
   neither can hide a character or turn the line around under the person answering. */

export interface PressAsk {
    readonly route: PressRoute;
    readonly input: Readonly<Record<string, unknown>>;
    // What a conversation's id reads as to a person, where one is named.
    readonly titleOf: (id: string) => string | undefined;
    readonly why?: string | undefined;
    // What doing it now would lose for good, where that is why a person is asked: said in place of what the action does.
    readonly loses?: string | undefined;
}

const NAME_MAX = 120;

// A value as a line of the card holds it. A record of settings is named by its keys alone: an extension's can be a secret.
const said = (value: unknown, titleOf: PressAsk["titleOf"]): string => {
    if (typeof value === "string") {
        const title = titleOf(value);
        return title === undefined ? oneLine(value, NAME_MAX) : `"${oneLine(title, NAME_MAX)}"`;
    }
    if (Array.isArray(value)) {
        const items = value.map((item) => said(item, titleOf));
        return items.length <= 5 ? items.join(", ") : `${items.slice(0, 5).join(", ")} and ${items.length - 5} more`;
    }
    return typeof value === "object" && value !== null ? Object.keys(value).map((key) => oneLine(key, NAME_MAX)).join(", ") : String(value);
};

const SetItemsSchema = z.object({ items: z.array(z.object({ useCase: z.string(), item: z.string(), rule: z.string() })) });

// Several guardrail answers at once, by use case and answer: "devices.commands to allow: rog, marta".
const guardrailFacts = (input: PressAsk["input"]): string | undefined => {
    const parsed = SetItemsSchema.safeParse(input);
    if (!parsed.success) {
        return undefined;
    }
    const groups = Map.groupBy(parsed.data.items, ({ useCase, rule }) => `${useCase} to ${rule}`);
    return [...groups].map(([set, items]) => `${set}: ${items.map(({ item }) => oneLine(item, NAME_MAX)).join(", ")}`).join("; ");
};

const factsOf = ({ route, input, titleOf }: PressAsk): string =>
    route.name === "guardrails.setItems"
        ? (guardrailFacts(input) ?? "")
        : Object.entries(input)
              .map(([name, value]) => (name === "id" || name === "ids" ? said(value, titleOf) : `${name}: ${said(value, titleOf)}`))
              .join(" · ");

const sentence = (text: string): string => (/[.!?…]$/.test(text) ? text : `${text}.`);
const firstSentence = (text: string): string => /^.*?[.!?](?=\s|$)/s.exec(text)?.[0] ?? text;

/** The card's question and what is under it. Pure. */
export const pressCard = (ask: PressAsk): { readonly title: string; readonly description: string } => {
    const facts = factsOf(ask);
    return {
        title: `${ask.route.summary}?`,
        description: [facts === "" ? "" : sentence(facts), ask.loses ?? firstSentence(ask.route.description), ask.why === undefined ? "" : `The agent's case: ${oneLine(ask.why)}`].filter((part) => part !== "").join(" "),
    };
};

// One input as the shell takes it, quoted where it has to be; a record is named by its keys, as on the card.
const argument = ([name, value]: readonly [string, unknown]): string => {
    const text = typeof value === "string" ? value : typeof value === "object" && value !== null && !Array.isArray(value) ? `{${Object.keys(value).join(",")}}` : JSON.stringify(value);
    return /^[\w./:@-]+$/.test(text) ? `${name}=${text}` : `${name}='${text.replaceAll("'", String.raw`'\''`)}'`;
};

/** The `manage` command the agent ran, for a card and for the words that wake it. Pure. */
export const pressCall = (route: Pick<PressRoute, "name">, input: PressAsk["input"]): string => ["manage", route.name, ...Object.entries(input).map(argument)].join(" ");

/** What the gate says of one action for every way it can come out (guard/ask-words.ts). Pure. */
export const pressWords = (route: Pick<PressRoute, "name" | "summary">, input: PressAsk["input"]): AskWords => ({
    doing: `\`${route.name}\` (${route.summary.charAt(0).toLowerCase()}${route.summary.slice(1)})`,
    call: pressCall(route, input),
    notYet: "It has not been done yet",
    again: "Run exactly the same `manage` command again now, with the same inputs.",
    declinedSo: "it was not done",
    another: "do the same thing another way",
});
