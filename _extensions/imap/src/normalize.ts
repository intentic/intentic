import { type ListenerMessage, type MailHeader, type MailReceiver, receivedFrom } from "@intentic/connector-runtime";

// Pure mapping from IMAP events to the daemon's normalized ListenerMessage: provider imap, type message/flags/expunge,
// channelId is the watched mailbox. Structural input slices, not imapflow's types, keep this module pure and testable.

export interface MailAddress {
    readonly name?: string | undefined;
    readonly address?: string | undefined;
}

export interface MailEnvelope {
    readonly subject?: string | undefined;
    readonly messageId?: string | undefined;
    readonly from?: readonly MailAddress[] | undefined;
    readonly to?: readonly MailAddress[] | undefined;
    readonly cc?: readonly MailAddress[] | undefined;
}

export interface MailPart {
    readonly type: string;
    readonly size?: number | undefined;
    readonly disposition?: string | undefined;
    readonly dispositionParameters?: Record<string, string> | undefined;
    readonly parameters?: Record<string, string> | undefined;
    readonly childNodes?: readonly MailPart[] | undefined;
}

// Bounded excerpt; the agent fetches the full message over the imap skill (by extra.uid) for more.
const EXCERPT_MAX = 4096;
const excerptOf = (text: string): string => {
    const trimmed = text.trim();
    return trimmed.length <= EXCERPT_MAX ? trimmed : `${trimmed.slice(0, EXCERPT_MAX)}…`;
};

// Crude dependency-free text of an HTML-only message (mailparser only derives text when a text part exists); strips
// tags/style/script and collapses whitespace. Triage quality, not fidelity. A stranger writes this HTML, so no pattern
// may rescan what it already read: an unclosed style or script runs to the end, as in a browser, and a tag ends at `<`.
export const htmlText = (html: string): string =>
    html
        .replace(/<style(?=[\t\n\f\r />])[^<>]*>[\s\S]*?(?:<\/style(?=[\t\n\f\r />])[^<>]*>|$)/gi, " ")
        .replace(/<script(?=[\t\n\f\r />])[^<>]*>[\s\S]*?(?:<\/script(?=[\t\n\f\r />])[^<>]*>|$)/gi, " ")
        .replace(/<[^<>]+>/g, " ")
        .replace(/&nbsp;/gi, " ")
        .replace(/\s+/g, " ")
        .trim();

export interface MailAttachment {
    readonly filename: string;
    readonly contentType: string;
    readonly size?: number;
}

// Attachments come from the untruncated BODYSTRUCTURE, not the size-capped source, so a partially-fetched message still
// lists them. Inline named parts count; unnamed body parts don't.
export const attachmentsOf = (part: MailPart): MailAttachment[] => {
    if (part.childNodes !== undefined) {
        return part.childNodes.flatMap(attachmentsOf);
    }
    const filename = part.dispositionParameters?.["filename"] ?? part.parameters?.["name"];
    if (part.disposition?.toLowerCase() !== "attachment" && filename === undefined) {
        return [];
    }
    return [{ filename: filename ?? "unnamed", contentType: part.type, ...(part.size !== undefined ? { size: part.size } : {}) }];
};

export interface MailMessageInput {
    readonly capabilityId: string;
    readonly username: string;
    readonly mailbox: string;
    readonly uidValidity: string;
    readonly uid: number;
    readonly envelope: MailEnvelope | undefined;
    readonly internalDate: Date | undefined;
    readonly bodyStructure: MailPart | undefined;
    readonly text: string | undefined;
    // The provider behind this mailbox and the message's own headers, topmost first: whether its From line was checked.
    readonly receiver?: MailReceiver | undefined;
    readonly headers?: readonly MailHeader[] | undefined;
}

// Who a message came in from: nobody where its From line holds no address.
const cameFrom = ({ envelope, receiver, headers = [] }: MailMessageInput): NonNullable<ListenerMessage["parameters"]> => {
    const from = envelope?.from?.[0];
    return from?.address === undefined ? [] : receivedFrom({ address: from.address, name: from.name }, receiver, headers);
};

export const mailMessage = (input: MailMessageInput): ListenerMessage => {
    const from = input.envelope?.from?.[0];
    const address = from?.address ?? "unknown";
    const subject = input.envelope?.subject ?? "(no subject)";
    const attachments = input.bodyStructure === undefined ? [] : attachmentsOf(input.bodyStructure);
    // "Addressed to me": the account address appears in To, not Cc; meaningless for host-style logins.
    const mentioned =
        input.username.includes("@") && input.envelope?.to?.some((entry) => entry.address?.toLowerCase() === input.username.toLowerCase()) === true;
    const to = (input.envelope?.to ?? []).flatMap((entry) => (entry.address === undefined ? [] : [entry.address]));
    const cc = (input.envelope?.cc ?? []).flatMap((entry) => (entry.address === undefined ? [] : [entry.address]));
    return {
        provider: "imap",
        type: "message",
        id: `${input.capabilityId}:${input.uidValidity}:${input.uid}`,
        channelId: input.mailbox,
        author: { id: address, name: from?.name === undefined || from.name === "" ? address : from.name },
        content: input.text === undefined || input.text === "" ? `Subject: ${subject}` : `Subject: ${subject}\n\n${excerptOf(input.text)}`,
        ...(mentioned ? { mentioned: true } : {}),
        timestamp: (input.internalDate ?? new Date()).toISOString(),
        parameters: cameFrom(input),
        extra: {
            capabilityId: input.capabilityId,
            uid: input.uid,
            ...(input.envelope?.messageId !== undefined ? { messageId: input.envelope.messageId } : {}),
            ...(to.length > 0 ? { to } : {}),
            ...(cc.length > 0 ? { cc } : {}),
            ...(attachments.length > 0 ? { attachments } : {}),
        },
    };
};

// Flags/expunge carry whatever the server reported; no seq-to-uid map is kept since seq numbers shift after every
// expunge, so uid is never fabricated. These events have no human author; the account stands in, and they came in as nobody.

export interface FlagsMessageInput {
    readonly capabilityId: string;
    readonly username: string;
    readonly mailbox: string;
    readonly uidValidity: string;
    readonly seq: number;
    readonly uid: number | undefined;
    readonly flags: readonly string[];
}

export const flagsMessage = (input: FlagsMessageInput): ListenerMessage => ({
    provider: "imap",
    type: "flags",
    id: `${input.capabilityId}:${input.uidValidity}:flags:${input.uid ?? `seq${input.seq}`}:${Date.now()}`,
    channelId: input.mailbox,
    author: { id: input.username, name: input.username },
    parameters: [],
    content: `Flags changed on a message in ${input.mailbox} (${input.uid === undefined ? `seq ${input.seq}` : `uid ${input.uid}`}): ${input.flags.length === 0 ? "(none)" : input.flags.join(", ")}`,
    timestamp: new Date().toISOString(),
    extra: {
        capabilityId: input.capabilityId,
        seq: input.seq,
        ...(input.uid === undefined ? {} : { uid: input.uid }),
        flags: [...input.flags],
    },
});

export interface ExpungeMessageInput {
    readonly capabilityId: string;
    readonly username: string;
    readonly mailbox: string;
    readonly uidValidity: string;
    readonly seq: number | undefined;
    readonly uid: number | undefined;
    readonly vanished: boolean;
}

export const expungeMessage = (input: ExpungeMessageInput): ListenerMessage => ({
    provider: "imap",
    type: "expunge",
    id: `${input.capabilityId}:${input.uidValidity}:expunge:${input.uid ?? `seq${input.seq ?? 0}`}:${Date.now()}`,
    channelId: input.mailbox,
    author: { id: input.username, name: input.username },
    parameters: [],
    content: `A message was removed from ${input.mailbox} (${input.uid === undefined ? `seq ${input.seq ?? "unknown"}` : `uid ${input.uid}`})`,
    timestamp: new Date().toISOString(),
    extra: {
        capabilityId: input.capabilityId,
        ...(input.seq === undefined ? {} : { seq: input.seq }),
        ...(input.uid === undefined ? {} : { uid: input.uid }),
        vanished: input.vanished,
    },
});
