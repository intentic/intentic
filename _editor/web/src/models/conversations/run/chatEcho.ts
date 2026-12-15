import { sandboxShallowRef } from "@intentic/extension-api";
import { computed, type ComputedRef, watch } from "vue";
import { reloadOnHotUpdate } from "../../../app/hotReload";
import { floatingOwner, floatingWindowPanel, showsPanel } from "../../../workbench/window/floating";
import { onScreen } from "../../../workbench/window/onScreen";
import { useSandbox } from "../../../client/sandbox/useSandbox";
import { type ChatNote, onChatNote, postChatNote } from "./chatChannel";
import { traceFocus } from "./focusTrace";
import { EMPTY_STRIP, type Strip } from "../tabs/tabFacts";

const { activeSandboxId } = useSandbox();
const owner = floatingOwner(`chat`);
export const drawsChat: ComputedRef<boolean> = showsPanel(`chat`);
// The last strip the window drawing the chat broadcast; one sandbox's chats, so a switch drops it with the scope.
const heard = sandboxShallowRef<Extract<ChatNote, { kind: `strip` }> | undefined>(() => undefined);

// A snapshot belongs to one owner incarnation; a replacement cannot inherit its predecessor's projection.
export const elsewhereStrip: ComputedRef<Strip> = computed(() =>
    !drawsChat.value && heard.value?.owner === owner.value ? (heard.value?.strip ?? EMPTY_STRIP) : EMPTY_STRIP,
);

let published: { sandbox: string | undefined; strip: Strip; revision: number } | undefined;
let revision = 0;

// This window is the one drawing the chat, and what it last published describes the sandbox it is still pointed at.
const speaks = (sandbox: string | undefined): boolean =>
    floatingWindowPanel.value === `chat` && owner.value !== undefined && sandbox === activeSandboxId.value;

const speakStrip = (): void => {
    const holder = owner.value;
    if (holder === undefined || published === undefined || !speaks(published.sandbox)) {
        return;
    }
    postChatNote({ kind: `strip`, owner: holder, revision: published.revision, strip: published.strip });
};

// The tab store supplies its restored scope; reading the selected sandbox here could mislabel outgoing state.
export const publishStrip = (strip: Strip, sandbox: string | undefined): void => {
    published = { sandbox, strip, revision: ++revision };
    speakStrip();
};

const reconcile = (): void => {
    if (floatingWindowPanel.value === `chat`) {
        speakStrip();
        return;
    }
    postChatNote({ kind: `roll` });
};

onChatNote(`roll`, speakStrip);
onChatNote(`strip`, (note) => {
    if (drawsChat.value || note.owner !== owner.value || (heard.value?.owner === note.owner && note.revision <= heard.value.revision)) {
        return;
    }
    heard.value = note;
});

// A new holder's strip is its own to publish; a sandbox switch drops both with the scope instead.
watch(
    owner,
    (holder) => {
        heard.value = undefined;
        traceFocus(`chat-owner`, { sandbox: activeSandboxId.value, owner: holder, draws: drawsChat.value });
    },
    { flush: `sync` },
);

// Post-flush answers must include tab restoration and pane reconciliation from the same ownership change.
watch([activeSandboxId, owner], reconcile, { immediate: true, flush: `post` });

if (typeof window !== `undefined`) {
    window.addEventListener(`focus`, reconcile);
    window.addEventListener(`pageshow`, reconcile);
    // onScreen rather than visibilitychange: a Windows webview coming back from the tray never reported going hidden.
    watch(onScreen, (shown) => {
        if (shown) {
            reconcile();
        }
    });
    // Delivery is transient: a missed startup, scope-switch, or resume message must heal without another edit. Only while
    // there is a strip to echo and a window to see it: no chat floating elsewhere, or this one hidden, runs no clock.
    let healing: ReturnType<typeof setInterval> | undefined;
    watch(
        () => owner.value !== undefined && !drawsChat.value && onScreen.value,
        (echoing) => {
            clearInterval(healing);
            healing = undefined;
            if (echoing) {
                // allow(product-polling): a note between windows has no acknowledgement to retry on; this heals one lost at startup, a scope switch or a resume
                healing = setInterval(reconcile, 2_500);
            }
        },
        { immediate: true },
    );
}

reloadOnHotUpdate(import.meta.url, import.meta.hot);
