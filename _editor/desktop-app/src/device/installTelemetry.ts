import type { RunEvent } from "../desktop";

// WHY A RUN ON THIS MACHINE FAILED, in its own last words, as the app read them off the run (scripts.rs): whole for the
// person who ran it, scrubbed for an event. A handed-over setup's own events are the app's (src-tauri/src/failure_facts.rs).

const exitOf = (events: readonly RunEvent[]) => events.findLast((event) => event.kind === `exit`);

/** The line a failed run ended on: its stop's headline, else the last thing it said on stderr; none when it said none. */
export const failureLine = (events: readonly RunEvent[]): string | undefined => {
    const exit = exitOf(events);
    const line = exit?.why?.split(`\n`, 1)[0];
    return line !== undefined && exit?.stopped === true ? `error: ${line}` : line;
};

/**
 * Why a failed run failed, for the person who ran it: its stop whole, else its last stderr line; none when it said none.
 * What the workspace shows in place of the bare "exited with status 1" (sandboxes.ts), so it is not scrubbed: it goes to
 * the owner's own sandbox.
 */
export const stopBlock = (events: readonly RunEvent[]): string | undefined => exitOf(events)?.why;

/**
 * Why a failed run failed, as an event may carry it: its failure line, scrubbed (`scrubReason`) of the home folder and
 * the account named in any profile path it mentions (an ic stop names its log, under the home folder).
 */
export const runReason = (events: readonly RunEvent[]): string | undefined => {
    const said = failureLine(events);
    if (said === undefined) {
        return undefined;
    }
    const reason = scrubReason(said, { home: said.match(ANY_HOME)?.[0] });
    return reason === `` ? undefined : reason;
};

/** This account's home folder, read off a path inside it (the run's transcript, `~/.intentic/logs/…`). */
export const homeOf = (path: string | undefined): string | undefined => {
    const at = path?.search(/[\\/]\.intentic[\\/]/) ?? -1;
    return path === undefined || at <= 0 ? undefined : path.slice(0, at);
};

const REASON_CHARS = 300;
const EMAIL = /[\w.%+-]+@[\w-]+(?:\.[\w-]+)+/g;
// Somebody's home folder where the run's own was not known: a Windows profile, or a Unix home, up to the next separator.
const ANY_HOME = /\b[A-Za-z]:[\\/]Users[\\/][^\\/\s"']+|(?<![\w.~])\/(?:home|Users)\/[^/\s"']+/gi;
const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, `\\$&`);

/**
 * A reason as an event may carry it: the home folder said as `~` (either slash, any case, as Windows reads it), the
 * account it is named for as `<user>` (a requirement's sentences name the Windows account), no email address and no
 * setup code, on one line and at most 300 characters.
 */
export const scrubReason = (text: string, hide: { readonly home?: string; readonly code?: string }): string => {
    // The address first: its local part is often the account's own name, which would leave the rest of it behind.
    let said = text.replace(/\s+/g, ` `).trim().replace(EMAIL, `<email>`);
    const home = hide.home ?? ``;
    if (home.length > 3) {
        said = said.replace(new RegExp(home.split(/[\\/]/).map(escaped).join(`[\\\\/]`), `gi`), `~`);
        const account = home.split(/[\\/]/).at(-1) ?? ``;
        if (account.length >= 3) {
            said = said.replace(new RegExp(`(?<![\\w.-])${escaped(account)}(?![\\w-])`, `gi`), `<user>`);
        }
    }
    said = said.replace(ANY_HOME, `~`);
    if ((hide.code ?? ``).length >= 4) {
        said = said.replaceAll(hide.code ?? ``, `<code>`);
    }
    return said.length > REASON_CHARS ? `${said.slice(0, REASON_CHARS - 1)}…` : said;
};
