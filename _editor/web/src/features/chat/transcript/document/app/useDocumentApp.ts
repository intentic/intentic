import type { Page } from "@intentic/sandbox-contract/events/requests";
import { type AppNeed, type FiledApp, needKey } from "@intentic/sandbox-contract/text/document-app";
import type { AppPart } from "@intentic/sandbox-contract/text/typed-document";
import { computed, onScopeDispose, ref, shallowRef, watch } from "vue";
import { activeSandboxId } from "../../../../../app/storage/activeSandbox";
import { useChatSurface } from "../../../../../models/conversations/tools/chatToolSurface";
import { readPageApp } from "../../pages/pageDocument";
import { appDoors } from "./appDoors";
import { type AppGrant, grantOf, holdGrant, NOTHING_ASKED } from "./appGrants";
import { appText } from "./appText";
import type { AppControls } from "../documentSeam";
import { type AppRun, appEngine, runApp } from "./runApp";

// THE APP OF A DOCUMENT AN AGENT SHOWED, from its filed module to the parts it draws: what it needs is asked of its reader
// once, it runs while it is on screen and only then, and what it kept is there the next time.

export const useDocumentApp = (page: () => Page, engine: typeof appEngine = appEngine) => {
    const surface = useChatSurface();
    // Taken once: a run outlives no switch of sandbox, and what it keeps on its way out is still this one's.
    const sandboxId = activeSandboxId.value;
    const key = (): string => `${surface.resultConversation?.() ?? ``}/${page().id}`;

    const app = shallowRef<FiledApp>();
    const grant = shallowRef<AppGrant>(NOTHING_ASKED);
    const parts = shallowRef<readonly AppPart[]>();
    const run = shallowRef<AppRun>();
    const isAsking = ref(false);
    const isBehind = ref(false);
    const fault = ref<string>();

    const isNew = (need: AppNeed): boolean => !grant.value.asked.includes(needKey(need));
    // Of what this drawing of it says it needs: what an earlier one was allowed is not this one's.
    const allowed = computed(() => {
        const has = new Set(grant.value.allowed.map(needKey));
        return (app.value?.needs ?? []).filter((need) => has.has(needKey(need)));
    });

    const stop = (): void => {
        run.value?.stop();
        run.value = undefined;
        isBehind.value = false;
    };
    const start = (): void => {
        stop();
        if (app.value === undefined || surface.files === undefined) {
            return;
        }
        const at = key();
        fault.value = undefined;
        run.value = runApp({
            module: app.value.module,
            allowed: allowed.value,
            kept: grant.value.kept,
            engine: engine(),
            does: appDoors(surface.files),
            draws: (screen, isLast) => {
                parts.value = screen.parts;
                isBehind.value = !isLast;
                if (screen.keep !== undefined && screen.keep !== grant.value.kept) {
                    grant.value = { ...grant.value, kept: screen.keep };
                    holdGrant(sandboxId, at, grant.value);
                }
            },
            fails: (why) => {
                run.value = undefined;
                fault.value = why;
            },
        });
    };
    const allow = (needs: readonly AppNeed[]): void => {
        grant.value = { ...grant.value, asked: (app.value?.needs ?? []).map(needKey), allowed: [...needs] };
        holdGrant(sandboxId, key(), grant.value);
        isAsking.value = false;
        start();
    };

    watch(
        () => page().path,
        async (path, _before, onCleanup) => {
            let isOver = false;
            onCleanup(() => (isOver = true));
            // allow(silent-catch): a page that cannot be read has its document to say so.
            const filed = await readPageApp(path).catch(() => undefined);
            if (isOver) {
                return;
            }
            stop();
            app.value = filed;
            parts.value = undefined;
            fault.value = undefined;
            grant.value = grantOf(sandboxId, key());
            isAsking.value = surface.files !== undefined && filed?.needs.some(isNew) === true;
            if (!isAsking.value) {
                start();
            }
        },
        { immediate: true },
    );
    onScopeDispose(stop);

    const entered = (act: (running: AppRun) => void): void => {
        if (run.value !== undefined) {
            isBehind.value = true;
            act(run.value);
        }
    };
    return {
        /** What it draws in the document's place; undefined until it has. */
        parts,
        /** What it needs, where its reader is to say which of it it gets. */
        needs: computed(() => (surface.files === undefined ? [] : (app.value?.needs ?? []))),
        /** Of those, what it has, and what it was never asked about. */
        offered: computed(() => (app.value?.needs ?? []).filter((need) => isNew(need) || allowed.value.includes(need))),
        isAsking,
        allow,
        fault,
        start,
        decorate: computed(() => appText(allowed.value.flatMap((need) => (`site` in need ? [need.site] : [])))),
        controls: {
            isRunning: () => run.value !== undefined,
            isBehind: () => isBehind.value,
            press: (id) => entered((running) => running.press(id)),
            change: (id, value) => entered((running) => running.change(id, value)),
        } satisfies AppControls,
    };
};
