// Pins what view-lifetime reads as a server write tied to a view's lifetime: a write or an emit after an await, a write
// a watch fires, a write on unmount; and never a read, work handed to the ledger, autosave or a detached scope, a branch
// the await cannot reach, a module's own function, or a site that says why it stays.
import assert from "node:assert/strict";
import { test } from "node:test";
import { contractMethods } from "./lib/contract-methods.mjs";
import { CHECK, viewLifetimeSites } from "./lib/lifetime-writes.mjs";
import { installedModule, packages, root } from "./lib/repo.mjs";
import { CHECKS } from "./manifest.mjs";

const vueHost = packages.find(({ pkg }) => pkg.dependencies?.vue !== undefined || pkg.devDependencies?.vue !== undefined);
const sfc = vueHost === undefined ? undefined : installedModule(vueHost.dir, `vue/compiler-sfc`);
const ts = vueHost === undefined ? undefined : installedModule(vueHost.dir, `typescript`);
const skip = sfc === undefined || ts === undefined ? `vue/compiler-sfc and typescript need node_modules` : false;

// A contract as small as the cases need: one read and one write per group.
const METHODS = new Map([
    [`agents.list`, `GET`],
    [`agents.stop`, `POST`],
    [`files.remove`, `DELETE`],
    [`git.push`, `POST`],
]);

const component = (...script) => [`<script setup lang="ts">`, ...script, `</script>`, `<template><div /></template>`].join(`\n`);
const sitesOf = (text, path = `Probe.vue`) => viewLifetimeSites({ ts, sfc }, text, path, METHODS);
// Each site as `line hazard`, the lines counted in the whole file (the `<script setup>` tag is line 1).
const found = (text, path) => sitesOf(text, path).map(({ line, hazard }) => `${line} ${hazard}`);

test("a write after an await is a site, and the same write before any await is the press itself", { skip }, () => {
    const text = component(
        `const props = defineProps<{ id: string }>();`,
        `const stop = async () => {`,
        `    await sandboxRpc.agents.stop({ id: props.id });`,
        `    await scope.rpc.files.remove({ path: props.id });`,
        `    await save.mutateAsync(props.id);`,
        `    await sandboxRaw(\`POST /environment/remove\`, { input: {} });`,
        `    await fetch(\`/x\`, { method: "PUT", body: "" });`,
        `    await sandboxJson(rawRouteUrl(\`POST /a\`), { ...JSON_POST, body: "" });`,
        `    await api.sandbox.json(\`/x/1\`, { method: "DELETE" });`,
        `};`,
    );
    assert.deepEqual(found(text), [`5 after-await`, `6 after-await`, `7 after-await`, `8 after-await`, `9 after-await`, `10 after-await`]);
    assert.match(sitesOf(text)[0].what, /rpc files\.remove \(DELETE\)/u);
});

test("an emit after an await is a site, in a promise's continuation too, and a render tick is no wait", { skip }, () => {
    const text = component(
        `const emit = defineEmits<{ done: []; ready: [] }>();`,
        `const save = async () => {`,
        `    await nextTick();`,
        `    emit("ready");`,
        `    await sandboxRpc.agents.stop({ id: 1 });`,
        `    emit("done");`,
        `};`,
        `const pick = () => {`,
        `    void picker.choose().then((yes) => yes && emit("done"));`,
        `};`,
    );
    assert.deepEqual(found(text), [`7 after-await`, `10 after-await`]);
});

test("in a component every function is the view's, whatever state it touches", { skip }, () => {
    const text = component(`const press = async () => {`, `    await settle();`, `    await sandboxRpc.agents.stop({ id: "a" });`, `};`);
    assert.deepEqual(found(text), [`4 after-await`]);
});

test("a read is no write: a GET procedure, a GET raw route, a fetch with no method, a procedure the contract lacks", { skip }, () => {
    const text = component(
        `const load = async () => {`,
        `    await sandboxRpc.agents.list();`,
        `    await sandboxRpc.agents.list();`,
        `    await sandboxRaw(\`GET /members\`);`,
        `    await fetch(\`/x\`);`,
        `    await fetch(\`/x\`, { method: "GET" });`,
        `    await platformRpc.billing.change({});`,
        `    await sandboxRpc.agents.nothingLikeThis({});`,
        `};`,
    );
    assert.deepEqual(found(text), []);
});

test("a write a watch fires is a site, through a local function too; autosave in a watch is where such writes belong", { skip }, () => {
    const text = component(
        `const draft = ref("");`,
        `const push = () => sandboxRpc.git.push({ repo: draft.value });`,
        `watch(draft, (value) => {`,
        `    void sandboxRpc.agents.stop({ id: value });`,
        `});`,
        `watch(draft, () => push());`,
        `watchEffect(() => void save.mutate(draft.value));`,
        `watch(draft, (value) => autosave(\`k\`, value, (next) => sandboxRpc.agents.stop({ id: next }), 400));`,
        `watch(draft, () => emit("changed"));`,
    );
    assert.deepEqual(found(text), [`5 in-watch`, `7 in-watch`, `8 in-watch`]);
    assert.match(sitesOf(text)[1].what, /^push\(\) → rpc git\.push \(POST\)$/u);
});

test("a write on unmount is a site, and a named function handed to the hook is one where it is handed over", { skip }, () => {
    const text = component(
        `const flush = () => sandboxRaw(\`POST /system/links\`, { input: {} });`,
        `onUnmounted(() => void sandboxRpc.agents.stop({ id: 1 }));`,
        `onBeforeUnmount(flush);`,
        `onScopeDispose(() => clearTimeout(timer));`,
    );
    assert.deepEqual(found(text), [`3 on-unmount`, `4 on-unmount`]);
});

test("a ledger run is a site in a watch and on unmount, never after an await, and its task's writes are the ledger's", { skip }, () => {
    const text = component(
        `const making = useOperation(\`share\`);`,
        `const { run: start } = useOperations(\`push\`);`,
        `const create = () => making.run({ what: "", failed: "", task: () => sandboxRpc.agents.stop({ id: 1 }) });`,
        `const press = async () => {`,
        `    if (!(await confirm())) return;`,
        `    void startOperation(\`k\`, { what: "", failed: "", task: async () => { await x(); await sandboxRpc.git.push({}); } });`,
        `    void create();`,
        `};`,
        `watch(list, () => void create());`,
        `watch(list, () => void start(\`a\`, { what: "", failed: "", task: () => sandboxRpc.git.push({}) }));`,
        `onUnmounted(() => void startOperation(\`k\`, { what: "", failed: "", task: () => x() }));`,
    );
    assert.deepEqual(found(text), [`10 in-watch`, `11 in-watch`, `12 on-unmount`]);
    assert.match(sitesOf(text)[0].what, /create\(\) → making\.run \(a ledger run\)/u);
});

test("what the await cannot reach is not after it: the other arm of a branch, the code after a block that returned", { skip }, () => {
    const text = component(
        `const emit = defineEmits<{ done: [] }>();`,
        `const go = async (fast: boolean) => {`,
        `    if (fast) {`,
        `        await sandboxRpc.agents.stop({ id: 1 });`,
        `    } else {`,
        `        emit("done");`,
        `    }`,
        `};`,
        `const pick = async (fast: boolean) => (fast ? await ask() : emit("done"));`,
        `const leave = async (early: boolean) => {`,
        `    if (early) {`,
        `        await sandboxRpc.agents.stop({ id: 1 });`,
        `        return;`,
        `    }`,
        `    emit("done");`,
        `};`,
        `const after = async (early: boolean) => {`,
        `    if (early) {`,
        `        await sandboxRpc.agents.stop({ id: 1 });`,
        `    }`,
        `    emit("done");`,
        `};`,
    );
    assert.deepEqual(found(text), [`22 after-await`]);
});

test("a loop's next pass comes after its await, and a for await's body after each of its own", { skip }, () => {
    const text = component(
        `const save = useMutation({});`,
        `const all = async (ids: string[]) => {`,
        `    for (const id of ids) {`,
        `        save.mutate(id);`,
        `        await settle();`,
        `    }`,
        `};`,
        `const each = async (stream: AsyncIterable<string>) => {`,
        `    for await (const id of stream) {`,
        `        save.mutate(id);`,
        `    }`,
        `};`,
    );
    assert.deepEqual(found(text), [`5 after-await`, `11 after-await`]);
});

test("a callback a listener or a timer keeps runs when it is called, and one a forEach runs in place runs here", { skip }, () => {
    const text = component(
        `const emit = defineEmits<{ change: [string] }>();`,
        `onMounted(async () => {`,
        `    const model = await loadEditor();`,
        `    model.onDidChangeContent(() => emit("change", model.getValue()));`,
        `    setTimeout(() => emit("change", ""), 10);`,
        `    rows.forEach((row) => emit("change", row));`,
        `});`,
    );
    assert.deepEqual(found(text), [`7 after-await`]);
});

test("a composable's body is read, a module function beside it is not, and one moving module state only is the module's", { skip }, () => {
    const text = [
        `const queue = ref<string[]>([]);`,
        `const drain = async () => {`,
        `    await settle();`,
        `    await sandboxRpc.agents.stop({ id: queue.value[0] });`,
        `};`,
        `export function useQueue(emit: (event: string) => void) {`,
        `    const busy = ref(false);`,
        `    const add = async (id: string) => {`,
        `        await settle();`,
        `        await sandboxRpc.agents.stop({ id });`,
        `        queue.value = [...queue.value, id];`,
        `    };`,
        `    const press = async (id: string) => {`,
        `        busy.value = true;`,
        `        await settle();`,
        `        await sandboxRpc.agents.stop({ id });`,
        `        emit("done");`,
        `    };`,
        `    watch(busy, () => void drain());`,
        `    return { add, press };`,
        `}`,
    ].join(`\n`);
    assert.deepEqual(found(text, `useQueue.ts`), [`16 after-await`, `17 after-await`, `19 in-watch`]);
});

test("a detached effect scope's watch and a function a wrapper hands to the ledger are not the view's", { skip }, () => {
    const text = component(
        `const decision = useOperation(\`environment/decide\`);`,
        `const decide = (write: () => Promise<unknown>) => decision.run({ what: "", failed: "", task: async () => { await write(); } });`,
        `const app = effectScope(true);`,
        `app.run(() => watch(list, () => void sandboxRpc.agents.stop({ id: 1 })));`,
        `effectScope(true).run(() => onScopeDispose(() => void sandboxRpc.agents.stop({ id: 1 })));`,
        `const approve = async () => {`,
        `    await check();`,
        `    await decide(() => Promise.resolve().then(() => sandboxRaw(\`POST /environment/approve\`, { input: {} })));`,
        `};`,
    );
    assert.deepEqual(found(text), []);
});

test("a name is what its own scope binds: a parameter is no local function, a local watch or emit is not Vue's", { skip }, () => {
    const text = component(
        `const begin = () => sandboxRpc.git.push({});`,
        `const follow = async (begin: () => Promise<void>) => {`,
        `    await settle();`,
        `    await begin();`,
        `};`,
        `const watch = (source: unknown, then: () => void) => then();`,
        `watch(list, () => void sandboxRpc.agents.stop({ id: 1 }));`,
        `const emit = (event: string) => bus.send(event);`,
        `const tell = async () => {`,
        `    await settle();`,
        `    emit("done");`,
        `};`,
        `// await sandboxRpc.agents.stop() after an await, in a comment`,
        `const said = "await x; sandboxRpc.agents.stop({})";`,
    );
    assert.deepEqual(found(text), []);
});

test("a site that says why it stays is excused, at the site or above its hook, and only with a reason", { skip }, () => {
    const text = component(
        `const emit = defineEmits<{ done: [] }>();`,
        `const save = async () => {`,
        `    await sandboxRpc.agents.stop({ id: 1 });`,
        `    // allow(view-lifetime): the dialog closes on its own answer, and nothing is owed once it has gone`,
        `    emit("done");`,
        `    emit("done"); // allow(view-lifetime): the same answer, said twice for the test`,
        `    // allow(view-lifetime):`,
        `    emit("done");`,
        `};`,
        `// allow(view-lifetime): the share waits for the list it is made from, and is asked again if the dialog closes first`,
        `watch(list, () => {`,
        `    void sandboxRpc.agents.stop({ id: 1 });`,
        `});`,
    );
    assert.deepEqual(found(text), [`9 after-await`]);
    assert.equal(CHECK, `view-lifetime`);
});

test("a component with no <script setup> has nothing of its own to read", { skip }, () => {
    const text = [
        `<script lang="ts">`,
        `export default { setup: async () => { await x(); emit("a"); } };`,
        `</script>`,
        `<template><div /></template>`,
    ].join(`\n`);
    assert.deepEqual(found(text), []);
});

test("the contract is read off its source: a GET procedure reads, every other method writes, groups and spreads included", { skip }, () => {
    const methods = contractMethods(ts, root);
    assert.equal(methods.get(`agents.list`), `GET`);
    assert.equal(methods.get(`git.push`), `POST`);
    assert.equal(methods.get(`git.pushState`), `GET`);
    // system.contract.ts spreads groups kept in other files (device stacks, CI runners) into its own.
    assert.equal(methods.get(`system.deviceCiRunnerOp`), `POST`);
    assert.ok([...methods.values()].filter((method) => method === `GET`).length > 100);
    assert.ok([...methods.values()].filter((method) => method !== `GET`).length > 100);
});

test("the check is listed: it needs the install, reads files on their own and holds a baseline", () => {
    const entry = CHECKS.find(({ id }) => id === `view-lifetime`);
    assert.equal(entry?.needs, `node_modules`);
    assert.equal(entry?.scoped, true);
    assert.equal(entry?.ratchet, true);
    assert.equal(entry?.applies.test(`_editor/web/src/features/chat/panel/ChatContinueStrip.vue`), true);
    assert.equal(entry?.applies.test(`_extensions/passwords/src/app/PasswordDetail.vue`), true);
    assert.equal(entry?.applies.test(`_editor/web/src/models/changes/useChanges.ts`), false);
});
