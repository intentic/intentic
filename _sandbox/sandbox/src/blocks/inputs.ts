import { createHash } from "node:crypto";
import { distinctParameters, type InputParameter, listenerPlace, listenerSender } from "@intentic/sandbox-contract/protocol/doors/input-parameters";
import { type ListenerMessage, ListenerMessageSchema } from "@intentic/sandbox-contract/protocol/doors/listener-protocol";
import { jsonOf } from "@intentic/sandbox-contract/schemas/device-backups";
import type { DeclaredListener } from "../automations/fire/wake-source.js";
import { opt } from "../opt.js";
import type { ArrivingInput } from "./inputs-store.js";

/* A MESSAGE READ AS AN INPUT (2026-12-24): what it came in as, and the words of blocked people taken out of what an agent
   would be given. A source that says its own `parameters` is believed over the reading here, since it knows what its
   service vouches for. */

// The name an input is recorded under. The sender is in it: an id a sender chooses (a mail's Message-ID) must not let one
// write over what another came in as.
const inputIdOf = (source: string, id: string, parameters: readonly InputParameter[]): string => {
    const who = parameters.filter(({ size }) => size === "one").map(({ name, value }) => `${name}\n${value}`);
    return `${source}:${id}:${createHash("sha256").update(who.join("\n")).digest("hex").slice(0, 8)}`;
};
// Whether a message is the one an input id was made of, by the source and the id alone.
const isInput = (inputId: string, { provider, id }: Pick<ListenerMessage, "provider" | "id">): boolean => inputId.slice(0, inputId.lastIndexOf(":")) === `${provider}:${id}`;

const senderOf = (provider: string, declared: DeclaredListener | undefined, author: { readonly id: string; readonly name: string }): InputParameter[] =>
    declared?.vouchesSender === true && author.id !== "" ? [listenerSender(provider, declared.label, { id: author.id, shown: author.name })] : [];

/** What a message came in as: what its source says, else its sender where the source vouches for one, in its channel. */
export const messageParameters = (message: ListenerMessage, declared: DeclaredListener | undefined): InputParameter[] => {
    if (message.parameters !== undefined) {
        return distinctParameters(message.parameters);
    }
    const sender = senderOf(message.provider, declared, message.author);
    return sender.length === 0 || message.channelId === "" ? sender : [...sender, listenerPlace(message.provider, declared?.label ?? message.provider, message.channelId)];
};

/** Whoever wrote one earlier message of the channel, none for one of our own. */
export const historyAuthor = (provider: string, declared: DeclaredListener | undefined, entry: NonNullable<ListenerMessage["history"]>[number]): InputParameter | undefined =>
    entry.self === true ? undefined : senderOf(provider, declared, entry.author)[0];

/** The message as the record of inputs keeps it. */
export const messageInput = (message: ListenerMessage, title: string, declared: DeclaredListener | undefined, at: number): ArrivingInput => {
    const parameters = messageParameters(message, declared);
    const others = distinctParameters([...(message.others ?? []), ...(message.history ?? []).flatMap((entry) => historyAuthor(message.provider, declared, entry) ?? [])]);
    return {
        id: inputIdOf(message.provider, message.id, parameters),
        at,
        source: message.provider,
        title,
        ...opt("item", message.item?.id),
        ...opt("url", message.item?.url),
        parameters,
        ...opt("others", others.length === 0 ? undefined : others),
        message,
    };
};

/** An input that is no listener message: a webhook's call, a problem an extension found. */
export const otherInput = (input: Omit<ArrivingInput, "id" | "message" | "stoppedBy" | "parameters"> & { readonly id: string; readonly parameters: readonly InputParameter[] }): ArrivingInput => ({
    ...input,
    parameters: distinctParameters(input.parameters),
    id: inputIdOf(input.source, input.id, input.parameters),
});

/** The line a woken agent reads of a message, in the order its source wrote it, without what only the daemon compares. */
export const messageLine = (message: ListenerMessage): string =>
    JSON.stringify({ ...message, channelAliases: undefined, parameters: undefined, others: undefined, item: undefined, author: { ...message.author, aliases: undefined } });

/** The newest first; of two in one millisecond, the one written later. */
export const newestFirst = <T extends { readonly at: number }>(written: readonly T[]): T[] => written.toReversed().toSorted((left, right) => right.at - left.at);

/** A batch's lines without the messages of these inputs, and those messages. */
export const withoutInputs = (payload: string, left: ReadonlySet<string>): { readonly payload: string; readonly taken: ReadonlyMap<string, ListenerMessage> } => {
    const taken = new Map<string, ListenerMessage>();
    const kept = payload.split("\n").filter((line) => {
        const message = jsonOf(line, ListenerMessageSchema);
        const input = message === undefined ? undefined : [...left].find((id) => isInput(id, message));
        if (message !== undefined && input !== undefined) {
            taken.set(input, message);
        }
        return input === undefined;
    });
    return { payload: kept.join("\n"), taken };
};
