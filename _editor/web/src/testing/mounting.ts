import { IconStub } from "@intentic/ui/testing";
import { type App, type Component, createApp, h, type VNodeProps } from "vue";
import type { SetupHost } from "./inSetup";

interface Mounting {
    (component: Component, props?: VNodeProps & Record<string, unknown>, host?: SetupHost): HTMLElement;
    /** Takes them all down now, for a test whose reader leaves and comes back. */
    readonly unmount: () => void;
}

/**
 * The mount a component suite repeats: call it once at the top of the file, and each mount it hands out is taken down
 * after its test. Icon is the kit's stand-in and `v-tooltip` does nothing; `host` gives what an ancestor or main.ts would.
 */
export const mounting = (): Mounting => {
    const mounted: App[] = [];
    const unmount = (): void => {
        for (const app of mounted.splice(0)) {
            app.unmount();
        }
        document.body.replaceChildren();
    };
    afterEach(unmount);
    const mount = (component: Component, props: VNodeProps & Record<string, unknown> = {}, host: SetupHost = {}): HTMLElement => {
        const element = document.createElement(`div`);
        document.body.append(element);
        const app = createApp({ render: () => h(component, props) });
        app.component(`Icon`, IconStub);
        app.directive(`tooltip`, {});
        for (const { key, value } of host.provides ?? []) {
            app.provide(key, value);
        }
        for (const install of host.plugins ?? []) {
            install(app);
        }
        app.mount(element);
        mounted.push(app);
        return element;
    };
    return Object.assign(mount, { unmount });
};
