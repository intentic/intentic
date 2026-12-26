import { hashKey } from "@tanstack/vue-query";
import { computed, effect, ref } from "vue";
import { keyHash } from "./useRunJobs";

// A contract key ends in the live active-sandbox ref; once a computed tracks that ref its reactive graph is cyclic, and
// hashing the raw key crashed the whole view ("Converting circular structure to JSON").
it(`hashes a key ending in a tracked sandbox ref as vue-query files it`, () => {
    const sandbox = ref(`box-1`);
    const tracker = computed(() => sandbox.value.length);
    // A live subscriber, as the shell's own readers of the sandbox id are: what closes the cycle.
    const runner = effect(() => tracker.value);
    expect(keyHash([`ci.runs`, sandbox])).toBe(hashKey([`ci.runs`, `box-1`]));
    sandbox.value = `box-2`;
    expect(keyHash([`ci.runs`, sandbox])).toBe(hashKey([`ci.runs`, `box-2`]));
    runner.effect.stop();
});
