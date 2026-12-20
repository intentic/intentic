// The review's one press: the press alone in either mode, named in the words the sandbox's mode speaks (Accept on a
// hands-off sandbox, Land now on a hands-on one). The sentence that once sat above Accept is gone (2026-12-20).
import "@intentic/testing/dom";
import { type App, createApp, h, nextTick } from "vue";
import { IconStub } from "@intentic/ui/testing";
import { adoptSandboxMode } from "../../app/useAudience";
import AgentLandPress from "./AgentLandPress.vue";

let app: App | undefined;

const mount = async (props: { canShip: boolean; fix?: { count: number; state: `ready`; busy: boolean } }): Promise<HTMLElement> => {
    const element = document.createElement(`div`);
    document.body.append(element);
    app = createApp({
        render: () => h(AgentLandPress, { agent: undefined, landDisabled: false, requesting: false, landHint: { title: `` }, requestHint: { title: `` }, ...props }),
    });
    app.component(`Icon`, IconStub);
    app.directive(`tooltip`, {});
    app.mount(element);
    await nextTick();
    return element;
};

afterEach(() => {
    app?.unmount();
    app = undefined;
    document.body.innerHTML = ``;
    adoptSandboxMode(`hands-on`);
});

describe(`AgentLandPress`, () => {
    it(`is the press alone on a hands-off sandbox, in its plain words`, async () => {
        adoptSandboxMode(`hands-off`);
        const element = await mount({ canShip: true });
        expect(element.querySelector(`p`)).toBeNull();
        expect(element.querySelectorAll(`button`)).toHaveLength(1);
        expect(element.querySelector(`button`)?.textContent).toContain(`Accept`);
    });

    it(`is the press alone on a hands-on sandbox, in git's words`, async () => {
        const element = await mount({ canShip: true });
        expect(element.querySelector(`p`)).toBeNull();
        expect(element.querySelectorAll(`button`)).toHaveLength(1);
        expect(element.querySelector(`button`)?.textContent).toContain(`Land`);
    });

    it(`becomes the fix for a refused land`, async () => {
        const element = await mount({ canShip: true, fix: { count: 1, state: `ready`, busy: false } });
        expect(element.querySelectorAll(`button`)).toHaveLength(1);
        expect(element.querySelector(`button`)?.textContent).not.toContain(`Land`);
    });
});
