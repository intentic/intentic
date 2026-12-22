// Pins the one editor for how long nobody is at the editor before the owner counts as away, drawn by the settings group and
// the Agents board moon's panel alike: a number is taken to the nearest the sandbox accepts, and a cleared or unchanged
// box says nothing and shows the kept one.
import "@intentic/testing/dom";
import { type App, createApp, h, nextTick } from "vue";
import AwayMinutes from "./AwayMinutes.vue";

let app: App | undefined;

const mount = (onChange: (minutes: number) => void): HTMLInputElement => {
    const host = document.createElement(`div`);
    document.body.append(host);
    app = createApp({ render: () => h(AwayMinutes, { minutes: 30, onChange }) });
    app.mount(host);
    return host.querySelector<HTMLInputElement>(`input[aria-label="Minutes with nobody at the editor"]`)!;
};

afterEach(() => {
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
});

const change = async (input: HTMLInputElement, value: string): Promise<void> => {
    input.value = value;
    input.dispatchEvent(new Event(`change`));
    await nextTick();
};

test(`shows the kept minutes, and a new number is said as it is`, async () => {
    const onChange = jest.fn();
    const box = mount(onChange);
    expect(box.value).toBe(`30`);

    await change(box, `90`);
    expect(onChange).toHaveBeenCalledWith(90);
});

test.each([
    [`1`, 5],
    [`12.4`, 12],
    [`99999`, 1440],
])(`%s is taken to the nearest the sandbox accepts`, async (typed, taken) => {
    const onChange = jest.fn();
    const box = mount(onChange);

    await change(box, typed);
    expect(onChange).toHaveBeenCalledWith(taken);
    expect(box.value).toBe(String(taken));
});

test(`a cleared or unchanged box says nothing and shows the kept number`, async () => {
    const onChange = jest.fn();
    const box = mount(onChange);

    await change(box, ``);
    expect(box.value).toBe(`30`);
    await change(box, `30`);
    expect(onChange).not.toHaveBeenCalled();
});
