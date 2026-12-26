// A workspace the size of one in daily use, for the lists whose length a real sandbox decides: the demo's own hold a
// handful of rows each.

/** What a row of one of these lists carries that its copies must not share, or that says when it was. */
interface Row {
    readonly id?: string;
    readonly key?: string;
    readonly name?: string;
    readonly path?: string;
    readonly address?: string;
    readonly at?: number;
    readonly unstaged?: readonly Row[];
}

/** The daemon's answers these lists come in, each with its own. */
interface Answer {
    readonly tree?: readonly Row[];
    readonly repos?: readonly Row[];
    readonly commits?: readonly Row[];
    readonly items?: readonly Row[];
    readonly automations?: readonly Row[];
    readonly events?: readonly Row[];
    readonly records?: readonly Row[];
    readonly entries?: readonly Row[];
    readonly contacts?: readonly Row[];
}

/** Lengthens the demo's answers for the lists a real sandbox fills. Runs in the page, before the app. */
export function crowdLists(): void {
    const copies = (rows: readonly Row[] = [], total: number, change: (row: Row, index: number) => Row): readonly Row[] => {
        const grown = [...rows];
        for (let index = rows.length; index < total; index += 1) {
            const row = rows[index % rows.length];
            if (row === undefined) {
                break;
            }
            grown.push(change(structuredClone(row), index));
        }
        return grown;
    };
    const renamed = (row: Row, index: number): Row => ({ ...row, id: `${row.id}-${index}` });
    const earlier = (row: Row, by: number): number => (row.at ?? Date.now()) - by;
    const named = (path: string) => ({ name: path.slice(path.lastIndexOf(`/`) + 1), path });
    const file = (path: string) => ({ ...named(path), type: `file`, size: 1_200, mtime: Date.now() - 86_400_000 });
    const folder = (path: string, children: readonly Row[]) => ({ ...named(path), type: `dir`, children });
    const sources = (of: string) => Array.from({ length: 25 }, (_, index) => file(`${of}/source-${index}.ts`));
    const crowded = (path: string, answer: Answer): Answer | undefined => {
        switch (path) {
            case `/workspace/tree`: {
                const packages = Array.from({ length: 300 }, (_, index) => folder(`packages/module-${index}`, sources(`packages/module-${index}`)));
                const exports = Array.from({ length: 1_500 }, (_, index) => file(`exports/2026-report-${String(index).padStart(4, `0`)}.csv`));
                return { ...answer, tree: [...(answer.tree ?? []), folder(`packages`, packages), folder(`exports`, exports)] };
            }
            case `/git/changes`: {
                const [first, ...others] = answer.repos ?? [];
                const inModules = (row: Row, index: number): Row => ({ ...row, path: `packages/module-${index % 40}/source-${index}.ts` });
                return first === undefined
                    ? answer
                    : { ...answer, repos: [{ ...first, unstaged: copies(first.unstaged, 400, inModules) }, ...others] };
            }
            case `/git/merged`: {
                const before = (row: Row, index: number) => ({ ...row, sha: String(index).padStart(40, `a`), at: earlier(row, index * 3_600_000) });
                return { ...answer, commits: copies(answer.commits, 150, before) };
            }
            case `/x/intentic.forge-inbox/snapshot`:
                return { ...answer, items: copies(answer.items, 150, (row, index) => ({ ...renamed(row, index), number: 1_000 + index })) };
            case `/automations`:
                return { ...answer, automations: copies(answer.automations, 60, renamed) };
            case `/activity`:
                return {
                    ...answer,
                    events: copies(answer.events, 500, (row, index) => ({ ...renamed(row, index), at: earlier(row, index * 60_000) })),
                };
            case `/audit`:
                return { ...answer, records: copies(answer.records, 50, renamed) };
            case `/secrets/inventory`:
                return { ...answer, entries: copies(answer.entries, 80, (row, index) => ({ ...row, key: `${row.key}-${index}` })) };
            case `/s2s/contacts`: {
                const another = (row: Row, index: number): Row => ({
                    ...renamed(row, index),
                    name: `${row.name}-${index}`,
                    address: `${index}.${row.address}`,
                });
                return { ...answer, contacts: copies(answer.contacts, 60, another) };
            }
            default:
                return undefined;
        }
    };
    const wrap = (answer: typeof fetch): typeof fetch => {
        const lengthened = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
            const response = await answer(input, init);
            const { hostname, pathname } = new URL(input instanceof Request ? input.url : String(input), location.href);
            const method = init?.method ?? (input instanceof Request ? input.method : `GET`);
            if (method !== `GET` || !response.ok || !hostname.endsWith(`demo.invalid`)) {
                return response;
            }
            const type = response.headers.get(`content-type`) ?? ``;
            if (!type.includes(`json`)) {
                return response;
            }
            // SAFETY: the demo's own answer, whose lists are only copied and lengthened.
            const grown = crowded(pathname, (await response.clone().json()) as Answer);
            return grown === undefined ? response : Response.json(grown);
        };
        return Object.assign(lengthened, { preconnect: () => undefined });
    };
    // Under the far sandbox of `standInForApp`, whose place for the demo's own fetch this one goes through.
    const before = Object.getOwnPropertyDescriptor(globalThis, `fetch`);
    let wrapped = false;
    Object.defineProperty(globalThis, `fetch`, {
        configurable: true,
        enumerable: true,
        get: () => before?.get?.call(globalThis),
        set: (next: typeof fetch) => {
            before?.set?.call(globalThis, wrapped ? next : wrap(next));
            wrapped = true;
        },
    });
}
