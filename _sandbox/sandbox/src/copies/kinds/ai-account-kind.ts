import { errorMessage } from "@intentic/base/errors";
import { type NativeProvider, PROVIDER_SPECS, providerSpec } from "@intentic/sandbox-contract/models/provider-specs";
import {
    HUB_ACCOUNT_PROVIDERS,
    type HubAccountProvider,
    type StaticAccountCopy,
    StaticAccountCopySchema,
} from "@intentic/sandbox-contract/schemas/connection-hub";
import { aiAccountKey } from "@intentic/sandbox-contract/schemas/members";
import type { OauthAccount } from "@intentic/sandbox-contract/schemas/providers/provider-oauth";
import { z } from "zod";
import type { Services } from "../../composition.js";
import { canon } from "../../definition/definition.js";
import { type AccountCopyDeps, accountCopyOf, copyAccountIn, forgetAccount } from "../../hub/account-copies.js";
import { opt } from "../../opt.js";
import type { CopyKind, ListedItem } from "../kind.js";
import { type KeptDeps, keptAs } from "./kept.js";

// THE ACCOUNTS MODELS RUN ON. One whose key never changes goes whole, as the connections hub carries it; every other is a
// sign-in its provider renews, which two sandboxes cannot share, so only who it is goes and the person signs in here. Left
// out: what an account has used and was refused, which is read again; what a provider was given by the container; which
// person connected it, since here it is whoever copied it. An endpoint of one's own is a connection.

export type AiAccountKindDeps = KeptDeps & AccountCopyDeps & Pick<Services, "providerAccounts" | "logger">;

const isStatic = (provider: string): provider is HubAccountProvider => HUB_ACCOUNT_PROVIDERS.some((known) => known === provider);

interface Row {
    readonly id: string;
    readonly provider: NativeProvider;
    readonly account: OauthAccount;
}

// An account's own id was made by the sandbox it is in, so here it is who signed in, and to which of the provider's plans.
const identityOf = (account: OauthAccount): string =>
    [account.email?.trim().toLowerCase() || account.label, account.organization, account.variant]
        .filter((part) => part !== undefined && part !== "")
        .join("/");

const rowsOf = async (deps: AiAccountKindDeps): Promise<Row[]> => {
    const accounts = await Promise.all(
        PROVIDER_SPECS.map(async ({ id }) => {
            const list = await deps.providerAccounts(id).catch((failure: unknown) => {
                deps.logger.warn(
                    { provider: id, err: errorMessage(failure) },
                    "copies: a provider's accounts could not be read, so they are not listed",
                );
                return [];
            });
            return list.map((account) => ({ provider: id, account }));
        }),
    );
    const seen = new Map<string, number>();
    return accounts.flat().map(({ provider, account }) => {
        const id = `ai-account:${provider}:${identityOf(account)}`.slice(0, 480);
        const nth = (seen.get(id) ?? 0) + 1;
        seen.set(id, nth);
        return { id: nth === 1 ? id : `${id}#${String(nth)}`, provider, account };
    });
};

/** Every account here by the key a limit names it under (`provider:its own id`), as the item it is on every sandbox. */
export const accountItems = async (deps: AiAccountKindDeps): Promise<ReadonlyMap<string, string>> =>
    new Map((await rowsOf(deps)).map(({ id, provider, account }) => [aiAccountKey(provider, account.id), id]));

const whoOf = (provider: NativeProvider, account: Pick<OauthAccount, "email" | "label">): string =>
    `${providerSpec(provider)?.accountLabel ?? provider} as ${account.email ?? account.label}`;

const DocumentSchema = z.discriminatedUnion("goes", [
    z.object({ goes: z.literal("whole"), provider: z.enum(HUB_ACCOUNT_PROVIDERS), account: StaticAccountCopySchema }),
    z.object({ goes: z.literal("name"), who: z.string() }),
]);

const BeforeSchema = z.object({ account: StaticAccountCopySchema.optional() });

// What makes two copies the same key; a name somebody gave it, and the plan it was on, are not.
const keyOf = ({ apiKey, variant, backendUrl }: StaticAccountCopy): string => canon({ apiKey, variant, backendUrl });

export const aiAccountKind = (deps: AiAccountKindDeps): CopyKind => {
    const kept = keptAs(deps, BeforeSchema);
    const rowHere = async (id: string): Promise<Row | undefined> => (await rowsOf(deps)).find((row) => row.id === id);

    const copyHere = async (provider: HubAccountProvider, id: string): Promise<StaticAccountCopy | undefined> => {
        const row = await rowHere(id);
        return row === undefined ? undefined : await accountCopyOf(deps, provider, row.account.id);
    };

    const put = async (provider: HubAccountProvider, id: string, account: StaticAccountCopy): Promise<void> => {
        const row = await rowHere(id);
        const held = row === undefined ? undefined : await accountCopyOf(deps, provider, row.account.id);
        if (held !== undefined && keyOf(held) === keyOf(account)) {
            return;
        }
        // Without an address to know it by, a store would keep the old key as an account beside the new one.
        if (row !== undefined && account.email === undefined) {
            await forgetAccount(deps, provider, row.account.id);
        }
        await copyAccountIn(deps, provider, account, account.email === undefined ? undefined : row?.account.id);
    };

    return {
        kind: "ai-account",
        oneAtATime: true,
        list: async ({ fingerprint }) =>
            await Promise.all(
                (await rowsOf(deps)).map(async ({ id, provider, account }): Promise<ListedItem> => {
                    const row = {
                        id,
                        label: account.label.slice(0, 200),
                        detail: [
                            providerSpec(provider)?.accountLabel ?? provider,
                            account.email === account.label ? undefined : account.email,
                            account.organization,
                        ]
                            .filter((part) => part !== undefined)
                            .join(" · ")
                            .slice(0, 300),
                        changedAt: account.connectedAt,
                    };
                    if (!isStatic(provider)) {
                        // Nothing secret goes with it, so it is told apart by who it is alone.
                        return { ...row, credentials: false, signInAgain: true, fingerprint: fingerprint(id) };
                    }
                    const copy = await accountCopyOf(deps, provider, account.id);
                    return copy === undefined || account.needsReauth === true
                        ? { ...row, credentials: true, blocked: "It has to be signed in to again there first." }
                        : { ...row, credentials: true, fingerprint: fingerprint(keyOf(copy)) };
                }),
            ),
        pack: async (id, { credentials }) => {
            const row = await rowHere(id);
            if (row === undefined) {
                throw new Error("This account is no longer connected there.");
            }
            const { provider, account } = row;
            if (!isStatic(provider)) {
                return { document: { goes: "name", who: whoOf(provider, account) }, trees: [] };
            }
            const copy = credentials ? await accountCopyOf(deps, provider, account.id) : undefined;
            if (copy === undefined) {
                throw new Error(
                    credentials
                        ? "This account's key is no longer there."
                        : "An account is nothing without its key, so it goes only when keys and passwords may.",
                );
            }
            return { document: { goes: "whole", provider, account: copy }, trees: [] };
        },
        place: async (placing) => {
            const document = DocumentSchema.parse(placing.document);
            if (document.goes === "name") {
                return { next: { kind: "sign-in", note: `Sign in to ${document.who}.`.slice(0, 300) } };
            }
            const { provider, account } = document;
            const { undo } = await kept.before(placing, async () => ({ ...opt("account", await copyHere(provider, placing.id)) }));
            await put(provider, placing.id, account);
            return { undo };
        },
        undo: async (id, undo) => {
            const { account } = await kept.open(id, undo);
            const row = await rowHere(id);
            const provider = row?.provider ?? id.split(":")[1] ?? "";
            if (!isStatic(provider)) {
                return;
            }
            if (account !== undefined) {
                await put(provider, id, account);
            } else if (row !== undefined) {
                await forgetAccount(deps, provider, row.account.id);
            }
        },
    };
};
