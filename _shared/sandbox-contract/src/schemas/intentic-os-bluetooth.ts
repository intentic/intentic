import { z } from "zod";

// BLUETOOTH on a machine with Intentic OS (2026-12-27), one of its own settings (intentic-os.ts): what `ic os bluetooth`
// prints and is asked, held to the same golden (golden/intentic-os.json).

/** Exit code of the `ic os bluetooth` verbs on a machine without an adapter. */
export const IC_OS_NO_BLUETOOTH_EXIT = 7;

// What a thing is, as it says itself. `other` is whatever says something else: a pen, a watch.
export const IntenticOsBluetoothKindSchema = z.enum([
    "keyboard",
    "mouse",
    "tablet",
    "controller",
    "headphones",
    "speaker",
    "phone",
    "computer",
    "screen",
    "other",
]);
export type IntenticOsBluetoothKind = z.infer<typeof IntenticOsBluetoothKindSchema>;

export const IntenticOsBluetoothAddressSchema = z.string().regex(/^[0-9A-F]{2}(?::[0-9A-F]{2}){5}$/, "a Bluetooth address, like AC:DE:48:00:11:22");

const batteryLevel = z.number().int().min(0).max(100).nullable();

// One device: `name` is what it calls itself, or its address; `battery` is null where it does not say.
export const IntenticOsBluetoothDeviceSchema = z.object({
    address: IntenticOsBluetoothAddressSchema,
    name: z.string(),
    kind: IntenticOsBluetoothKindSchema.catch("other"),
    paired: z.boolean(),
    connected: z.boolean(),
    battery: batteryLevel,
});
export type IntenticOsBluetoothDevice = z.infer<typeof IntenticOsBluetoothDeviceSchema>;

// `ic os bluetooth status --json`: the paired devices, those in use first. `scan --json` answers the same with what else
// is near and waits to be paired; `scan --follow --json` a line of it at every change, until its standard input ends.
export const IntenticOsBluetoothSchema = z.object({
    adapter: z.boolean(),
    enabled: z.boolean(),
    devices: z.array(IntenticOsBluetoothDeviceSchema),
});
export type IntenticOsBluetooth = z.infer<typeof IntenticOsBluetoothSchema>;

// One line of `ic os bluetooth pair --json`: what the person has to do (type a code on the device, or say whether it shows
// the same one, which `yes` or `no` on standard input answers), and at the end the device.
export const IntenticOsBluetoothPairingSchema = z.union([
    z.object({ ask: z.enum(["type", "compare"]), code: z.string() }),
    z.object({ device: IntenticOsBluetoothDeviceSchema }),
]);
export type IntenticOsBluetoothPairing = z.infer<typeof IntenticOsBluetoothPairingSchema>;

// Bluetooth in the bar (`ic os watch`): what is connected now. Null on a machine without an adapter.
export const IntenticOsBarBluetoothSchema = z.object({
    enabled: z.boolean(),
    connected: z.array(z.object({ name: z.string(), kind: IntenticOsBluetoothKindSchema.catch("other"), battery: batteryLevel })),
});
export type IntenticOsBarBluetooth = z.infer<typeof IntenticOsBarBluetoothSchema>;

const address = (of: string): string => IntenticOsBluetoothAddressSchema.parse(of);

export const icOsBluetoothStatusArgs = (): string[] => ["os", "bluetooth", "status", "--json"];
export const icOsBluetoothSwitchArgs = (on: boolean): string[] => ["os", "bluetooth", on ? "on" : "off"];
export const icOsBluetoothScanArgs = (seconds: number): string[] => [
    "os",
    "bluetooth",
    "scan",
    "--seconds",
    String(z.number().int().min(1).max(60).parse(seconds)),
    "--json",
];
export const icOsBluetoothPairArgs = (of: string): string[] => ["os", "bluetooth", "pair", address(of), "--json"];
export const icOsBluetoothConnectArgs = (of: string): string[] => ["os", "bluetooth", "connect", address(of)];
export const icOsBluetoothDisconnectArgs = (of: string): string[] => ["os", "bluetooth", "disconnect", address(of)];
export const icOsBluetoothForgetArgs = (of: string): string[] => ["os", "bluetooth", "forget", address(of)];
