import "@intentic/testing/dom";
import { effectScope, nextTick, ref } from "vue";
import { type KeptForm, rememberPer, useKeptForm } from "@intentic/ui";

// What was typed into a form is there again when its writer comes back to it, open as they left it, until it is saved or
// cancelled; an empty form keeps nothing.

interface Person {
    email: string;
    areas: string[];
}
const empty = (): Person => ({ email: ``, areas: [] });

const visit = (): { readonly form: KeptForm<Person>; readonly leave: () => void } => {
    const scope = effectScope();
    const form = scope.run(() => useKeptForm(`access.person`, empty));
    if (form === undefined) {
        throw new Error(`effect scope did not run`);
    }
    return { form, leave: () => scope.stop() };
};

const sandbox = ref<string | undefined>(`one`);

beforeEach(() => {
    localStorage.clear();
    sandbox.value = `one`;
    rememberPer(() => sandbox.value);
});
afterEach(() => rememberPer(() => undefined));

it(`is open again with its words after its page was left, in the tick of the last key too`, () => {
    const first = visit();
    first.form.open.value = true;
    first.form.words.value.email = `ana@example.com`;
    first.form.words.value.areas.push(`files`);
    first.leave();

    const second = visit();
    expect(second.form.open.value).toBe(true);
    expect(second.form.words.value).toEqual({ email: `ana@example.com`, areas: [`files`] });
    second.leave();
});

it(`keeps the words of a form that was closed, and leaves it closed`, async () => {
    const first = visit();
    first.form.open.value = true;
    first.form.words.value.email = `ana@example.com`;
    await nextTick();
    first.form.open.value = false;
    first.leave();

    const second = visit();
    expect(second.form.open.value).toBe(false);
    expect(second.form.words.value.email).toBe(`ana@example.com`);
    second.leave();
});

it(`starts empty and closed once it was saved or cancelled, and leaves nothing behind`, () => {
    const first = visit();
    first.form.open.value = true;
    first.form.words.value.email = `ana@example.com`;
    first.form.clear();
    first.leave();
    expect(localStorage.length).toBe(0);

    const second = visit();
    expect(second.form.open.value).toBe(false);
    expect(second.form.words.value).toEqual(empty());
    second.leave();
});

it(`keeps nothing for a form that was only opened`, () => {
    const first = visit();
    first.form.open.value = true;
    first.leave();
    expect(localStorage.length).toBe(0);
});

it(`shows another sandbox its own words`, () => {
    const here = visit();
    here.form.words.value.email = `ana@example.com`;
    sandbox.value = `two`;
    expect(here.form.words.value.email).toBe(``);
    sandbox.value = `one`;
    expect(here.form.words.value.email).toBe(`ana@example.com`);
    here.leave();
});

it(`gives a form that gained a field since its words were kept that field, empty`, () => {
    const scope = effectScope();
    scope.run(() => {
        useKeptForm<{ email: string }>(`access.person`, () => ({ email: `` })).words.value.email = `ana@example.com`;
    });
    scope.stop();
    const later = visit();
    expect(later.form.words.value).toEqual({ email: `ana@example.com`, areas: [] });
    later.leave();
});
