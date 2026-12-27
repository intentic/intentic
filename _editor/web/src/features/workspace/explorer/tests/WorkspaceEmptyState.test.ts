// What an empty workspace offers a newcomer: the way to clone a repository in, on the pane rather than behind a dialog.
import "@intentic/testing/dom";
import { VueQueryPlugin } from "@tanstack/vue-query";
import { nextTick } from "vue";
import { adoptSandboxMode } from "../../../../app/useAudience";
import { queryClient } from "../../../../lib/queryPersistence";
import WorkspaceEmptyState from "../WorkspaceEmptyState.vue";
import { mounting } from "../../../../testing/mounting";

const mount = mounting();
const buttonSaying = (el: HTMLElement, text: string): HTMLButtonElement | undefined =>
    [...el.querySelectorAll(`button`)].find((button) => button.textContent?.includes(text));

it(`shows the clone field immediately, and enables submission only for a nonempty address`, async () => {
    const el = mount(WorkspaceEmptyState, {}, { plugins: [(app) => app.use(VueQueryPlugin, { queryClient })] });

    const field = el.querySelector<HTMLInputElement>(`#clone-url`);
    expect(field).not.toBeNull();
    expect(field!.value).toBe(``);
    expect(buttonSaying(el, `Clone`)!.disabled).toBe(true);

    for (const [address, disabled] of [
        [`   `, true],
        [`https://github.com/owner/repo`, false],
        [``, true],
    ] as const) {
        field!.value = address;
        field!.dispatchEvent(new Event(`input`, { bubbles: true }));
        await nextTick();

        expect(buttonSaying(el, `Clone`)!.disabled).toBe(disabled);
    }
});

it(`keeps a Git address behind a press for a reader of plain words`, async () => {
    adoptSandboxMode(`hands-off`);
    const el = mount(WorkspaceEmptyState, {}, { plugins: [(app) => app.use(VueQueryPlugin, { queryClient })] });
    expect(el.textContent).toContain(`Your files`);
    expect(el.textContent).not.toMatch(/\b(workspace|code|clone|repository)\b/i);
    expect(el.querySelector(`#clone-url`)).toBeNull();
    buttonSaying(el, `Or from a Git address`)!.click();
    await nextTick();
    expect(el.querySelector(`#clone-url`)).not.toBeNull();
    adoptSandboxMode(`hands-on`);
});
