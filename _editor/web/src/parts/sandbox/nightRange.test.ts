// Pins the one editor for a night's two times, drawn by the settings group and the Agents board moon's panel alike: a
// moved time says only itself, a cleared or unchanged one says nothing, and a cleared box shows the kept time again.
import "@intentic/testing/dom";
import { type App, createApp, h, nextTick } from "vue";
import NightRange from "./NightRange.vue";

let app: App | undefined;

const mount = (onChange: (change: object) => void): HTMLElement => {
    const host = document.createElement(`div`);
    document.body.append(host);
    app = createApp({ render: () => h(NightRange, { hours: { from: `23:00`, to: `07:00` }, onChange }) });
    app.mount(host);
    return host;
};

afterEach(() => {
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
});

const box = (host: HTMLElement, label: string): HTMLInputElement => host.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
const change = async (input: HTMLInputElement, value: string): Promise<void> => {
    input.value = value;
    input.dispatchEvent(new Event(`change`));
    await nextTick();
};

test(`shows both times, and a moved one says only itself`, async () => {
    const onChange = jest.fn();
    const host = mount(onChange);
    expect(box(host, `Night starts at`).value).toBe(`23:00`);

    await change(box(host, `Night ends at`), `06:30`);
    expect(onChange).toHaveBeenCalledWith({ to: `06:30` });
});

test(`a cleared or unchanged time says nothing, and the cleared box shows the kept time again`, async () => {
    const onChange = jest.fn();
    const host = mount(onChange);
    const from = box(host, `Night starts at`);

    await change(from, ``);
    expect(from.value).toBe(`23:00`);
    await change(from, `23:00`);
    expect(onChange).not.toHaveBeenCalled();
});
