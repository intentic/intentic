<!-- A SCRIPT'S CODE, READ BEFORE IT IS LET IN OR AFTER (the app's browser/scripts.rs): the whole of a new one or an installed
     one, and what changes of one that is to be updated. A question is answered here too, where the reading ends. -->
<script setup lang="ts">
import { errorMessage } from "@intentic/base/errors";
import { Button, Code, Modal, Notice, toneWash } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { computed, onMounted, ref, shallowRef } from "vue";
import type { LocalBrowserAsk, LocalBrowserHost, LocalBrowserScript } from "../../../app/environments/localHost";
import { allDiffRows, type DiffRow } from "../../../features/chat/tools/chatToolDiff";
import { answersOf, type AskAnswer } from "./agentAsks";

export type ReadScript = Extract<LocalBrowserAsk, { kind: `script` }> | LocalBrowserScript;

const { host, script } = defineProps<{ host: Pick<LocalBrowserHost, `scriptCode`>; script: ReadScript }>();
const emit = defineEmits<{ done: []; answer: [answer: AskAnswer] }>();

const t = useT();
const about = computed(() => (`kind` in script ? script.script : script));
const answers = computed(() => (`kind` in script ? answersOf(script, t) : []));

const code = shallowRef<{ readonly source: string; readonly previous?: string }>();
const failed = ref<string>();
onMounted(async () => {
    try {
        code.value = await host.scriptCode(`kind` in script ? { ask: script.id } : { script: script.id });
    } catch (error) {
        failed.value = errorMessage(error);
    }
});
const changes = computed(() => (code.value?.previous === undefined ? undefined : allDiffRows(code.value.previous, code.value.source)));
const LINES: Readonly<Record<DiffRow[`type`], { readonly mark: string; readonly look: string }>> = {
    add: { mark: `+`, look: toneWash(`success`) },
    del: { mark: `-`, look: toneWash(`danger`) },
    skip: { mark: ` `, look: `text-subtle` },
    context: { mark: ` `, look: `text-muted` },
};
</script>

<template>
    <Modal :open="true" size="lg" :header="`${about.name} ${about.version}`.trim()" @update:open="emit(`done`)">
        <Notice v-if="failed" tone="danger">{{ failed }}</Notice>
        <pre
            v-else-if="changes"
            class="font-mono text-2xs leading-relaxed"
        ><code v-for="(row, index) in changes" :key="index" class="block px-2 whitespace-pre-wrap wrap-anywhere" :class="LINES[row.type].look">{{ LINES[row.type].mark }} {{ row.text }}</code></pre>
        <Code v-else-if="code" :code="code.source" lang="javascript" wrap />
        <template v-if="answers.length > 0" #footer>
            <Button
                v-for="{ answer, label } in answers"
                :key="answer"
                :tier="answer === `no` ? `quiet` : `accent`"
                :label="label"
                :disabled="answer !== `no` && code === undefined"
                data-agents
                @click="emit(`answer`, answer)"
            />
        </template>
    </Modal>
</template>
