"""Makes the small files app/src-tauri/src/decode/tests.rs needs and Rust has no writer for:
CMYK and YCCK JPEGs, a progressive JPEG, and two ICC profiles whose effect is easy to see.

    python scripts/make_decode_fixtures.py     (needs Pillow)
"""
import io
import random
import struct
from pathlib import Path

from PIL import Image

OUT = Path(__file__).parent.parent / "app/src-tauri/tests/fixtures/decode"
D50 = (0.9642, 1.0, 0.8249)


def s15(*v):
    return b"".join(struct.pack(">i", round(x * 65536)) for x in v)


def profile(kind, space, pcs, tags):
    """A version 2 ICC profile from {tag: data}."""
    table, body = struct.pack(">I", len(tags)), b""
    at = 128 + 4 + 12 * len(tags)
    for name, data in tags.items():
        data += b"\0" * (-len(data) % 4)
        table += name + struct.pack(">II", at + len(body), len(data))
        body += data
    size = 128 + len(table) + len(body)
    head = struct.pack(">I4sI4s4s4s", size, b"\0" * 4, 0x02400000, kind, space, pcs)
    head += struct.pack(">6H", 2026, 1, 1, 0, 0, 0) + b"acsp"
    head = head.ljust(68, b"\0") + s15(*D50)
    return head.ljust(128, b"\0") + table + body


def xyz(*v):
    return b"XYZ \0\0\0\0" + s15(*v)


def cmyk_profile():
    """Inks that only darken: full cyan is a mid grey (L 50), full black is black."""
    clut = b""
    for c in (0, 1):
        for _m in (0, 1):
            for _y in (0, 1):
                for k in (0, 1):
                    clut += bytes([round(255 * (1 - k) * (1 - 0.5 * c)), 128, 128])
    ramp = bytes(range(256))
    lut = b"mft1\0\0\0\0" + bytes([4, 3, 2, 0]) + s15(1, 0, 0, 0, 1, 0, 0, 0, 1)
    lut += ramp * 4 + clut + ramp * 3
    return profile(b"prtr", b"CMYK", b"Lab ", {b"A2B0": lut, b"wtpt": xyz(*D50)})


def grey_profile():
    """Linear light: grey 128 is 188 in sRGB."""
    curve = b"curv\0\0\0\0" + struct.pack(">IH", 1, 256)
    return profile(b"mntr", b"GRAY", b"XYZ ", {b"kTRC": curve, b"wtpt": xyz(*D50)})


def jpeg(img, **kw):
    out = io.BytesIO()
    img.save(out, "JPEG", quality=95, **kw)
    return out.getvalue()


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    save = lambda name, data: (OUT / name).write_bytes(data)
    save("cmyk.icc", cmyk_profile())
    save("grey.icc", grey_profile())

    # Left half full cyan, right half bare paper. Pillow inverts the inks, as Adobe does.
    inks = Image.new("CMYK", (32, 16), (0, 0, 0, 0))
    inks.paste((255, 0, 0, 0), (0, 0, 16, 16))
    save("cmyk.jpg", jpeg(inks))
    save("cmyk_icc.jpg", jpeg(inks, icc_profile=cmyk_profile()))

    # YCCK as Adobe writes it: the inks C, M, Y taken for R, G, B and made YCbCr, K inverted,
    # and the transform byte at 2.
    # Pillow inverts what it is given, so it is given the inverse of what the file must hold.
    rgb = Image.new("RGB", (32, 16), (0, 0, 0))
    rgb.paste((255, 0, 0), (0, 0, 16, 16))
    y, cb, cr = rgb.convert("YCbCr").split()
    k = Image.new("L", (32, 16), 255)
    stored = [band.point(lambda v: 255 - v) for band in (y, cb, cr, k)]
    data = bytearray(jpeg(Image.merge("CMYK", stored)))
    at = data.index(b"Adobe")
    data[at + 11] = 2
    save("ycck.jpg", bytes(data))

    # Fine detail, so that a cut file really misses something.
    noise = Image.frombytes("L", (200, 160), random.Random(7).randbytes(32000)).convert("RGB")
    save("progressive.jpg", jpeg(noise, progressive=True))
    save("baseline.jpg", jpeg(noise))


if __name__ == "__main__":
    main()
