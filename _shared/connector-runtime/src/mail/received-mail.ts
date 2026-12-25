import { type InputParameter, mailSender } from "@intentic/sandbox-contract/protocol/doors/input-parameters";

/* WHO SENT A MAIL, AND WHETHER ANYBODY VOUCHES FOR IT (2026-12-24). A `From` line is whatever the sender typed. A mailbox
   provider that checks it writes what it found on top of the message (`Authentication-Results`, RFC 8601), above any such
   header the sender wrote themselves; so only the topmost is read, and only from a provider known to write one on every
   mail it takes in. From any other, an address goes as claimed, under a name of its own (`mail.claimed-address`), so spam in
   a colleague's name never has their own address blocked. */

// Providers whose own header is known to stand on top: Gmail names itself in it, Exchange Online does not.
export type MailReceiver = "google" | "microsoft";

export interface MailHeader {
    readonly name: string;
    readonly value: string;
}

const RECEIVERS: readonly (readonly [RegExp, MailReceiver])[] = [
    [/^imap\.(?:gmail|googlemail)\.com$/iu, "google"],
    [/^(?:outlook\.office365\.com|imap-mail\.outlook\.com)$/iu, "microsoft"],
];

/** Which of them an IMAP server is, by its host. */
export const receiverAt = (imapHost: string): MailReceiver | undefined => RECEIVERS.find(([host]) => host.test(imapHost))?.[1];

/** A raw message's headers, topmost first, folded lines joined. */
export const mailHeadersOf = (source: Uint8Array): MailHeader[] => {
    const text = Buffer.from(source).toString("latin1");
    const end = text.search(/\r?\n\r?\n/u);
    return (end === -1 ? text : text.slice(0, end))
        .replaceAll(/\r?\n[\t ]+/gu, " ")
        .split(/\r?\n/u)
        .flatMap((line) => {
            const colon = line.indexOf(":");
            return colon < 1 ? [] : [{ name: line.slice(0, colon).trim(), value: line.slice(colon + 1).trim() }];
        });
};

const topmost = (headers: readonly MailHeader[], name: string): string | undefined => headers.find((header) => header.name.toLowerCase() === name)?.value;

// A result's methods, what the sender could have written into one (a quoted mailbox, a comment) taken out first.
// A quote nobody closed runs to the end, so no quote is scanned twice and nothing after it vouches for anybody.
const methodsOf = (results: string): string[] =>
    results
        .replaceAll(/"(?:[^"\\]|\\[^])*"?/gu, "")
        .replaceAll(/\([^()]*\)/gu, "")
        .split(";")
        .map((method) => method.trim().toLowerCase());

const property = (method: string, names: readonly string[]): string | undefined => {
    for (const name of names) {
        const found = method.match(new RegExp(`(?:^|\\s)${name.replace(".", "\\.")}=(\\S+)`, "u"))?.[1];
        if (found !== undefined) {
            return found.slice(found.lastIndexOf("@") + 1);
        }
    }
    return undefined;
};

const within = (domain: string, wider: string | undefined): boolean => wider !== undefined && (domain === wider || domain.endsWith(`.${wider}`));

// Whether one method that passed was about the domain the mail says it is from.
const vouches = (method: string, domain: string): boolean => {
    if (method.startsWith("dmarc=pass")) {
        return within(domain, property(method, ["header.from"]));
    }
    if (method.startsWith("dkim=pass")) {
        return within(domain, property(method, ["header.d", "header.i"]));
    }
    return method.startsWith("spf=pass") && property(method, ["smtp.mailfrom"]) === domain;
};

/** Whether the provider that took the mail in found the `From` address was not forged. */
export const mailVerified = (address: string, receiver: MailReceiver | undefined, headers: readonly MailHeader[]): boolean => {
    const domain = address.slice(address.lastIndexOf("@") + 1).trim().toLowerCase();
    if (receiver === undefined || domain === "") {
        return false;
    }
    // Sent inside one Microsoft 365 organisation, which Exchange says itself and takes off any mail from outside.
    if (receiver === "microsoft" && topmost(headers, "x-ms-exchange-organization-authas")?.toLowerCase() === "internal") {
        return true;
    }
    const results = topmost(headers, "authentication-results");
    if (results === undefined || (receiver === "google" && !/^mx\.google\.com\s*;/iu.test(results))) {
        return false;
    }
    return methodsOf(results).some((method) => vouches(method, domain));
};

/** What a received mail came in as (`parameters` of its listener message). */
export const receivedFrom = (from: { readonly address: string; readonly name?: string | undefined }, receiver: MailReceiver | undefined, headers: readonly MailHeader[]): InputParameter[] =>
    mailSender({ ...from, verified: mailVerified(from.address, receiver, headers) });
