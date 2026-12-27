import { createHash } from "node:crypto";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { SettingsHookSchema } from "@intentic/sandbox-contract/schemas/approvals";
import { ScreenBrowserAccessSchema } from "@intentic/sandbox-contract/schemas/screen-browser";
import type { GrantIdentity } from "@intentic/sandbox-contract/schemas/standing-grants";
import { z } from "zod";
import { publishRuntimeChange } from "../seams/runtime-feed.js";
import { defineDocument } from "../store/evolution/documents.js";
import type { JsonFile } from "../store/json-file.js";
import { openEntries } from "../store/open-document.js";

/* WHAT SOMEBODY SAID YES TO, UNTIL IT IS TAKEN BACK (2026-12-27): one record per yes in one ledger, whatever it opened.
   Seven stores held them before, each with a file, a memory twin, listeners and a take-back of its own
   (fold-older-stores.ts brings those files here).

   On the history volume, where no workspace write reaches: an agent writes the hooks and the extensions some of these
   approve, and a yes an agent could write for itself would be none. None of them widens access: a role's limits are
   access, which a conversation gets more of only by being switched to another role. Each stands across restarts until it
   is taken back or its conversation is purged. A file this build cannot read grants nothing and is never written over;
   one entry it cannot read grants nothing either, and stays in the file for the build that wrote it. */

const yes = { id: z.string(), at: z.number(), by: z.string().optional() };
const inConversation = { ...yes, conversationId: z.string() };

const GrantSchema = z.discriminatedUnion("kind", [
    z.object({
        ...inConversation,
        kind: z.enum([
            // Put on from the conversation's card: answers every permission card, the hard rules' too, and the conversations
            // it starts follow it (roles/standing-answer.ts).
            "auto-approve",
            // A permission card's "Allow everything in this conversation": every request an allow-once could settle.
            "everything",
            // An install card's "Allow installs for this conversation" (agent/providers/project-installs.ts).
            "install",
        ]),
        what: z.literal(""),
    }),
    z.object({
        ...inConversation,
        kind: z.enum([
            // A host guard card's "Allow <secret> anywhere in this conversation" (secrets/gates/host-guard-gate.ts).
            "secret",
            // "Don't ask again for <tool>", where the runtime keeps no such yes itself (agent/person/person.ts).
            "tool",
        ]),
        what: z.string(),
    }),
    // A credential gateway card's "Allow requests like this": the rule by its content, so an edited one asks again
    // (capabilities/broker/broker-prompts.ts).
    z.object({ ...inConversation, kind: z.literal("rule"), what: z.string(), capability: z.string(), said: z.string() }),
    // A gated credential a named approver released, `by` their verified email. Conversation-shaped: turn-shaped would
    // re-ask every message, sandbox-shaped would leak across conversations (secrets/gates/credential-gate.ts).
    z.object({ ...inConversation, kind: z.literal("release"), what: z.string(), by: z.string() }),
    // A command card's "Always: <line>", which joins the safety judge's policy (safety/safety-policy-store.ts).
    z.object({ ...yes, kind: z.literal("command-policy"), what: z.string().min(1) }),
    // A set of hooks by its digest, which is the whole pin: a changed set is another one (guard/hooks/hook-approvals.ts).
    z.object({ ...yes, kind: z.literal("hook-set"), what: z.string(), hooks: z.array(SettingsHookSchema) }),
    // A workspace extension by its id, pinned to a digest of the powers it declared
    // (capabilities/extension-inventory/extension-approvals.ts).
    z.object({ ...yes, kind: z.literal("extension"), what: z.string(), digest: z.string(), powers: z.record(z.string(), z.string()) }),
    // The secrets one managed stack may receive, from one repository, on one computer (secrets/stack-grants/stack-grants.ts).
    z.object({ ...yes, kind: z.literal("stack"), repo: z.string(), stack: z.string(), device: z.string(), secrets: z.array(z.string()) }),
    // The owner's sites for agents in the browser on their screen, one record with its pause: read apart, a pause this
    // build could not read would leave its sites open (browser/tools/apps/screen-browser-sites.ts).
    z.object({ ...yes, kind: z.literal("screen-browser"), access: ScreenBrowserAccessSchema }),
]);
export type Grant = z.infer<typeof GrantSchema>;
type GrantKind = Grant["kind"];
type GrantOf<K extends GrantKind> = Grant & { readonly kind: K };
// A yes as it is given: named by what it covers, stamped as it lands.
export type Yes = Grant extends infer G ? (G extends Grant ? Omit<G, "id" | "at"> & { readonly at?: number } : never) : never;

export const grantsDocument = defineDocument({
    root: "history",
    path: "grants.json",
    // A yes the owner gave here is a trust decision the target's owner makes again.
    portability: "identity",
    note: "Give what this sandbox was allowed again as it asks: commands, hooks, extensions, secrets for stacks and sites in its browser on your screen.",
    schema: GrantSchema,
    granularity: "entries",
});

const IDENTITY = ["kind", "conversationId", "what", "capability", "repo", "stack", "device"] as const satisfies readonly (keyof GrantIdentity)[];

/** The id of the yes that covers exactly this: one yes per thing, however it is asked for. */
export const grantId = (covers: GrantIdentity): string =>
    createHash("sha256")
        .update(JSON.stringify(IDENTITY.map((key) => covers[key] ?? "")))
        .digest("hex")
        .slice(0, 32);

export const conversationOf = (grant: Grant): string | undefined => ("conversationId" in grant ? grant.conversationId : undefined);

export interface Grants {
    // Settles once what was stored is in memory; `held` before then sees fewer yeses, never more.
    readonly ready: Promise<void>;
    // Every yes standing, oldest first; none, and `unreadable`, while the file cannot be read.
    readonly read: () => Promise<{ readonly grants: readonly Grant[]; readonly unreadable: boolean }>;
    readonly find: <K extends GrantKind>(covers: GrantIdentity & { readonly kind: K }) => Promise<GrantOf<K> | undefined>;
    // The same from memory, for a gate that cannot wait.
    readonly held: <K extends GrantKind>(covers: GrantIdentity & { readonly kind: K }) => GrantOf<K> | undefined;
    // One already standing word for word keeps who gave it and when; one with another pin replaces it. Whether it was news.
    readonly give: (given: Yes) => Promise<boolean>;
    // The yes taken back, if there was one.
    readonly revoke: (id: string) => Promise<Grant | undefined>;
    // A conversation that is gone takes its yeses with it, so a reused id inherits none.
    readonly forget: (conversationId: string) => Promise<void>;
    // One read and write of the whole ledger, for a yes made of what already stands.
    readonly change: (next: (current: readonly Grant[]) => readonly Grant[]) => Promise<readonly Grant[]>;
    // Hears each write that changed something, once it landed, with the yeses it gave and took; returns the unsubscribe.
    readonly onChange: (listener: (changed: readonly Grant[]) => void) => () => void;
}

const covering = ({ at: _at, by: _by, ...rest }: Grant): object => rest;

const grantsOver = (file: Pick<JsonFile<Grant[]>, "state" | "update">, now: () => number): Grants => {
    const listeners = new Set<(changed: readonly Grant[]) => void>();
    // Moved by the load and by writes alone: a read that began before a take-back must not bring what it took back.
    let memory: readonly Grant[] | undefined;
    const read: Grants["read"] = async () => {
        const { value, unreadable } = await file.state();
        return { grants: unreadable ? [] : value, unreadable };
    };
    const inOf =
        <K extends GrantKind>(covers: GrantIdentity & { readonly kind: K }) =>
        (grants: readonly Grant[] | undefined): GrantOf<K> | undefined => {
            const id = grantId(covers);
            return grants?.find((grant): grant is GrantOf<K> => grant.id === id && grant.kind === covers.kind);
        };
    const change: Grants["change"] = async (next) => {
        let changed: readonly Grant[] = [];
        memory = await file.update((current) => {
            const after = next(current);
            changed = [...after.filter((grant) => !current.includes(grant)), ...current.filter((grant) => !after.includes(grant))];
            return changed.length === 0 ? current : [...after];
        });
        if (changed.length > 0) {
            // The Allowed list reads again: a yes written mid-turn moves no need, and no file push watches this volume.
            publishRuntimeChange("grants");
            for (const listener of listeners) {
                try {
                    listener(changed);
                } catch {
                    // a listener only follows; the write has landed, and its failure must not undo or fail that.
                }
            }
        }
        return changed;
    };
    return {
        ready: read().then(({ grants }) => {
            memory ??= grants;
        }),
        read,
        find: async (covers) => inOf(covers)((await read()).grants),
        held: (covers) => inOf(covers)(memory),
        give: async (given) => {
            const grant: Grant = { ...given, id: grantId(given), at: given.at ?? now() };
            const changed = await change((current) => {
                const held = current.find(({ id }) => id === grant.id);
                return held !== undefined && isDeepStrictEqual(covering(held), covering(grant)) ? current : [...current.filter((one) => one !== held), grant];
            });
            return changed.length > 0;
        },
        revoke: async (id) => (await change((current) => current.filter((grant) => grant.id !== id)))[0],
        forget: async (conversationId) => void (await change((current) => current.filter((grant) => conversationOf(grant) !== conversationId))),
        change,
        onChange: (listener) => {
            listeners.add(listener);
            return () => void listeners.delete(listener);
        },
    };
};

// One ledger per file: who gives a yes, who follows it and who answers from memory reach the same one.
const opened = new Map<string, Grants>();

/** The ledger on this history volume. */
export const grantsAt = (historyRoot: string): Grants => {
    const path = join(historyRoot, grantsDocument.path);
    const held = opened.get(path);
    if (held !== undefined) {
        return held;
    }
    // Refused rather than set aside: a fresh file over an unreadable one would quietly take back every yes.
    const grants = grantsOver(openEntries(grantsDocument, path, { mode: 0o600, onUnreadable: "refuse" }), Date.now);
    opened.set(path, grants);
    return grants;
};

/** Nothing kept past the process: a suite's, which must not touch the machine to stand a turn up. */
export const memoryGrants = (now: () => number = Date.now, held: readonly Yes[] = []): Grants => {
    let kept: Grant[] = held.map((given): Grant => ({ ...given, id: grantId(given), at: given.at ?? now() }));
    return grantsOver(
        {
            state: async () => ({ value: kept, unreadable: false }),
            update: async (change) => (kept = change(kept)),
        },
        now,
    );
};
