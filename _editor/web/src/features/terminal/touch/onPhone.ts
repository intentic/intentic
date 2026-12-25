import { useDevice } from "@intentic/ui";

/** A phone in the hand: a narrow screen and a finger. A narrow window under a mouse keeps the desktop's terminal, and so
 *  does a tablet, which has the room for it. */
export const onPhone = (): boolean => {
    const { coarse, mobile } = useDevice();
    return coarse.value && mobile.value;
};
