import { dataOf } from "@intentic/extension-api";
import { answeringRole, namedRoles, type Role } from "@intentic/sandbox-contract/schemas/roles";
import { computed, type ComputedRef } from "vue";
import { useTier } from "../../client/sandbox/useTier";
import type { Conversation } from "../conversations/session/conversation";
import { agentById } from "../fleet/useAgents-fleet";
import { homeConversation } from "../home/homeChat";
import { useRoles } from "../sandbox/roles/useRoles";
import { useSandboxSettings } from "../sandbox/useSandboxSettings";

// WHOSE NAMES ARE LISTENED FOR: the roles' (schemas/roles.ts `wakeWord`), those of them this person may act through. Until
// 2026-12-30 the sandbox had one name of its own; it is still what the settings serve (`voice.wake`), as the first name a
// role answers to, for a person none of whose roles has one, and for whom it calls nobody in particular.

export interface WakeName {
    readonly word: string;
    /** The role it calls; undefined for the one name of a sandbox none of whose named roles this person may see. */
    readonly role: Role | undefined;
}

/** What the names are read off. */
export interface WakeNaming {
    readonly roles: readonly Role[];
    /** The one name the settings serve. compat(daemon<1.497.0): the only one there, and no role has any. */
    readonly served: string | undefined;
    /** For a person who talks with their assistant and starts no chats, whose name is the one there is to call: the role it wears. */
    readonly assistant: { readonly actsAs: string | undefined } | undefined;
}

export const wakeNames = ({ roles, served, assistant }: WakeNaming): readonly WakeName[] => {
    const named = namedRoles(roles);
    if (named.length > 0 && assistant === undefined) {
        return named.map((role) => ({ word: role.wakeWord, role }));
    }
    const word = answeringRole(roles, assistant?.actsAs)?.wakeWord ?? served;
    return word === undefined ? [] : [{ word, role: undefined }];
};

/** The role a chat acts as: the one picked in its composer, else the one its last turn wore. */
export const wornBy = ({ conversationId, selection }: Conversation): string | undefined =>
    selection.actsAs.value ?? agentById(conversationId)?.lastActsAs;

export interface WakeNames {
    /** In the order they answer: the first of them for everything nobody named. Undefined until they are read. */
    readonly names: ComputedRef<readonly WakeName[] | undefined>;
    /** The name a conversation acting as this role answers to; undefined where any name reaches it. */
    readonly answersTo: (actsAs: string | undefined) => string | undefined;
    /** The name the assistant on Home answers to; undefined where there is none to call. */
    readonly assistant: ComputedRef<string | undefined>;
}

export const useWakeNames = (): WakeNames => {
    const roles = useRoles().loaded;
    const settings = useSandboxSettings().loaded;
    const { homeOnly } = useTier();
    const worn = computed(() => homeConversation.value && wornBy(homeConversation.value));
    const names = computed(() => {
        if ([roles.value, settings.value].some(({ state }) => state === `waiting` || state === `idle`)) {
            return undefined;
        }
        return wakeNames({
            roles: dataOf(roles.value) ?? [],
            served: dataOf(settings.value)?.voice.wake?.word,
            assistant: homeOnly.value ? { actsAs: worn.value } : undefined,
        });
    });
    const answersTo = (actsAs: string | undefined): string | undefined =>
        homeOnly.value ? undefined : answeringRole(dataOf(roles.value) ?? [], actsAs)?.wakeWord;
    return { names, answersTo, assistant: computed(() => answersTo(worn.value) ?? names.value?.[0]?.word) };
};
