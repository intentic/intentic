# dbus-wire

D-Bus messages as bytes: every value type, written and read, with nothing trusted that arrives.

[remoted](../../_devices/remoted) speaks with the desktop portal in it, and [ic](../../_hosts/ic) with BlueZ. Each has a connection of its own, because the two wait for different things.

## Key files

- [src/dbus_wire.blood](src/dbus_wire.blood): `Value`, `Message`, `Message.bytes` and `parse`.

## Commands

```sh
blood test _shared/dbus-wire
```
