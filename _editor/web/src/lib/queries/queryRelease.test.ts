import { QueryClient, QueryObserver } from "@tanstack/vue-query";
import { releaseUnobserved } from "./queryRelease";

// Pins what a cached answer holds of the views that read it: never a function of one that has left, and always one it
// can be fetched with while somebody still watches.

const KEY = [`agents.list`];
const read = (queryFn: () => Promise<string>) => ({ queryKey: KEY, queryFn, staleTime: Number.POSITIVE_INFINITY });
const settle = async (): Promise<void> => {
    await new Promise((resolve) => setTimeout(resolve, 0));
};

const clientOf = (): QueryClient => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    releaseUnobserved(client);
    return client;
};
const watching = (client: QueryClient, queryFn: () => Promise<string>, select?: (answer: string) => string) => {
    const observer = new QueryObserver(client, { ...read(queryFn), ...(select === undefined ? {} : { select }) });
    return { observer, leave: observer.subscribe(() => undefined) };
};
const functionsHeld = (client: QueryClient): string[] =>
    Object.entries(client.getQueryCache().find({ queryKey: KEY })?.options ?? {})
        .filter(([, value]) => typeof value === `function`)
        .map(([name]) => name);

it(`lets go of a view's functions as the last one leaves, and keeps the answer`, async () => {
    const client = clientOf();
    const { leave } = watching(client, async () => `answer`, (answer) => answer.toUpperCase());
    await settle();
    expect(functionsHeld(client).toSorted()).toEqual([`queryFn`, `select`]);

    leave();
    expect(functionsHeld(client)).toEqual([]);
    expect(client.getQueryData(KEY)).toBe(`answer`);
});

it(`hands the query to a view still reading it when the one that set it leaves`, async () => {
    const client = clientOf();
    const staying = jest.fn(async () => `from the one staying`);
    const leaving = jest.fn(async () => `from the one leaving`);
    const first = watching(client, staying);
    await settle();
    const second = watching(client, leaving);

    second.leave();
    await client.invalidateQueries({ queryKey: KEY });
    expect(leaving).not.toHaveBeenCalled();
    expect(client.getQueryData(KEY)).toBe(`from the one staying`);
    first.leave();
});

it(`lets a fetch already on its way land, then lets its functions go`, async () => {
    const client = clientOf();
    let answer: (value: string) => void = () => undefined;
    const { leave } = watching(client, () => new Promise((resolve) => void (answer = resolve)));
    leave();
    expect(functionsHeld(client)).toContain(`queryFn`);

    answer(`late`);
    await settle();
    expect(client.getQueryData(KEY)).toBe(`late`);
    expect(functionsHeld(client)).toEqual([]);
});

it(`fetches again for the next view that reads a stale answer`, async () => {
    const client = clientOf();
    watching(client, async () => `old`).leave();
    await settle();
    await client.invalidateQueries({ queryKey: KEY });

    const next = watching(client, async () => `new`);
    await settle();
    expect(next.observer.getCurrentResult().data).toBe(`new`);
    next.leave();
});
