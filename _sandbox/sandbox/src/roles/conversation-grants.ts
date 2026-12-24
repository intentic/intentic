import { type BrokerRulePass, type ConversationGrant, ConversationGrantSchema } from "@intentic/sandbox-contract/schemas/standing-grants";
import { drop } from "../store/evolution/conversions.js";
import { defineDocument } from "../store/evolution/documents.js";
import { openDocument } from "../store/open-document.js";

// What a person allowed one conversation inside its access, answered on a card. Beside the
// other credential policy under the auth root, off the agent-editable config: a grant an agent could write for itself
// would be no grant. None of it widens access: until 2026-11-18 a grant need's card could lift what a role withheld,
// and a role's limits are access now, which a conversation gets more of only by being switched to another role.
// `installs` is answered on an install card mid-turn and read live by the command gate (agent/providers/project-installs.ts):
// the yes is for the install that asked, and for every later one. `secrets` (a host guard card's "Allow <secret> anywhere
// in this conversation"), `tools` ("Don't ask again for <tool>", where the runtime keeps no such yes itself:
// agent/person/person.ts), `everything` (any permission card's "Allow everything in this conversation") and `rules` (a
// credential gateway card's "Allow requests like this with <name> in this conversation") are read live too, by the host
// guard, the card registry and the gateway. `autoApprove` is put on from the conversation's card rather than any card's
// answer (POST /agents/auto-approve) and read live by the card registry, which lets it answer the owner's hard rules
// too and lets the conversations this one starts follow it (standing-answer.ts). Every write that changes something is announced (`onChange`), so the list
// where a person takes a yes back moves when a card answer writes one, not only when a need closes.

export const conversationGrantsDocument = defineDocument({
    root: "auth",
    path: "conversation-grants.json",
    schema: ConversationGrantSchema,
    granularity: "record",
    // 2026-11-18: a role's limits became access, which no card lifts, so the yeses that lifted them go. A conversation
    // that needs more is switched to a role that has it (needs/kinds/grant-need.ts).
    history: [drop("capabilities"), drop("folders"), drop("shelves")],
});

// The grants kept as lists of names: a secret allowed past its host guard, a tool a runtime stops asking about.
export type GrantItem = { readonly subject: "secret" | "tool"; readonly what: string };
const LISTS = { secret: "secrets", tool: "tools" } as const satisfies Record<GrantItem["subject"], keyof ConversationGrant>;

export interface ConversationGrants {
    readonly all: () => Promise<Readonly<Record<string, ConversationGrant>>>;
    readonly of: (conversationId: string) => Promise<ConversationGrant | undefined>;
    readonly add: (conversationId: string, item: GrantItem, by: string | undefined) => Promise<void>;
    // Whether there was one to take back.
    readonly revoke: (conversationId: string, item: GrantItem) => Promise<boolean>;
    readonly holds: (conversationId: string, item: GrantItem) => Promise<boolean>;
    // "Allow installs for this conversation": its own dependency installs run without asking from here on.
    readonly allowInstalls: (conversationId: string, by: string | undefined) => Promise<void>;
    readonly installsAllowed: (conversationId: string) => Promise<boolean>;
    // Whether there was one to take back.
    readonly revokeInstalls: (conversationId: string) => Promise<boolean>;
    // "Allow everything in this conversation": every request an allow-once could settle goes without asking.
    readonly allowEverything: (conversationId: string, by: string | undefined) => Promise<void>;
    readonly everythingAllowed: (conversationId: string) => Promise<boolean>;
    // Whether there was one to take back.
    readonly revokeEverything: (conversationId: string) => Promise<boolean>;
    // The auto-approve mark: every permission card it, or a subagent it starts, raises goes without asking, hard rules too.
    readonly markAutoApprove: (conversationId: string, by: string | undefined) => Promise<void>;
    readonly autoApproved: (conversationId: string) => Promise<boolean>;
    // Whether there was one to take back.
    readonly unmarkAutoApprove: (conversationId: string) => Promise<boolean>;
    // "Allow requests like this with <name> in this conversation": that capability's rule stops asking this conversation.
    readonly allowRule: (conversationId: string, pass: BrokerRulePass, by: string | undefined) => Promise<void>;
    readonly ruleAllowed: (conversationId: string, capability: string, rule: string) => Promise<boolean>;
    // Whether there was one to take back.
    readonly revokeRule: (conversationId: string, capability: string, rule: string) => Promise<boolean>;
    // A conversation that is gone takes its grants with it.
    readonly forget: (conversationId: string) => Promise<void>;
    // Hears the conversation whose grants a write changed, after the write; a write that changed nothing is not news.
    // Returns the unsubscribe.
    readonly onChange: (listener: (conversationId: string) => void) => () => void;
}

const EMPTY = (now: number): ConversationGrant => ({
    installs: false,
    secrets: [],
    tools: [],
    everything: false,
    autoApprove: false,
    rules: [],
    updatedAt: now,
});

// A record with nothing left in it goes, so the Grants page never lists a conversation with no yes standing.
const nothingLeft = (grant: ConversationGrant): boolean =>
    grant.secrets.length === 0 &&
    grant.tools.length === 0 &&
    grant.rules.length === 0 &&
    !grant.installs &&
    !grant.everything &&
    !grant.autoApprove;

const samePass = (pass: BrokerRulePass, capability: string, rule: string): boolean => pass.capability === capability && pass.rule === rule;

// The whole-conversation switches, set and taken back alike.
type Switch = "installs" | "everything" | "autoApprove";

const without = (current: GrantsByConversation, conversationId: string, next: ConversationGrant): GrantsByConversation => {
    if (!nothingLeft(next)) {
        return { ...current, [conversationId]: next };
    }
    const { [conversationId]: _dropped, ...rest } = current;
    return rest;
};

type GrantsByConversation = Record<string, ConversationGrant>;

// What the grants are kept in: the auth-root document in the daemon, a plain object in memory for a suite.
interface GrantsFile {
    readonly read: () => Promise<GrantsByConversation>;
    readonly update: (change: (current: GrantsByConversation) => GrantsByConversation) => Promise<unknown>;
}

export const fileConversationGrants = (path: string, now: () => number = Date.now): ConversationGrants =>
    grantsOver(
        openDocument(conversationGrantsDocument, path, {
            fallback: (): GrantsByConversation => ({}),
            mode: 0o600,
            // A fresh file over an unreadable one would quietly take back every grant a person made.
            onUnreadable: "refuse",
        }),
        now,
    );

// Nothing kept past the process: a route suite's, which must not touch the machine to stand a turn up.
export const memoryConversationGrants = (now: () => number = Date.now): ConversationGrants => {
    let kept: GrantsByConversation = {};
    return grantsOver(
        {
            read: async () => kept,
            update: async (change) => {
                kept = change(kept);
            },
        },
        now,
    );
};

const namesOf = (grant: ConversationGrant, { subject }: GrantItem): readonly string[] => grant[LISTS[subject]];
const withNames = (grant: ConversationGrant, { subject }: GrantItem, names: readonly string[], updatedAt: number): ConversationGrant => ({ ...grant, [LISTS[subject]]: names, updatedAt });

const grantsOver = (store: GrantsFile, now: () => number): ConversationGrants => {
    const listeners = new Set<(conversationId: string) => void>();
    // Every write goes through here: a change that left the conversation's record as it was (the same object back) is
    // no news, and anything else is announced once the write has landed.
    const file: GrantsFile = {
        read: store.read,
        update: async (change) => {
            const changed = new Set<string>();
            await store.update((current) => {
                const next = change(current);
                for (const id of new Set([...Object.keys(current), ...Object.keys(next)])) {
                    if (current[id] !== next[id]) {
                        changed.add(id);
                    }
                }
                return next;
            });
            for (const conversationId of changed) {
                for (const listener of listeners) {
                    try {
                        listener(conversationId);
                    } catch {
                        // allow(silent-catch): a listener only refreshes a view; the grant is already written, and its failure must not undo or fail that.
                    }
                }
            }
        },
    };
    const turnOn = async (conversationId: string, key: Switch, by: string | undefined): Promise<void> => {
        await file.update((current) => {
            const grant = current[conversationId] ?? EMPTY(now());
            return grant[key] ? current : { ...current, [conversationId]: { ...grant, [key]: true, updatedAt: now(), ...(by === undefined ? {} : { by }) } };
        });
    };
    const isOn = async (conversationId: string, key: Switch): Promise<boolean> => (await file.read())[conversationId]?.[key] === true;
    const turnOff = async (conversationId: string, key: Switch): Promise<boolean> => {
        let revoked = false;
        await file.update((current) => {
            const grant = current[conversationId];
            if (grant?.[key] !== true) {
                return current;
            }
            revoked = true;
            return without(current, conversationId, { ...grant, [key]: false, updatedAt: now() });
        });
        return revoked;
    };
    return {
        all: () => file.read(),
        of: async (conversationId) => (await file.read())[conversationId],
        holds: async (conversationId, item) => namesOf((await file.read())[conversationId] ?? EMPTY(now()), item).includes(item.what),
        add: async (conversationId, item, by) => {
            await file.update((current) => {
                const grant = current[conversationId] ?? EMPTY(now());
                const named = namesOf(grant, item);
                return named.includes(item.what) ? current : { ...current, [conversationId]: { ...withNames(grant, item, [...named, item.what], now()), ...(by === undefined ? {} : { by }) } };
            });
        },
        revoke: async (conversationId, item) => {
            let revoked = false;
            await file.update((current) => {
                const grant = current[conversationId];
                if (grant === undefined || !namesOf(grant, item).includes(item.what)) {
                    return current;
                }
                revoked = true;
                return without(current, conversationId, withNames(grant, item, namesOf(grant, item).filter((name) => name !== item.what), now()));
            });
            return revoked;
        },
        allowInstalls: (conversationId, by) => turnOn(conversationId, "installs", by),
        installsAllowed: (conversationId) => isOn(conversationId, "installs"),
        revokeInstalls: (conversationId) => turnOff(conversationId, "installs"),
        allowEverything: (conversationId, by) => turnOn(conversationId, "everything", by),
        everythingAllowed: (conversationId) => isOn(conversationId, "everything"),
        revokeEverything: (conversationId) => turnOff(conversationId, "everything"),
        markAutoApprove: (conversationId, by) => turnOn(conversationId, "autoApprove", by),
        autoApproved: (conversationId) => isOn(conversationId, "autoApprove"),
        unmarkAutoApprove: (conversationId) => turnOff(conversationId, "autoApprove"),
        allowRule: async (conversationId, pass, by) => {
            await file.update((current) => {
                const grant = current[conversationId] ?? EMPTY(now());
                if (grant.rules.some((kept) => samePass(kept, pass.capability, pass.rule))) {
                    return current;
                }
                const next: ConversationGrant = { ...grant, rules: [...grant.rules, pass], updatedAt: now() };
                if (by !== undefined) {
                    next.by = by;
                }
                return { ...current, [conversationId]: next };
            });
        },
        ruleAllowed: async (conversationId, capability, rule) =>
            (await file.read())[conversationId]?.rules.some((pass) => samePass(pass, capability, rule)) === true,
        revokeRule: async (conversationId, capability, rule) => {
            let revoked = false;
            await file.update((current) => {
                const grant = current[conversationId];
                if (grant === undefined || !grant.rules.some((pass) => samePass(pass, capability, rule))) {
                    return current;
                }
                revoked = true;
                return without(current, conversationId, { ...grant, rules: grant.rules.filter((pass) => !samePass(pass, capability, rule)), updatedAt: now() });
            });
            return revoked;
        },
        forget: async (conversationId) => {
            await file.update((current) => {
                if (!(conversationId in current)) {
                    return current;
                }
                const { [conversationId]: _dropped, ...rest } = current;
                return rest;
            });
        },
        onChange: (listener) => {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },
    };
};
