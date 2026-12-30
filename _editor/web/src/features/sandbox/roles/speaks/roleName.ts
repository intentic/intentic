import type { Role } from "@intentic/sandbox-contract/schemas/roles";
import { WAKE_WORDS_MAX, WakeWordSchema } from "@intentic/sandbox-contract/schemas/speech";
import { soundAlike } from "../../../../models/voice/wakeWord";

// Whether a role can be called by a name, before it is written: a name the model cannot write down, or one it could not
// tell from another role's, would be saved and never answer. The daemon keeps what it is sent, and of two roles with one
// name the first answers (schemas/roles.ts `namedRoles`).

/** What is wrong with a name. All but `short` keep it from being written; a short one is only taken for other words too often. */
export type NameTrouble =
    | { readonly kind: `invalid` | `short` }
    | { readonly kind: `full`; readonly most: number }
    | { readonly kind: `alike`; readonly name: string };

type Named = Pick<Role, `id` | `wakeWord`>;

/** Below this a name is one syllable, or two of the shortest: the length everyday words are. */
const SHORT = 3;

export const nameTrouble = (name: string, roleId: string, roles: readonly Named[]): NameTrouble | undefined => {
    const word = name.trim();
    if (word === ``) {
        return undefined;
    }
    if (!WakeWordSchema.safeParse(word).success) {
        return { kind: `invalid` };
    }
    const others = roles.flatMap(({ id, wakeWord }) => (id === roleId ? [] : (wakeWord ?? [])));
    const alike = others.find((other) => soundAlike(other, word));
    if (alike !== undefined) {
        return { kind: `alike`, name: alike };
    }
    if (others.length >= WAKE_WORDS_MAX) {
        return { kind: `full`, most: WAKE_WORDS_MAX };
    }
    return [...word.replaceAll(/\s/gu, ``)].length <= SHORT ? { kind: `short` } : undefined;
};

/** Whether the name can be written on the role. */
export const keepsName = (name: string, roleId: string, roles: readonly Named[]): boolean => {
    const trouble = nameTrouble(name, roleId, roles);
    return trouble === undefined || trouble.kind === `short`;
};
