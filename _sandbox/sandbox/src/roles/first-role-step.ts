import { dirname, join } from "node:path";
import { type JsonValue, parseJsonOr } from "@intentic/base/json";
import { isSignedInAccount } from "@intentic/sandbox-contract/policy/role-capability";
import { type Role, STARTING_ROLE } from "@intentic/sandbox-contract/schemas/roles";
import { WakeWordSchema } from "@intentic/sandbox-contract/schemas/speech";
import { z } from "zod";
import { stateRelPath } from "../state-paths.js";
import { defineStep } from "../store/evolution/state-steps.js";
import { lastRanUpTo, newestRunDocument } from "../store/newest-run.js";
import { rolesDocument } from "./roles-store.js";

// THE NAME A SANDBOX ANSWERED TO, GIVEN TO A ROLE (2026-12-30). The sandbox had one name for whoever listened ("Leon"
// unless `voice.wake.word` in its settings said another), which called nobody in particular; names are the roles' now
// (schemas/roles.ts `wakeWord`). A new sandbox starts with a role that has one (roles-store.ts). One that ran before is
// given that role here, ahead of its own:
//   - by the name its owner had chosen, or the new role's own where they never chose one;
//   - speaking through the accounts signed in today, since what was started by calling the sandbox spoke through all of
//     them, and a role speaks through those it lists. One connected later is not added to it.
// Once: the boot that does it moves the stamp past the release it asks for, so a role removed afterwards stays removed.

// The last release whose sandboxes had a name of their own.
const NAMED_SANDBOX_UP_TO = "1.496.0";
const OLD_DEFAULT_NAME = "Leon";

// Read by address, as role-access-step.ts reads its own: both belong to domains above this one's store.
const CAPABILITIES = stateRelPath(".intentic/config/capabilities.json");
const SETTINGS = stateRelPath(".intentic/config/settings.json");

const Entries = z.array(z.custom<JsonValue>(() => true));
const Card = z.object({ id: z.string(), wakeWord: z.string().optional() }).passthrough();
const Capability = z.object({ id: z.string(), kind: z.string() }).passthrough();
const NamedSettings = z.object({ voice: z.object({ wake: z.object({ word: WakeWordSchema }) }) });

const readable = <S extends z.ZodTypeAny>(entries: readonly JsonValue[], schema: S): z.infer<S>[] =>
    entries.flatMap((entry) => {
        const parsed = schema.safeParse(entry);
        return parsed.success ? [parsed.data] : [];
    });
// Undefined for a file that holds no list: whatever it holds is not this step's to write over.
const listIn = (text: string | undefined): JsonValue[] | undefined =>
    text === undefined ? [] : Entries.safeParse(parseJsonOr(text, undefined)).data;

const freeId = (taken: ReadonlySet<string>): string => {
    let id: string = STARTING_ROLE.id;
    for (let n = 2; taken.has(id); n += 1) {
        id = `${STARTING_ROLE.id}-${n}`;
    }
    return id;
};

export const firstRoleStep = defineStep({
    id: "wake-word-to-first-role",
    describe: "gives the name the whole sandbox answered to, to a role of its own",
    plan: async ({ roots, read, kind }) => {
        if (!lastRanUpTo(await read(join(roots.workspace, newestRunDocument.path)), NAMED_SANDBOX_UP_TO)) {
            return undefined;
        }
        const path = join(roots.workspace, rolesDocument.path);
        const text = await read(path);
        const cards = listIn(text);
        if (cards === undefined || readable(cards, Card).some((card) => card.wakeWord !== undefined)) {
            return undefined;
        }
        const settings = NamedSettings.safeParse(parseJsonOr((await read(join(roots.workspace, SETTINGS))) ?? "", undefined));
        const chosen = settings.success && settings.data.voice.wake.word !== OLD_DEFAULT_NAME ? settings.data.voice.wake.word : undefined;
        const connected = readable(listIn(await read(join(roots.workspace, CAPABILITIES))) ?? [], Capability);
        const role: Role = {
            id: freeId(new Set(readable(cards, Card).map((card) => card.id))),
            label: chosen ?? STARTING_ROLE.label,
            capabilities: connected.filter((capability) => isSignedInAccount(capability.kind)).map((capability) => capability.id),
            wakeWord: chosen ?? STARTING_ROLE.wakeWord,
        };
        // A file never written reads as the role it starts with already, and a step makes no folder to write one in.
        if (text === undefined && ((chosen === undefined && role.capabilities.length === 0) || (await kind(dirname(path))) !== "directory")) {
            return undefined;
        }
        return {
            changes: [`adds the role ${role.label}, called by that name, speaking through the ${role.capabilities.length} account(s) signed in today`],
            writes: new Map([[path, `${JSON.stringify([role, ...cards], undefined, 2)}\n`]]),
        };
    },
});
