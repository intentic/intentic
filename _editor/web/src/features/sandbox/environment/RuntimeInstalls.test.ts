// Pins the per-state verbs (add to the image, ask an agent, dismiss) for a runtime install the daemon can report but
// never resolve without one.
import "@intentic/testing/dom";
import type { EnvironmentRecurring } from "@intentic/sandbox-contract/schemas/environment";
import { computed, defineComponent, h, nextTick, ref } from "vue";
import { mounting } from "../../../testing/mounting";

const draw = mounting();

// Fetch is stubbed to fail, mirroring an offline sandbox, so every mark paints its glyph tier.
globalThis.fetch = (() => Promise.resolve({ ok: false })) as unknown as typeof globalThis.fetch;

// Starting a turn opens a chat through app-wide singletons; this captures the press instead.
const started: string[] = [];
jest.doMock(`../../../models/fleet/agentActions`, () => ({ startAgent: (prompt: string) => started.push(prompt) }));

// Whether the reader may start an agent: everyone but a viewer.
const drives = ref(true);
jest.doMock(`../../../client/sandbox/useTier`, () => ({ useTier: () => ({ canDrive: computed(() => drives.value) }) }));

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

const decisions: [string, string][] = [];

const mount = (entries: EnvironmentRecurring[], canOperate = true): HTMLElement => {
    return draw(RuntimeInstalls, {
                entries,
                canOperate,
                busy: false,
                onDecide: (tools: readonly string[], decision: string) => decisions.push(...tools.map((tool): [string, string] => [tool, decision])),
            }, { plugins: [(app) => app.component(`RouterLink`, defineComponent({ props: { to: { type: String, default: `` } }, setup: (props, { slots }) => () => h(`a`, { href: props.to }, slots[`default`]?.()) }))] });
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

afterEach(() => {
    decisions.length = 0;
    started.length = 0;
    drives.value = true;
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

it(`offers a member the agent but none of the owner's decisions`, async () => {
    const el = mount([TEMPLATABLE, HUMAN], false);
    await openRow(el, 0);
    await openRow(el, 1);
    expect(verbs(el)).not.toContain(`Add to the image`);
    expect(verbs(el)).not.toContain(`Dismiss`);
    expect(verbs(el).some((label) => label.includes(`Ask an agent`))).toBe(true);
});

// A viewer runs no agents: the daemon would refuse the one this starts.
it(`shows a viewer the installs with no press of any kind`, () => {
    drives.value = false;
    const el = mount([TEMPLATABLE, HUMAN], false);
    expect(el.textContent).toContain(`zizmor`);
    expect(verbs(el)).toEqual([]);
});

// The press labelled `label`, wherever it sits.
const press = (el: HTMLElement, label: string): void => {
    [...el.querySelectorAll(`button`)].find((button) => button.textContent?.trim() === label)?.click();
};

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
