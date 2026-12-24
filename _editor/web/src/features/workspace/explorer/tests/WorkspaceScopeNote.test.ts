// A new user created a project, found the tree showing only its README, took that for missing files and deleted the
// project: the chip in the status strip was the only sign the whole workspace had narrowed to it.
import "@intentic/testing/dom";
import { computed, ref } from "vue";
import { mounting } from "../../../../testing/mounting";

const scope = ref(``);
jest.doMock(`../../../../app/workspaceScope`, () => ({ workspaceDir: computed(() => scope.value) }));
const setProjectScope = jest.fn();
jest.doMock(`../../../../app/projectScope`, () => ({ setProjectScope: (project: string | undefined) => setProjectScope(project) }));

// The line about another copy on screen is its own component's to say (WorkspaceViewNote.vue).
jest.doMock(`../WorkspaceViewNote.vue`, () => ({ default: { render: () => null } }));

const { default: WorkspaceScopeNote } = await import("../WorkspaceScopeNote.vue");

const mount = mounting();

it(`says the tree shows one project only, and lifts it on a press`, () => {
    scope.value = `cerberus`;
    const el = mount(WorkspaceScopeNote);
    expect(el.textContent).toContain(`cerberus only`);
    el.querySelector(`button`)?.click();
    expect(setProjectScope).toHaveBeenCalledWith(undefined);
});
