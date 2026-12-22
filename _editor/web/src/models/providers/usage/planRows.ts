import { computed } from "vue";
import { providerAccounts, translatorAccounts } from "../providerAccounts";
import { planLimitRows } from "./usageStatus";

/**
 * Every account as the plan surfaces draw it, judged once for all of them. Its own module-level reading rather than a
 * computed in each: Usage left stands on the board and beside the chat, and each time either opened it judged every
 * account again from nothing (10ms of going back to the board, 2026-12-22). It is worked out anew when an account, a
 * reading or a refusal changes, or when the verdict clock says one of them could read otherwise (verdictClock.ts).
 */
export const planRows = computed(() => planLimitRows(providerAccounts.value, translatorAccounts.value));
