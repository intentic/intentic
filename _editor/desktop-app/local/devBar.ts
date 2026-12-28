import type { LocalBrowserBarItem, LocalBrowserBarSaid } from "@intentic/web/local-host";

/* WHAT A SANDBOX'S PAGE HAS ON THE BAR, ON A DEV SERVER (web, workbench/bar/barControls.ts), and what the page does with what is
   done there: the board's filter, whose it shows, a press or two and the machine's meters; the workspace's files; and on any other page the
   search over everything. A word written in a field is answered a moment later, as a page a process away answers it, and
   `?strained` has the machine short of memory. */

const ANSWERS_MS = 80;
const query = new URLSearchParams(globalThis.location.search);

const SEARCH: LocalBrowserBarItem = { id: `search`, icon: `search`, label: `Search` };
const SETTINGS: LocalBrowserBarItem = { id: `settings`, icon: `sliders-h`, label: `Settings` };
const METRICS: LocalBrowserBarItem = query.has(`strained`)
    ? { id: `metrics`, icon: `memory`, label: `Memory 13 / 17 GiB · swap full`, title: `This sandbox`, tone: `warn` }
    : {
          id: `metrics`,
          label: `This sandbox`,
          gauges: [
              { icon: `cpu`, label: `CPU`, value: `43%`, full: 43 },
              { icon: `memory`, label: `Memory`, value: `9.3 / 16 GiB`, full: 58 },
              { icon: `database`, label: `Disk`, value: `61 / 250 GiB`, full: 24 },
          ],
      };

const PAGES: Readonly<Record<string, readonly LocalBrowserBarItem[]>> = {
    agents: [
        {
            id: `filter`,
            icon: `search`,
            label: `Filter agents by their messages`,
            centre: true,
            field: { text: ``, heard: 0, hint: `Filter by messages…`, toggles: [{ id: `case`, label: `Aa`, title: `Match case` }] },
        },
        {
            id: `whose`,
            icon: `users`,
            label: `Whose sessions`,
            choices: [
                { id: `owner-0`, label: `Everyone`, on: true },
                { id: `owner-1`, label: `Mine` },
            ],
        },
        { id: `new-agent`, icon: `plus`, label: `New agent`, named: true },
        { id: `away`, icon: `moon`, label: `I'm leaving` },
        METRICS,
        SEARCH,
        SETTINGS,
    ],
    workspace: [{ id: `files`, icon: `search`, label: `Filter files…`, centre: true, field: { text: ``, heard: 0, into: true } }, SEARCH, SETTINGS],
};

/** What the page of a sandbox at `url` has there. */
export const barOf = (url: string): readonly LocalBrowserBarItem[] => {
    const page = new URL(url).pathname.split(`/`).at(-1) ?? ``;
    return (
        PAGES[page] ?? [
            { ...SEARCH, centre: true },
            { ...SETTINGS, on: page === `settings` },
        ]
    );
};

const FOUND = 9;
const chosen = <T extends { readonly id: string }>(choices: readonly T[], id: string): readonly T[] =>
    choices.map((choice) => ({ ...choice, on: choice.id === id }));

/** `item` once its page has done what was `said` with it. */
const answered = (item: LocalBrowserBarItem, said: LocalBrowserBarSaid | undefined): LocalBrowserBarItem => {
    const { field } = item;
    if (said === undefined) {
        return { ...item, on: item.on !== true };
    }
    if (said.is === `text` && field !== undefined) {
        const { tally: _tally, ...rest } = field;
        return { ...item, field: { ...rest, text: said.text, heard: said.nth, ...(said.text === `` ? {} : { tally: `1 of ${FOUND}` }) } };
    }
    if (said.is === `key` && field?.tally !== undefined) {
        const at = Number.parseInt(field.tally, 10) + (said.key === `up` || said.back === true ? -1 : 1);
        return { ...item, field: { ...field, tally: `${((at + FOUND - 1) % FOUND) + 1} of ${FOUND}` } };
    }
    if (said.is === `choice`) {
        return field === undefined
            ? { ...item, choices: chosen(item.choices ?? [], said.choice) }
            : { ...item, field: { ...field, toggles: (field.toggles ?? []).map((toggle) => ({ ...toggle, on: toggle.on !== true })) } };
    }
    return item;
};

/** Tells `put` what the page has there once it has heard of it. `now` is what it has by then. */
export const answerBar = (
    id: string,
    said: LocalBrowserBarSaid | undefined,
    now: () => readonly LocalBrowserBarItem[],
    put: (bar: readonly LocalBrowserBarItem[]) => void,
): void => {
    setTimeout(() => put(now().map((item) => (item.id === id ? answered(item, said) : item))), ANSWERS_MS);
};
