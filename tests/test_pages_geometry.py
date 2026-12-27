"""Generated Pages wire fixtures. No private documents or app launches."""

import io
from pathlib import Path
import struct
import tempfile
import unittest
import zipfile

from pages_geometry import _decompress, read_geometry


def v(n):
    return bytes([128 | (n & 127)]) + v(n >> 7) if n >= 128 else bytes([n])


def num(key, n):
    return v(key * 8) + v(n)


def msg(key, b):
    return v(key * 8 + 2) + v(len(b)) + b


def ref(key, ident):
    return msg(key, num(1, ident))


def obj(ident, kind, payload):
    header = num(1, ident) + msg(2, num(1, kind) + num(3, len(payload)))
    return v(len(header)) + header + payload


def point(a, b):
    return b"\x0d" + struct.pack("<f", a) + b"\x15" + struct.pack("<f", b)


def drawable(extra=b"", parent=b""):
    geometry = msg(1, point(21, 31)) + msg(2, point(320, 180)) + extra
    return msg(1, msg(1, geometry) + parent)


def iwa(objects, ids=(3,)):
    page = num(1, 6) + b"".join(msg(4, ref(1, ident)) for ident in ids)
    raw = obj(1, 10000, ref(3, 2)) + obj(2, 10010, msg(1, page)) + objects
    block = v(len(raw)) + b"\xf4" + struct.pack("<H", len(raw) - 1) + raw
    return b"\0" + len(block).to_bytes(3, "little") + block


def archive(key, value):
    stream = io.BytesIO()
    with zipfile.ZipFile(stream, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr(key, value)
    return stream.getvalue()


class GeometryTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.path = Path(temp.name) / "Sample.pages"

    def read(self, stream):
        self.path.write_bytes(archive("Index/Document.iwa", stream))
        return read_geometry(self.path)

    def test_chart_and_shape(self):
        self.assertEqual(
            self.read(iwa(obj(3, 5021, drawable()) + obj(4, 2011, msg(1, drawable())), (3, 4))),
            [dict(page=7, kind=kind, bounds=[21, 31, 320, 180]) for kind in ("chart", "drawing")],
        )

    def test_fixed_axes_used_by_pages_templates(self):
        rect = self.read(iwa(obj(3, 5021, drawable(num(3, 3)))))
        self.assertEqual(rect, [dict(page=7, kind="chart", bounds=[21, 31, 320, 180])])
        for flags in (0, 1, 2, 7):
            self.assertEqual(self.read(iwa(obj(3, 5021, drawable(num(3, flags))))), [])

    def test_nested_and_package(self):
        stream = iwa(obj(3, 3008, drawable() + ref(2, 4)) + obj(4, 3004, drawable(parent=ref(2, 3))))
        self.path.write_bytes(archive("Index.zip", archive("Document.iwa", stream)))
        expected = [dict(page=7, kind="drawing", bounds=[21, 31, 320, 180])]
        self.assertEqual(read_geometry(self.path), expected)
        package = self.path.with_name("Another.pages")
        (package / "Index").mkdir(parents=True)
        (package / "Index/Document.iwa").write_bytes(stream)
        self.assertEqual(read_geometry(package), expected)

    def test_unsupported_and_conflicting_anchors(self):
        chart = obj(3, 5021, drawable())
        group = obj(3, 3008, drawable() + ref(2, 4))
        for fixture in (
            iwa(chart, (3, 3)),
            iwa(chart, ()),
            iwa(chart + obj(4, 2003, ref(1, 3))),
            iwa(obj(3, 5021, drawable(num(3, 1)))),
            iwa(obj(3, 3004, drawable(parent=ref(2, 9)))),
            iwa(group),
            iwa(group + obj(4, 3004, drawable()), (3, 4)),
            iwa(group + obj(4, 3004, drawable(parent=ref(2, 9)))),
        ):
            self.assertEqual(self.read(fixture), [])

    def test_protected_package_and_symlink(self):
        self.path.mkdir()
        index = self.path / "Index"
        index.mkdir()
        stream = iwa(obj(3, 5021, drawable()))
        (index / "Document.iwa").write_bytes(stream)
        (self.path / ".iwpv2").touch()
        self.assertEqual(read_geometry(self.path), [])
        alias = self.path.with_name("alias.pages")
        alias.symlink_to(index / "Document.iwa")
        self.assertEqual(read_geometry(alias), [])

    def test_invalid_archives(self):
        self.assertEqual(read_geometry(self.path), [])
        self.path.write_bytes(b"not a zip archive")
        self.assertEqual(read_geometry(self.path), [])
        for stream in (b"", b"\xff" * 40, b"\0\x03\0\0" + v(65537), iwa(obj(3, 5021, drawable()))[:-1]):
            self.assertEqual(self.read(stream), [])

    def test_overlapping_snappy_copy(self):
        self.assertEqual(_decompress(b"\0\x05\0\0\x05\0a\x01\x01", float("inf")), b"aaaaa")
