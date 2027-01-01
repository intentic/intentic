import { invoke } from "@tauri-apps/api/core";
import { ref } from "vue";
import { z } from "zod";
import { track } from "../../analytics";

// SSH ON THIS PC (src-tauri/src/os_settings/ssh.rs): whether it is on, which keys may sign in and who is in. Before anybody new
// may, the system asks on a screen of its own, in place of this one, and the answer here comes after that.

/** Why nothing was changed, as the base says it (`_hosts/os/base/ssh/settings.blood`), and two of this side's own. */
const REFUSALS = [`elsewhere`, `unanswered`, `screen`, `key`, `private`, `many`, `none`, `busy`, `failed`, `account`] as const;
export type SshRefusal = (typeof REFUSALS)[number];

const KeySchema = z.object({ fingerprint: z.string(), name: z.string() });
const StateSchema = z.object({
    on: z.boolean(),
    listening: z.boolean(),
    home: z.boolean(),
    fingerprint: z.string(),
    keys: z.array(KeySchema),
    addresses: z.array(z.string()),
    sessions: z.array(KeySchema.extend({ id: z.string(), address: z.string(), since: z.number() })),
    refused: z.string(),
});
const FoundSchema = z.object({ keys: z.array(KeySchema.extend({ key: z.string() })) });

export type SshState = z.infer<typeof StateSchema>;
export type FoundKey = z.infer<typeof FoundSchema>[`keys`][number];
export type SshChange =
    | { readonly verb: `on` | `add`; readonly keys: readonly string[] }
    | { readonly verb: `off` }
    | { readonly verb: `remove`; readonly fingerprint: string }
    | { readonly verb: `from`; readonly home: boolean }
    | { readonly verb: `end`; readonly id: string };

/** Undefined until read, and where nothing answers. */
export const ssh = ref<SshState>();
export const sshChanging = ref<SshChange[`verb`]>();
export const sshRefused = ref<SshRefusal>();

// Counts what was asked: an answer from before a change would put the old state back.
let asked = 0;

export const loadSsh = async (): Promise<void> => {
    if (sshChanging.value !== undefined) {
        return;
    }
    asked += 1;
    const read = asked;
    try {
        const state = StateSchema.nullish().parse(await invoke(`os_ssh`, { asked: { verb: `status` } })) ?? undefined;
        if (asked === read) {
            ssh.value = state;
        }
    } catch (error) {
        console.error(`[device] SSH could not be read:`, error);
    }
};

const refusalOf = (word: unknown): SshRefusal => REFUSALS.find((one) => one === word) ?? `failed`;

/** Whether it was done. A private key is turned away here: it has no business in any other program. */
export const changeSsh = async (change: SshChange): Promise<boolean> => {
    if (sshChanging.value !== undefined) {
        return false;
    }
    sshRefused.value = undefined;
    if (`keys` in change && change.keys.some((key) => key.includes(`PRIVATE KEY`))) {
        sshRefused.value = `private`;
        return false;
    }
    sshChanging.value = change.verb;
    asked += 1;
    try {
        const state = StateSchema.parse(await invoke(`os_ssh`, { asked: change }));
        ssh.value = state;
        sshRefused.value = state.refused === `` ? undefined : refusalOf(state.refused);
    } catch (error) {
        sshRefused.value = refusalOf(error);
        console.error(`[device] SSH could not be changed:`, error);
    } finally {
        sshChanging.value = undefined;
    }
    track(`desktop_os_ssh`, { verb: change.verb, outcome: sshRefused.value ?? `done` });
    return sshRefused.value === undefined;
};

/** What a GitHub account has, to be looked at before any of it is taken. Undefined when it has none or cannot be asked. */
export const keysOnGithub = async (account: string): Promise<readonly FoundKey[] | undefined> => {
    sshRefused.value = undefined;
    try {
        return FoundSchema.parse(await invoke(`os_ssh`, { asked: { verb: `keys`, account } })).keys;
    } catch (error) {
        sshRefused.value = `account`;
        console.error(`[device] GitHub's keys could not be read:`, error);
        return undefined;
    }
};

/** Whether this is a key rather than the name of somebody who has one. Pure. */
export const isKey = (typed: string): boolean => /\s|-----/.test(typed.trim());
