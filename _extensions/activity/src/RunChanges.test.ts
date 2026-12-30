import "@intentic/testing/dom";
import type { IntenticApi, SandboxQuerySpec } from "@intentic/extension-api";
import { page } from "@intentic/sandbox-contract/app-routes";

// An open run's way to what the sandbox recorded its agent doing: a count that opens exactly those records, nothing when
// there are none, and never asked by a reader the daemon would refuse.

await import("@intentic/testing/bun-vue");
const { createApp, h, ref, toValue } = await import("vue");
const { Icon } = await import("@intentic/extension-ui");
const { bindHost } = await import("./host");
const { default: RunChanges } = await import("./RunChanges.vue");

let unmount: (() => void) | undefined;
afterEach(() => unmount?.());

const mount = (tier: string, held: number): { readonly el: HTMLElement; readonly asked: unknown[]; readonly opened: unknown[] } => {
    const asked: unknown[] = [];
    const opened: unknown[] = [];
    bindHost({
        links: page,
        href: () => `/opened`,
        navigate: (to: unknown) => opened.push(to),
        sandbox: {
            tier: () => tier,
            readKey: (name: string, input: unknown) => [name, input],
            rpc: { audit: { list: (input: unknown) => asked.push(input) } },
            query: (spec: SandboxQuerySpec<unknown>) => {
                const enabled = toValue(spec.enabled) !== false;
                if (enabled) {
                    void spec.queryFn();
                }
                return { query: { data: ref(enabled ? { records: Array.from({ length: held }) } : undefined) } };
            },
        },
    } as unknown as IntenticApi);
    const el = document.createElement(`div`);
    document.body.append(el);
    const app = createApp({ render: () => h(RunChanges, { conversationId: `c-1`, from: 1000, until: 2000 }) });
    app.component(`Icon`, Icon);
    app.mount(el);
    unmount = () => {
        app.unmount();
        el.remove();
    };
    return { el, asked, opened };
};

it(`counts what the run's agent did while it ran, and opens those records`, () => {
    const { el, asked, opened } = mount(`maintainer`, 2);
    expect(asked).toEqual([{ actor: `c-1`, from: 1000, to: 2000, limit: 500 }]);
    el.querySelector(`a`)?.click();
    expect(opened).toEqual([page.sandboxSettings(`audit`, { query: { agent: `c-1`, from: `1000`, to: `2000` } })]);
});

it(`draws nothing for a run that caused none, and asks nothing for a member`, () => {
    expect(mount(`owner`, 0).el.querySelector(`a`)).toBeNull();
    unmount?.();
    const member = mount(`writer`, 2);
    expect(member.el.querySelector(`a`)).toBeNull();
    expect(member.asked).toEqual([]);
});
