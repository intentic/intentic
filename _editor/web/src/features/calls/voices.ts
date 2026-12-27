import { type Poll, usePoll } from "@intentic/ui";
import { effectScope, onBeforeUnmount, onMounted, type Ref } from "vue";
import type { CallLink } from "../../models/calls/callLink";
import { onScreen } from "../../workbench/window/onScreen";

// HOW LOUD EACH PERSON IS, drawn round their face as they speak: which says who is talking, and that one who is silent is
// not lost. Read from the sound that arrives and written straight to the element as `--voice`, 0 to 1, past Vue: sixteen
// times a second for up to seven people is nothing to render a page for. One reader for all of them, and none while the
// window is out of sight.

const READ_MS = 60;
// Below this it is a room, not a voice.
const ROOM = 0.012;
const SPEAKS = 0.2;

/** The level a voice is drawn at: ears hear loudness by its ratio, so a quiet word still moves the ring. */
export const voiceShare = (level: number): number => (level < ROOM ? 0 : Math.min(1, Math.sqrt(level) * 1.7));
/** It rises with the word and falls slower, or every pause between two syllables would be a flicker. */
export const settleVoice = (drawn: number, now: number): number => (now > drawn ? now : Math.max(now, drawn * 0.8 - 0.01));

interface Heard {
    readonly element: () => HTMLElement | null | undefined;
    readonly link: () => CallLink | undefined;
    drawn: number;
}
const heard = new Set<Heard>();

const read = (): void => {
    for (const each of heard) {
        const next = settleVoice(each.drawn, voiceShare(each.link()?.loudness() ?? 0));
        const element = each.element();
        if (element && next !== each.drawn) {
            element.style.setProperty(`--voice`, next.toFixed(2));
            element.toggleAttribute(`data-speaks`, next > SPEAKS);
        }
        each.drawn = next;
    }
};

let reader: Poll | undefined;
// Nobody's in particular: it outlasts whichever face was the first to ask for it.
const reading = (): Poll =>
    // allow(product-polling): how loud a sound is now, which a browser answers and never tells; while a voice is drawn, on screen.
    (reader ??= effectScope(true).run(() => usePoll({ everyMs: READ_MS, check: read, visible: onScreen })) as Poll);

/** Keeps an element's `--voice`, and `data-speaks` while they do, for as long as it is on the page. */
export const useVoice = (element: Ref<HTMLElement | null | undefined>, link: () => CallLink | undefined): void => {
    const one: Heard = { element: () => element.value, link, drawn: 0 };
    onMounted(() => {
        heard.add(one);
        reading().start();
    });
    onBeforeUnmount(() => {
        heard.delete(one);
        if (heard.size === 0) {
            reading().stop();
        }
    });
};
