import "@intentic/testing/dom";
import {
    AppBrand,
    Avatar,
    BarChart,
    ChoiceRows,
    ColorPicker,
    DatePicker,
    DiffStat,
    EmptyState,
    FloatingAction,
    ImageView,
    InfoHint,
    InfoTable,
    installUi,
    Meter,
    MomentField,
    Notice,
    PageAction,
    PageHeader,
    Picker,
    ProgressRing,
    ProseField,
    PullToRefresh,
    SandboxLogo,
    SearchBar,
    SegmentRing,
    SegmentedControl,
    StatusTally,
    StepSection,
    TimeField,
} from "@intentic/ui";
import { addMonths, clockSlots } from "@intentic/ui/clock";
import { type App, createApp, defineComponent, h, nextTick, ref } from "vue";

let app: App | undefined;
afterEach(() => {
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
});

const mount = (render: () => unknown): HTMLElement => {
    const el = document.createElement(`div`);
    document.body.append(el);
    app = createApp(defineComponent(() => () => h(`div`, [render()].flat() as never)));
    installUi(app);
    app.mount(el);
    return el.firstElementChild as HTMLElement;
};

describe(`charts audit fixes`, () => {
    it(`Meter clamps NaN to 0%, provides aria-valuenow when value is undefined, and slides via transform for grow`, () => {
        const root = mount(() => [
            h(Meter, { value: Number.NaN, label: `CPU` }),
            h(Meter, { value: undefined, label: `Memory`, grow: true }),
        ]);
        const meters = [...root.querySelectorAll<HTMLElement>(`[role="meter"]`)];
        expect(meters[0]!.getAttribute(`aria-valuenow`)).toBe(`0`);
        expect(meters[0]!.firstElementChild!.getAttribute(`style`)).toContain(`translateX(-100%)`);
        expect(meters[1]!.getAttribute(`aria-valuenow`)).toBe(`0`);
        expect(meters[1]!.firstElementChild!.className).toContain(`ui-grow-slide`);
        expect(meters[1]!.firstElementChild!.getAttribute(`style`)).toContain(`translateX(-100%)`);
    });

    it(`ProgressRing handles NaN and SegmentRing allows seal overflow`, () => {
        const root = mount(() => [
            h(ProgressRing, { value: Number.NaN, size: 24 }),
            h(SegmentRing, { segments: 4, filled: 2, seal: `closed`, size: 22, stroke: 1.5 }),
        ]);
        const [ring, seg] = [...root.querySelectorAll(`svg`)];
        const arc = ring!.querySelectorAll(`circle`)[1]!;
        expect(arc.getAttribute(`stroke-dashoffset`)).not.toBe(`NaN`);
        expect(seg!.getAttribute(`class`)).toContain(`overflow-visible`);
    });

    it(`DiffStat mounts nothing when both sides are 0 and renders non-zero sides`, () => {
        const root = mount(() => [
            h(DiffStat, { additions: 0, deletions: 0 }),
            h(DiffStat, { additions: 3, deletions: 0 }),
        ]);
        expect(root.querySelectorAll(`span`)).toHaveLength(2); // outer + "+3"
        expect(root.textContent?.trim()).toBe(`+3`);
    });

    it(`BarChart shares one grid across rows, clamps negatives to 0%, and drops min-w-px at zero`, () => {
        const root = mount(() =>
            h(BarChart, {
                items: [
                    { label: `High`, value: 1000 },
                    { label: `Zero`, value: 0 },
                    { label: `Neg`, value: -50 },
                ],
            }),
        );
        const ul = root.querySelector(`ul`)!;
        expect(ul.className).toContain(`grid`);
        const rows = [...ul.querySelectorAll(`li`)];
        expect(rows[0]!.className).toContain(`grid-cols-subgrid`);
        const bars = rows.map((li) => li.children[1] as HTMLElement);
        expect(bars[0]!.style.width).toBe(`100%`);
        expect(bars[0]!.className).toContain(`min-w-px`);
        expect(bars[1]!.style.width).toBe(`0%`);
        expect(bars[1]!.className).not.toContain(`min-w-px`);
        expect(bars[2]!.style.width).toBe(`0%`);
        expect(bars[2]!.className).not.toContain(`min-w-px`);
    });

    it(`StatusTally keeps words and counts separated in textContent`, () => {
        const root = mount(() =>
            h(StatusTally, {
                items: [
                    { label: `running`, value: 3, variant: `success` },
                    { label: `stopped`, value: 1, variant: `neutral` },
                ],
            }),
        );
        expect(root.textContent?.replace(/\s+/g, ` `).trim()).toBe(`3 running · 1 stopped`);
    });
});

describe(`brand and feedback audit fixes`, () => {
    it(`AppBrand exposes role="img" and aria-label only for shape="mark"`, () => {
        const root = mount(() => [h(AppBrand, { shape: `mark` }), h(AppBrand, { shape: `lockup` })]);
        const [mark, lockup] = [...root.children];
        expect(mark!.getAttribute(`role`)).toBe(`img`);
        expect(mark!.getAttribute(`aria-label`)).toBe(`intentic`);
        expect(lockup!.getAttribute(`role`)).toBeNull();
        expect(lockup!.getAttribute(`aria-label`)).toBeNull();
    });

    it(`Avatar and SandboxLogo recover when src changes after an error`, async () => {
        const src = ref(`https://example.invalid/broken.png`);
        const root = mount(() => [h(Avatar, { size: 28, name: `Ada Lovelace`, src: src.value }), h(SandboxLogo, { size: 28, name: `Box`, image: src.value })]);
        const imgs = [...root.querySelectorAll(`img`)];
        expect(imgs).toHaveLength(2);
        imgs.forEach((img) => img.dispatchEvent(new Event(`error`)));
        await nextTick();
        expect(root.querySelectorAll(`img`)).toHaveLength(0);

        src.value = `https://example.invalid/fixed.png`;
        await nextTick();
        expect(root.querySelectorAll(`img`)).toHaveLength(2);
    });

    it(`EmptyState marks spin as a status region and breaks long tokens`, () => {
        const root = mount(() => h(EmptyState, { icon: `spinner`, spin: true, title: `Opening…`, line: `https://example.com/very-long-token` }));
        const box = root.firstElementChild as HTMLElement;
        expect(box.getAttribute(`role`)).toBe(`status`);
        expect(box.getAttribute(`aria-busy`)).toBe(`true`);
        expect(box.innerHTML).toContain(`break-words`);
    });

    it(`Notice breaks long tokens, wraps actions from natural width, and keeps dismiss on the outer row`, () => {
        const root = mount(() =>
            h(
                Notice,
                { of: { tone: `warning`, title: `https://example.com/unbreakable` }, dismissLabel: `Dismiss` },
                { actions: () => h(`button`, `Retry`) },
            ),
        );
        const box = root.firstElementChild!;
        expect(box.className).not.toContain(`flex-wrap`);
        const inner = box.querySelector(`:scope > div`)!;
        expect(inner.className).toContain(`flex-wrap`);
        const content = inner.querySelector(`:scope > span.break-words`)!;
        expect(content.className).toContain(`grow`);
        expect(content.className).toContain(`shrink-0`);
        expect(content.className).toContain(`basis-auto`);
        expect(content.className).toContain(`max-w-full`);
        expect(content.className).toContain(`min-w-0`);
        expect(content.className).not.toContain(`14rem`);
        const dismiss = box.querySelector(`:scope > button[aria-label="Dismiss"]`);
        expect(dismiss).not.toBeNull();
    });

    it(`InfoTable drops dead table align-top and wraps unbreakable cells`, () => {
        const root = mount(() => h(InfoTable, { rows: [[`URL`, `https://example.com/long`]] }));
        const table = root.querySelector(`table`)!;
        expect(table.classList.contains(`align-top`)).toBe(false);
        expect(table.querySelector(`td`)!.className).toContain(`wrap-anywhere`);
    });

    it(`InfoHint stays open on mouseleave while focused, wires aria-describedby, and closes on Escape`, async () => {
        const root = mount(() => h(InfoHint, { label: `Info` }, () => h(`span`, `Details`)));
        const outer = root.firstElementChild!;
        const trigger = outer.querySelector<HTMLElement>(`[tabindex="0"]`)!;
        trigger.dispatchEvent(new FocusEvent(`focusin`, { bubbles: true }));
        await nextTick();
        const tip = document.body.querySelector<HTMLElement>(`[role="tooltip"]`);
        expect(tip).not.toBeNull();
        expect(trigger.getAttribute(`aria-describedby`)).toBe(tip!.id);

        // Mouse leave while still keyboard-focused must keep the card visible.
        outer.dispatchEvent(new MouseEvent(`mouseleave`, { bubbles: true }));
        await nextTick();
        expect(document.body.querySelector(`[role="tooltip"]`)).not.toBeNull();

        // Escape dismisses the open card.
        document.dispatchEvent(new KeyboardEvent(`keydown`, { key: `Escape`, bubbles: true }));
        await nextTick();
        expect(document.body.querySelector(`[role="tooltip"]`)).toBeNull();
    });
});

describe(`forms and layout audit fixes`, () => {
    it(`clock helpers clamp month end on addMonths and guard non-positive clockSlots step`, () => {
        const jan31 = new Date(2026, 0, 31).getTime();
        const feb28 = new Date(addMonths(jan31, 1));
        expect([feb28.getFullYear(), feb28.getMonth(), feb28.getDate()]).toEqual([2026, 1, 28]);

        const mar31 = new Date(2026, 2, 31).getTime();
        const back = new Date(addMonths(mar31, -1));
        expect([back.getFullYear(), back.getMonth(), back.getDate()]).toEqual([2026, 1, 28]);

        expect(clockSlots(0).length).toBeGreaterThan(0);
        expect(clockSlots(-15).length).toBeGreaterThan(0);
    });

    it(`ColorPicker roves a single tab stop, navigates with arrows, and uses --ui-tile-ground offset`, async () => {
        const color = ref(`#2563eb`);
        const root = mount(() => h(ColorPicker, { modelValue: color.value, "onUpdate:modelValue": (v: string) => (color.value = v) }));
        const radios = [...root.querySelectorAll<HTMLButtonElement>(`[role="radio"]`)];
        expect(radios.filter((r) => r.tabIndex === 0)).toHaveLength(1);
        const first = radios[0]!;
        first.dispatchEvent(new KeyboardEvent(`keydown`, { key: `ArrowRight`, bubbles: true }));
        await nextTick();
        expect(color.value).not.toBe(`#2563eb`);
        expect(root.innerHTML).toContain(`ring-offset-(--ui-tile-ground)`);
    });

    it(`ChoiceRows applies text-sm to align check icon and dims disabled options`, () => {
        const pick = ref(`a`);
        const root = mount(() =>
            h(ChoiceRows, {
                modelValue: pick.value,
                options: [
                    { value: `a`, title: `First` },
                    { value: `b`, title: `Locked`, disabled: true },
                ],
            }),
        );
        const btn = root.querySelector<HTMLButtonElement>(`[data-choice="b"]`)!;
        expect(btn.className).toContain(`text-sm`);
        expect(btn.className).toContain(`ui-off`);
    });

    it(`ProseField puts min-w-0 on both grid cells`, () => {
        const text = ref(`hello`);
        const root = mount(() => h(ProseField, { modelValue: text.value }));
        const textarea = root.querySelector(`textarea`)!;
        expect(textarea.className).toContain(`min-w-0`);
        expect(textarea.previousElementSibling!.className).toContain(`min-w-0`);
    });

    it(`SearchBar reserves clear chip with invisible and ignores shortcut when disabled`, async () => {
        const q = ref(``);
        const root = mount(() => h(SearchBar, { modelValue: q.value, clearable: true, shortcut: `/`, disabled: true }));
        const clear = root.querySelector<HTMLButtonElement>(`.ui-search-clear`)!;
        expect(clear.style.display).not.toBe(`none`);
        expect(clear.className).toContain(`invisible`);
        expect(clear.getAttribute(`tabindex`)).toBe(`-1`);
        expect(root.querySelector(`kbd`)).toBeNull();

        const key = new KeyboardEvent(`keydown`, { key: `/`, bubbles: true, cancelable: true });
        window.dispatchEvent(key);
        expect(key.defaultPrevented).toBe(false);
    });

    it(`SegmentedControl skips disabled options on arrows/Home/End and keeps badge count in aria-label`, async () => {
        const selected = ref(`a`);
        const root = mount(() =>
            h(SegmentedControl, {
                modelValue: selected.value,
                "onUpdate:modelValue": (v: string) => (selected.value = v),
                options: [
                    { value: `a`, label: `All`, badge: 5, title: `Every item` },
                    { value: `b`, label: `Locked`, disabled: true },
                    { value: `c`, label: `Mine` },
                ],
            }),
        );
        const tabs = [...root.querySelectorAll<HTMLButtonElement>(`[role="tab"]`)];
        expect(tabs[0]!.getAttribute(`aria-label`)).toContain(`(5)`);
        tabs[0]!.dispatchEvent(new KeyboardEvent(`keydown`, { key: `ArrowRight`, bubbles: true }));
        await nextTick();
        expect(selected.value).toBe(`c`);
    });

    // The plate is the rail's "waits for you": a tab wears it only where its option names a tone, never for how many it holds.
    it.each([`pills`, `underline`] as const)(`SegmentedControl %s draws how many plainly and only a toned option on the plate`, (variant) => {
        const root = mount(() =>
            h(SegmentedControl, {
                modelValue: `installed`,
                variant,
                options: [
                    { value: `installed`, label: `Installed`, badge: 31 },
                    { value: `failing`, label: `Failing`, badge: 2, tone: `danger` },
                    { value: `running`, label: `Running`, mark: `spinner`, markSpin: true },
                    { value: `owed`, label: `Owed`, mark: `exclamation-circle`, tone: `warning` },
                    { value: `none`, label: `None`, badge: 0, tone: `info` },
                ],
            }),
        );
        const drawn = [...root.querySelectorAll<HTMLElement>(`[role="tab"]`)].map((tab) => ({
            text: tab.textContent?.trim(),
            plate: tab.innerHTML.match(/bg-\w+-plate|text-(?:warning|danger)/u)?.[0],
        }));
        expect(drawn).toEqual([
            { text: `Installed31`, plate: undefined },
            { text: `Failing2`, plate: `bg-danger-plate` },
            { text: `Running`, plate: undefined },
            // The attention glyph is a disc of its own: the tone's ink, no plate behind it.
            { text: `Owed`, plate: `text-warning` },
            { text: `None`, plate: undefined },
        ]);
    });

    it(`Picker includes chosen value in closed aria-label`, () => {
        const model = ref(`sonnet`);
        const root = mount(() =>
            h(Picker, {
                modelValue: model.value,
                ariaLabel: `Model`,
                options: [
                    { value: `sonnet`, label: `Claude Sonnet` },
                    { value: `opus`, label: `Claude Opus` },
                ],
            }),
        );
        const trigger = root.querySelector<HTMLButtonElement>(`button[aria-haspopup="listbox"]`)!;
        expect(trigger.getAttribute(`aria-label`)).toBe(`Model: Claude Sonnet`);
    });

    it(`TimeField and MomentField clear stale model on unreadable blur or cleared time`, async () => {
        const clock = ref(`14:00`);
        const moment = ref(`2026-10-28T14:00`);
        const root = mount(() => [
            h(TimeField, { modelValue: clock.value, "onUpdate:modelValue": (v: string) => (clock.value = v) }),
            h(MomentField, { modelValue: moment.value, "onUpdate:modelValue": (v: string) => (moment.value = v) }),
        ]);
        const [timeInput, momentTimeInput] = [...root.querySelectorAll<HTMLInputElement>(`input[role="combobox"]`)];
        // Typing partial invalid string while focused does not flash aria-invalid immediately.
        timeInput!.dispatchEvent(new FocusEvent(`focus`));
        timeInput!.value = `25`;
        timeInput!.dispatchEvent(new Event(`input`));
        await nextTick();
        expect(timeInput!.getAttribute(`aria-invalid`)).toBe(`false`);
        // Blurring marks invalid and clears stale model value.
        timeInput!.dispatchEvent(new FocusEvent(`blur`));
        await nextTick();
        expect(timeInput!.getAttribute(`aria-invalid`)).toBe(`true`);
        expect(clock.value).toBe(``);

        // Clearing MomentField's time clears `moment` instead of keeping old clock.
        momentTimeInput!.value = ``;
        momentTimeInput!.dispatchEvent(new Event(`input`));
        await nextTick();
        expect(moment.value).toBe(``);
    });

    it(`PageHeader puts ui-page-header on the title row only, StepSection omits empty disc, and PageAction disables links`, () => {
        const root = mount(() => [
            h(PageHeader, { title: `Settings`, description: `Configure workspace.` }),
            h(StepSection, { title: `LongUnbreakableTitle` }),
            h(PageAction, { label: `Docs`, icon: `external-link`, href: `https://example.com`, disabled: true }),
        ]);
        const bar = root.querySelector(`.ui-page-header`)!;
        expect(bar.tagName).toBe(`DIV`);
        expect(bar.querySelector(`p`)).toBeNull();

        const section = root.querySelector(`section.ui-card`)!;
        expect(section.querySelector(`.rounded-full`)).toBeNull();
        expect(section.querySelector(`h2`)!.className).toContain(`break-words`);

        const link = root.querySelector(`a`)!;
        expect(link.hasAttribute(`href`)).toBe(false);
        expect(link.getAttribute(`aria-disabled`)).toBe(`true`);
    });

    it(`FloatingAction forwards async click to Button press-lock`, async () => {
        const deferred = Promise.withResolvers<void>();
        const calls = jest.fn(() => deferred.promise);
        const root = mount(() => h(FloatingAction, { label: `Upload`, icon: `plus`, onClick: calls }));
        const btn = root.querySelector<HTMLButtonElement>(`button`)!;
        btn.click();
        await nextTick();
        expect(btn.disabled).toBe(true);
        btn.click();
        expect(calls).toHaveBeenCalledTimes(1);
        deferred.resolve();
    });

    it(`DatePicker PageDown from Jan 31 clamps to Feb 28`, async () => {
        const jan31 = new Date(2026, 0, 31).getTime();
        const root = mount(() => h(DatePicker, { modelValue: jan31, now: jan31 }));
        const grid = root.querySelector<HTMLElement>(`[role="grid"]`)!;
        grid.dispatchEvent(new KeyboardEvent(`keydown`, { key: `PageDown`, bubbles: true }));
        await nextTick();
        const feb28 = new Date(2026, 1, 28).getTime();
        expect(grid.querySelector(`[data-day="${feb28}"]`)?.getAttribute(`tabindex`)).toBe(`0`);
    });

    it(`PullToRefresh does not run onRefresh on touchcancel`, async () => {
        const onRefresh = jest.fn();
        const root = mount(() => h(PullToRefresh, { onRefresh }, () => h(`div`, `rows`)));
        const el = root.firstElementChild!;
        el.dispatchEvent(new Event(`touchcancel`));
        await nextTick();
        expect(onRefresh).not.toHaveBeenCalled();
    });

    it(`ImageView ignores Ctrl+1 and does not emit fit:false on a no-op arrow press`, async () => {
        const emitted: unknown[] = [];
        const root = mount(() =>
            h(ImageView, {
                src: `data:image/png;base64,iVBORw0KGgo=`,
                view: { fit: true },
                "onUpdate:view": (v: unknown) => emitted.push(v),
            }),
        );
        const viewport = root.querySelector<HTMLElement>(`[role="group"]`)!;
        const img = root.querySelector<HTMLImageElement>(`img`)!;
        Object.defineProperty(img, `naturalWidth`, { value: 100 });
        Object.defineProperty(img, `naturalHeight`, { value: 100 });
        img.dispatchEvent(new Event(`load`));
        await nextTick();

        const ctrl1 = new KeyboardEvent(`keydown`, { key: `1`, ctrlKey: true, bubbles: true, cancelable: true });
        viewport.dispatchEvent(ctrl1);
        expect(ctrl1.defaultPrevented).toBe(false);

        viewport.dispatchEvent(new KeyboardEvent(`keydown`, { key: `ArrowRight`, bubbles: true }));
        await nextTick();
        expect(emitted).toEqual([]);
    });
});
