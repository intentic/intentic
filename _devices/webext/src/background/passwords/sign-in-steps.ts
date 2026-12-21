// A SIGN-IN IN TWO STEPS (Google, Microsoft): the user name on one page, the password on the next, where no field holds
// the user name any more. The capture script says the name when the person continues from the first step, and it is
// kept here, in this worker's memory only, per tab and site, for a few minutes: never in storage, so it is gone with the
// worker, the tab, or the time. A capture on the same tab and site that found no user name of its own takes it.
// A worker the browser stopped between the two steps (about thirty idle seconds) has forgotten it; the capture script
// keeps its own copy for the step that stays in one page, as both of those sites' do.

const KEEP_MS = 5 * 60_000;
const NAME_MAX = 256;

const steps = new Map<string, { readonly username: string; readonly at: number }>();

const keyOf = (tabId: number, host: string): string => `${String(tabId)} ${host}`;

const prune = (now: number): void => {
    for (const [key, step] of steps) {
        if (now - step.at > KEEP_MS) {
            steps.delete(key);
        }
    }
};

export const rememberSignInName = (tabId: number, host: string, username: string, now = Date.now()): void => {
    prune(now);
    const name = username.trim();
    if (name === "" || name.length > NAME_MAX) {
        return;
    }
    steps.set(keyOf(tabId, host), { username: name, at: now });
};

/** The user name this tab gave on this site in the last few minutes, if it gave one. */
export const signInNameFor = (tabId: number, host: string, now = Date.now()): string | undefined => {
    prune(now);
    return steps.get(keyOf(tabId, host))?.username;
};

export const forgetSignInTab = (tabId: number): void => {
    const prefix = `${String(tabId)} `;
    for (const key of steps.keys()) {
        if (key.startsWith(prefix)) {
            steps.delete(key);
        }
    }
};

export const forgetAllSignInNames = (): void => {
    steps.clear();
};
