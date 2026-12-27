import { chmod } from "node:fs/promises";
import { join } from "node:path";
import { SettingsHookSchema } from "@intentic/sandbox-contract/schemas/approvals";
import { ScreenBrowserAccessSchema } from "@intentic/sandbox-contract/schemas/screen-browser";
import { StackGrantSchema } from "@intentic/sandbox-contract/schemas/stack-grants";
import { BrokerRulePassSchema } from "@intentic/sandbox-contract/schemas/standing-grants";
import { z } from "zod";
import { opt } from "../opt.js";
import { defineStep } from "../store/evolution/state-steps.js";
import { grantId, grantsDocument, type Yes } from "./grants.js";

/* THE SEVEN STORES THE LEDGER REPLACED (2026-12-27), folded into it at boot, each as every release wrote it. A build
   rolled back to finds none of these yeses and asks again, never the reverse; what is allowed under it is folded in when
   the sandbox moves forward, the newer answer winning. A file that does not read granted nothing and is left as it is. */

const by = z.string().optional();
const names = z.array(z.string()).default([]);
// What older builds also kept here (capabilities, folders, shelves) became access, which no yes lifts (2026-11-18).
const ConversationGrants = z.record(
    z.string(),
    z.object({
        installs: z.boolean().default(false),
        everything: z.boolean().default(false),
        autoApprove: z.boolean().default(false),
        secrets: names,
        tools: names,
        rules: z.array(BrokerRulePassSchema).default([]),
        updatedAt: z.number(),
        by,
    }),
);
const Releases = z.record(z.string(), z.record(z.string(), z.object({ approvedBy: z.string(), at: z.number() })));
const OwnerGrants = z.object({ commandPolicy: z.array(z.object({ line: z.string().min(1), at: z.number(), by })).default([]) });
const Stacks = z.object({ grants: z.array(StackGrantSchema) });
const HookSets = z.object({ approved: z.record(z.string(), z.object({ approvedAt: z.number(), hooks: z.array(SettingsHookSchema), by })) });
const Extensions = z.object({
    approved: z.record(z.string(), z.object({ digest: z.string(), powers: z.record(z.string(), z.string()), approvedAt: z.number(), by })),
});

// What a file's text held, or undefined where it does not read.
const reading =
    <T>(schema: z.ZodType<T>, yeses: (stored: T) => readonly Yes[]) =>
    (text: string): readonly Yes[] | undefined => {
        try {
            return yeses(schema.parse(JSON.parse(text)));
        } catch {
            return undefined;
        }
    };

const ofConversations = reading(ConversationGrants, (stored) =>
    Object.entries(stored).flatMap(([conversationId, grant]): Yes[] => {
        const given = { conversationId, at: grant.updatedAt, ...opt("by", grant.by) };
        return [
            ...(grant.autoApprove ? [{ ...given, kind: "auto-approve" as const, what: "" as const }] : []),
            ...(grant.everything ? [{ ...given, kind: "everything" as const, what: "" as const }] : []),
            ...(grant.installs ? [{ ...given, kind: "install" as const, what: "" as const }] : []),
            ...grant.secrets.map((what) => ({ ...given, kind: "secret" as const, what })),
            ...grant.tools.map((what) => ({ ...given, kind: "tool" as const, what })),
            ...grant.rules.map(({ rule, capability, said }) => ({ ...given, kind: "rule" as const, what: rule, capability, said })),
        ];
    }),
);
const ofReleases = reading(Releases, (stored) =>
    Object.entries(stored).flatMap(([conversationId, subjects]) =>
        Object.entries(subjects).map(([what, { approvedBy, at }]) => ({ kind: "release" as const, conversationId, what, at, by: approvedBy })),
    ),
);
const ofOwner = reading(OwnerGrants, ({ commandPolicy }) => commandPolicy.map(({ line, at, by: giver }) => ({ kind: "command-policy" as const, what: line, at, ...opt("by", giver) })));
const ofStacks = reading(Stacks, ({ grants }) =>
    grants.map(({ repo, stack, device, secrets, grantedAt, grantedBy }) => ({
        kind: "stack" as const,
        repo,
        stack,
        device,
        secrets,
        at: Date.parse(grantedAt) || 0,
        ...opt("by", grantedBy),
    })),
);
const ofScreenBrowser = reading(ScreenBrowserAccessSchema, (access) =>
    access.paused || access.sites.length > 0 ? [{ kind: "screen-browser" as const, access, at: Math.max(0, ...access.sites.map(({ addedAt }) => Date.parse(addedAt) || 0)) }] : [],
);
const ofHookSets = reading(HookSets, ({ approved }) =>
    Object.entries(approved).map(([what, { approvedAt, hooks, by: giver }]) => ({ kind: "hook-set" as const, what, hooks, at: approvedAt, ...opt("by", giver) })),
);
const ofExtensions = reading(Extensions, ({ approved }) =>
    Object.entries(approved).map(([what, { approvedAt, digest, powers, by: giver }]) => ({ kind: "extension" as const, what, digest, powers, at: approvedAt, ...opt("by", giver) })),
);

// An entry of the ledger, whether or not this build reads the rest of it.
const Identified = z.object({ id: z.string() });

export const foldOlderStoresStep = defineStep({
    // After "safety-card-lines-to-owner-grants", so the lines that one writes are folded in the same boot.
    id: "yeses-in-one-ledger",
    describe: "brings every yes still standing into one ledger",
    plan: async ({ roots, read }) => {
        const owner = join(roots.auth, "owner-grants.json");
        const older = new Map([
            [join(roots.auth, "conversation-grants.json"), ofConversations],
            [join(roots.auth, "credential-releases.json"), ofReleases],
            [owner, ofOwner],
            [join(roots.auth, "stack-grants.json"), ofStacks],
            [join(roots.auth, "screen-browser-sites.json"), ofScreenBrowser],
            [join(roots.history, "hook-approvals.json"), ofHookSets],
            [join(roots.history, "extension-approvals.json"), ofExtensions],
        ]);
        const ledger = join(roots.history, grantsDocument.path);
        let standing: unknown;
        try {
            standing = JSON.parse((await read(ledger)) ?? "[]");
        } catch {
            // the check below leaves everything where it is
        }
        if (!Array.isArray(standing)) {
            return undefined;
        }
        const writes = new Map<string, string | undefined>();
        const folded = new Map<string, unknown>();
        for (const [path, yesesIn] of older) {
            const text = await read(path);
            const yeses = text === undefined ? undefined : yesesIn(text);
            if (yeses === undefined || (path === owner && yeses.length === 0)) {
                continue;
            }
            // Emptied, not deleted: its absence is what tells safety-card-lines.ts to read an agent's file for lines.
            writes.set(path, path === owner ? `${JSON.stringify({ commandPolicy: [] }, undefined, 2)}\n` : undefined);
            for (const given of yeses) {
                const id = grantId(given);
                folded.set(id, folded.get(id) ?? { id, ...given });
            }
        }
        if (writes.size === 0) {
            return undefined;
        }
        if (folded.size > 0) {
            writes.set(ledger, `${JSON.stringify([...standing.filter((entry) => !folded.has(Identified.safeParse(entry).data?.id ?? "")), ...folded.values()], undefined, 2)}\n`);
        }
        const plan = {
            changes: [`folds ${writes.size - (folded.size > 0 ? 1 : 0)} older file(s) holding ${folded.size} yes(es) into ${grantsDocument.path}`],
            writes,
        };
        // A file a step creates gets the default mode; who said yes to what is for this process alone.
        return folded.size > 0 ? { ...plan, effect: () => chmod(ledger, 0o600) } : plan;
    },
});
