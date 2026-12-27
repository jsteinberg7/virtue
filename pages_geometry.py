"""Best-effort Pages geometry, with no extraction, text decoding or media access.

Only trust explicit page groups, never infer a page from object order. The
wire fields follow TPArchives (Pages 16), TSDArchives and TSCHArchives in
https://github.com/den-frie-vilje/cupertino-files/tree/main/proto .
"""

import collections
import io
import json
import math
import os
from pathlib import Path
import stat
import struct
import sys
import time
import zipfile
import zlib

_LIMIT = 24 * 1024 * 1024
_DRAWABLES = {5021, 3008, 3004, 2011, 3009}  # chart, group, shape, text shape, connector


def _require(ok):
    if not ok:
        raise ValueError("Unsupported Pages archive")


def _read(file):
    data = file.read(_LIMIT + 1)
    _require(len(data) <= _LIMIT)
    return data


def _from_zip(stream, inner=False):
    # Preflight the central directory before allowing ZipFile to allocate its
    # member list. Comments, multi-disk and ZIP64 containers are unnecessary here.
    stream.seek(-22, os.SEEK_END)
    signature, disk, start, count, total, size, offset, comment = struct.unpack("<4s4H2IH", stream.read(22))
    _require(
        signature == b"PK\x05\x06"
        and not (disk or start or comment)
        and count == total <= 25000
        and size <= 4 * 1024 * 1024
        and offset + size == stream.tell() - 22
    )
    stream.seek(-42, os.SEEK_END)
    _require(stream.read(4) != b"PK\x06\x07")  # no ZIP64 override
    with zipfile.ZipFile(stream) as archive:
        _require(len(archive.infolist()) == total)
        _require(not any(i.flag_bits & 1 or i.filename.endswith(".iwpv2") for i in archive.infolist()))
        keys = {"Document.iwa", "Index/Document.iwa"} if inner else {"Index/Document.iwa", "Index.zip"}
        files = [i for i in archive.infolist() if i.filename in keys]
        _require(len(files) == 1)
        item = files[0]
        _require(item.compress_type in (0, 8) and max(item.file_size, item.compress_size) <= _LIMIT)
        with archive.open(item) as file:
            data = _read(file)
        return _from_zip(io.BytesIO(data), True) if item.filename == "Index.zip" else data


def _document(path):
    mode = path.lstat().st_mode
    inner = False
    if stat.S_ISDIR(mode):
        _require(not (path / ".iwpv2").exists())
        index = path / "Index"
        if index.exists():
            _require(stat.S_ISDIR(index.lstat().st_mode) and not (path / "Index.zip").exists())
            path = index / "Document.iwa"
        else:
            path = path / "Index.zip"
            inner = True
    else:
        _require(stat.S_ISREG(mode))
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, "rb") as file:
        _require(stat.S_ISREG(os.fstat(fd).st_mode))
        return _read(file) if stat.S_ISDIR(mode) and not inner else _from_zip(file, inner)


def _varint(data, pos):
    n = 0
    for shift in range(0, 64, 7):
        byte = data[pos]
        pos += 1
        n |= (byte & 127) << shift
        if byte < 128:
            _require(n < 1 << 64)
            return n, pos
    raise ValueError("Bad varint")


def _decompress(data, deadline):
    # IWA uses 3-byte little-endian lengths with raw Snappy blocks, no CRC.
    result = bytearray()
    pos = 0
    while pos < len(data):
        _require(time.monotonic() < deadline and data[pos] == 0)
        start = pos + 4
        pos = start + int.from_bytes(data[pos + 1 : start], "little")
        _require(start < pos <= len(data) and pos - start <= 131072)
        chunk = data[start:pos]
        size, i = _varint(chunk, 0)
        _require(0 < size <= 65536 and len(result) + size <= _LIMIT)
        block = bytearray()
        while i < len(chunk):
            tag = chunk[i]
            i += 1
            kind, n = tag & 3, tag >> 2
            if kind == 0:
                if n >= 60:
                    end = i + n - 59
                    n = int.from_bytes(chunk[i:end], "little")
                    i = end
                _require(i + n + 1 <= len(chunk))
                block.extend(chunk[i : i + n + 1])
                i += n + 1
            else:
                end = i + (1 << (kind - 1))
                _require(end <= len(chunk))
                offset = int.from_bytes(chunk[i:end], "little")
                i = end
                if kind == 1:
                    offset += (n >> 3) << 8
                    length = 4 + (n & 7)
                else:
                    length = n + 1
                _require(0 < offset <= len(block))
                at = len(block) - offset
                pattern = block[at : at + length]
                block.extend((pattern * ((length + offset - 1) // offset))[:length])
            _require(len(block) <= size)
        _require(len(block) == size)
        result.extend(block)
    return memoryview(result)


def _fields(data):
    fields = {}
    pos = 0
    count = 0
    while pos < len(data):
        count += 1
        tag, pos = _varint(data, pos)
        num, wire = tag >> 3, tag & 7
        _require(0 < num < (1 << 29) and count <= 20000)
        if wire == 0:
            value, pos = _varint(data, pos)
        elif wire == 2:
            size, pos = _varint(data, pos)
            _require(size <= len(data) - pos)
            value = data[pos : pos + size]
            pos += size
        elif wire in (1, 5):
            value = struct.unpack_from("<f" if wire == 5 else "<d", data, pos)[0]
            pos += 4 if wire == 5 else 8
        else:
            raise ValueError("Unsupported protobuf field")
        fields.setdefault(num, []).append(value)
    return fields


def _one(fields, field, default=None):
    values = fields.get(field)
    if values is None:
        _require(default is not None)
        return default
    _require(len(values) == 1)
    return values[0]


def _ref(data):
    value = _one(_fields(data), 1)
    _require(isinstance(value, int) and value > 0)
    return value


def _objects(data, deadline):
    index = {}
    pos = 0
    count = 0
    while pos < len(data):
        count += 1
        _require(count <= 50000 and time.monotonic() < deadline)
        size, pos = _varint(data, pos)
        _require(0 < size <= len(data) - pos)
        header = _fields(data[pos : pos + size])
        pos += size
        obj_id = _one(header, 1, 0)
        messages = header[2]
        for raw in messages:
            info = _fields(raw)
            kind, length = _one(info, 1), _one(info, 3)
            _require(isinstance(length, int) and length <= len(data) - pos)
            if kind in _DRAWABLES or kind in (10000, 10010, 2003):
                _require(isinstance(obj_id, int) and obj_id > 0 and obj_id not in index)
                if len(messages) == 1 and not _one(header, 3, 0):
                    index[obj_id] = (kind, data[pos : pos + length])
            pos += length
    return index


def _rect(kind, payload, parent=None):
    drawable = _fields(_one(_fields(payload), 1))
    if kind in (2011, 3009):
        drawable = _fields(_one(drawable, 1))
    if 1 not in drawable or (2 in drawable and _ref(_one(drawable, 2)) != parent):
        return None
    geometry = _fields(_one(drawable, 1))
    if 1 not in geometry or 2 not in geometry:
        return None
    # The two low bits fix horizontal and vertical placement respectively.
    # libetonyek IWAParser::parseShapePlacement also defaults missing flags to 3.
    if _one(geometry, 3, 3) != 3 or _one(geometry, 4, 0):
        return None
    rect = []
    for key in (1, 2):
        pair = _fields(_one(geometry, key))
        rect.extend((_one(pair, 1), _one(pair, 2)))
    if not all(isinstance(x, float) and math.isfinite(x) and 0 <= x <= 100000 for x in rect):
        return None
    return rect if rect[2] > 0 and rect[3] > 0 else None


def _placements(objects, deadline):
    (root,) = [data for kind, data in objects.values() if kind == 10000]
    page_list = _ref(_one(_fields(root), 3))
    kind, payload = objects[page_list]
    _require(kind == 10010)
    pages = collections.defaultdict(list)
    excluded = collections.Counter()
    groups = {}
    remaining_refs = 50000
    for page in _fields(payload).get(1, []):
        _require(time.monotonic() < deadline)
        group = _fields(page)
        number = _one(group, 1)
        _require(isinstance(number, int) and number < 100000)
        for key in (2, 3, 4):
            remaining_refs -= len(group.get(key, []))
            _require(remaining_refs >= 0)
            for item in group.get(key, []):
                pages[_ref(_one(_fields(item), 1))].append(number + 1)
    for ident, (kind, payload) in objects.items():
        _require(time.monotonic() < deadline)
        if kind == 2003:
            record = _fields(payload)
            if 1 in record:
                excluded[_ref(_one(record, 1))] += 1
        if kind == 3008:
            children = [_ref(ref) for ref in _fields(payload).get(2, [])]
            remaining_refs -= len(children)
            _require(remaining_refs >= 0)
            groups[ident] = children
            excluded.update(children)
    result = []
    for ident, numbers in pages.items():
        _require(len(result) < 2048 and time.monotonic() < deadline)
        if len(numbers) != 1 or ident in excluded or ident not in objects:
            continue
        kind, payload = objects[ident]
        if kind not in _DRAWABLES:
            continue
        if kind == 3008:
            children = groups[ident]
            if not children or any(
                c in pages
                or excluded[c] != 1
                or c not in objects
                or objects[c][0] not in _DRAWABLES
                or c in groups
                or not _rect(*objects[c], parent=ident)
                for c in children
            ):
                continue
        rect = _rect(kind, payload)
        if rect:
            result.append(
                {"page": numbers[0], "kind": "chart" if kind == 5021 else "drawing", "bounds": rect}
            )
    return result


def read_geometry(path: Path):
    try:
        deadline = time.monotonic() + 3
        return _placements(_objects(_decompress(_document(path), deadline), deadline), deadline)
    except (
        OSError,
        ValueError,
        TypeError,
        OverflowError,
        IndexError,
        KeyError,
        struct.error,
        zipfile.BadZipFile,
        zlib.error,
        RuntimeError,
        EOFError,
    ):
        return []


if __name__ == "__main__":
    print(json.dumps(read_geometry(Path(sys.argv[1])) if len(sys.argv) == 2 else []))
