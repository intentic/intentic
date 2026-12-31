import { nextTick, onMounted, type Ref, watch } from "vue";

// A text field as tall as its words, up to its own CSS cap (a share of the window), then scrolling inside: the composer's,
// and a sent message's while it is being reworded.

export const useGrowingField = (field: Readonly<Ref<HTMLTextAreaElement | null>>, words: Readonly<Ref<string>>): void => {
    const fit = async (): Promise<void> => {
        await nextTick();
        const element = field.value;
        if (element !== null) {
            element.style.height = `auto`;
            element.style.height = `${element.scrollHeight}px`;
            // A scrollbar only once it has stopped growing; below that every line is in sight.
            element.style.overflowY = element.scrollHeight > element.clientHeight + 1 ? `auto` : `hidden`;
        }
    };
    watch(words, () => void fit());
    onMounted(() => void fit());
};
