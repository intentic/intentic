import { type App, createApp, defineComponent, h, nextTick, ref } from "vue";

// Which keys reach the player: those pressed on it, and those pressed on nothing while it was the last thing opened or
// pressed. The film is stood in by the numbers an element would say, which the test DOM has none of.
jest.doMock("@intentic/extension-ui", () => ({
    Icon: defineComponent({ setup: () => () => null }),
    Button: defineComponent({ setup: () => () => null }),
    useDevice: () => ({ coarse: ref(false) }),
    vAction: {},
}));
jest.doMock("@intentic/extension-ui/format", () => ({ formatDuration: String }));
jest.doMock("./i18n.js", () => ({ t: (key: string) => key }));
const { default: MediaViewer } = await import("./MediaViewer.vue");

const DURATION = 120;
const path = ref(`film.webm`);
let app: App | undefined;
let root: HTMLElement;
let shown: boolean;

const film = (): HTMLVideoElement => root.querySelector(`video`)!;
const largePlay = (): HTMLButtonElement | null => root.querySelector(`button[aria-label="mediaViewer.play"].absolute`);

/** A key as the browser sends it: to what has the keyboard, which is the body when nothing does. */
const press = (key: string, init: KeyboardEventInit = {}): KeyboardEvent => {
    const event = new KeyboardEvent(`keydown`, { key, bubbles: true, cancelable: true, ...init });
    (document.activeElement ?? document.body).dispatchEvent(event);
    return event;
};
const pointAt = (element: Element): void => void element.dispatchEvent(new Event(`pointerdown`, { bubbles: true }));

beforeEach(async () => {
    shown = true;
    path.value = `film.webm`;
    root = document.createElement(`div`);
    document.body.append(root);
    app = createApp({ render: () => h(MediaViewer, { path: path.value, src: `/film` }) });
    app.directive(`tooltip`, {});
    app.mount(root);
    const stage = root.firstElementChild as HTMLElement;
    stage.getClientRects = () => (shown ? [{}] : []) as unknown as DOMRectList;
    let at = 50;
    let paused = true;
    Object.defineProperties(film(), {
        videoWidth: { value: 640 },
        duration: { value: DURATION },
        currentTime: {
            get: () => at,
            set: (to: number) => {
                at = to;
            },
        },
        paused: { get: () => paused },
        play: {
            value: async () => {
                paused = false;
                film().dispatchEvent(new Event(`play`));
            },
        },
    });
    film().dispatchEvent(new Event(`loadedmetadata`));
    film().dispatchEvent(new Event(`timeupdate`));
    await nextTick();
});

afterEach(() => {
    app?.unmount();
    app = undefined;
    document.body.replaceChildren();
});

it(`answers the keyboard as soon as a film is open`, () => {
    expect(document.activeElement).toBe(document.body);
    expect(press(`ArrowRight`).defaultPrevented).toBe(true);
    expect(film().currentTime).toBe(55);
    press(`ArrowLeft`);
    press(`ArrowLeft`);
    expect(film().currentTime).toBe(45);
});

it(`goes on answering after the large Play, which goes with the keyboard on it`, async () => {
    const button = largePlay()!;
    pointAt(button);
    button.focus();
    button.click();
    await nextTick();
    expect([largePlay(), film().paused, document.activeElement]).toEqual([null, false, document.body]);
    press(`ArrowRight`);
    expect(film().currentTime).toBe(55);
});

it(`moves once for a key pressed on the player itself`, () => {
    (root.firstElementChild as HTMLElement).focus();
    press(`ArrowRight`);
    expect(film().currentTime).toBe(55);
});

it(`leaves the keys to what else was pressed, until the player is pressed or opens another file`, async () => {
    const chat = document.createElement(`p`);
    document.body.append(chat);
    pointAt(chat);
    expect(press(`ArrowRight`).defaultPrevented).toBe(false);
    pointAt(film());
    press(`ArrowRight`);
    expect(film().currentTime).toBe(55);
    pointAt(chat);
    path.value = `other.webm`;
    await nextTick();
    press(`ArrowRight`);
    expect(film().currentTime).toBe(60);
});

it(`takes no key from a field, a chord, what answered it already, or while out of sight`, () => {
    const field = document.createElement(`input`);
    document.body.append(field);
    field.focus();
    press(`ArrowRight`);
    field.blur();
    press(`ArrowRight`, { altKey: true });
    const answer = (event: Event): void => event.preventDefault();
    document.body.addEventListener(`keydown`, answer);
    press(`ArrowRight`);
    document.body.removeEventListener(`keydown`, answer);
    shown = false;
    press(`ArrowRight`);
    expect(film().currentTime).toBe(50);
});

it(`hears nothing once closed`, () => {
    app?.unmount();
    app = undefined;
    expect(press(`ArrowRight`).defaultPrevented).toBe(false);
});
