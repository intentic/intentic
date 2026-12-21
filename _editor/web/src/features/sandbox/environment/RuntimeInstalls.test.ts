// Pins the per-state verbs (add to the image, ask an agent, dismiss) for a runtime install the daemon can report but
// never resolve without one.
import "@intentic/testing/dom";
import type { EnvironmentRecurring } from "@intentic/sandbox-contract/schemas/environment";
import { insidePath, page } from "@intentic/sandbox-contract/app-routes";
import { type App, createApp, defineComponent, h, nextTick } from "vue";
import { IconStub } from "@intentic/ui/testing";

// Fetch is stubbed to fail, mirroring an offline sandbox, so every mark paints its glyph tier.
(() => {
    globalThis.fetch = (() => Promise.resolve({ ok: false })) as unknown as typeof globalThis.fetch;
})();

// Starting a turn opens a chat through app-wide singletons; this captures the press instead.
const started: string[] = [];
jest.doMock(`../../../models/fleet/agentActions`, () => ({ startAgent: (prompt: string) => started.push(prompt) }));

const { activeSandboxId } = await import("../../../app/storage/activeSandbox");
const { default: RuntimeInstalls } = await import("./RuntimeInstalls.vue");

// The sandbox the reader is in, whose conversations the session links open.
const BOX = `a1b2c3d4e5f6`;
activeSandboxId.value = BOX;

const entry = (over: Partial<EnvironmentRecurring> & Pick<EnvironmentRecurring, "tool" | "kind">): EnvironmentRecurring => ({
    sessions: 2,
    lastAt: Date.parse(`2026-09-03T00:00:00Z`),
    live: true,
    ...over,
});

// One of each state: a templatable step, an ecosystem with no step, and one already drafted into the proposal.
const TEMPLATABLE = entry({
    tool: `chromium-headless-shell`,
    kind: `playwright`,
    step: `RUN --mount=type=cache,target=/root/.npm \\\n    npx --yes playwright install --with-deps chromium-headless-shell`,
});
const HUMAN = entry({ tool: `zizmor`, kind: `pip`, sessions: 3 });
// What a scratch-folder spike left behind: the evidence is what tells the reader it was never a real need.
const SPIKE = entry({
    tool: `@opencode/cli`,
    kind: `npm`,
    live: false,
    step: `RUN --mount=type=cache,target=/root/.npm \\\n    npm install -g @opencode/cli`,
    sessionIds: [`keen-anchor-eq06`, `ci-fix-attempt41`],
    commands: [`npm install -g --prefix /tmp/oc2spike/gtest @opencode/cli@2.0.26`],
});
const DRAFTED = entry({ tool: `p7zip-full`, kind: `apt`, step: `RUN apt-get install -y p7zip-full`, drafted: true });

const decisions: [string, string][] = [];
let app: App | undefined;

const mount = (entries: EnvironmentRecurring[], canOperate = true): HTMLElement => {
    const el = document.createElement(`div`);
    document.body.append(el);
    app = createApp({
        render: () =>
            h(RuntimeInstalls, {
                entries,
                canOperate,
                busy: false,
                onDecide: (tools: readonly string[], decision: string) => decisions.push(...tools.map((tool): [string, string] => [tool, decision])),
            }),
    });
    app.component(`Icon`, IconStub);
    app.component(`RouterLink`, defineComponent({ props: { to: { type: String, default: `` } }, setup: (props, { slots }) => () => h(`a`, { href: props.to }, slots[`default`]?.()) }));
    app.directive(`tooltip`, {});
    app.mount(el);
    return el;
};

// Rows are an accordion: the evidence sits behind the row's own chevron, the verbs stay on its headline.
const openRow = async (el: HTMLElement, index = 0): Promise<void> => {
    (el.querySelectorAll(`button[aria-expanded]`)[index] as HTMLElement | undefined)?.click();
    await nextTick();
};

const verbs = (el: HTMLElement): string[] =>
    // The header's fold isn't a row verb; it's the one button carrying `aria-pressed`, filtered out here.
    [...el.querySelectorAll(`button:not([aria-pressed])`)]
        .map((button) => button.textContent?.trim() ?? ``)
        .filter((label) => label !== ``)
        .filter((label) => !label.startsWith(`chromium`) && !label.startsWith(`zizmor`) && !label.startsWith(`p7zip`));

// The header press that reveals dismissed rows.
const unfold = async (el: HTMLElement): Promise<void> => {
    (el.querySelector(`button[aria-pressed]`) as HTMLElement | undefined)?.click();
    await nextTick();
};

afterEach(() => {
    decisions.length = 0;
    started.length = 0;
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
});

it(`heads the list the way the rest of the tab heads a section`, () => {
    const el = mount([TEMPLATABLE, HUMAN]);
    expect(el.textContent).toContain(`Installed at runtime`);
    expect(el.textContent).toContain(`lost on every rebuild`);
    expect(el.textContent).not.toContain(`playwright install --with-deps`);
});

it(`answers from the headline, without opening the row`, () => {
    const el = mount([TEMPLATABLE, HUMAN]);
    expect(verbs(el)).toEqual([`Add to the image`, `Dismiss`, `Ask an agent`, `Dismiss`]);
});

it(`opens on who installed it and how, each session a link to its conversation`, async () => {
    const el = mount([SPIKE]);
    expect(el.textContent).not.toContain(`--prefix`);
    await openRow(el);
    expect([...el.querySelectorAll(`a`)].map((link) => link.getAttribute(`href`))).toEqual([
        insidePath(BOX, page.agent(`keen-anchor-eq06`)),
        insidePath(BOX, page.agent(`ci-fix-attempt41`)),
    ]);
    expect(el.textContent).toContain(`npm install -g --prefix /tmp/oc2spike/gtest @opencode/cli@2.0.26`);
    // Not in the container now: said, since beside a scratch-folder command it is the tell.
    expect(el.textContent).toContain(`does not have it`);
    expect(el.textContent).toContain(`npm install -g @opencode/cli`);
});

it(`offers the deterministic fix where a step follows from the package name`, async () => {
    const el = mount([TEMPLATABLE]);
    await openRow(el);
    expect(el.textContent).toContain(`npx --yes playwright install --with-deps chromium-headless-shell`);
    expect(verbs(el)).toContain(`Add to the image`);
    expect(verbs(el).some((label) => label.includes(`Ask an agent`))).toBe(false);
    [...el.querySelectorAll(`button`)].find((button) => button.textContent?.includes(`Add to the image`))?.click();
    expect(decisions).toEqual([[`chromium-headless-shell`, `adopt`]]);
});

it(`hands the routing decision to an agent where no template can make it`, async () => {
    const el = mount([HUMAN]);
    await openRow(el);
    expect(el.textContent).toContain(`virtualenv`);
    expect(verbs(el).some((label) => label.includes(`Ask an agent`))).toBe(true);
    [...el.querySelectorAll(`button`)].find((button) => button.textContent?.includes(`Ask an agent`))?.click();
    expect(started).toHaveLength(1);
    expect(started[0]).toContain(`\`zizmor\` (pip)`);
    expect(started[0]).toContain(`3 sessions`);
    expect(started[0]).toContain(`.intentic/config/environment.d/zizmor.Dockerfile`);
});

it(`dismisses one entry, and lets that be undone`, async () => {
    const el = mount([HUMAN]);
    await openRow(el);
    [...el.querySelectorAll(`button`)].find((button) => button.textContent?.trim() === `Dismiss`)?.click();
    expect(decisions).toEqual([[`zizmor`, `dismiss`]]);

    app?.unmount();
    document.body.innerHTML = ``;
    decisions.length = 0;
    const dismissed = mount([{ ...HUMAN, declined: true }]);
    await unfold(dismissed);
    await openRow(dismissed);
    expect(dismissed.textContent).toContain(`Dismissed.`);
    expect(verbs(dismissed)).toContain(`Undo`);
    expect(verbs(dismissed).some((label) => label.includes(`Ask an agent`))).toBe(false);
    [...dismissed.querySelectorAll(`button`)].find((button) => button.textContent?.trim() === `Undo`)?.click();
    expect(decisions).toEqual([[`zizmor`, `restore`]]);
});

it(`folds an answered row out of the list`, async () => {
    const el = mount([TEMPLATABLE, { ...HUMAN, declined: true }]);
    expect(el.textContent).toContain(`chromium-headless-shell`);
    expect(el.textContent).not.toContain(`zizmor`);
    expect(el.textContent).toContain(`1 dismissed`);

    await unfold(el);
    expect(el.textContent).toContain(`zizmor`);
    expect([...el.querySelectorAll(`button[aria-expanded]`)].map((row) => row.textContent?.includes(`zizmor`))).toEqual([false, true]);
});

it(`says nothing of a list whose every entry is answered`, async () => {
    const el = mount([
        { ...HUMAN, declined: true },
        { ...TEMPLATABLE, declined: true },
    ]);
    expect(el.querySelectorAll(`button[aria-expanded]`)).toHaveLength(0);
    expect(el.textContent).not.toContain(`item`);
    expect(el.textContent).not.toContain(`lost on every rebuild`);
    expect(el.textContent).toContain(`2 dismissed`);
    await unfold(el);
    expect(el.querySelectorAll(`button[aria-expanded]`)).toHaveLength(2);
});

it(`asks nothing of an entry already waiting in the proposal above`, async () => {
    const el = mount([DRAFTED]);
    expect(el.textContent).toContain(`proposed`);
    await openRow(el);
    expect(el.textContent).toContain(`waiting for your approval`);
    expect(verbs(el)).not.toContain(`Add to the image`);
    expect(verbs(el)).toContain(`Dismiss`);
});

it(`offers a member the agent but none of the owner's decisions`, async () => {
    const el = mount([TEMPLATABLE, HUMAN], false);
    await openRow(el, 0);
    await openRow(el, 1);
    expect(verbs(el)).not.toContain(`Add to the image`);
    expect(verbs(el)).not.toContain(`Dismiss`);
    expect(verbs(el).some((label) => label.includes(`Ask an agent`))).toBe(true);
});

// The press labelled `label`, wherever it sits.
const press = (el: HTMLElement, label: string): void => {
    [...el.querySelectorAll(`button`)].find((button) => button.textContent?.trim() === label)?.click();
};

it(`says the daemon's advice under the headline, without opening the row`, () => {
    const el = mount([{ ...TEMPLATABLE, advice: { verdict: `dismiss`, reason: `repo-script`, path: `scripts/build-ic.sh` } }, { ...HUMAN, advice: { verdict: `add`, reason: `recurring` } }]);
    const lines = [...el.querySelectorAll(`[data-install-advice]`)].map((line) => line.textContent?.replace(/\s+/g, ` `).trim());
    expect(lines).toEqual([
        `Safe to dismiss · scripts/build-ic.sh installs it whenever a run needs it, so the image does not have to.`,
        `Worth keeping · 3 sessions needed it, and the container has it now.`,
    ]);
});

it(`answers a batch one command installed as one row, and opens it on its members`, async () => {
    const gone = { verdict: `wait`, reason: `gone` } as const;
    const meson = entry({ tool: `meson`, kind: `apt`, group: `meson`, live: false, advice: gone });
    const ninja = entry({ tool: `ninja-build`, kind: `apt`, group: `meson`, live: false, advice: gone });
    const el = mount([meson, ninja, HUMAN]);
    expect(el.querySelectorAll(`button[aria-expanded]`)).toHaveLength(2);
    expect(el.textContent).toContain(`meson, ninja-build`);
    expect(el.textContent).toContain(`2 installed together`);
    // The members agree, so the batch says it once.
    expect(el.querySelectorAll(`[data-install-advice]`)).toHaveLength(1);

    press(el, `Dismiss all`);
    expect(decisions).toEqual([
        [`meson`, `dismiss`],
        [`ninja-build`, `dismiss`],
    ]);

    await openRow(el, 0);
    expect(el.querySelectorAll(`[data-runtime-install-batch] [data-runtime-install]`)).toHaveLength(2);
    // Opened, the members do not repeat what the batch already said.
    expect(el.querySelectorAll(`[data-install-advice]`)).toHaveLength(1);
});

it(`folds a row nobody has installed in weeks away with the dismissed, and counts it apart`, async () => {
    const el = mount([TEMPLATABLE, { ...HUMAN, stale: true, advice: { verdict: `dismiss`, reason: `unused` } }, { ...DRAFTED, declined: true }]);
    expect(el.textContent).not.toContain(`zizmor`);
    expect(el.textContent).toContain(`1 unused · 1 dismissed`);
    await unfold(el);
    expect(el.textContent).toContain(`zizmor`);
    expect(el.textContent).toContain(`Last installed`);
});

it(`names each installing session by what it was about, and by its handle where it has no title`, async () => {
    const el = mount([{ ...SPIKE, sessionTitles: { "keen-anchor-eq06": `Try the opencode CLI` } }]);
    await openRow(el);
    expect([...el.querySelectorAll(`a`)].map((link) => link.textContent?.trim())).toEqual([`Try the opencode CLI`, `ci-fix-attempt41`]);
});
