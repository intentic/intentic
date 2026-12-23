import type { useT } from "@intentic/ui/i18n";
import type { LocalBrowserDone } from "../../../app/environments/localHost";

// What agents did in this browser, one sentence a call, in the reader's language: the app keeps each call in parts
// (its browser/activity.rs), and what of one may be read back at all is decided where it is made (_devices/browser, calls.ts).

type T = ReturnType<typeof useT>;
type Said = Pick<LocalBrowserDone, `tool` | `what`>;

// `what` is a button's or a field's name, an address, a file, an account, a script or the words sent, by the tool.
const SAID: Readonly<Record<string, (t: T, named: { readonly what: string }) => string>> = {
    describe: (t) => t(`local.browser.did.describe`),
    tabs: (t) => t(`local.browser.did.tabs`),
    open: (t, named) => t(`local.browser.did.open`, named),
    close: (t) => t(`local.browser.did.close`),
    snapshot: (t) => t(`local.browser.did.read`),
    read: (t) => t(`local.browser.did.read`),
    screenshot: (t) => t(`local.browser.did.screenshot`),
    click: (t, named) => t(`local.browser.did.click`, named),
    fill: (t, named) => t(`local.browser.did.fill`, named),
    select_option: (t, named) => t(`local.browser.did.choose`, named),
    key: (t, named) => t(`local.browser.did.key`, named),
    scroll: (t) => t(`local.browser.did.scroll`),
    wait_for: (t, named) => t(`local.browser.did.wait`, named),
    ask_access: (t, named) => t(`local.browser.did.askAccess`, named),
    connect_site: (t, named) => t(`local.browser.did.connectSite`, named),
    lend_site: (t, named) => t(`local.browser.did.lendSite`, named),
    type_ticket: (t) => t(`local.browser.did.secret`),
    save_media: (t, named) => t(`local.browser.did.save`, named),
    upload_file: (t, named) => t(`local.browser.did.upload`, named),
    scripts: (t) => t(`local.browser.did.scripts`),
    script_try: (t) => t(`local.browser.did.scriptTry`),
    script_install: (t, named) => t(`local.browser.did.scriptInstall`, named),
    script_update: (t, named) => t(`local.browser.did.scriptUpdate`, named),
    script_toggle: (t, named) => t(`local.browser.did.scriptToggle`, named),
    script_remove: (t, named) => t(`local.browser.did.scriptRemove`, named),
    script_logs: (t, named) => t(`local.browser.did.scriptLogs`, named),
    chatgpt_send: (t, named) => t(`local.browser.did.chatgptSend`, named),
    chatgpt_read: (t) => t(`local.browser.did.chatgptRead`),
};

/** One a newer file server did, which this page has no words for, is said by the tool's own name. */
export const didWords = ({ tool, what }: Said, t: T): string => {
    const words = SAID[tool];
    return words === undefined ? [tool, ...(what === undefined ? [] : [what])].join(` `) : words(t, { what: what ?? `…` });
};
