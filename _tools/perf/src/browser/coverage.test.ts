import { callsByOwner, type ScriptCoverage } from "./coverage.js";

const origin = "http://127.0.0.1:47201/demo";
const script = (url: string, ...counts: number[]): ScriptCoverage => ({ url, functions: counts.map((count) => ({ ranges: [{ count }] })) });

it("sums every script's calls under whose code it is, wherever the repository is checked out", () => {
    const calls = callsByOwner([
        script(`${origin}/@fs/work/intentic/_editor/web/src/features/chat/panel/ChatPane.vue?t=1`, 1, 40, 0),
        script(`${origin}/@fs/home/ada/src/intentic/_editor/ui/src/composables/useNow.ts`, 100),
        script(`${origin}/node_modules/.vite/deps/vue.js?v=b2c60b38`, 1),
        script(`${origin}/@fs/work/intentic/node_modules/.pnpm/zod@4.5.4/node_modules/zod/index.js`, 10),
        script(`${origin}/@id/__x00__plugin-vue:export-helper`, 100),
        script(`${origin}/ext-shims/vue.js`, 1000),
        script(`${origin}/src/daemon.ts`, 1),
        script(`${origin}/vendor/knowledge/notes/index.ts`, 10),
        script(`${origin}/@fs/work/intentic/_site/demo/src/fixture/fleet.ts`, 100),
        script("", 1),
        script("__playwright_evaluation_script__", 10),
        script(`${origin}/@vite/client`, 100),
    ]);
    expect(calls).toEqual({ app: 141, dependency: 1111, fixture: 111, harness: 111 });
});
