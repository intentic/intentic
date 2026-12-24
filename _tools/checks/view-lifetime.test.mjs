// Pins what view-lifetime reads as a server write tied to a view's lifetime (a line marked with ← names the hazard): a
// write or an emit after an await, a write a watch fires, a write on unmount; and never a read, work handed to the
// ledger, autosave or a detached scope, a branch the await cannot reach, or a module's own function.
import assert from "node:assert/strict";
import { test } from "node:test";
import { contractMethods } from "./lib/contract-methods.mjs";
import { CHECK, viewLifetimeSites } from "./lib/lifetime-writes.mjs";
import { parsers } from "./lib/parsers.mjs";
import { root } from "./lib/repo.mjs";
import { workingTree } from "./lib/tree.mjs";
import { CHECKS } from "./manifest.mjs";
import { rules } from "./view-lifetime.mjs";

const skip = parsers() === undefined ? `vue/compiler-sfc and typescript need node_modules` : false;

// A contract as small as the cases need: one read and one write per group.
const METHODS = new Map([
    [`agents.list`, `GET`],
    [`agents.stop`, `POST`],
    [`files.remove`, `DELETE`],
    [`git.push`, `POST`],
]);
const MARK = / *← ([\w-]+)$/u;

// The sample's marked lines, and the lines the check finds in it, each with its hazard.
const judged = (sample, path) => {
    const lines = sample.replace(/^\n/u, ``).split(`\n`);
    const text = lines.map((line) => line.replace(MARK, ``)).join(`\n`);
    const vue = path === undefined;
    const sites = viewLifetimeSites(parsers(), vue ? `<script setup lang="ts">\n${text}\n</script>\n<template><div /></template>` : text, path ?? `Probe.vue`, METHODS);
    return {
        sites,
        found: sites.map(({ line, hazard }) => `${line - (vue ? 1 : 0)} ${hazard}`),
        marked: lines.flatMap((line, at) => (MARK.test(line) ? [`${at + 1} ${MARK.exec(line)[1]}`] : [])),
    };
};

const SAMPLES = {
    "a write after an await is a site, however it is spelled, and the same write before any await is the press itself": `
const props = defineProps<{ id: string }>();
const stop = async () => {
    await sandboxRpc.agents.stop({ id: props.id });
    await scope.rpc.files.remove({ path: props.id }); ← after-await
    await save.mutateAsync(props.id); ← after-await
    await sandboxRaw(\`POST /environment/remove\`, { input: {} }); ← after-await
    await fetch(\`/x\`, { method: "PUT", body: "" }); ← after-await
    await sandboxJson(rawRouteUrl(\`POST /a\`), { ...JSON_POST, body: "" }); ← after-await
    await api.sandbox.json(\`/x/1\`, { method: "DELETE" }); ← after-await
};`,
    "an emit after an await is a site, in a promise's continuation too, and a render tick is no wait": `
const emit = defineEmits<{ done: []; ready: [] }>();
const save = async () => {
    await nextTick();
    emit("ready");
    await sandboxRpc.agents.stop({ id: 1 });
    emit("done"); ← after-await
};
const pick = () => {
    void picker.choose().then((yes) => yes && emit("done")); ← after-await
};`,
    "a read is no write: a GET procedure or raw route, a fetch with no method, a procedure the contract lacks": `
const load = async () => {
    await sandboxRpc.agents.list();
    await sandboxRpc.agents.list();
    await sandboxRaw(\`GET /members\`);
    await fetch(\`/x\`);
    await fetch(\`/x\`, { method: "GET" });
    await platformRpc.billing.change({});
    await sandboxRpc.agents.nothingLikeThis({});
};`,
    "a write a watch fires is a site, through a local function too; autosave in a watch is where such writes belong": `
const draft = ref("");
const push = () => sandboxRpc.git.push({ repo: draft.value });
watch(draft, (value) => {
    void sandboxRpc.agents.stop({ id: value }); ← in-watch
});
watch(draft, () => push()); ← in-watch
watchEffect(() => void save.mutate(draft.value)); ← in-watch
watch(draft, (value) => autosave(\`k\`, value, (next) => sandboxRpc.agents.stop({ id: next }), 400));
watch(draft, () => emit("changed"));`,
    "a write on unmount is a site, and a named function handed to the hook is one where it is handed over": `
const flush = () => sandboxRaw(\`POST /system/links\`, { input: {} });
onUnmounted(() => void sandboxRpc.agents.stop({ id: 1 })); ← on-unmount
onBeforeUnmount(flush); ← on-unmount
onScopeDispose(() => clearTimeout(timer));`,
    "a ledger run is a site in a watch and on unmount, never after an await, and its task's writes are the ledger's": `
const making = useOperation(\`share\`);
const { run: start } = useOperations(\`push\`);
const create = () => making.run({ what: "", failed: "", task: () => sandboxRpc.agents.stop({ id: 1 }) });
const press = async () => {
    if (!(await confirm())) return;
    void startOperation(\`k\`, { what: "", failed: "", task: async () => { await x(); await sandboxRpc.git.push({}); } });
    void create();
};
watch(list, () => void create()); ← in-watch
watch(list, () => void start(\`a\`, { what: "", failed: "", task: () => sandboxRpc.git.push({}) })); ← in-watch
onUnmounted(() => void startOperation(\`k\`, { what: "", failed: "", task: () => x() })); ← on-unmount`,
    "what the await cannot reach is not after it: the other arm of a branch, the code after a block that returned": `
const emit = defineEmits<{ done: [] }>();
const go = async (fast: boolean) => {
    if (fast) {
        await sandboxRpc.agents.stop({ id: 1 });
    } else {
        emit("done");
    }
};
const pick = async (fast: boolean) => (fast ? await ask() : emit("done"));
const leave = async (early: boolean) => {
    if (early) {
        await sandboxRpc.agents.stop({ id: 1 });
        return;
    }
    emit("done");
};
const after = async (early: boolean) => {
    if (early) {
        await sandboxRpc.agents.stop({ id: 1 });
    }
    emit("done"); ← after-await
};`,
    "a loop's next pass comes after its await, and a for await's body after each of its own": `
const save = useMutation({});
const all = async (ids: string[]) => {
    for (const id of ids) {
        save.mutate(id); ← after-await
        await settle();
    }
};
const each = async (stream: AsyncIterable<string>) => {
    for await (const id of stream) {
        save.mutate(id); ← after-await
    }
};`,
    "a callback a listener or a timer keeps runs when it is called, and one a forEach runs in place runs here": `
const emit = defineEmits<{ change: [string] }>();
onMounted(async () => {
    const model = await loadEditor();
    model.onDidChangeContent(() => emit("change", model.getValue()));
    setTimeout(() => emit("change", ""), 10);
    rows.forEach((row) => emit("change", row)); ← after-await
});`,
    "a detached effect scope's watch and a function a wrapper hands to the ledger are not the view's": `
const decision = useOperation(\`environment/decide\`);
const decide = (write: () => Promise<unknown>) => decision.run({ what: "", failed: "", task: async () => { await write(); } });
const app = effectScope(true);
app.run(() => watch(list, () => void sandboxRpc.agents.stop({ id: 1 })));
effectScope(true).run(() => onScopeDispose(() => void sandboxRpc.agents.stop({ id: 1 })));
const approve = async () => {
    await check();
    await decide(() => Promise.resolve().then(() => sandboxRaw(\`POST /environment/approve\`, { input: {} })));
};`,
    "a name is what its own scope binds: a parameter is no local function, a local watch or emit is not Vue's": `
const begin = () => sandboxRpc.git.push({});
const follow = async (begin: () => Promise<void>) => {
    await settle();
    await begin();
};
const watch = (source: unknown, then: () => void) => then();
watch(list, () => void sandboxRpc.agents.stop({ id: 1 }));
const emit = (event: string) => bus.send(event);
const tell = async () => {
    await settle();
    emit("done");
};
// await sandboxRpc.agents.stop() after an await, in a comment
const said = "await x; sandboxRpc.agents.stop({})";`,
    // This check reads its own excuses: at the site or above its hook.
    "a site that says why it stays is excused, and only with a reason": `
const emit = defineEmits<{ done: [] }>();
const save = async () => {
    await sandboxRpc.agents.stop({ id: 1 });
    // allow(view-lifetime): the dialog closes on its own answer, and nothing is owed once it has gone
    emit("done");
    // allow(view-lifetime):
    emit("done"); ← after-await
};
// allow(view-lifetime): the share waits for the list it is made from, and is asked again if the dialog closes first
watch(list, () => {
    void sandboxRpc.agents.stop({ id: 1 });
});`,
};

for (const [says, sample] of Object.entries(SAMPLES)) {
    test(says, { skip }, () => {
        const { found, marked } = judged(sample);
        assert.deepEqual(found, marked);
    });
}

test("a composable's body is read, a module function beside it is not, and one moving module state only is the module's", { skip }, () => {
    const { found, marked } = judged(
        `
const queue = ref<string[]>([]);
const drain = async () => {
    await settle();
    await sandboxRpc.agents.stop({ id: queue.value[0] });
};
export function useQueue(emit: (event: string) => void) {
    const busy = ref(false);
    const add = async (id: string) => {
        await settle();
        await sandboxRpc.agents.stop({ id });
        queue.value = [...queue.value, id];
    };
    const press = async (id: string) => {
        busy.value = true;
        await settle();
        await sandboxRpc.agents.stop({ id }); ← after-await
        emit("done"); ← after-await
    };
    watch(busy, () => void drain()); ← in-watch
    return { add, press };
}`,
        `useQueue.ts`,
    );
    assert.deepEqual(found, marked);
});

test("a finding names the write, and the local function it was reached through", { skip }, () => {
    const [direct, through] = judged(`
const push = () => sandboxRpc.git.push({});
watch(draft, () => void sandboxRpc.files.remove({}));
watch(draft, () => push());`).sites;
    assert.match(direct.what, /rpc files\.remove \(DELETE\)/u);
    assert.match(through.what, /^push\(\) → rpc git\.push \(POST\)$/u);
});

test("the contract is read off its source: a GET procedure reads, every other method writes, groups and spreads included", { skip }, () => {
    const methods = contractMethods(parsers().ts, workingTree(root));
    assert.equal(methods.get(`agents.list`), `GET`);
    assert.equal(methods.get(`git.push`), `POST`);
    // system.contract.ts spreads groups kept in other files (device stacks, CI runners) into its own.
    assert.equal(methods.get(`system.deviceCiRunnerOp`), `POST`);
    assert.ok([...methods.values()].filter((method) => method === `GET`).length > 100);
    assert.ok([...methods.values()].filter((method) => method !== `GET`).length > 100);
});

test("the check is listed as one that needs the install, and reads the views and what they set up", () => {
    assert.equal(CHECKS.find(({ id }) => id === CHECK)?.needs, `node_modules`);
    const [{ subjects }] = rules;
    assert.equal(subjects(`_editor/web/src/features/chat/panel/ChatContinueStrip.vue`), true);
    assert.equal(subjects(`_extensions/passwords/src/app/PasswordDetail.vue`), true);
    assert.equal(subjects(`_editor/web/src/models/changes/useChanges.ts`), false);
});
