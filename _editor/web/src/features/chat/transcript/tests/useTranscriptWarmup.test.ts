import "@intentic/testing/dom";
import { stubGlobal, unstubAllGlobals } from "@intentic/testing/bun";
import { effectScope, nextTick, ref } from "vue";
import { useTranscriptWarmup } from "../useTranscriptWarmup";

// The passes that lay every drawn row out for an honest scrollbar: a few rows per idle moment, each row once, so no
// chat, however long, holds the main thread for them.

afterEach(() => {
    unstubAllGlobals();
    document.body.innerHTML = ``;
});

const warmup = (count: number) => {
    const idle: (() => void)[] = [];
    const frames: (() => void)[] = [];
    stubGlobal(`requestIdleCallback`, (callback: () => void) => idle.push(callback));
    stubGlobal(`requestAnimationFrame`, (callback: () => void) => frames.push(callback));
    const scroller = document.createElement(`div`);
    const content = document.createElement(`div`);
    scroller.append(content);
    document.body.append(scroller);
    const add = (rows: number): void => {
        for (let index = 0; index < rows; index += 1) {
            const row = document.createElement(`div`);
            row.className = `chat-message`;
            row.id = `row-${content.childElementCount + 1}`;
            content.append(row);
        }
    };
    add(count);
    const streaming = ref(false);
    const messageCount = ref(count);
    const scope = effectScope();
    scope.run(() => useTranscriptWarmup({ scroller: ref(scroller), content: ref(content), conversationId: ref(`a`), messageCount, streaming }));
    // Every pass there is to run, each as the rows it laid out.
    const passes = (): string[][] => {
        const seen: string[][] = [];
        while (idle.length > 0) {
            idle.shift()?.();
            seen.push([...scroller.querySelectorAll(`[data-realize]`)].map((row) => row.id));
            // The frame that draws them, and the one after it.
            frames.shift()?.();
            frames.shift()?.();
        }
        return seen.filter((rows) => rows.length > 0);
    };
    return { add, scroller, streaming, messageCount, passes, stop: () => scope.stop() };
};

it(`lays out every drawn row a few at a time, newest first, and leaves none marked`, () => {
    const { scroller, passes, stop } = warmup(120);
    const seen = passes();
    expect(seen.map((rows) => rows.length)).toEqual([48, 48, 24]);
    expect(seen[0]?.at(-1)).toBe(`row-120`);
    expect(new Set(seen.flat()).size).toBe(120);
    expect(scroller.querySelectorAll(`[data-realize]`)).toHaveLength(0);
    stop();
});

it(`lays out what arrived since and not the rows it already knows`, async () => {
    const { add, messageCount, passes, stop } = warmup(30);
    passes();
    add(5);
    messageCount.value = 35;
    await nextTick();
    expect(passes()).toEqual([[`row-31`, `row-32`, `row-33`, `row-34`, `row-35`]]);
    stop();
});

// Its rows were laid out while they were still being written.
it(`lays the newest rows out again once their turn ends`, async () => {
    const { streaming, passes, stop } = warmup(100);
    passes();
    streaming.value = true;
    await nextTick();
    expect(passes()).toEqual([]);
    streaming.value = false;
    await nextTick();
    const seen = passes();
    expect(seen).toHaveLength(1);
    expect(seen[0]).toHaveLength(48);
    expect(seen[0]?.at(-1)).toBe(`row-100`);
    stop();
});
