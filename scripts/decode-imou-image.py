"""Decode a locally archived alarm with Imou's Python binding and native SDK."""
import json
from pathlib import Path
import sys

native = Path(sys.argv[1])
sys.path.insert(0, str(native))

from pic_decode import LCOpenPicDecoder

config = json.loads(sys.stdin.buffer.readline(65536))
original = sys.stdin.buffer.read(16 * 1024 * 1024 + 1)
if len(original) > 16 * 1024 * 1024:
    raise ValueError("Alarm frame too large")

decoder = LCOpenPicDecoder(native)
decoder.load()
sys.stdout.buffer.write(decoder.decrypt_bytes(
    original,
    device_id=config["deviceId"],
    encrypt_key=config["key"],
    use_tcm=bool(config["key"] != config["deviceId"]),
))
