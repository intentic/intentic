<script setup lang="ts">
import { Avatar, Icon, InfoHint, toneTint } from "@intentic/ui";
import { useT } from "@intentic/ui/i18n";
import { ARROW, BOX, BOX_FADED, BOX_GOOD, LANE } from "../../../../components/explainerAtoms";
import { sandboxFace } from "../../../../models/messages/sandboxFace";

// The (i) beside "Custom domains": an own domain as the address that outlives a host. Contacts add the domain; under
// it, the host it runs on now and the one after a move, both still behind the same name. Then how it is earned: the
// TXT record at `_intentic.<domain>` (S2S_TXT_LABEL), Check, Verified; the daemon checks again daily and drops the
// domain from the identity document while the record is missing (DomainRows).

const t = useT();

// A contact's face, from a made-up key; the domain is a sample too, and the caption says so.
const contact = sandboxFace(`sample:domain-explainer-contact`);
const DOMAIN = toneTint(`primary`, `soft`, `inline-flex min-w-0 items-center gap-1 rounded-md border px-2 py-1 font-mono text-xs text-content`);
// The record's box: BOX's look, but it gives way (BOX never shrinks), since the record's name is what the row can cut.
const RECORD = `flex min-w-0 items-center gap-1 rounded-md border border-line bg-card px-1.5 py-0.5 text-2xs text-content`;
</script>

<template>
    <InfoHint :label="t(`sandbox.messages.domains.about`)" wide>
        <div class="flex flex-col gap-3 text-xs">
            <p class="m-0 font-medium text-content">{{ t(`sandbox.messages.domains.explainer.title`) }}</p>

            <figure class="m-0 flex flex-col gap-2 rounded-lg border border-line-subtle bg-canvas/60 p-3">
                <!-- Contacts and the domain share a row, so the arrow centres on the domain; the hosts hang under it. -->
                <div class="grid grid-cols-[auto_auto_minmax(0,1fr)] items-center gap-x-2">
                    <span class="flex flex-col items-center gap-0.5 text-[0.625rem] leading-none text-subtle">
                        <Avatar :size="20" :src="contact" />
                        {{ t(`sandbox.messages.domains.explainer.contacts`) }}
                    </span>
                    <Icon name="arrow-right" :class="ARROW" />
                    <!-- Domains, which no language translates. -->
                    <span :class="DOMAIN" class="max-w-full justify-self-center">
                        <Icon name="globe" class="shrink-0 text-2xs" />
                        <span class="truncate">acme.dev</span>
                    </span>
                    <div class="col-start-3 flex min-w-0 flex-col">
                        <!-- The one name over both hosts: the one now, solid; the one after a move, dashed. -->
                        <svg viewBox="0 0 200 16" preserveAspectRatio="none" class="block h-4 w-full text-line-strong" aria-hidden="true">
                            <path d="M100 0 L50 16" fill="none" stroke="currentColor" vector-effect="non-scaling-stroke" />
                            <path d="M100 0 L150 16" fill="none" stroke="currentColor" stroke-dasharray="3 3" vector-effect="non-scaling-stroke" />
                        </svg>
                        <div class="grid grid-cols-2 gap-1.5">
                            <span :class="BOX" class="justify-center">
                                <Icon name="server" />
                                {{ t(`sandbox.messages.domains.explainer.hostNow`) }}
                            </span>
                            <span :class="BOX_FADED" class="justify-center">
                                <Icon name="server" />
                                {{ t(`sandbox.messages.domains.explainer.hostNext`) }}
                            </span>
                        </div>
                    </div>
                </div>

                <!-- How the name is earned: the record at the domain's DNS, then Check. -->
                <div class="mt-1 flex flex-col gap-1.5 border-t border-line-subtle pt-2">
                    <span :class="LANE">{{ t(`sandbox.messages.domains.explainer.record`) }}</span>
                    <div class="flex min-w-0 items-center gap-1">
                        <span :class="RECORD" class="font-mono">
                            <span class="text-subtle">TXT</span><span class="min-w-0 truncate">_intentic.acme.dev</span>
                        </span>
                        <Icon name="arrow-right" :class="ARROW" />
                        <span :class="BOX">{{ t(`sandbox.messages.domains.check`) }}</span>
                        <Icon name="arrow-right" :class="ARROW" />
                        <span :class="BOX_GOOD"><Icon name="check" />{{ t(`sandbox.messages.domains.verified`) }}</span>
                    </div>
                </div>
                <figcaption class="text-2xs text-subtle">{{ t(`sandbox.messages.domains.explainer.sample`) }}</figcaption>
            </figure>

            <p class="m-0 flex items-center gap-2 text-muted">
                <Icon name="refresh" class="shrink-0 text-subtle" />{{ t(`sandbox.messages.domains.explainer.daily`) }}
            </p>
        </div>
    </InfoHint>
</template>
