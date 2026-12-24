// The group's one load-bearing claim: this switch is somebody agreeing to run a command written in a file they may not
// have read, so the row has to show the command itself, and a declaration that changed since they agreed has to read as
// held rather than as running.
import "@intentic/testing/dom";
import type { RepoChecksSummary } from "@intentic/sandbox-contract/schemas/settings";
import PrimeVue from "primevue/config";
import { computed, nextTick, ref } from "vue";
import { timeAgo } from "@intentic/ui";
import { mounting } from "../../../../testing/mounting";

const draw = mounting();

const repos = ref<RepoChecksSummary[] | undefined>([]);
const adopt = jest.fn();

jest.doMock(`../../../../models/sandbox/environment/useRepoChecks`, () => ({
    useRepoChecks: () => ({
        repos,
        adopt,
        pending: ref(undefined),
        error: ref(undefined),
        loaded: computed(() => ({ state: `ready`, data: repos.value ?? [], refreshing: false, refreshError: undefined })),
        busy: ref(false),
    }),
}));

const { default: AgentRepoChecks } = await import("./AgentRepoChecks.vue");

const mount = (): HTMLElement => {
    return draw(AgentRepoChecks, {}, { plugins: [(app) => app.use(PrimeVue)] });
};

afterEach(() => {
    repos.value = [];
    adopt.mockClear();
});

const declaring = (over: Partial<RepoChecksSummary> = {}): RepoChecksSummary => ({
    repo: `intentic`,
    path: `intentic/.intentic/checks.json`,
    checks: [{ when: `edit`, run: `pnpm exec eslint {file}` }],
    fired: [null],
    adopted: true,
    changed: false,
    ...over,
});

const FIVE_DAYS_AGO = Date.now() - 5 * 86_400_000;

test(`the row prints the command it would run, and switching it on adopts that repository by name`, async () => {
    repos.value = [declaring({ adopted: false })];
    const host = mount();
    expect(host.textContent).toContain(`pnpm exec eslint {file}`);
    host.querySelector<HTMLElement>(`[aria-label^="Run the checks"]`)!.click();
    await nextTick();
    expect(adopt).toHaveBeenCalledWith(`intentic`, true);
});

// A check added to an agreed file waits on its own; the checks the owner already read keep running and say so.
test(`a declaration that gained a check runs what was agreed to, and marks only the new one as waiting`, () => {
    repos.value = [
        declaring({
            adopted: false,
            changed: true,
            checks: [
                { when: `edit`, run: `pnpm exec eslint {file}` },
                { when: `turn`, run: `node warm.mjs` },
            ],
            fired: [FIVE_DAYS_AGO, null],
            held: [false, true],
        }),
    ];
    const host = mount();
    expect(host.textContent).toContain(`Partly paused: 1 new or changed check waits for you`);
    const lines = [...host.querySelectorAll(`li`)];
    const eslint = lines.find((line) => line.textContent?.includes(`eslint`));
    const warm = lines.find((line) => line.textContent?.includes(`warm.mjs`));
    expect(eslint?.textContent).toContain(timeAgo(FIVE_DAYS_AGO, { days: true }));
    expect(eslint?.className).not.toContain(`opacity-60`);
    expect(warm?.textContent).toContain(`waits for you`);
    expect(warm?.className).toContain(`opacity-60`);
});

// An older sandbox says only `changed`: the whole file reads as paused, as it is there.
test(`a changed declaration that says nothing of which checks wait reads as wholly paused`, () => {
    repos.value = [declaring({ adopted: false, changed: true, fired: [FIVE_DAYS_AGO] })];
    const host = mount();
    expect(host.textContent).toContain(`Paused: changed since you switched it on`);
    expect(host.textContent).not.toContain(timeAgo(FIVE_DAYS_AGO, { days: true }));
    expect(host.querySelector(`li`)?.textContent).toBe(`pnpm exec eslint {file}waits for you`);
});
