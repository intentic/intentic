import type { Capability } from "@intentic/sandbox-contract/schemas/capabilities";
import { z } from "zod";
import type { RpcMessage } from "../../agent/tools/turn-mounts.js";
import { opt } from "../../opt.js";
import { APP_TOOLS, type AppAttachment, INERT_ATTACHMENT } from "./apps/app-attach.js";
import type { McpToolSchema } from "./browser-router.js";

/* WHICH SIGNED-IN ACCOUNT A PAGE BELONGS TO.

   A turn holding the `x` account has three browsers it could point at x.com: the `browser` server with `account: "x"`,
   signed in; the `web` browser, signed into nothing; and the owner's own browser, behind a person's click. Only the
   first is right, and a weak model picks by name. 2026-10-25: one run navigated `web` to x.com, met the login wall,
   concluded the account was signed out, and asked the owner's Brave for x.com at 22:00; another went to the owner's
   browser straight from a roster that said `x · signed in`. The two wrong doors answer with the right one instead, and
   this is what they ask. */

// A page's host as accounts are matched on it: lowercased, `www.` dropped, a bare host read as https.
export const bareHost = (address: string): string | undefined => {
    try {
        const host = new URL(address.includes("://") ? address : `https://${address}`).hostname.toLowerCase();
        return host === "" ? undefined : host.replace(/^www\./, "");
    } catch {
        // an address that does not parse names no host, and naming a host is all this is asked.
        return undefined;
    }
};

// Each granted browser account to the hosts its sign-in and home pages are on, in the order granted: what the
// credential-free browser reads to name an account's own browser for a site it signs in on (coveredHostsOf).
export const accountSitesOf = async (
    granted: readonly Capability[],
    signInUrls: (capability: Capability) => Promise<readonly string[]>,
): Promise<Record<string, string[]>> => {
    const browserCaps = granted.filter((entry) => entry.kind === "browser");
    const resolved = await Promise.all(
        browserCaps.map(async (capability) => {
            // Started inside the chain, so a lookup that throws before it returns is caught the same way.
            const urls = await Promise.resolve(capability)
                .then(signInUrls)
                // a card whose extension is gone names no site, and a host it cannot name steers nothing.
                .catch(() => []);
            const hosts = [...new Set(urls.map(bareHost).filter((host): host is string => host !== undefined))];
            return [capability.id, hosts] as const;
        }),
    );
    const sites = new Map<string, string[]>();
    for (const [id, hosts] of resolved) {
        if (hosts.length > 0) {
            sites.set(id, hosts);
        }
    }
    return Object.fromEntries(sites);
};

// Host to account id, from accountSitesOf's lists. The first account to claim a host keeps it, so two accounts on one
// site name the one listed first, which is still a signed-in door.
export const coveredHostsOf = (sites: Readonly<Record<string, readonly string[]>>): Record<string, string> => {
    const hosts = new Map<string, string>();
    for (const [account, own] of Object.entries(sites)) {
        for (const host of own) {
            if (!hosts.has(host)) {
                hosts.set(host, account);
            }
        }
    }
    return Object.fromEntries(hosts);
};

// Each granted account's site, host to account id: the hosts its sign-in and home pages are on.
export const accountHostsOf = async (
    granted: readonly Capability[],
    signInUrls: (capability: Capability) => Promise<readonly string[]>,
): Promise<Record<string, string>> => coveredHostsOf(await accountSitesOf(granted, signInUrls));

// The account whose site this page is on: the host itself, or a subdomain of one (mobile.x.com is x.com's).
export const accountCovering = (
    hosts: Readonly<Record<string, string>>,
    address: string,
): { readonly account: string; readonly host: string } | undefined => {
    const host = bareHost(address);
    if (host === undefined) {
        return undefined;
    }
    const site = Object.entries(hosts).find(([known]) => host === known || host.endsWith(`.${known}`));
    return site === undefined ? undefined : { account: site[1], host: site[0] };
};

// The one sentence both wrong doors answer with: where the page should be opened, in the words every runtime's tool
// list can be matched against (the server, the tool, and the spelling most loops show).
export const signedInDoor = (account: string, host: string): string =>
    `${host} is signed in as the sandbox account \`${account}\`, which this turn holds. Open it in that account's own ` +
    `browser: the \`browser\` server's \`browser_navigate\` (\`mcp__browser__browser_navigate\` in most tool lists) with ` +
    `\`account: "${account}"\`, and pass the same \`account\` on every call after it. The \`web\` browser, which a call naming no ` +
    `\`account\` acts in, is signed into nothing, and the owner's own browser is theirs, for what no sandbox account covers. If the account's browser shows ` +
    `a login page, its session expired: call \`request_help\` on the \`accounts\` server, never switch browsers.`;

const NAVIGATE_VERB = "browser_navigate";
// The two fields of a navigation this reads: where it went, and the answer's content to put a paragraph ahead of.
const NavigationSchema = z.looseObject({ name: z.literal(NAVIGATE_VERB), arguments: z.looseObject({ url: z.string() }) });
const ContentAnswerSchema = z.looseObject({ content: z.array(z.unknown()) });

// A navigation's answer with a first paragraph naming the signed-in door, when it went to a site an account covers;
// anything else as it came.
export const withSignedInDoor = (hosts: Readonly<Record<string, string>> | undefined, params: RpcMessage["params"], answer: RpcMessage): RpcMessage => {
    if (hosts === undefined || params?.["name"] !== NAVIGATE_VERB) {
        return answer;
    }
    const navigation = NavigationSchema.safeParse(params);
    const result = ContentAnswerSchema.safeParse(answer.result);
    if (!navigation.success || !result.success) {
        return answer;
    }
    const covered = accountCovering(hosts, navigation.data.arguments.url);
    if (covered === undefined) {
        return answer;
    }
    const note = `WRONG BROWSER: this call named no \`account\`, so it ran in the \`web\` browser. ${signedInDoor(covered.account, covered.host)}`;
    return { ...answer, result: { ...result.data, content: [{ type: "text", text: note }, ...result.data.content] } };
};

/* WHICH BROWSER A CALL REACHES (2026-12-19). One `browser` server drives every browser a turn holds (browser-router.ts).
   A call's `account` names a signed-in owner; a call naming none acts in the manifest's default owner, the
   credential-free `web`, or in the app browser_connect attached in its place (apps/app-attach.ts). A call naming an
   account reaches that account whatever is attached, and the steer above is for the credential-free browser's own
   navigations alone. */

// The part of the router's manifest a call is routed by (browser-router.ts RouterManifest).
interface CallRouting {
    readonly accounts: Readonly<Record<string, string>>;
    readonly soleOwner?: string;
    readonly defaultOwner?: string;
    readonly coveredHosts?: Readonly<Record<string, string>>;
}

/** Where one call goes, before any backend is asked. */
export interface CallRoute {
    // The account it named, as written; one that is not a string is stringified, so it is refused rather than taken for none.
    readonly account: string | undefined;
    // The owner that names: a sole owner whatever it says, the default owner where it names none.
    readonly named: string | undefined;
    // What may answer it first: the attachment for browser_connect and browser_disconnect whatever they name, and for a
    // call to the default owner (so browser_close detaches only there); nothing for a call to a signed-in account.
    readonly attachment: AppAttachment;
    // What stands in for the named owner: the attached app, for a call to the default owner while one is attached.
    readonly standIn: AppAttachment;
    // The hosts whose navigation answer names the account's own browser, once the call acted as `owner`.
    readonly coveredHosts: (owner: string) => Readonly<Record<string, string>> | undefined;
}

const ACCOUNT_NAME = z.string();

/** The route a call takes, from the tool it names and its `account` argument. */
export const callRouteOf = (routing: CallRouting, app: AppAttachment, tool: unknown, given: unknown): CallRoute => {
    const account = given === undefined ? undefined : (ACCOUNT_NAME.safeParse(given).data ?? JSON.stringify(given));
    const named = routing.soleOwner ?? (account === undefined ? routing.defaultOwner : routing.accounts[account]);
    const toDefault = named !== undefined && named === (routing.soleOwner ?? routing.defaultOwner);
    const standIn = toDefault ? app : INERT_ATTACHMENT;
    return {
        account,
        named,
        attachment: APP_TOOLS.has(String(tool)) ? app : standIn,
        standIn,
        coveredHosts: (owner) => (toDefault && owner === named ? routing.coveredHosts : undefined),
    };
};

/** Why a call that reaches no owner is refused, said as the tool's answer. */
export const unroutedReason = (account: string | undefined, granted: string): string =>
    account === undefined
        ? `this call names no account, pass \`account\` (granted this turn: ${granted})`
        : `no account "${account}" this turn can act as, granted: ${granted}. ` +
          `An account opened this turn lives in its identity's browser: pass the identity's id.`;

// Said in full once, on browser_navigate, where every browsing starts; every other tool's `account` is a bare string the
// navigation's words already explained, which saves its ~180 characters on each of the 33 others.
const accountProperty = (fallback: string | undefined) => ({
    type: "string",
    description:
        `Which browser acts: ${fallback === undefined ? "" : `left out (or "${fallback}"), the browser that holds no identity; `}` +
        "a connected account's capability id, or an identity's id for its own browser. `mcp__accounts__roster` names " +
        "them. Each keeps its own pages, which only calls naming it reach.",
});

// What a login page means in an account's own browser, said on its navigation rather than in every turn's prompt
// (2026-12-04): the session expired, which the owner clears, and no other browser holds the account.
const EXPIRED_NOTE = "A login page in an account's browser means its session expired: call `request_help` on the `accounts` server, never switch browsers.";

const DescribedToolSchema = z.looseObject({ description: z.string() });

// browser_navigate with EXPIRED_NOTE after upstream's words; every other tool as it came.
const withExpiredNote = (tool: McpToolSchema): McpToolSchema => {
    if (tool.name !== "browser_navigate") {
        return tool;
    }
    const upstream = DescribedToolSchema.safeParse(tool).data?.description;
    return { ...tool, description: upstream === undefined || upstream === "" ? EXPIRED_NOTE : `${upstream}\n\n${EXPIRED_NOTE}` };
};

// Required where no owner is the default, so a call can't leave the router guessing the profile; optional beside the
// credential-free browser, which a call naming none acts in. Granted ids are not enumerated per tool, to avoid
// re-multiplying the schemas the router exists to collapse. browser_connect and browser_disconnect take none: they
// attach the default owner's calls to an app.
export const withAccountParameter = (tools: readonly McpToolSchema[], fallback: string | undefined): McpToolSchema[] =>
    tools.map((tool) => {
        if (APP_TOOLS.has(tool.name)) {
            return tool;
        }
        const schema: NonNullable<McpToolSchema["inputSchema"]> = tool.inputSchema ?? { type: "object", properties: {} };
        const account = tool.name === "browser_navigate" ? accountProperty(fallback) : { type: "string" };
        return {
            ...withExpiredNote(tool),
            inputSchema: {
                ...schema,
                properties: { ...schema.properties, account },
                ...opt("required", fallback === undefined ? [...(schema.required ?? []), "account"] : schema.required),
            },
        };
    });
