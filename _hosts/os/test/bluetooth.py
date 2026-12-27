"""The Bluetooth devices in the room, inside the machine under test: bluetooth.py <keyboard|headphones|stranger> <folder>.

Each is a whole device of Bumble's, on an emulated controller of its own (BlueZ's `btvirt`, whose sockets are in the
folder), and hears the machine's emulated adapter over an emulated air. A device says a line of JSON for what happens to
it, and keeps its keys in the folder, as a real one does.
"""
import asyncio, json, os, pathlib, struct, sys

import bumble.logging
from bumble import a2dp, avdtp, gatt, hci
from bumble.core import AdvertisingData, PhysicalTransport
from bumble.device import Device, DeviceConfiguration
from bumble.gatt import Characteristic, Descriptor, Service
from bumble.keys import JsonKeyStore
from bumble.pairing import PairingConfig, PairingDelegate
from bumble.profiles.battery_service import BatteryService
from bumble.transport import open_transport

ROOM = pathlib.Path(sys.argv[2])
# What btvirt gives the first controller it makes, which is the machine's.
MACHINE = "00:AA:01:00:00:00"


def say(what, **more):
    print(json.dumps({"what": what, **more}), flush=True)


class Typist(PairingDelegate):
    """Someone types the code the machine shows, once it is in the folder."""

    def __init__(self):
        super().__init__(PairingDelegate.IoCapability.KEYBOARD_INPUT_ONLY)

    async def get_number(self):
        code = ROOM / "code"
        while not code.exists():
            await asyncio.sleep(0.05)
        return int(code.read_text())


async def device(name, kind, **config):
    air = await open_transport(f"unix:{ROOM}/bt-server-bredrle")
    d = Device.from_config_with_hci(DeviceConfiguration.from_dict({"name": name, "class_of_device": kind, **config}), air.source, air.sink)
    d.keystore = JsonKeyStore(name, str(ROOM / f"{name}.keys"))

    @d.on("connection")
    def connected(c):
        say("connected", encrypted=c.is_encrypted)
        c.on("disconnection", lambda reason: say("disconnected", reason=reason))
        c.on("connection_encryption_change", lambda: say("encrypted", on=bool(c.is_encrypted)))
        c.on("pairing", lambda keys: say("paired"))
        c.on("pairing_failure", lambda reason: say("not paired", reason=str(reason)))

    return d


# A keyboard's report: which keys of Shift and its like are down, nothing, and six keys.
KEYS = bytes.fromhex("05010906a1018501050719e029e71500250175019508810295017508810195067508150025650507190029658100c0")


async def keyboard():
    """A keyboard of today, over Bluetooth LE: a code is typed on it to pair, and it asks for encryption before anything."""
    d = await device("Room Keyboard", 0, address="F0:F1:F2:F3:F4:F5")
    d.pairing_config_factory = lambda c: PairingConfig(sc=True, mitm=True, bonding=True, delegate=Typist())
    locked = Characteristic.READABLE | Characteristic.READ_REQUIRES_ENCRYPTION
    P = Characteristic.Properties
    report = Characteristic(gatt.GATT_REPORT_CHARACTERISTIC, P.READ | P.WRITE | P.NOTIFY, locked, bytes(8), [
        Descriptor(gatt.GATT_REPORT_REFERENCE_DESCRIPTOR, locked, bytes([1, 1]))])
    d.add_services([
        Service(gatt.GATT_DEVICE_INFORMATION_SERVICE, [
            Characteristic(gatt.GATT_PNP_ID_CHARACTERISTIC, P.READ, Characteristic.READABLE, struct.pack("<BHHH", 2, 0x1209, 1, 1))]),
        Service(gatt.GATT_HUMAN_INTERFACE_DEVICE_SERVICE, [
            Characteristic(gatt.GATT_PROTOCOL_MODE_CHARACTERISTIC, P.READ, Characteristic.READABLE, bytes([1])),
            Characteristic(gatt.GATT_HID_INFORMATION_CHARACTERISTIC, P.READ, Characteristic.READABLE, bytes([0x11, 1, 0, 2])),
            Characteristic(gatt.GATT_HID_CONTROL_POINT_CHARACTERISTIC, P.WRITE_WITHOUT_RESPONSE, Characteristic.WRITEABLE, bytes([0])),
            Characteristic(gatt.GATT_REPORT_MAP_CHARACTERISTIC, P.READ, locked, KEYS),
            report]),
        BatteryService(lambda c: 73),
    ])
    d.advertising_data = bytes(AdvertisingData([
        (AdvertisingData.FLAGS, bytes([6])),
        (AdvertisingData.COMPLETE_LOCAL_NAME, b"Room Keyboard"),
        (AdvertisingData.APPEARANCE, struct.pack("<H", 0x03C1)),
        (AdvertisingData.INCOMPLETE_LIST_OF_16_BIT_SERVICE_CLASS_UUIDS, bytes(gatt.GATT_HUMAN_INTERFACE_DEVICE_SERVICE)),
    ]))
    await d.power_on()
    await d.start_advertising(auto_restart=True)
    say("here")
    # Somebody leans on the A.
    while True:
        await asyncio.sleep(0.5)
        for down in (4, 0):
            await d.notify_subscribers(report, bytes([0, 0, down, 0, 0, 0, 0, 0]))


async def headphones():
    """Headphones, over classic Bluetooth: they have neither keys nor a screen, and count what is played on them."""
    d = await device("Room Headphones", 0x240404, classic_enabled=True, le_enabled=False)
    d.pairing_config_factory = lambda c: PairingConfig(mitm=False, delegate=PairingDelegate())
    d.sdp_service_records = {0x10001: a2dp.make_audio_sink_service_sdp_records(0x10001)}
    heard = open(ROOM / "heard.sbc", "wb")
    S = a2dp.SbcMediaCodecInformation
    plays = avdtp.MediaCodecCapabilities(avdtp.AVDTP_AUDIO_MEDIA_TYPE, a2dp.A2DP_SBC_CODEC_TYPE, S(
        sampling_frequency=S.SamplingFrequency.SF_44100 | S.SamplingFrequency.SF_48000, channel_mode=S.ChannelMode(15),
        block_length=S.BlockLength(15), subbands=S.Subbands(3), allocation_method=S.AllocationMethod(3),
        minimum_bitpool_value=2, maximum_bitpool_value=53))

    def packet(p):
        # A byte says how many frames of sound follow.
        heard.write(p.payload[1:])
        heard.flush()

    def stream(protocol):
        sink = protocol.add_sink(plays)
        sink.on("start", lambda: say("playing"))
        sink.on("suspend", lambda: say("quiet"))
        sink.on("rtp_packet", packet)

    listener = avdtp.Listener.for_device(d)
    listener.on("connection", stream)
    await d.power_on()
    await d.set_discoverable(True)
    await d.set_connectable(True)
    say("here", address=str(d.public_address))
    # Turned on again, they call the machine they know.
    if await d.keystore.get_all():
        try:
            c = await d.connect(MACHINE, transport=PhysicalTransport.BR_EDR, timeout=10)
            await c.authenticate()
            await c.encrypt()
            protocol = await avdtp.Protocol.connect(c)
            listener.set_server(c, protocol)
            protocol.l2cap_channel.on("close", lambda: listener.remove_server(c))
            stream(protocol)
        except Exception as e:
            say("not answered", why=f"{type(e).__name__}: {e}")
    await asyncio.get_running_loop().create_future()


async def stranger():
    """Calls the machine and wants to be paired with, which nobody there asked for."""
    d = await device("Stranger", 0x240404, classic_enabled=True, le_enabled=False)
    d.pairing_config_factory = lambda c: PairingConfig(mitm=False, delegate=PairingDelegate())
    await d.power_on()
    say("here", address=str(d.public_address))
    try:
        c = await d.connect(MACHINE, transport=PhysicalTransport.BR_EDR, timeout=10)
        await c.authenticate()
        await c.encrypt()
        say("let in")
    except Exception as e:
        say("refused", why=f"{type(e).__name__}: {e}")


if "BUMBLE_LOGLEVEL" in os.environ:
    bumble.logging.setup_basic_logging()
asyncio.run({"keyboard": keyboard, "headphones": headphones, "stranger": stranger}[sys.argv[1]]())
