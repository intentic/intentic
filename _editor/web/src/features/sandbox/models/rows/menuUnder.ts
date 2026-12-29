// A menu opens where its event says: over the press itself, and in the screen's corner for one pressed from the keyboard,
// which says 0,0. This is the same press said at its button's bottom edge, so the menu covers neither it nor its neighbours.
export const menuUnder = (event: Event): Event => {
    const pressed = event.currentTarget;
    if (!(pressed instanceof Element)) {
        return event;
    }
    const box = pressed.getBoundingClientRect();
    return new MouseEvent(event.type, { clientX: box.left, clientY: box.bottom + 4, cancelable: true });
};
