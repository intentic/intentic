import "@intentic/testing/dom";
import { defineComponent, h, nextTick } from "vue";
import { mounting } from "../../../../testing/mounting";

jest.doMock("../../../../client/sandbox/sandboxClient", () => ({ sandboxBlob: (path: string) => Promise.resolve(new Blob([path])) }));
const { default: CompareDiffView } = await import("../CompareDiffView.vue");
const mount = mounting();

// A compare component that gives up on what it was handed.
const Redline = defineComponent({
    props: { before: Blob, after: Blob },
    emits: [`failed`],
    setup: (props, { emit }) => () => h(`button`, { id: `fail`, onClick: () => emit(`failed`, `Not a Word document: ${props.before?.size}/${props.after?.size}`) }),
});

it(`turns the component's refusal of the two versions into the two readings that can still be had`, async () => {
    const asked: string[] = [];
    const element = mount(CompareDiffView, {
        path: `spec.docx`,
        before: `/one`,
        after: `/three`,
        compare: () => Promise.resolve(Redline),
        onText: () => asked.push(`text`),
        onSides: () => asked.push(`sides`),
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    element.querySelector<HTMLButtonElement>(`#fail`)?.click();
    await nextTick();
    expect(element.textContent).toContain(`Not a Word document: 4/6`);
    element.querySelectorAll(`button`).forEach((button) => button.click());
    expect(asked).toEqual([`text`, `sides`]);
});
