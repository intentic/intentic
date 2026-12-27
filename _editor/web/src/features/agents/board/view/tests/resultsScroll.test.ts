import "@intentic/testing/dom";
import { effectScope, nextTick, ref } from "vue";
import { useResultsScroll } from "../resultsScroll";

// Pins where the board stands around a query: each one read from its top, and the reader put back on clearing it.

it(`reads every query from the top and puts the reader back where they were once it is cleared`, async () => {
    const port = document.createElement(`div`);
    const lane = document.createElement(`div`);
    const needle = ref(``);
    const filtering = ref(false);
    const scope = effectScope();
    scope.run(() => useResultsScroll(() => [port, lane], needle, filtering));
    port.scrollTop = 420;
    lane.scrollTop = 70;

    // One character is no query yet: the board has not changed, and neither does where it stands.
    needle.value = `t`;
    await nextTick();
    expect(port.scrollTop).toBe(420);

    needle.value = `te`;
    filtering.value = true;
    await nextTick();
    expect(port.scrollTop).toBe(0);

    // Read on down the results, then refined: the new ones are read from their top again.
    port.scrollTop = 90;
    needle.value = `tes`;
    await nextTick();
    expect(port.scrollTop).toBe(0);

    needle.value = ``;
    filtering.value = false;
    await nextTick();
    expect([port.scrollTop, lane.scrollTop]).toEqual([420, 70]);
    scope.stop();
});

it(`leaves alone what never left its top, since asking a page to scroll lays all of it out`, async () => {
    const still = document.createElement(`div`);
    const wrote = jest.fn();
    Object.defineProperty(still, `scrollTop`, { get: () => 0, set: wrote });
    const needle = ref(``);
    const filtering = ref(false);
    const scope = effectScope();
    scope.run(() => useResultsScroll(() => [still], needle, filtering));
    for (const [words, on] of [
        [`te`, true],
        [`tes`, true],
        [``, false],
    ] as const) {
        needle.value = words;
        filtering.value = on;
        await nextTick();
    }
    expect(wrote).not.toHaveBeenCalled();
    scope.stop();
});
