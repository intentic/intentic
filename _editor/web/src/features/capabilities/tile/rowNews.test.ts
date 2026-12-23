import type { CapabilitySummary } from "@intentic/sandbox-contract/schemas/capabilities";
import { effectScope, nextTick, ref } from "vue";
import type { ConnectRun } from "../../../models/capabilities/connect/connectRun";
import { useRowNews } from "./rowNews";

const RUN: ConnectRun = { id: `github`, adding: true, service: `GitHub`, checks: true, step: `apply`, who: `acme` };
const listed = (state: `active` | `pending`): CapabilitySummary => ({ id: `github`, kind: `cli`, status: { state }, config: {}, secrets: [] });

const newsOn = (state: `active` | `pending` = `active`) => {
    const tile = ref(`github`);
    const scope = effectScope();
    const news = scope.run(() => useRowNews({ tile, capabilities: ref([listed(state)]) }))!;
    return { tile, scope, news };
};

it(`says on its row whom a connection landed as, or that its settings were saved`, () => {
    const { news, scope } = newsOn();
    news.landed(RUN);
    expect([news.landedOn(`github`), news.landedOn(`gitlab`)]).toEqual([`Connected as acme`, undefined]);
    news.landed({ ...RUN, who: undefined });
    expect(news.landedOn(`github`)).toBe(`Connected`);
    news.landed({ ...RUN, adding: false });
    expect(news.landedOn(`github`)).toBe(`Saved`);
    scope.stop();
});

it(`leaves a connection that still waits on a step to say so itself`, () => {
    const { news, scope } = newsOn(`pending`);
    news.landed(RUN);
    expect(news.landedOn(`github`)).toBeUndefined();
    scope.stop();
});

it(`remembers the last connection taken away, until it is kept after all or another tile opens`, async () => {
    const { tile, news, scope } = newsOn();
    news.took(`github`);
    expect(news.gone.value).toBe(`github`);
    news.kept();
    expect(news.gone.value).toBeUndefined();

    news.took(`github`);
    news.landed(RUN);
    tile.value = `gitlab`;
    await nextTick();
    tile.value = `github`;
    await nextTick();
    expect([news.gone.value, news.landedOn(`github`)]).toEqual([undefined, undefined]);
    scope.stop();
});
