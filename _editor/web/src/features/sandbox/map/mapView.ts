import { settingKey, storedValue, storeValue } from "@intentic/ui/storage";
import { type ShallowRef, shallowRef } from "vue";

// How much the map draws: compact first, since the drawing reads at a glance and every block opens where its detail is
// wanted. The reader's choice is the account's setting (@intentic/ui/storage), a view preference rather than anything about
// the sandbox. One value for the bar that switches it and the drawing that follows it (MapBar.vue, SandboxMap.vue).
export type MapView = `compact` | `detailed`;

const VIEW_KEY = settingKey(`intentic.sandboxMap.view`);
let view: ShallowRef<MapView> | undefined;

export const useMapView = (): { readonly view: Readonly<ShallowRef<MapView>>; readonly setView: (next: MapView) => void } => {
    view ??= shallowRef<MapView>(storedValue(VIEW_KEY) === `detailed` ? `detailed` : `compact`);
    const held = view;
    return {
        view: held,
        setView: (next) => {
            held.value = next;
            storeValue(VIEW_KEY, next);
        },
    };
};
