import "@intentic/testing/dom";

await import("@intentic/testing/bun-vue");
const { createApp, defineComponent, h } = await import("vue");
const { sharedRead } = await import("./sharedRead");

// Sixty rows setting up seven query observers each were most of what a page of automations took to open on a phone.

const page = (rows: number, sharing: boolean) => {
    let reads = 0;
    const { share, use } = sharedRead(`words`, () => ({ word: `read ${++reads}` }));
    const seen: string[] = [];
    const Row = defineComponent({
        setup: () => {
            seen.push(use().word);
            return () => h(`i`);
        },
    });
    const app = createApp(
        defineComponent({
            setup: () => {
                if (sharing) {
                    seen.push(share().word);
                }
                return () => Array.from({ length: rows }, (_, at) => h(Row, { key: at }));
            },
        }),
    );
    app.mount(document.createElement(`div`));
    app.unmount();
    return { reads, seen };
};

test(`a page's rows take the read the page shares`, () => {
    const { reads, seen } = page(60, true);
    expect(reads).toBe(1);
    expect(new Set(seen)).toEqual(new Set([`read 1`]));
});

test(`a row on a page that shares nothing does its own`, () => {
    expect(page(3, false).reads).toBe(3);
});

test(`a read outside any component is its own`, () => {
    const { use } = sharedRead(`words`, () => ({ word: `alone` }));
    expect(use()).toEqual({ word: `alone` });
});
