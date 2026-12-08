import { lessMotion } from "@intentic/ui/motion";
import { onMounted, type Ref, watch } from "vue";
import { type LocationQuery, type LocationQueryValue, useRoute, useRouter } from "vue-router";

// ONE OF THIS DEVICE'S CARDS, BROUGHT INTO VIEW AS INTENTIC OS'S SYSTEM BAR ASKS: a press on the bar's sound sign opens
// This device at its Sound card, the network sign at Network, the update at This system, and the dock's way to its
// sandbox's settings at Sandbox windows (the web's shell/os/ sends `intentic://shell?open=device&card=…`, the app's
// windows.rs `show_device_card` takes This computer to `/device?card=…`). The card answers once it is on the page,
// which may be after the route arrived, since the cards draw only once ic has said what they show; then the ask is taken
// off the route, so the same press again is a new one (the local shell does not push the route it is already on).

/** The cards the bar's signs and the dock open, by the word a shell link names them with (setup_link.rs `DeviceCard`). */
const CARDS = [`system`, `network`, `sound`, `screen`] as const;
export type DeviceCardName = (typeof CARDS)[number];

/** The card a route's query asks for: `card=sound`. Nothing for none, a repeated one, or a word no card has. Pure. */
export const cardAskedOf = (card: LocationQueryValue | LocationQueryValue[] | undefined): DeviceCardName | undefined =>
    Array.isArray(card) ? undefined : CARDS.find((name) => name === card);

/** The query with the ask taken off it, the rest as it was. Pure. */
export const withoutCardAsked = (query: LocationQuery): LocationQuery => Object.fromEntries(Object.entries(query).filter(([key]) => key !== `card`));

/** Scrolls `root` into view whenever the system bar asks for `card`, for as long as the calling component is mounted. */
export function useCardInView(card: DeviceCardName, root: Readonly<Ref<HTMLElement | null>>): void {
    const route = useRoute();
    const router = useRouter();
    const answer = (): void => {
        if (cardAskedOf(route.query[`card`]) !== card || root.value === null) {
            return;
        }
        root.value.scrollIntoView({ block: `start`, behavior: lessMotion() ? `auto` : `smooth` });
        void router.replace({ query: withoutCardAsked(route.query) });
    };
    onMounted(answer);
    // The card's element as well as the ask: a card drawn only once ic has answered (`v-if`) comes onto the page after
    // the component mounted, and answers then.
    watch([() => route.query[`card`], root], answer, { flush: `post` });
}
