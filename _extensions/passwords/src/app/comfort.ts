import { computed, type ComputedRef, inject, type InjectionKey, provide } from "vue";

// COMFORT OR SECURE, on a computer whose system can tell the person's app from any other program (Intentic OS): in Comfort
// nothing here is ever asked, so no view shows a lock, a passphrase or a "confirm" the person will never meet. Provided once
// by PasswordsApp from the vault's status; every other computer always asks, which is what a view reads with none provided.

const COMFORT: InjectionKey<ComputedRef<boolean>> = Symbol(`passwords-comfort`);

export const provideComfort = (comfort: ComputedRef<boolean>): void => provide(COMFORT, comfort);

export const useComfort = (): ComputedRef<boolean> =>
    inject(
        COMFORT,
        () => computed(() => false),
        true,
    );
