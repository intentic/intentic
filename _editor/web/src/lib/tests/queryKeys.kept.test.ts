import { QueryClient, QueryObserver } from "@tanstack/vue-query";
import { ref } from "vue";
import { keepWithinSandbox } from "../queryKeys";

// A read's last answer stays on screen while its next one is asked, in the same sandbox only: kept across a switch, the
// board listed the previous sandbox's conversations and the explorer its search hits, under the sandbox switched to.
// Against vue-query's own observer, which hands an answer already kept on to the next key while the function is the same.

const waiting = (): Promise<string> => new Promise<string>(() => undefined);

const watchKeys = (first: readonly unknown[], part?: (key: readonly unknown[]) => unknown) => {
    const key = ref<readonly unknown[]>(first);
    const keep = keepWithinSandbox(key, part);
    const client = new QueryClient();
    client.setQueryData(first, `first answer`);
    const observer = new QueryObserver<string>(client, { queryKey: first, queryFn: waiting, placeholderData: keep.value });
    return (next: readonly unknown[]): string | undefined => {
        key.value = next;
        observer.setOptions({ queryKey: next, queryFn: waiting, placeholderData: keep.value });
        return observer.getCurrentResult().data;
    };
};

it(`keeps the answer while the next is asked in the same sandbox, and drops it at a switch`, () => {
    const ask = watchKeys([`search`, `one`, `a`]);
    expect(ask([`search`, `two`, `a`])).toBe(`first answer`);
    expect(ask([`search`, `three`, `a`])).toBe(`first answer`);
    expect(ask([`search`, `three`, `b`])).toBeUndefined();
});

it(`drops it when what it must share besides changes, a project`, () => {
    const ask = watchKeys([`search`, `web`, `one`, `a`], (key) => key[1]);
    expect(ask([`search`, `web`, `two`, `a`])).toBe(`first answer`);
    expect(ask([`search`, `api`, `two`, `a`])).toBeUndefined();
});
