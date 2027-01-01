// EVERY STATE THE DEMO CAN BE ASKED FOR IN ITS ADDRESS, `?mode=full&backup=hook`: named once here, with what it may be, so a
// page can say what it does not know and `preview demo --states` can list them (scripts/pictures.mjs reads this file as
// it is, so it imports nothing). Until 2026-12-26 each lived beside its fixture with a reader of its own, thirteen copies
// of the same dozen lines, and a misspelt value drew the ordinary page without a word.
//
// What each value serves is written where it is served, in `at`. A state is taken out of the address, which a visitor may
// share without meaning it, and kept for the tab, so a reload shows it still; any value not listed ends it.

interface DemoState {
    /** Where the tab keeps it. */
    readonly key: string;
    /** What it may be; for one that takes words of the caller's, what those are. */
    readonly values: readonly string[] | { readonly any: string };
    readonly what: string;
    readonly at: string;
    /** For this page load alone: left in the address and not kept. */
    readonly once?: true;
}

export const DEMO_STATES = {
    mode: {
        key: `intentic.demo.mode`,
        values: [`minimal`, `default`, `full`, `busy`, `vast`, `showcase`, `home`, `hero`, `desk`, `fresh`, `first`, `welcome`],
        what: `how much the recording holds; minimal unless asked, full has every agent and extension, vast a year of conversations`,
        at: `mode.ts`,
    },
    as: {
        key: `intentic.demo.tier`,
        values: [`owner`, `maintainer`, `collaborator`, `viewer`, `guest`, `home`],
        what: `whose access the page is read with`,
        at: `mode.ts`,
    },
    ai: {
        key: `intentic.demo.aiAccounts`,
        values: { any: `account keys, comma-separated, like codex:chatgpt-ada or gemini; all lifts it` },
        what: `the AI accounts a reader below the owner is held to`,
        at: `mode.ts`,
    },
    manages: {
        key: `intentic.demo.manages`,
        values: { any: `people, secrets, privacy, ownAccounts, comma-separated` },
        what: `the parts of the sandbox a reader below Full access runs`,
        at: `mode.ts`,
    },
    models: { key: `intentic.demo.models`, values: [`none`], what: `nothing connected that a chat could run on`, at: `mode.ts` },
    fleet: {
        key: `intentic.demo.fleet`,
        values: [`blocked`, `offer`, `outdated`, `taken`],
        what: `a busy computer and memory to reclaim; offer also has another machine this model can use, outdated one an update away from it, taken five that cannot take it now, each for its own reason`,
        at: `daemon/machine/offload.handler.ts`,
    },
    attention: {
        key: `intentic.demo.attention`,
        values: [`clear`],
        what: `nothing on the board waits on the reader, so Attention holds at most the drafts`,
        at: `daemon/board/roster.ts`,
    },
    boot: {
        key: `intentic.demo.boot`,
        values: [`stuck`],
        what: `a sandbox that answers with a step of its start that never ends: files, terminals and settings open, its conversations not`,
        at: `daemon/events.ts`,
    },
    approvals: {
        key: `intentic.demo.approvals`,
        values: [`every`, `failures`, `history`, `empty`],
        what: `what agents prepared for a yes, on the Agents board: an item in every state it draws, only failures at each step of being put right, only what was done, or nothing at all (in mode full)`,
        at: `fixture/approvals.ts`,
    },
    batches: {
        key: `intentic.demo.batches`,
        values: [`daily`, `going`, `off`, `caught-up`, `stopped`, `empty`],
        what: `where a long list worked through in batches stands on the board (mode full and busy have it daily, beside a second one that is off)`,
        at: `fixture/backlogs.ts`,
    },
    problems: {
        key: `intentic.demo.problems`,
        values: [`posthog`, `clear`],
        what: `the Problems board (ext/problems) with PostHog connected beside the checks and the feed, or with everything it watches in order (mode full, which has the board on)`,
        at: `daemon/extensions/problems.backend.ts`,
    },
    verify: {
        key: `intentic.demo.verify`,
        values: [`many`, `slow`, `never`],
        what: `thirty Google accounts, nine of which Google wants verified: each done at the second ask, the same with every ask taking seconds, or never done`,
        at: `daemon/account/verify.ts`,
    },
    seats: { key: `intentic.demo.seats`, values: [`off`], what: `an organisation has turned Claude Code off`, at: `mode.ts` },
    orgs: { key: `intentic.demo.orgs`, values: [`empty`], what: `an account that belongs to no organisation`, at: `world/organisations.ts` },
    move: { key: `intentic.demo.move`, values: [`fails`], what: `a move of this sandbox fails after its handover`, at: `mode.ts` },
    outage: {
        key: `intentic.demo.outage`,
        values: [`busy`, `stalls`, `restarting`, `down`, `fixing`, `needs-you`, `fixed`, `hosted`, `asleep`, `hosted-asleep`, `others-asleep`],
        what: `the sandbox does not answer, and why`,
        at: `outage.ts`,
    },
    second: {
        key: `intentic.demo.second`,
        values: [`named`, `unreadable`, `lost`, `taking`, `taken`, `elsewhere`],
        what: `the computer that takes this sandbox over if its own is lost: named, or named and unable to read the backups; with outage=down also lost, or already restoring it; taken over; or another sandbox of the account's lost (mode full)`,
        at: `world/second.ts`,
    },
    debian: {
        key: `intentic.demo.debian`,
        values: [`reading`, `offline`, `signature`, `unread`],
        what: `Debian's other apps: the list is still being read, it did not answer, its signature failed, or it could not be read`,
        at: `daemon/apps/nativeApps.handler.ts`,
    },
    reads: {
        key: `intentic.demo.reads`,
        values: [`far`, `slow`, `stalled`, `failing`],
        what: `how every read answers: from far away, a region's wait and its failure`,
        at: `reads.ts`,
    },
    readsMatch: {
        key: `intentic.demo.readsMatch`,
        values: { any: `text in the read's path` },
        what: `holds reads= to the reads whose path has this text`,
        at: `reads.ts`,
    },
    checkout: {
        key: `intentic.demo.checkout`,
        values: [`idle`, `restart`, `rebuild`, `drift`, `strained`, `unreached`, `unconnected`, `building`, `image`, `swap`, `held`, `done`, `failed`],
        what: `a sandbox built from its checkout, and its rebuild`,
        at: `daemon/checkout/rebuild.ts`,
    },
    faults: {
        key: `intentic.demo.faults`,
        values: [`extensions`],
        what: `an extension the sandbox moved apart from the others for a fault, and one it stopped (mode full)`,
        at: `daemon/extensions/extensionFaults.ts`,
    },
    release: {
        key: `intentic.demo.release`,
        values: [`offered`, `downloading`, `staged`],
        what: `a newer release waiting for this sandbox`,
        at: `daemon/machine/release.ts`,
    },
    swap: {
        key: `intentic.demo.swap`,
        values: [`starting`, `download`, `check`, `restart`, `fails`],
        what: `where an update or a rebuild of this sandbox stops and stays once pressed (mode full, which has the computer running it)`,
        at: `daemon/machine/deviceFlows.ts`,
    },
    backup: {
        key: `intentic.demo.backup`,
        values: [
            `backed-up`,
            `waiting`,
            `sending`,
            `not-published`,
            `no-remote`,
            `pull-request`,
            `fixing`,
            `remote-ahead`,
            `remote-clash`,
            `hook`,
            `auth`,
            `protected`,
            `too-large`,
            `secret`,
            `unreachable`,
            `other`,
        ],
        what: `where the first repository's backup stands`,
        at: `daemon/git/backup.ts`,
    },
    backups: {
        key: `intentic.demo.backups`,
        values: [`asked`, `late`, `doubted`, `damaged`, `none`, `older`],
        what: `the backups ada-pc keeps of its sandboxes (devices?device=ada-pc): nobody has said where a copy outside it goes, that copy is over a week old, the newest has no workspace in it, one is damaged and would not restore, none was ever taken, or an agent that keeps one of each`,
        at: `daemon/backups/generations.ts`,
    },
    copy: {
        key: `intentic.demo.copy`,
        values: [`made`, `copying`, `waiting`, `failed`, `older`],
        what: `the copy of the conversations and settings a computer keeps, once turned on (mode full, which has a computer syncing the files)`,
        at: `stateCopy.ts`,
    },
    phoneScreen: {
        key: `intentic.demo.phoneScreen`,
        values: [`off`, `approval`, `stills`],
        what: `a phone's live screen (mode full, phones/pixel-9a?screen=live): asleep, waiting for a yes on it, or a few stills a second`,
        at: `phoneScreen.ts`,
    },
    downloads: {
        key: `intentic.demo.downloads`,
        values: [`none`, `offer`, `trying`, `tried`, `filing`, `pc`],
        what: `the files that arrived in the sandbox (Files and the browser, the button with the tray): nothing yet; or (mode desk, whose folders they go to) enough of them for filing to be offered, being looked at, looked at, and filed as they come; pc is the offer in the sandbox an Intentic OS came with, over what that PC downloaded`,
        at: `daemon/sends/filing.ts`,
    },
    installs: {
        key: `intentic.demo.installs`,
        values: [`ready`, `support`, `restarts`, `pc`],
        what: `apps' installers among the Downloads (Files and the browser), each opening the install sheet (workspace?installs=ready&install=downloads/DiscordSetup.exe): in a sandbox that runs Windows ones, that adds what they need first, that restarts for it, or over what an Intentic OS PC downloaded`,
        at: `daemon/apps/installers.ts`,
    },
    copies: {
        key: `intentic.demo.copies`,
        values: [
            `live`,
            `measuring`,
            `ready`,
            `alike`,
            `vast`,
            `no-room`,
            `no-sign-ins`,
            `running`,
            `paused`,
            `done`,
            `granted`,
            `other-too-old`,
            `no-answer`,
            `too-old`,
        ],
        what: `copying from the account's other sandbox: where its plan or its copy stands (any value but too-old adds that sandbox)`,
        at: `daemon/copies/copies.handler.ts`,
    },
    local: {
        key: `intentic.demo.local`,
        values: [`downloading`, `ready`, `asleep`, `failed`, `tight`, `card`],
        what: `the models this sandbox runs itself (settings/models, Local): one on its way, both serving with an old download left over, one put away while unused, one that stopped, a machine with no memory for a chat model, or none and no Ollama found on the computer`,
        at: `daemon/account/localModels.ts`,
    },
    assistant: {
        key: `intentic.demo.assistant`,
        values: [`ask`, `both`, `waits`],
        what: `where the person's assistant lives (mode home, where it is in Personal and directs the other two): not said yet with three sandboxes, not said yet with two that each hold a project, or said with one of the others asleep and so not connected yet`,
        at: `fixture/home/assistant.ts`,
    },
    open: {
        key: `intentic.demo.open`,
        values: [`ask`],
        what: `a browser the account just signed in on, which nothing tells which of its sandboxes to open (/home; pick one and it stays open)`,
        at: `boot.ts`,
    },
    ownSandbox: {
        key: `intentic.demo.ownSandbox`,
        values: [`making`, `failed`, `there`],
        what: `the sandbox a PC with Intentic OS came with: still being made (mode first, whose account has no other), or the one on screen`,
        at: `ownSandbox.ts`,
    },
    ledger: {
        key: `intentic.demo.ledger`,
        values: [`heavy`],
        what: `five figures of spend in the usage ledger: eight providers, one taking nearly all of it, some with a few dollars and some whose turns no one priced`,
        at: `fixture/sandbox.ts`,
    },
    hooks: {
        key: `intentic.demo.hooks`,
        values: [`private`, `invitee`],
        what: `a push skips the repository's pre-push hook, and why an agent could have written it`,
        at: `daemon/git/gitPush.ts`,
    },
    pace: {
        key: `intentic.demo.pace`,
        values: [`real`, `refuses`],
        what: `lands and commits take a working sandbox's time, or git refuses the commit`,
        at: `daemon/git/pace.ts`,
    },
    shareLinks: {
        key: `intentic.demo.shareLinks`,
        values: [`no-platform`, `not-offered`, `unreachable`],
        what: `the platform keeps no shared link for this sandbox`,
        at: `daemon/extensions/share-links.ts`,
    },
    seal: {
        key: `intentic.demo.sealHouse`,
        values: [`locked`, `two`],
        what: `private conversations as an organisation fixed them (mode full or busy)`,
        at: `daemon/seal/sealWorld.ts`,
    },
    run: {
        key: `intentic.demo.run`,
        values: [`live`, `at-once`],
        what: `a scripted chat run at its own pace, or played at once to where it waits for a person (pictures ask for this)`,
        at: `turn.ts`,
    },
    alert: {
        key: ``,
        values: [`now`, `soon`, `two`, `rich`, `bare`, `chat`, `fails`, `missed`],
        what: `an alert raised 2.5 s into the visit`,
        at: `daemon/alerts/alerts.handler.ts`,
        once: true,
    },
    rings: {
        key: ``,
        values: [`voice`, `video`, `group`, `screen`],
        what: `a contact calls 1.5 s into the visit: by voice, with a camera, two of them already talking, or one sharing a screen`,
        at: `daemon/calls/liveCalls.handler.ts`,
        once: true,
    },
} as const satisfies Record<string, DemoState>;

type StateName = keyof typeof DEMO_STATES;
type ValueOf<Name extends StateName> = (typeof DEMO_STATES)[Name][`values`] extends readonly (infer Value extends string)[] ? Value : string;

// What a state is ended with where its other value is worth a word: `?models=any`, `?seats=on`, `?move=lands`, `?ai=all`.
const ENDS: ReadonlySet<string> = new Set([``, `none`, `any`, `on`, `lands`, `all`]);

const taken = new Map<StateName, string | undefined>();

const take = (name: StateName): string | undefined => {
    const state: DemoState = DEMO_STATES[name];
    const url = new URL(window.location.href);
    const asked = url.searchParams.get(name);
    const { values } = state;
    const known = (value: string | null): string | undefined => {
        if (value === null || ENDS.has(value)) {
            return undefined;
        }
        return `any` in values ? value : values.find((each) => each === value);
    };
    const value = known(asked);
    if (asked !== null && value === undefined && !ENDS.has(asked)) {
        console.warn(`[demo] ${name} has no "${asked}"; it has ${`any` in values ? values.any : values.join(`, `)}`);
    }
    if (state.once === true) {
        return value;
    }
    if (asked === null) {
        return known(window.sessionStorage.getItem(state.key));
    }
    url.searchParams.delete(name);
    window.history.replaceState(window.history.state, ``, url);
    if (value === undefined) {
        window.sessionStorage.removeItem(state.key);
    } else {
        window.sessionStorage.setItem(state.key, value);
    }
    return value;
};

/** What this page load was asked for under `name`: from the address, else what the tab kept; undefined when nothing. */
export const demoState = <Name extends StateName>(name: Name): ValueOf<Name> | undefined => {
    if (!taken.has(name)) {
        taken.set(name, take(name));
    }
    // SAFETY: `take` answers one of the state's own listed values, or any text where it takes any.
    return taken.get(name) as ValueOf<Name> | undefined;
};

/** Ends a state the visitor has acted their way out of, for the next load of this tab. */
export const endDemoState = (name: StateName): void => window.sessionStorage.removeItem(DEMO_STATES[name].key);
