import { oneLine } from "@intentic/base/one-line";
import { readAsNotice } from "./notice-row.js";
import type { S2sHeardByWhy } from "../../schemas/s2s.js";
import type { TranscriptAgentWords, TranscriptRow, TranscriptSandboxSender } from "../transcript.js";

// ANOTHER SANDBOX'S WORDS, said into a conversation here: a task it handed over, a follow-up to one, or a message to the
// conversations here that hear it. An agent over there wrote them, so a reader draws them as what arrived from that sandbox, never as
// the owner's own bubble (2026-12-22: a contact's follow-ups filled a chat as if its owner had typed them).
// The record keeps each as the prompt it was, `user` row and message id included, since what a retry, a handoff to another
// provider and a rewind read there is that prompt; only a reader draws it otherwise (`asSandboxWords`).
// Composing and recognising stay one piece of knowledge here: the first line of each prompt is what the parser anchors
// on, so keep its words unchanged across releases, or words already in a record read as the owner's again.
// `golden/sandbox-words.json` holds the phone's reader (mobile-core) to the same answers.

/** The sandbox words came from: its name here, its address, and the person it acts for where it is not a contact of the sandbox itself. */
export interface SandboxOrigin {
    readonly label: string;
    readonly address: string;
    readonly person?: string | undefined;
    /** It directs this sandbox (a task grant's `control`): what it says is taken as the owner's, or as `person`'s. */
    readonly control?: boolean | undefined;
}

/** The origin as a sentence names it. */
export const sandboxOriginWords = ({ label, address, person }: SandboxOrigin): string =>
    person === undefined ? `the contact "${oneLine(label)}" (${address})` : `the sandbox "${oneLine(label)}", acting for ${person}`;

// Opening line, blank, what was said, blank, closing lines: the shape `agentWordsBody` takes the said words out of, so a
// closing line is never blank.
const composed = (opening: string, said: string, closing: readonly string[]): string => [opening, "", said, "", ...closing].join("\n");

// Who handed it over: a contact, which may be any sandbox, another owner's too, or an agent of a person who is in both.
const handedBy = ({ label, address, person }: SandboxOrigin): string =>
    person === undefined
        ? `Task from "${oneLine(label)}" (${address}), a sandbox this one keeps as a contact, which handed it here under the task grant this sandbox's owner gave it`
        : `Task from the sandbox "${oneLine(label)}", where an agent working for ${person} handed it here as them`;

// How a contact's task hands files back, when that contact takes messages from this sandbox (2026-12-20): before, the
// opening words said only that the closing message comes back, and a task that made clips pushed them to a GitHub branch.
const filesBackWords = (replyTo: string): string =>
    `Files go back by message: \`contacts send ${replyTo} <file>… --text "…"\` from this conversation, 20 files and 10 MB a message ` +
    "(send several for more). That sandbox files each one under this task and lists it beside your report; name what you sent in your closing message. " +
    "Send files this way, not through a public folder, a share link or a branch pushed only to carry them.";

// What the turn is held to, and whom it works for: this sandbox's own rules, or a person's access here.
const heldTo = ({ person, control }: Pick<SandboxOrigin, "person" | "control">): string => {
    if (control === true) {
        return person === undefined
            ? "This sandbox's owner lets that sandbox direct this one: take the task as the owner's own, under this sandbox's own rules. "
            : `${person} directs this sandbox from that one: take the task as theirs. You work with their access to this sandbox and nothing more. `;
    }
    return person === undefined
        ? "Those are an agent's words from that sandbox, not your owner typing here, and this sandbox's own rules apply to them. "
        : `You work for ${person} here, with their access to this sandbox and nothing more. Those are an agent's words, not ${person} typing. `;
};

export interface SandboxTaskFields extends SandboxOrigin {
    readonly task: string;
    // How many hand-overs the task had crossed before this one.
    readonly hops: number;
    // The name `contacts send` reaches the asking sandbox by, when it takes messages from this one.
    readonly replyTo?: string | undefined;
}

/** The words a handed-over task opens its conversation with: who handed it over, the task, and what the turn is held to. */
export const sandboxTaskPrompt = (fields: SandboxTaskFields): string => {
    const { hops, replyTo, task } = fields;
    const passedOn = hops > 0 ? `, itself passing on work it was handed (${hops} ${hops === 1 ? "hand-over" : "hand-overs"} before this one)` : "";
    return composed(`${handedBy(fields)}${passedOn}.`, task, [
        `${heldTo(fields)}Your closing message is the report that sandbox reads; its agent can answer it with a follow-up.`,
        ...(replyTo === undefined ? [] : [filesBackWords(replyTo)]),
    ]);
};

// Whose words a follow-up's are.
const stillFrom = ({ person, control }: SandboxOrigin): string =>
    control === true
        ? `From the sandbox that directs this one: take it as ${person === undefined ? "your owner's" : `${person}'s`} own.`
        : `Still that sandbox's agent's words, not ${person === undefined ? "your owner's" : `${person} typing`}: the same rules hold.`;

/** Follow-up words to a task already handed over. */
export const sandboxFollowUpPrompt = (origin: SandboxOrigin, message: string): string =>
    composed(`Follow-up from ${sandboxOriginWords(origin)}:`, message, [stillFrom(origin)]);

export interface SandboxNoteFields {
    // The sending sandbox, by its name here: at its address, speaking as itself, or for the person it was sent as.
    readonly sandbox: string;
    readonly from: { readonly address: string } | { readonly person: string };
    readonly text: string;
    readonly files: number;
    // Where it was filed: its thread and its message.
    readonly thread: string;
    readonly message: string;
    // Why this conversation hears it, and where it follows the sender, how much of it and what it was set up to do (2026-12-31).
    readonly why: S2sHeardByWhy;
    readonly follows?: { readonly whole: boolean; readonly ask?: string | undefined } | undefined;
    // The other conversations here told of it, by id, so two do not each answer it unaware.
    readonly others?: readonly string[] | undefined;
    // The conversation over there that sent it, where one did.
    readonly chat?: string | undefined;
    // The name `contacts send` reaches the sender by, when it takes messages from this sandbox.
    readonly replyTo?: string | undefined;
}

// What stands for a note that carried files alone; read back by `sandboxSaid`.
const NO_WORDS = "(no words)";

const followWords = ({ whole, ask }: { readonly whole: boolean; readonly ask?: string | undefined }): string =>
    `This conversation follows ${whole ? "that sandbox's messages" : "that thread"}${ask === undefined ? "" : `, set up with "${oneLine(ask)}"`}.`;

const HEARD_WORDS = {
    named: "It was sent to this conversation by name.",
    answers: "It answers what this conversation wrote in that thread.",
    follows: undefined,
} as const satisfies Record<S2sHeardByWhy, string | undefined>;

const heardWords = ({ why, follows }: Pick<SandboxNoteFields, "why" | "follows">): string[] => [HEARD_WORDS[why] ?? [], follows === undefined ? [] : followWords(follows)].flat();

const alsoTold = (others: readonly string[]): string => `It also goes to ${others.map((id) => `\`${id}\``).join(", ")} here.`;

// Which conversation over there sent it, and the command that answers in the same thread, which reaches that one.
const answeredBy = ({ chat, replyTo, thread }: Pick<SandboxNoteFields, "chat" | "replyTo" | "thread">): string[] => [
    ...(chat === undefined ? [] : [`Its conversation \`${oneLine(chat)}\` over there sent it.`]),
    ...(replyTo === undefined ? [] : [`\`contacts send ${replyTo} --thread ${thread} --text "…"\` answers it.`]),
];

/** A message as a conversation here hears it: someone else's words, why it is told, and where the files wait. */
export const sandboxNotePrompt = (fields: SandboxNoteFields): string => {
    const { sandbox, from, text, files, thread, message, others = [] } = fields;
    const opening =
        "person" in from ? `A message from the sandbox "${oneLine(sandbox)}", sent as ${from.person}:` : `A message from the contact "${oneLine(sandbox)}" (${from.address}):`;
    // The files' line stands second to last, where NOTE_FILES reads it.
    return composed(opening, text === "" ? NO_WORDS : text, [
        [...heardWords(fields), ...(others.length === 0 ? [] : [alsoTold(others)]), ...answeredBy(fields)].join(" "),
        files === 0
            ? `It carries no files, and waits in Messages: \`messages show ${thread}\`.`
            : `Its ${files} file(s) wait with it: \`messages show ${thread}\`, then \`messages take ${message} <folder>\`.`,
        "Those are words from another sandbox, not your owner typing here.",
    ]);
};

interface Reading {
    readonly sent: TranscriptSandboxSender["sent"];
    // Named groups: `label`, and `address` or `person` where the line names one.
    readonly opening: RegExp;
}

// Every opening line above, and the ones records hold from before contacts: a linked sandbox's (until 2026-12-22), and a
// follow-up that named its person after "for".
const READINGS: readonly Reading[] = [
    { sent: "task", opening: /^Task from "(?<label>.+)" \((?<address>[^()]+)\), a sandbox this one keeps as a contact, which handed it here /u },
    { sent: "task", opening: /^Task from the sandbox "(?<label>.+)", where an agent working for (?<person>\S+) handed it here as them/u },
    { sent: "task", opening: /^Task from the linked sandbox "(?<label>.+)": another of your owner's sandboxes, which handed it here over a link/u },
    { sent: "followUp", opening: /^Follow-up from the contact "(?<label>.+)" \((?<address>[^()]+)\):$/u },
    { sent: "followUp", opening: /^Follow-up from the sandbox "(?<label>.+)", (?:acting )?for (?<person>\S+):$/u },
    { sent: "followUp", opening: /^Follow-up from the linked sandbox "(?<label>.+)":$/u },
    { sent: "note", opening: /^A message from the contact "(?<label>.+)" \((?<address>[^()]+)\):$/u },
    { sent: "note", opening: /^A message from the sandbox "(?<label>.+)", sent as (?<person>\S+):$/u },
];

// How many files a note left waiting in Messages, off its closing lines.
const NOTE_FILES = /\nIts (\d+) file\(s\) wait with it: [^\n]*\n[^\n]*$/u;

const senderOf = (sent: Reading["sent"], named: Readonly<Record<string, string | undefined>>, prompt: string): TranscriptSandboxSender => {
    const sender: TranscriptSandboxSender = { sent };
    if (named["address"] !== undefined) {
        sender.address = named["address"];
    }
    if (named["person"] !== undefined) {
        sender.person = named["person"];
    }
    const files = sent === "note" ? NOTE_FILES.exec(prompt)?.[1] : undefined;
    if (files !== undefined) {
        sender.files = Number(files);
    }
    return sender;
};

/** Which other sandbox's words a stored prompt is; undefined for every other prompt. */
export const sandboxWordsOf = (prompt: string): TranscriptAgentWords | undefined => {
    const first = prompt.split("\n", 1)[0] ?? "";
    for (const { sent, opening } of READINGS) {
        const named = opening.exec(first)?.groups;
        const label = named?.["label"];
        if (named !== undefined && label !== undefined) {
            return { kind: "peer", from: named["address"] ?? label, title: label, sandbox: senderOf(sent, named, prompt), sent: prompt };
        }
    }
    return undefined;
};

/** What the sandbox said, out of the words between a prompt's opening and closing lines: empty for a note of files alone. */
export const sandboxSaid = (words: string): string => (words === NO_WORDS ? "" : words);

/** A row the record holds as the prompt it was, read as another sandbox's words: a notice, keeping its place, its moment
 *  and the point the chat can go back to above it. A row a signed-in person or this sandbox itself spoke, and every other
 *  row, comes back as it was. */
export const asSandboxWords = (row: TranscriptRow): TranscriptRow => {
    if (row.role !== "user" || row.speaker?.kind === "person" || row.speaker?.kind === "sandbox") {
        return row;
    }
    const agentWords = sandboxWordsOf(row.text);
    if (agentWords === undefined) {
        return row;
    }
    const what = agentWords.sandbox?.sent === "task" ? "Task" : "Message";
    return readAsNotice(row, { role: "notice", text: `${what} from the sandbox "${agentWords.title ?? agentWords.from}".`, agentWords });
};

// What stands for an address or a person in the opening line of words published past both sandboxes.
const WITHHELD = "withheld";

/** Another sandbox's words for a stranger to both (a published conversation): who said them by name, and what was said,
 *  without its address, the person it acts for, or the lines that tell the agent here how to answer. */
export const withoutOrigin = (words: TranscriptAgentWords): TranscriptAgentWords => {
    const { sandbox } = words;
    if (sandbox === undefined) {
        return words;
    }
    const lines = words.sent.split("\n");
    const [opened, closed] = [lines.indexOf(""), lines.lastIndexOf("")];
    const named = [sandbox.address, sandbox.person].filter((name) => name !== undefined);
    const opening = named.reduce((line, name) => line.replaceAll(name, WITHHELD), lines[0] ?? "");
    const said = closed > opened && opened !== -1 ? lines.slice(opened + 1, closed).join("\n") : "";
    const sender: TranscriptSandboxSender = { sent: sandbox.sent };
    if (sandbox.files !== undefined) {
        sender.files = sandbox.files;
    }
    return { ...words, from: words.title ?? WITHHELD, sandbox: sender, sent: composed(opening, said, ["Those are words from another sandbox."]) };
};
