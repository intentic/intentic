import { z } from "zod";

/* WHAT AN INPUT CAME IN AS (2026-12-24): the short list of values a door writes on everything it takes from outside (the
   account that opened the pull request, the address a mail came from), which an agent can flag and a block then compares
   (schemas/blocks.ts). Rules for whoever writes one:

   - It belongs to a service, not to a door: `github.account` is one name on an issue, a pull request, a comment, a CI run
     and a signed webhook, so one block covers them all.
   - It is what the service vouches for, by its permanent id where it has one: a login can be renamed and taken by
     somebody else, so the account's number is the `value` and the login only `shown`.
   - What a sender can forge has a name of its own (`mail.claimed-address` beside `mail.address`), so spam sent in a
     colleague's name never blocks the colleague.
   - What is not known is left out, never stood in for: an item with a deleted author has no account, and the host it is on
     in that place would make one block stop everybody. */

// How much one value covers, which decides how far an agent's own flag on it goes. one: a single sender or a single item.
// shared: many senders may stand behind it (a mail domain, a network). place: where it arrived (a repository, a channel),
// which only narrows another.
export const PARAMETER_SIZES = ["one", "shared", "place"] as const;
export const ParameterSizeSchema = z.enum(PARAMETER_SIZES);
export type ParameterSize = z.infer<typeof ParameterSizeSchema>;

export const PARAMETER_NAME = /^[a-z0-9][a-z0-9-]*(?:\.[a-z0-9][a-z0-9-]*)+$/u;

export const ParameterRefSchema = z.object({
    name: z.string().regex(PARAMETER_NAME).max(120).describe("What it is, by the service it belongs to: `github.account`, `mail.domain`."),
    value: z.string().min(1).max(400).describe("The value itself, compared exactly: an account's number, an address, a domain."),
});
export type ParameterRef = z.infer<typeof ParameterRefSchema>;

export const InputParameterSchema = ParameterRefSchema.extend({
    what: z.string().min(1).max(80).describe('What kind of thing it is, in words: "GitHub account".'),
    shown: z.string().max(200).optional().describe("How a person knows it, where the value is not that: an account's login. Never compared."),
    size: ParameterSizeSchema.describe("one: a single sender or item. shared: many senders may stand behind it. place: where it arrived."),
    trusted: z
        .string()
        .min(1)
        .max(200)
        .optional()
        .describe("Why the service says whoever this is works here, such as writing to the repository. An agent's block never holds them."),
});
export type InputParameter = z.infer<typeof InputParameterSchema>;

// What one input may carry: enough for a thread of commenters, bounded because a stranger fills it.
export const PARAMETERS_MOST = 60;
export const InputParametersSchema = z.array(InputParameterSchema).max(PARAMETERS_MOST);

export const sameParameter = (left: ParameterRef, right: ParameterRef): boolean => left.name === right.name && left.value === right.value;

/** The service a parameter belongs to: everything before its last dot (`github` of `github.account`). */
export const serviceOf = (name: string): string => name.slice(0, name.lastIndexOf("."));

/** One of each, first come first kept, and no more than an input may carry. */
export const distinctParameters = (parameters: readonly InputParameter[]): InputParameter[] =>
    parameters.filter((each, at) => parameters.findIndex((other) => sameParameter(each, other)) === at).slice(0, PARAMETERS_MOST);

const clip = (text: string, most: number): string => (text.length <= most ? text : text.slice(0, most));

export interface SenderFacts {
    readonly id: string;
    readonly shown?: string | undefined;
    readonly trusted?: string | undefined;
}

const parameter = (name: string, what: string, size: ParameterSize, { id, shown, trusted }: SenderFacts): InputParameter => ({
    name,
    value: clip(id, 400),
    what,
    ...(shown === undefined || shown === "" || shown === id ? {} : { shown: clip(shown, 200) }),
    size,
    ...(trusted === undefined ? {} : { trusted: clip(trusted, 200) }),
});

const FORGE_WORDS = { github: "GitHub", gitlab: "GitLab" } as const;
export type ForgeHost = keyof typeof FORGE_WORDS;

/** An account on GitHub or GitLab, by its number. */
export const forgeAccount = (host: ForgeHost, account: SenderFacts): InputParameter => parameter(`${host}.account`, `${FORGE_WORDS[host]} account`, "one", account);

/** Whose fork a pull request's branch or a run's commit came from, by the account's number. */
export const forgeForkOwner = (host: ForgeHost, owner: SenderFacts): InputParameter =>
    parameter(`${host}.fork-owner`, `${FORGE_WORDS[host]} fork owner`, "one", owner);

/** The fork a merge request's branch is on, by the project's number: GitLab names no owner beside it. */
export const gitlabFork = (projectId: number): InputParameter => parameter("gitlab.fork", "GitLab fork", "one", { id: String(projectId) });

/** The repository something arrived on. */
export const forgeRepository = (host: ForgeHost, project: string): InputParameter =>
    parameter(`${host}.repository`, `${FORGE_WORDS[host]} repository`, "place", { id: project });

/** A sender on a source whose listener promises that `author.id` is an identity the service vouches for. */
export const listenerSender = (provider: string, label: string, sender: SenderFacts): InputParameter =>
    parameter(`${provider}.sender`, `${label} sender`, "one", sender);

/** The channel, room or folder a message was posted in. */
export const listenerPlace = (provider: string, label: string, channelId: string): InputParameter =>
    parameter(`${provider}.channel`, `${label} channel`, "place", { id: channelId });

// Domains anybody can have an address at, so one of them says nothing of who sent it and is never a value to block.
const OPEN_MAIL_DOMAINS: ReadonlySet<string> = new Set([
    "aol.com", "duck.com", "fastmail.com", "free.fr", "gmail.com", "gmx.com", "gmx.de", "gmx.net", "googlemail.com", "hey.com", "hotmail.com",
    "icloud.com", "interia.pl", "libero.it", "live.com", "mac.com", "mail.com", "mail.ru", "me.com", "msn.com", "o2.pl", "onet.pl", "orange.fr",
    "outlook.com", "pm.me", "proton.me", "protonmail.com", "qq.com", "163.com", "t-online.de", "tuta.com", "web.de", "wp.pl", "yahoo.com",
    "yandex.ru", "ymail.com", "zoho.com",
]);

/** The address a mail came from, and its domain. `verified` is the receiving server's word that the address was not
 *  forged; without it both go under names of their own, which a verified mail never carries. */
export const mailSender = (from: { readonly address: string; readonly name?: string | undefined; readonly verified: boolean }): InputParameter[] => {
    const address = from.address.trim().toLowerCase();
    const at = address.lastIndexOf("@");
    if (at < 1 || at === address.length - 1) {
        return [];
    }
    const domain = address.slice(at + 1);
    const claimed = from.verified ? "" : "claimed-";
    const words = from.verified ? "" : " (not verified)";
    return [
        parameter(`mail.${claimed}address`, `Mail address${words}`, "one", { id: address, shown: from.name === undefined || from.name === "" ? undefined : `${from.name} <${address}>` }),
        ...(OPEN_MAIL_DOMAINS.has(domain) ? [] : [parameter(`mail.${claimed}domain`, `Mail domain${words}`, "shared", { id: domain })]),
    ];
};

/** Somebody writing in a site's visitor chat, by the browser's own thread: a new thread is a new visitor. */
export const chatVisitor = (visitor: SenderFacts): InputParameter => parameter("webchat.visitor", "Visitor", "one", visitor);

/** A contact, as the Contacts page has it: another sandbox, or a person's own route on one. */
export const sandboxContact = (contact: SenderFacts): InputParameter => parameter("s2s.contact", "Contact", "one", contact);

/** One problem PostHog found, by the id it keeps while it recurs. Whatever a stranger sent to make it is behind it. */
export const posthogFinding = (finding: SenderFacts): InputParameter => parameter("posthog.finding", "PostHog finding", "one", finding);

/** A network an anonymous caller came from, as the keyed hash its door made of the address: never the address itself. */
export const callerNetwork = (hash: string): InputParameter => parameter("web.network", "Network", "shared", { id: hash, shown: `network ${hash.slice(0, 6)}` });
