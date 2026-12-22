import PrimeVue from "primevue/config";
import PrimeButton from "primevue/button";
import ButtonStyle from "primevue/button/style";
import CheckboxStyle from "primevue/checkbox/style";
import ContextMenuStyle from "primevue/contextmenu/style";
import DialogStyle from "primevue/dialog/style";
import DrawerStyle from "primevue/drawer/style";
import PopoverStyle from "primevue/popover/style";
import ToggleSwitchStyle from "primevue/toggleswitch/style";
import { type App, createVNode, markRaw, render } from "vue";
import Icon from "./components/primitives/Icon.vue";
import { installI18n } from "./i18n/index.js";
import { Theme } from "./styles/theme.js";
import { vAction } from "./lib/pressAction.js";
import { vLongpress } from "./lib/longPress.js";
import { vMiddleclick } from "./lib/middleClick.js";
import { stabilizeStyleWrites } from "./lib/styleStability.js";
import { vTooltip } from "./lib/tooltip.js";

// Every `primevue/<component>/style` module exports a default at runtime, but its declared types omit it (and the
// loader methods `BaseStyle` doesn't declare), so a default import types as the namespace. This interface is the
// shape those modules actually export.
interface PrimeComponentStyle {
    name: string;
    getComponentTheme: () => { css?: string | undefined; style?: string | undefined };
    load: (css: string | undefined, options: { name: string }) => unknown;
    loadStyle: (options: { name: string }, style: string | undefined) => unknown;
}
const asComponentStyle = (style: unknown): PrimeComponentStyle => style as PrimeComponentStyle;
const primeComponentStyles = [ButtonStyle, CheckboxStyle, ContextMenuStyle, DialogStyle, DrawerStyle, PopoverStyle, ToggleSwitchStyle].map(
    asComponentStyle,
);

// PrimeVue writes component theme CSS at runtime, not in the app stylesheet, so a component first reached via a
// lazy route would append its `<style>` nodes late. Preload every PrimeVue import here at boot, alongside the
// common theme, so navigation never changes stylesheet ownership.
const preloadPrimeComponentStyles = (): void => {
    for (const style of primeComponentStyles) {
        const component = style.getComponentTheme();
        style.load(component.css, { name: `${style.name}-variables` });
        style.loadStyle({ name: `${style.name}-style` }, component.style);
    }
};

// THE SHEETS PRIMEVUE WRITES WITH ITS FIRST COMPONENT, WRITTEN NOW. Its base sheet, its layer order and the ripple's come
// with whichever component is made first, and a page draws none until a dialog opens (<Button> is the kit's own). These
// carry `@layer`, and one arriving has the browser work out every element's style again: the first press that drew a
// button used to restyle the whole page, 84-100ms for 13,000 elements (2026-12-22). So one is made here, off the page.
const writeSharedPrimeStyles = (app: App): void => {
    const off = document.createElement(`div`);
    const first = createVNode(PrimeButton);
    // oxlint-disable-next-line no-underscore-dangle -- the app's context, which Vue gives a vnode rendered by hand no other way to.
    first.appContext = app._context;
    render(first, off);
    render(null, off);
};

// Design system's single entry point: wires the PrimeVue preset, dark-mode selector, and `cssLayer` order
// (`utilities` last, so Tailwind always beats PrimeVue). Call once from the app's main.ts.
export function installUi(app: App): void {
    // Before anything else: components in this kit translate their own labels, so `$t` has to exist for every one of
    // them, in every app that mounts the kit. Installing it here rather than asking each entry point to remember is
    // what stops a missing call from surfacing as a blank label deep in a lazy view. The catalogs are separate and
    // asynchronous — `startI18n()` is what an entry point awaits before it mounts.
    installI18n(app);
    app.use(PrimeVue, {
        ripple: true,
        theme: {
            // RAW, SO VUE NEVER WALKS IT. PrimeVue keeps its options in `reactive()` and deep-watches them, and the preset is
            // Aura's every token for every component: making it reactive proxied and tracked thousands of nested objects
            // before the first mount, ~17 ms of the 42 ms PrimeVue's setup took without CPU throttling (profile,
            // 2026-11-18), and every token read after went through a proxy. Nothing changes the preset in place; a new
            // theme is a new value, which the watcher on `theme` still sees.
            preset: markRaw(Theme),
            options: {
                darkModeSelector: `[data-mode="dark"]`,
                cssLayer: {
                    name: `primeng`,
                    order: `theme, base, primeng, components, utilities`,
                },
            },
        },
    });
    // PrimeVue re-writes its style nodes' bytes on every `updated` hook, flashing the document; hold them stable before
    // the first write.
    stabilizeStyleWrites(`style[data-primevue-style-id]`);
    preloadPrimeComponentStyles();
    writeSharedPrimeStyles(app);
    // Registers `v-tooltip` globally so it works in any component; this is the app's own directive, not PrimeVue's.
    app.directive(`tooltip`, vTooltip);
    // Touch counterpart of the context menu: `v-longpress` opens bottom sheets on coarse-pointer devices.
    app.directive(`longpress`, vLongpress);
    // `v-action` gives hand-styled controls (non-`<Button>`) Button's press-to-lock-and-wait behavior; global since
    // call sites are spread across every view.
    app.directive(`action`, vAction);
    // `v-middleclick` is the close gesture every tab strip shares; global so extension views inherit it too.
    app.directive(`middleclick`, vMiddleclick);
    // Register the icon primitive globally so every `<Icon name="…">` resolves without a per-file import.
    app.component(`Icon`, Icon);
}
