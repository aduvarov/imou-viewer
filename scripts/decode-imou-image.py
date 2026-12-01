"""Decode a locally archived alarm with Imou's Python binding and native SDK."""
import json
import os
from pathlib import Path
import sys

native = Path(sys.argv[1])
sys.path.insert(0, str(native))

from pic_decode import LCOpenPicDecoder

config = json.loads(sys.stdin.buffer.readline(65536))
original = sys.stdin.buffer.read(16 * 1024 * 1024 + 1)
if len(original) > 16 * 1024 * 1024:
    raise ValueError("Alarm frame too large")

# Reserve stdout for JPEG bytes even if the native SDK writes diagnostics.
output_fd = os.dup(sys.stdout.fileno())
os.dup2(sys.stderr.fileno(), sys.stdout.fileno())
decoder = LCOpenPicDecoder(native)
decoder.load()
image = decoder.decrypt_bytes(
    original,
    device_id=config["deviceId"],
    encrypt_key=config["key"],
    use_tcm=bool(config["key"] != config["deviceId"]),
)
with os.fdopen(output_fd, "wb") as output:
    output.write(image)
