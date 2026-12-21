// A skill's page beside the section: what the page reports becomes what happens to its side tab. Typing keeps the look
// from being replaced by the next press, a file of its folder opens as a file tab beside it, and a deletion closes it.
// The session replaces the new skill's tab on save, covered by skillPage.test.ts.
import "@intentic/testing/dom";
import { type App, createApp, defineComponent, h } from "vue";

const keepTab = jest.fn();
const closeTabs = jest.fn();
const revealSideView = jest.fn();

jest.doMock(`../../workbench/side/sideTabs`, () => ({
    keepTab,
    closeTabs,
    sideTabId: (view: string, input: Record<string, string>) => `${view}:${input[`skill`]}`,
}));
jest.doMock(`../../workbench/side/sideViews`, () => ({ revealSideView }));
// The page itself is SkillPage's own test; this stands in for it with one button per thing it reports.
jest.doMock(`../../features/sandbox/agent-settings/skills/SkillPage.vue`, () => ({
    default: defineComponent({
        emits: [`edited`, `open-file`, `gone`],
        setup: (_, { emit }) => () =>
            h(`div`, [
                h(`button`, { id: `edit`, onClick: () => emit(`edited`) }),
                h(`button`, { id: `file`, onClick: () => emit(`open-file`, `.agents/skills/unsloppify/scripts/scan.sh`) }),
                h(`button`, { id: `gone`, onClick: () => emit(`gone`) }),
            ]),
    }),
}));

const { default: SideSkill } = await import("./SideSkill.vue");

let app: App | undefined;

const mount = (skill: string, name: string): HTMLElement => {
    const host = document.createElement(`div`);
    document.body.append(host);
    app = createApp({ render: () => h(SideSkill, { input: { skill, name } }) });
    app.mount(host);
    return host;
};

const press = (host: HTMLElement, id: string): void => host.querySelector<HTMLElement>(`#${id}`)?.click();

afterEach(() => {
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
    for (const fn of [keepTab, closeTabs, revealSideView]) {
        fn.mockClear();
    }
});

test(`typing into it keeps the look, so the next skill pressed opens beside it instead of over it`, () => {
    const host = mount(`notes`, `notes`);
    press(host, `edit`);
    expect(keepTab).toHaveBeenCalledWith(`skill:notes`);
});

test(`a file of its folder opens as a file tab beside it, and the skill's own tab stays`, () => {
    const host = mount(`unsloppify`, `unsloppify`);
    press(host, `file`);
    expect(keepTab).toHaveBeenCalledWith(`skill:unsloppify`);
    expect(revealSideView).toHaveBeenCalledWith(`file`, { path: `.agents/skills/unsloppify/scripts/scan.sh` });
});

test(`a deleted skill takes its tab with it`, () => {
    const host = mount(`scratch`, `scratch`);
    press(host, `gone`);
    expect(closeTabs).toHaveBeenCalledWith(new Set([`skill:scratch`]));
});
