<!-- Who the Issuing cards are made out to, set once (api `wallet.setCardholder`): the name Stripe checks, an email, a phone
     for 3D Secure codes (needed outside the US), the billing address and its country, and the owner's acceptance of the
     card issuer's authorized user terms, which Stripe records with the time. Opened under the Issuing row; what stops it
     is said under the fields once Save was pressed, a refusal under the buttons. -->
<script setup lang="ts">
import type { WalletCardholder } from "@intentic/api-contract";
import { Button, LeaveAsk, Notice, type NoticeModel, ui } from "@intentic/ui";
import { noticeFrom } from "@intentic/ui/async";
import { activeLocale, useT } from "@intentic/ui/i18n";
import { computed, reactive, ref } from "vue";
import { useOperation } from "../../../workbench/operations/operations";
import { CARDHOLDER_SAVE, saveCardholder, useWalletCardApi } from "./useWalletCards";
import { CARDHOLDER_COUNTRIES, cardholderInput, cardholderProblem, countryOfCurrency, emptyCardholder } from "./walletCardsView";

const t = useT();

const props = defineProps<{ currency: string | undefined; email: string }>();
const emit = defineEmits<{ cancel: [] }>();

const api = useWalletCardApi();
const draft = reactive(emptyCardholder(props.email, countryOfCurrency(props.currency)));
const attempted = ref(false);
// A person's name, address and phone: asked about before they are lost, and not kept in the browser.
const opened = JSON.stringify(draft);
const changed = computed(() => JSON.stringify(draft) !== opened);
const problem = computed(() => cardholderProblem(draft));
// The save runs in the operations ledger, so closing the wallet mid-save neither loses it nor sends it twice; the cards
// section closes this form once it is done.
const save = useOperation<WalletCardholder>(CARDHOLDER_SAVE);
const notice = computed<NoticeModel | undefined>(() => save.failure.value);

// The countries by their names in the reader's language, alphabetically there.
const countries = computed(() => {
    const names = new Intl.DisplayNames([activeLocale.value], { type: `region` });
    return CARDHOLDER_COUNTRIES.map((code) => ({ code, name: names.of(code) ?? code })).sort((a, b) =>
        a.name.localeCompare(b.name, activeLocale.value),
    );
});

const submit = async (): Promise<void> => {
    attempted.value = true;
    if (problem.value !== undefined || save.busy.value) {
        return;
    }
    const input = cardholderInput(draft);
    await save.run({
        what: t(`wallet.cardholder.saving`),
        quiet: true,
        failed: (caught) => noticeFrom(caught, t(`wallet.cardholder.failed`)),
        task: () => saveCardholder(api, input),
    });
};
</script>

<template>
    <div class="flex flex-col gap-3" data-wallet-cardholder>
        <LeaveAsk :when="changed && !save.busy.value" @leave="emit(`cancel`)" />
        <div class="grid grid-cols-1 gap-x-3 gap-y-2 text-2xs text-muted sm:grid-cols-2">
            <label class="flex min-w-0 flex-col gap-1"
                >{{ t(`wallet.cardholder.firstName`)
                }}<input v-model="draft.firstName" autocomplete="given-name" :class="ui.input({ size: `sm` }, 'w-full')" data-cardholder="firstName"
            /></label>
            <label class="flex min-w-0 flex-col gap-1"
                >{{ t(`wallet.cardholder.lastName`)
                }}<input v-model="draft.lastName" autocomplete="family-name" :class="ui.input({ size: `sm` }, 'w-full')" data-cardholder="lastName"
            /></label>
            <label class="flex min-w-0 flex-col gap-1"
                >{{ t(`wallet.cardholder.email`)
                }}<input v-model="draft.email" type="email" autocomplete="email" :class="ui.input({ size: `sm` }, 'w-full')" data-cardholder="email"
            /></label>
            <label class="flex min-w-0 flex-col gap-1"
                >{{ t(`wallet.cardholder.phone`)
                }}<input
                    v-model="draft.phone"
                    type="tel"
                    autocomplete="tel"
                    placeholder="+4915123456789"
                    :class="ui.input({ size: `sm` }, 'w-full')"
                    data-cardholder="phone"
            /></label>
            <label class="flex min-w-0 flex-col gap-1 sm:col-span-2"
                >{{ t(`wallet.cardholder.line1`)
                }}<input v-model="draft.line1" autocomplete="address-line1" :class="ui.input({ size: `sm` }, 'w-full')" data-cardholder="line1"
            /></label>
            <label class="flex min-w-0 flex-col gap-1 sm:col-span-2"
                >{{ t(`wallet.cardholder.line2`)
                }}<input v-model="draft.line2" autocomplete="address-line2" :class="ui.input({ size: `sm` }, 'w-full')" data-cardholder="line2"
            /></label>
            <label class="flex min-w-0 flex-col gap-1"
                >{{ t(`wallet.cardholder.city`)
                }}<input v-model="draft.city" autocomplete="address-level2" :class="ui.input({ size: `sm` }, 'w-full')" data-cardholder="city"
            /></label>
            <label class="flex min-w-0 flex-col gap-1"
                >{{ t(`wallet.cardholder.state`)
                }}<input v-model="draft.state" autocomplete="address-level1" :class="ui.input({ size: `sm` }, 'w-full')" data-cardholder="state"
            /></label>
            <label class="flex min-w-0 flex-col gap-1"
                >{{ t(`wallet.cardholder.postalCode`)
                }}<input
                    v-model="draft.postalCode"
                    autocomplete="postal-code"
                    :class="ui.input({ size: `sm` }, 'w-full')"
                    data-cardholder="postalCode"
            /></label>
            <label class="flex min-w-0 flex-col gap-1"
                >{{ t(`wallet.cardholder.country`)
                }}<select v-model="draft.country" autocomplete="country" :class="ui.input({ size: `sm` }, 'w-full')" data-cardholder="country">
                    <option value="" disabled>{{ t(`wallet.cardholder.pickCountry`) }}</option>
                    <option v-for="country in countries" :key="country.code" :value="country.code">{{ country.name }}</option>
                </select></label
            >
        </div>
        <label class="flex cursor-pointer items-baseline gap-2 text-xs text-content">
            <input v-model="draft.acceptTerms" type="checkbox" class="shrink-0 accent-primary-600" data-cardholder="acceptTerms" />
            <span>{{ t(`wallet.cardholder.acceptTerms`) }}</span>
        </label>
        <p v-if="attempted && problem" class="text-2xs text-warning" data-cardholder-problem>{{ problem }}</p>
        <div class="flex flex-wrap items-center gap-2">
            <Button tier="accent" size="small" data-cardholder-submit @click="submit">{{ t(`wallet.cardholder.submit`) }}</Button>
            <Button tier="quiet" size="small" @click="emit(`cancel`)">{{ t(`wallet.withdraw.cancel`) }}</Button>
        </div>
        <Notice v-if="notice" :of="notice" />
    </div>
</template>
