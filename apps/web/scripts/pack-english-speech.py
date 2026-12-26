"""Repack the pinned upstream Vosk model for the existing offline browser engine.

Use a local ZIP or request an explicit download. No system install or microphone.
"""

import argparse
import gzip
import hashlib
import io
from pathlib import Path
import tarfile
import urllib.request
import zipfile

SOURCE_HASH = "30f26242c4eb449f948e42cb302dd7a686cb29a3423a8367f99ff41780942498"
PREFIX = "vosk-model-small-en-us-0.15/"
URL = "https://alphacephei.com/vosk/models/vosk-model-small-en-us-0.15.zip"
TARGET = Path(__file__).resolve().parents[1] / "public/speech/vosk-en-us-v1/small-en-us-0.15.tar.gz"


def pack(source):
    if hashlib.sha256(source).hexdigest() != SOURCE_HASH:
        raise ValueError("Unexpected upstream Vosk model")
    buffer = io.BytesIO()
    with zipfile.ZipFile(io.BytesIO(source)) as archive, \
            gzip.GzipFile(fileobj=buffer, mode="wb", mtime=0, compresslevel=9) as gz, \
            tarfile.open(fileobj=gz, mode="w|", format=tarfile.USTAR_FORMAT) as tar:
        for name in sorted(archive.namelist()):
            if not name.startswith(PREFIX) or ".." in name.split("/"):
                raise ValueError("Unexpected archive member")
            item = tarfile.TarInfo("model/" + name[len(PREFIX):])
            if name.endswith("/"):
                item.type = tarfile.DIRTYPE
                item.mode = 0o755
                tar.addfile(item)
            else:
                data = archive.read(name)
                item.size = len(data)
                item.mode = 0o644
                tar.addfile(item, io.BytesIO(data))
    return buffer.getvalue()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    inputs = parser.add_mutually_exclusive_group(required=True)
    inputs.add_argument("zip", type=Path, nargs="?")
    inputs.add_argument("--download", action="store_true", help="Fetch the pinned archive from Alpha Cephei")
    args = parser.parse_args()
    if args.download:
        with urllib.request.urlopen(URL, timeout=90) as response:
            source = response.read(41_205_932)
    else:
        source = args.zip.read_bytes()
    output = pack(source)
    if TARGET.is_symlink() or (TARGET.exists() and TARGET.read_bytes() != output):
        raise ValueError("Refusing to overwrite a different model")
    if not TARGET.exists():
        with TARGET.open("xb") as file:
            file.write(output)
    print(TARGET.name, len(output), hashlib.sha256(output).hexdigest())
