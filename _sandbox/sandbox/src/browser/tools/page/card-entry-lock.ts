import { z } from "zod";
import { maskCardNumbers } from "@intentic/sandbox-contract/protocol/cards/card-purchase";
import type { Page } from "playwright";
import { SCREENSHOT_VERB } from "../../cast/browser-artifacts.js";
import type { RpcMessage } from "../../../agent/tools/turn-mounts.js";

/* A PAGE A CARD WAS TYPED INTO (2026-12-21). Once type_secret types a purchase card's detail into a sandbox browser's page
 * (browser/tools/secrets-tools.ts), that browser's page holds the number, CVC and expiry in its fields until it loads
 * another document. Until then the browser tools that could read them back are refused for that browser (`lockedRefusal`):
 * a screenshot (castd's included, which the router asks first), a page script (`browser_evaluate`,
 * `browser_run_code_unsafe`), a network request's detail; and every text answer the browser gives (a snapshot, a click's
 * changes, console lines) has the typed values masked, however the page spaced them (`maskLocked`). A new document in
 * the page's main frame, or the page closing, lifts it: the payment went through, or the agent moved on.
 * Per browser owner (`web`, an account), not per tab: a tab switch does not lift it. */

// The tools refused while a page holds a card's details: each can read a field's value or the pixels showing it.
const READERS: ReadonlySet<string> = new Set([SCREENSHOT_VERB, "browser_evaluate", "browser_run_code_unsafe", "browser_network_request"]);

interface Lock {
    readonly page: Page;
    // What was typed, each as typed: masked in every text answer (the number also by its shape, maskCardNumbers).
    readonly values: Set<string>;
    readonly lift: () => void;
}

const locks = new Map<string, Lock>();

// Only text blocks are read; an image or a resource link passes as it came (network-redaction.ts reads answers alike).
const TextBlockSchema = z.looseObject({ type: z.literal("text"), text: z.string() });
const AnswerSchema = z.looseObject({ content: z.array(z.unknown()) });

/** Locks `owner`'s browser on `page`, which a card's detail `value` was just typed into. */
export const lockCardEntry = (owner: string, page: Page, value: string): void => {
    const held = locks.get(owner);
    if (held !== undefined && held.page === page) {
        held.values.add(value);
        return;
    }
    held?.lift();
    const onDocument = (): void => lift();
    const lift = (): void => {
        page.off("domcontentloaded", onDocument);
        page.off("close", onDocument);
        if (locks.get(owner)?.page === page) {
            locks.delete(owner);
        }
    };
    page.on("domcontentloaded", onDocument);
    page.on("close", onDocument);
    locks.set(owner, { page, values: new Set([value]), lift });
};

/** Whether `owner`'s browser holds a card's details now. */
export const cardEntryLocked = (owner: string): boolean => locks.has(owner);

/** Why this call is refused while `owner`'s browser holds a card's details, or undefined where it is not. */
export const lockedRefusal = (owner: string, tool: string): string | undefined =>
    locks.has(owner) && READERS.has(tool)
        ? `${tool} is refused for now: a payment card's details were typed into this browser's page, and its fields still hold them. It is allowed again once the page loads another document (the payment submitted, or browser_navigate anywhere). browser_snapshot works meanwhile, with the card's values masked.`
        : undefined;

// Each digit of a value, each allowed a space or dash after it: a number as a form spaced it. Only for values of four
// digits or more; a CVC or a month is masked where it stands whole.
const spacedPattern = (value: string): RegExp | undefined => {
    if (!/^\d{4,}$/.test(value)) {
        return undefined;
    }
    return new RegExp(`(?<!\\d)${[...value].join("[ -]?")}(?!\\d)`, "g");
};

const escaped = (value: string): string => value.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&");

// One value masked in text: spaced as a form spaces it, or whole, never inside a longer run of digits or letters.
const maskValue = (text: string, value: string): string => {
    const spaced = spacedPattern(value);
    if (spaced !== undefined) {
        return text.replace(spaced, "***");
    }
    return text.replace(new RegExp(`(?<![\\w])${escaped(value)}(?![\\w])`, "g"), "***");
};

/** `text` with every value typed into `owner`'s locked page masked, and any card-number-shaped run. Pure but for the registry. */
const maskLockedText = (owner: string, text: string): string => {
    const lock = locks.get(owner);
    if (lock === undefined) {
        return text;
    }
    let masked = maskCardNumbers(text);
    for (const value of lock.values) {
        if (value.trim() !== "") {
            masked = maskValue(masked, value);
        }
    }
    return masked;
};

/** A browser answer with its text blocks masked while `owner`'s browser holds a card's details; as it came otherwise. */
export const maskLocked = (owner: string, answer: RpcMessage): RpcMessage => {
    if (!locks.has(owner)) {
        return answer;
    }
    const parsed = AnswerSchema.safeParse(answer.result);
    if (!parsed.success) {
        return answer;
    }
    const content = parsed.data.content.map((block) => {
        const text = TextBlockSchema.safeParse(block);
        return text.success ? { ...text.data, text: maskLockedText(owner, text.data.text) } : block;
    });
    return { ...answer, result: { ...parsed.data, content } };
};

/** Lifts every lock: a test's reset. */
export const liftAllCardLocks = (): void => {
    for (const lock of locks.values()) {
        lock.lift();
    }
    locks.clear();
};
