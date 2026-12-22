import type { ProgramAsk } from "@intentic/sandbox-contract/events/requests";
import type { QueuedCall as ShownCall } from "@intentic/sandbox-contract/schemas/needs";
import { opt } from "../../opt.js";
import type { GuardedName, HostReading } from "../guards/host-guards.js";
import type { SecretTarget } from "../secret-access.js";
import { commandDestination, type Destination, pageDestination, SCRIPT_DESTINATION, serverDestination } from "../secret-destinations.js";

// What the host guard gate (host-guard-gate.ts) says of one use of a guarded secret, on its card, in its refusal and on
// the need a queued use raises: where it goes, the lists it meets, and the use itself. Pure.

// How much of the program the card shows, the command gate's own measure.
const SHOWN = 400;

// A window or a phone app on one of the owner's computers, or a window on the sandbox's own desktop (the typist files
// that one under the machine "desktop"), in words: where a typed value lands.
const placeOf = (target: Extract<SecretTarget, { readonly kind: "window" | "app" }>): string => {
    if (target.kind === "app") {
        return `an app on the phone attached to ${target.machine}`;
    }
    const where = target.machine === "desktop" ? "the sandbox's desktop" : target.machine;
    return `${target.program === undefined ? "a window" : `${target.program}'s window`} on ${where}`;
};

// A window and an app name no site, so a value typed into one goes where no host guard can follow: it reads like a
// script, whose destination cannot be read either, and a host-guarded secret asks.
export const destinationOf = (target: SecretTarget): Destination => {
    switch (target.kind) {
        case "page":
            return pageDestination(target.url);
        case "mcp":
            return serverDestination(target.url);
        case "program":
            return target.language === "bash" ? commandDestination(target.text) : SCRIPT_DESTINATION;
        case "window":
        case "app":
            return { certain: false, why: `it is typed into ${placeOf(target)}, which names no site its host guard could check` };
    }
};

const nounOf = (target: SecretTarget): string => {
    switch (target.kind) {
        case "page":
            return "page";
        case "mcp":
            return "call";
        case "program":
            return target.language === "bash" ? "command" : "script";
        case "window":
        case "app":
            return "typing";
    }
};

// What tells one use apart from another to the same names: the page, the program's text, or the window or app.
export const whereOf = (target: SecretTarget): string => {
    switch (target.kind) {
        case "page":
            return target.url;
        case "mcp":
            return `${target.tool}\u0000${target.url}`;
        case "program":
            return target.text;
        case "window":
            return `${target.machine}\u0000${target.program ?? ""}`;
        case "app":
            return `${target.machine}\u0000${target.serial}`;
    }
};

// "a", "a or b", "a, b or c": every host written out, since "one of 3 hosts" gives nobody anything to check.
export const either = (items: readonly string[]): string =>
    items.length <= 1 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} or ${items.at(-1) ?? ""}`;
export const both = (items: readonly string[]): string =>
    items.length <= 1 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} and ${items.at(-1) ?? ""}`;

// Each guarded secret's list, in one clause.
const listOf = (entry: GuardedName): string =>
    entry.hosts.length === 0
        ? `${entry.name}'s host guard asks before every use`
        : `${entry.name}'s host guard lets it go unasked only to ${either(entry.hosts)}`;
const listsOf = (guarded: readonly GuardedName[]): string => guarded.map(listOf).join("; ");

export type HeldReading = Exclude<HostReading, { readonly destination: "none" | "inside" }>;

// What the card and the refusal both say: the lists, then what this use does against them.
export const sentenceOf = (reading: HeldReading, target: SecretTarget): string => {
    const noun = nounOf(target);
    const them = reading.guarded.length === 1 ? "it" : "them";
    if (target.kind === "window" || target.kind === "app") {
        return `${listsOf(reading.guarded)}, and this would type ${them} into ${placeOf(target)}, which names no site to check.`;
    }
    if (reading.destination === "outside") {
        if (target.kind === "page") {
            return `${listsOf(reading.guarded)}, and this page is on ${both(reading.hosts)}.`;
        }
        // The server's tool named, since the card is the one place the person sees which call carries it.
        const what = target.kind === "mcp" ? `call to ${target.tool}` : noun;
        return `${listsOf(reading.guarded)}, and this ${what} would send ${them} to ${both(reading.hosts)}.`;
    }
    return `${listsOf(reading.guarded)}, and where this ${noun} sends ${them} cannot be read from it: ${reading.why}.`;
};

export const titleOf = (reading: HeldReading, target: SecretTarget): string => {
    const names = both(reading.guarded.map((entry) => entry.name));
    if (target.kind === "window" || target.kind === "app") {
        return `Type ${names} into ${placeOf(target)}?`;
    }
    if (reading.destination === "outside") {
        return target.kind === "page" ? `Type ${names} into a page on ${both(reading.hosts)}?` : `Send ${names} to ${both(reading.hosts)}?`;
    }
    return `Send ${names} where its host guard can't check?`;
};

// Every place `token` sits in `text`, as spans; a reference token never overlaps itself.
const occurrences = (text: string, token: string): { readonly start: number; readonly end: number }[] => {
    const found: { readonly start: number; readonly end: number }[] = [];
    for (let at = text.indexOf(token); at !== -1; at = text.indexOf(token, at + token.length)) {
        found.push({ start: at, end: at + token.length });
    }
    return found;
};

// The program the card holds, with every guarded reference marked: the part the card is about.
export const programAskOf = (target: SecretTarget, guarded: readonly GuardedName[]): ProgramAsk | undefined => {
    if (target.kind !== "program") {
        return undefined;
    }
    const text = target.text.slice(0, SHOWN);
    const spans = guarded.flatMap((entry) => occurrences(text, `{{secret:${entry.name}}}`)).toSorted((left, right) => left.start - right.start);
    return { text, language: target.language, truncated: target.text.length > SHOWN, spans };
};

// What a queued need quotes of a use: the page, the server, the program's text. A value typed into a window or an app
// has no text worth quoting.
const quotedOf = (target: SecretTarget): string | undefined =>
    target.kind === "page" || target.kind === "mcp" ? target.url : target.kind === "program" ? target.text : undefined;

// Where a use would send them, in words: the hosts, the window or app, or that its text does not show.
const placeWords = (reading: HeldReading, target: SecretTarget): string => {
    if (target.kind === "window" || target.kind === "app") {
        return placeOf(target);
    }
    if (reading.destination === "outside") {
        return target.kind === "page" ? `a page on ${both(reading.hosts)}` : both(reading.hosts);
    }
    return `somewhere this ${nounOf(target)} does not show`;
};

// The use as a queued need shows it, and as its words are built (guard/ask-words.ts).
export const sendCall = (target: SecretTarget, reading: HeldReading): ShownCall => ({
    gate: "secret-send",
    secrets: reading.guarded.map((entry) => entry.name),
    tool: target.tool,
    ...opt("text", quotedOf(target)),
    hosts: reading.destination === "outside" ? [...reading.hosts] : [],
    place: placeWords(reading, target),
});
