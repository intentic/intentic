import { z } from "zod";
import type { Services } from "../../composition.js";
import { canon } from "../../definition/definition.js";
import { opt } from "../../opt.js";
import { noteStored } from "../../secrets/notes/note-stored.js";
import type { CopyKind, ListedItem } from "../kind.js";
import { type BoundsDeps, BoundsSchema, boundsReader, stricter, writeBounds } from "./bounds.js";
import { type KeptDeps, keptAs } from "./kept.js";

// THE SECRETS KEPT IN THIS SANDBOX'S OWN STORE, each with the limits it is under. Left out: a connection's credential and an
// account's key, which go with the connection and the account; a purchase card, which lives in memory for one purchase; which
// computer's apps may receive a secret, which is each computer's own; what one conversation was allowed.

export type SecretKindDeps = KeptDeps & BoundsDeps & Pick<Services, "sandboxSecrets" | "deviceSecrets" | "secretNotes" | "logger">;

const nameOf = (id: string): string =>
    z
        .string()
        .regex(/^[A-Za-z_][A-Za-z0-9_]*$/)
        .parse(id.slice("secret:".length));

const DocumentSchema = z.object({
    value: z.string(),
    bounds: BoundsSchema,
    group: z.object({ name: z.string().min(1), by: z.enum(["owner", "agent"]) }).optional(),
});

const BeforeSchema = z.object({ value: z.string().optional(), bounds: BoundsSchema });

export const secretKind = (deps: SecretKindDeps): CopyKind => {
    const kept = keptAs(deps, BeforeSchema);
    // A name one of the owner's computers holds: this sandbox has a pointer and no value to give.
    const elsewhere = async (): Promise<ListedItem[]> =>
        // Its computer is asleep or off: the rows it would add say only that they cannot go.
        (await deps.deviceSecrets.listed().catch(() => [])).map(({ machine, pointer }) => ({
            id: `secret:${pointer.name}`,
            label: pointer.name,
            credentials: true,
            blocked: `Its value is kept on ${machine}, not in the sandbox. Share it with this sandbox from the keyring there.`,
        }));
    return {
        kind: "secret",
        oneAtATime: true,
        list: async ({ fingerprint }) => {
            const [values, bounds, notes, pointers] = await Promise.all([
                deps.sandboxSecrets.all(),
                boundsReader(deps),
                // Only what the row says beside the name.
                deps.secretNotes.all().catch((): Awaited<ReturnType<SecretKindDeps["secretNotes"]["all"]>> => ({})),
                elsewhere(),
            ]);
            const own = Object.entries(values).map(([name, value]): ListedItem => ({
                id: `secret:${name}`,
                label: name,
                ...opt("detail", notes[name]?.group?.name),
                ...opt("changedAt", notes[name]?.about?.at),
                credentials: true,
                fingerprint: fingerprint(value, canon(bounds("secret", name))),
            }));
            return [...own, ...pointers.filter((pointer) => values[pointer.label] === undefined)];
        },
        pack: async (id, { credentials }) => {
            const name = nameOf(id);
            const value = credentials ? await deps.sandboxSecrets.get(name) : undefined;
            if (value === undefined) {
                throw new Error(
                    credentials
                        ? `There is no secret ${name} there any more.`
                        : "A secret is nothing but its value, so it goes only when keys and passwords may.",
                );
            }
            const [bounds, notes] = await Promise.all([boundsReader(deps), deps.secretNotes.all()]);
            return { document: { value, bounds: bounds("secret", name), ...opt("group", notes[name]?.group) }, trees: [] };
        },
        place: async (placing) => {
            const name = nameOf(placing.id);
            const { value, bounds, group } = DocumentSchema.parse(placing.document);
            const { was, undo } = await kept.before(placing, async () => ({
                ...opt("value", await deps.sandboxSecrets.get(name)),
                bounds: (await boundsReader(deps))("secret", name),
            }));
            // The limits first, so the value is never here without them.
            await writeBounds(deps, "secret", name, stricter(bounds, was.bounds, was.value !== undefined));
            await deps.sandboxSecrets.set(name, value);
            const here = (await deps.secretNotes.all().catch(() => undefined))?.[name]?.group;
            await noteStored(deps, name, {
                about: { how: "set", at: Date.now() },
                keep: "first",
                ...opt("group", here === undefined ? group : undefined),
            });
            return { undo };
        },
        undo: async (id, undo) => {
            const name = nameOf(id);
            const was = await kept.open(id, undo);
            if (was.value === undefined) {
                await deps.sandboxSecrets.remove(name);
                await deps.secretNotes.remove(name);
            } else {
                await deps.sandboxSecrets.set(name, was.value);
            }
            await writeBounds(deps, "secret", name, was.bounds);
        },
    };
};
