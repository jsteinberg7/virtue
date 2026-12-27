"""Read the editable body of a DOCX into a staged Virtue import. Python 3.9+."""
import argparse
import datetime
import hashlib
import json
import math
import os
import posixpath
import re
import runpy
import stat
import sys
import unicodedata
import uuid
import zipfile
from bisect import bisect_left, bisect_right
from collections import Counter
from contextlib import contextmanager
from html.parser import HTMLParser
from pathlib import Path
from typing import NamedTuple
from urllib.parse import parse_qs, unquote, urlsplit
from xml.etree import ElementTree as ET

MB = 1024 * 1024
MAX_PARTS = 25000
COMPOUND_FILE = bytes.fromhex('D0 CF 11 E0 A1 B1 1A E1')
SUPPORTED = {
    'image': {'jpg', 'jpeg', 'png', 'gif', 'webp', 'avif', 'heic', 'heif', 'bmp', 'tif', 'tiff'},
    'video': {'mov', 'mp4', 'm4v', 'webm'},
    'audio': {'mp3', 'wav', 'aac', 'm4a', 'aif', 'aiff', 'flac', 'ogg'},
}
# Other common clip containers which Pages may export alongside the Word file.
UNSUPPORTED_CLIPS = {'3g2', '3gp', 'ac3', 'amr', 'avi', 'caf', 'm4b', 'mkv', 'mpeg', 'mpg', 'opus', 'wma', 'wmv'}
AMAZON_MARKETS = ('com', 'ca', 'co.uk', 'de', 'fr', 'it', 'es', 'co.jp', 'com.au', 'com.br', 'com.mx', 'in')
MUSIC_HOSTS = {'open.spotify.com', 'spotify.link', 'spotify.app.link', 'music.apple.com', 'geo.music.apple.com'}
MUSIC_HOSTS.update('music.amazon.' + market for market in AMAZON_MARKETS)
AMAZON_STORES = {prefix + market for market in AMAZON_MARKETS for prefix in ('amazon.', 'www.amazon.')}
REFERENCE = {'videoFile', 'quickTimeFile', 'audioFile', 'media', 'blip', 'imagedata', 'OLEObject', 'movie'}
QUOTE_STYLES = {'quote', 'intensequote', 'blockquote', 'quotation', 'blockquotation'}
TODO = re.compile(r'\bTODO\b', re.I)
WORD_HIGHLIGHTS = {
    'black':'#000000', 'blue':'#0000FF', 'cyan':'#00FFFF', 'green':'#00FF00',
    'magenta':'#FF00FF', 'red':'#FF0000', 'yellow':'#FFFF00', 'white':'#FFFFFF',
    'darkblue':'#000080', 'darkcyan':'#008080', 'darkgreen':'#008000', 'darkmagenta':'#800080',
    'darkred':'#800000', 'darkyellow':'#808000', 'darkgray':'#808080', 'lightgray':'#C0C0C0',
}
WEEKDAY_NAME = r'(?:Mon(?:day)?|Tue(?:sday)?|Wed(?:nesday)?|Thu(?:rsday)?|Fri(?:day)?|Sat(?:urday)?|Sun(?:day)?)'
WEEKDAY = r'(?:' + WEEKDAY_NAME + r',?\s+)?'
OPEN_WEEKDAY = re.compile(r'([^\t()]{1,120})\s+\(\s*(' + WEEKDAY_NAME + '),', re.I)
CLOCK = r'(?:\d{1,2}:\d{2}(?::\d{2})?\s*(?:[ap]\.?m\.?)?|\d{1,2}\s*[ap]\.?m\.?)'
MONTH_DAY = re.compile(r'^' + WEEKDAY + r'([A-Za-z]{3,9}\.?\s+\d{1,2}(?:st|nd|rd|th)?)'
                       r'(?:,?\s+(?:at\s+)?(' + CLOCK + r'))?$', re.I)
DATE = re.compile(r'^' + WEEKDAY +
    r'(\d{4}-\d{1,2}-\d{1,2}|[A-Za-z]{3,9}\.?\s+\d{1,2}(?:st|nd|rd|th)?[,]?\s+\d{4}|'
    r'\d{1,2}\s+[A-Za-z]{3,9}\.?\s+\d{4}|\d{1,2}/\d{1,2}/\d{4})'
    r'(?:,?\s+(?:at\s+)?(' + CLOCK + r'))?'
    r'(?:(?:\s+[-–—]\s+|:\s+)(.+))?$', re.I)
SUBJECT_DATE = re.compile(r'^(.+)\(([^()]+)\)\s*:?$')
SHORT_DATE = re.compile(r'(\d{1,2})/(\d{1,2})(?:/(\d{2}))?')
HEADING_STYLE = re.compile(r'(?:title|heading[1-9])$', re.I)
FIELD_HYPERLINK = re.compile(
    r'\s*HYPERLINK\s+(?:"([^"]+)"|([^\s"\\]+))'
    r'(?:\s+\\(?:[hn]|[ot]\s+"[^"]*"|\*\s+MERGEFORMAT))*\s*', re.I)


def dated_heading(line):
    title = None
    partial = False
    text = line.strip()
    m = DATE.fullmatch(text)
    if not m and text.endswith(':'):
        label = text[:-1].rstrip()
        m = DATE.fullmatch(label)
        if m:
            text = label
    if not m:
        subject = SUBJECT_DATE.fullmatch(text)
        if subject:
            title = subject[1].strip()
            m = DATE.fullmatch(subject[2].strip())
            if not m and 0 < len(title) <= 120:
                month = MONTH_DAY.fullmatch(subject[2].strip())
                if month and (month[2] or text.endswith(':') or
                              plain_heading(title.rstrip('?!'), sentence_case=False)):
                    # Validate against a leap year. Only neighboring dated entries can supply the year.
                    m = DATE.fullmatch(month[1] + ' 2000' + (' at ' + month[2] if month[2] else ''))
                    partial = True
            short = SHORT_DATE.fullmatch(subject[2].strip()) if not m else None
            if short and len(title) <= 120 and (short[3] or plain_heading(title, sentence_case=text.endswith(':'))):
                try:
                    if short[3]:
                        day = datetime.datetime.strptime(short[0], '%m/%d/%y').date()
                        return day.isoformat(), title, None
                    # A leap year validates the month/day before the source year is known.
                    day = datetime.date(2000, int(short[1]), int(short[2]))
                    return day.strftime('--%m-%d'), title, None
                except ValueError:
                    return None
    if not m:
        return None
    value = re.sub(r'(?<=\d)(st|nd|rd|th)\b', '', m[1], flags=re.I).replace(',', '').replace('.', '')
    for spec in ('%Y-%m-%d', '%B %d %Y', '%b %d %Y', '%d %B %Y', '%d %b %Y', '%m/%d/%Y'):
        try:
            day = datetime.datetime.strptime(value, spec).date().isoformat()
            break
        except ValueError:
            continue
    else:
        return None
    if partial:
        day = '-' + day[4:]
    written_at = None
    if m[2]:
        clock = re.sub(r'[\s.]', '', m[2]).upper()
        if ':' not in clock:
            if not 1 <= int(clock[:-2]) <= 12:
                return None
            clock = clock[:-2] + ':00' + clock[-2:]
        hour = int(clock.split(':', 1)[0])
        if (hour == 0 and clock.endswith('AM')) or (13 <= hour <= 23 and clock.endswith('PM')):
            clock = clock[:-2]
        for spec in ('%I:%M%p', '%I:%M:%S%p', '%H:%M', '%H:%M:%S'):
            try:
                time = datetime.datetime.strptime(clock, spec).time()
                precision = 'seconds' if clock.count(':') == 2 else 'minutes'
                written_at = day + 'T' + time.isoformat(timespec=precision)
                break
            except ValueError:
                continue
        else:
            return None
    return day, title or (m[3] or text).strip(), written_at


def infer_heading_date(month_day, before, after, weekday=None):
    anchors = [datetime.date.fromisoformat(d) for d in (before, after) if d]
    if not anchors:
        return None
    first, last = min(anchors), max(anchors)
    if not month_day:
        # Without a month and day, require exactly one occurrence inside two explicit dates.
        weekdays = ('mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun')
        if len(anchors) != 2 or weekday not in weekdays:
            return None
        offset = (weekdays.index(weekday) - first.weekday()) % 7
        if offset <= (last - first).days < offset + 7:
            return (first + datetime.timedelta(days=offset)).isoformat()
        return None
    if last.year - first.year > 4:
        return None
    candidates = []
    for year in range(max(1, first.year - 1), min(9999, last.year + 1) + 1):
        try:
            day = datetime.date.fromisoformat(f'{year:04d}' + month_day[1:])
        except ValueError:
            continue
        if weekday and day.strftime('%a').lower() != weekday:
            continue
        # Entries can be out of order. Outside the interval, every neighbor
        # must point to the same occurrence within half a year.
        if first <= day <= last or all(abs((day - anchor).days) <= 182 for anchor in anchors):
            candidates.append(day)
    return candidates[0].isoformat() if len(candidates) == 1 else None


def uid():
    return str(uuid.uuid4())


def local(tag):
    return tag.rsplit('}', 1)[-1]


def attr(el, name, default=''):
    return next((v for k, v in el.attrib.items() if local(k) == name), default)


class PackagePart(NamedTuple):
    filename: str
    file_size: int


class WordDirectory:
    """Read an expanded Word package through the same part interface as a ZIP."""
    def __init__(self, root):
        self.root = root
        self.parts = {}
        count = 0

        def fail_walk(error):
            raise error

        for base, dirs, files, parent in os.fwalk('.', dir_fd=root, onerror=fail_walk):
            count += len(dirs) + len(files)
            if count > MAX_PARTS:
                raise ValueError('Too many parts in this Word package.')
            for name in dirs + files:
                info = os.stat(name, dir_fd=parent, follow_symlinks=False)
                if stat.S_ISDIR(info.st_mode):
                    continue
                if not stat.S_ISREG(info.st_mode):
                    raise ValueError('The Word package contains a symbolic link or unsupported file.')
                path = posixpath.normpath(posixpath.join(base, name))
                self.parts[path] = PackagePart(path, info.st_size)

    def namelist(self):
        return self.parts.keys()

    def getinfo(self, name):
        return self.parts[name]

    def open(self, part):
        # Anchor every component to the open package directory, including between indexing and reading.
        names = part.filename.split('/')
        parent = os.dup(self.root)
        try:
            for name in names[:-1]:
                child = os.open(name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=parent)
                os.close(parent)
                parent = child
            handle = os.open(names[-1], os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=parent)
        finally:
            os.close(parent)
        stream = os.fdopen(handle, 'rb')
        info = os.fstat(handle)
        if not stat.S_ISREG(info.st_mode) or info.st_size != part.file_size:
            stream.close()
            raise ValueError('The Word package changed during import. Try importing a fresh Word export.')
        return stream


@contextmanager
def open_word_package(source):
    if source.is_symlink():
        raise ValueError('Choose the Word document itself to import it.')
    if source.is_dir():
        root = os.open(source, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
        try:
            yield WordDirectory(root)
        finally:
            os.close(root)
    else:
        with source.open('rb') as file:
            if file.read(8) == COMPOUND_FILE:
                raise ValueError('This may be a password-protected Word export or an older Word file. '
                                 'Open the document in Pages or Word, export a separate Word (.docx) copy '
                                 'without a password, and import that copy.')
            file.seek(0)
            with zipfile.ZipFile(file) as archive:
                yield archive


def xml(archive, path, limit=32 * MB):
    info = archive.getinfo(path)
    if info.file_size > limit:
        raise ValueError('Document metadata exceeds the import size limit.')
    with archive.open(info) as stream:
        raw = stream.read(info.file_size + 1)
    if len(raw) != info.file_size:
        raise ValueError('The Word package changed during import.')
    if re.search(b'<!\\s*(?:DOCTYPE|ENTITY)\\b', raw.replace(b'\x00', b''), re.I):
        raise ValueError('Unsupported XML declarations in document.')
    return ET.fromstring(raw)


def web_link(value):
    try:
        url = urlsplit(value)
        return (url.scheme.lower() in ('http', 'https') and bool(url.hostname)
                and url.username is None and url.password is None
                and (url.port is None or 0 < url.port <= 65535)
                and not re.search(r'[\\\s\x00-\x1f\x7f]', value))
    except ValueError:
        return False


def complex_field_links(body):
    """Map visible result elements to web links only after a complete, unambiguous field."""
    links = {}
    if body.find('.//{*}fldChar') is None:
        return links

    def tokens(el, explicit=False):
        tag = local(el.tag)
        if tag in {'del', 'moveFrom', 'pPr', 'rPr', 'drawingPr', 'proofErr', 'sectPr'}:
            return
        if tag == 'AlternateContent':
            if len(el):
                yield from tokens(el[0], explicit)
            return
        if tag in {'fldChar', 'instrText', 't', 'tab', 'br', 'cr', 'noBreakHyphen', 'softHyphen',
                   'drawing', 'pict', 'object'}:
            yield tag, el, explicit
            return
        if tag == 'tc':
            yield 'cellBoundary', None, False
        explicit = explicit or tag in ('hyperlink', 'fldSimple')
        for child in el:
            yield from tokens(child, explicit)
        if tag == 'tc':
            yield 'cellBoundary', None, False

    depth, instruction, target, result = 0, None, None, []
    for tag, el, explicit in tokens(body):
        if tag == 'cellBoundary':
            depth, instruction, target = 0, None, None
            result.clear()
        elif tag == 'fldChar':
            marker = attr(el, 'fldCharType')
            if marker == 'begin':
                # A nested instruction can compute either the address or the result.
                # Keep its rendered content and decline to infer a destination.
                instruction = [] if depth == 0 and not explicit else None
                depth += 1
                target = None
                result.clear()
            elif marker == 'end' and depth:
                if depth == 1 and target and not explicit:
                    links.update(dict.fromkeys(result, target))
                depth -= 1
                instruction, target = None, None
                result.clear()
            elif depth:
                match = (FIELD_HYPERLINK.fullmatch(''.join(instruction)) if
                         marker == 'separate' and instruction is not None and not explicit else None)
                url = (match[1] or match[2]) if match else None
                target = url if url and web_link(url) else None
                instruction = None
        elif tag == 'instrText':
            if instruction is not None and not explicit:
                instruction.append(el.text or '')
            else:
                instruction, target = None, None
        elif instruction is not None:
            instruction = None
        elif target and not explicit:
            result.append(el)
    return links


class YouTubeFrame(HTMLParser):
    """Extract a video address from Word's embeddedHtml. No markup is retained."""
    url = None

    def handle_starttag(self, tag, attrs):
        if tag != 'iframe' or self.url:
            return
        src = dict(attrs).get('src') or ''
        if src.startswith('//'):
            src = 'https:' + src
        if not web_link(src):
            return
        parsed = urlsplit(src)
        if parsed.hostname not in ('youtube.com', 'www.youtube.com', 'm.youtube.com',
                                   'youtube-nocookie.com', 'www.youtube-nocookie.com') or parsed.port not in (None, 443):
            return
        video = re.fullmatch(r'/embed/([a-zA-Z0-9_-]{11})/?', parsed.path)
        if video:
            self.url = 'https://www.youtube.com/watch?v=' + video[1]
            start = parse_qs(parsed.query).get('start', [''])[0]
            if re.fullmatch(r'[0-9]{1,10}', start):
                self.url += '&t=' + start


def song_block(text, runs):
    label = text.strip()
    targets = {r.get('href') for r in runs if r['text'].strip()}
    if not label or len(targets) != 1:
        return None
    target = targets.pop() or label
    if not web_link(target) or '\\' in target or '\x7f' in target:
        return None
    url = urlsplit(target)
    try:
        if url.scheme != 'https' or url.port not in (None, 443) or not url.path.strip('/'):
            return None
    except ValueError:
        return None
    if url.hostname not in MUSIC_HOSTS and not (url.hostname in AMAZON_STORES and url.path.startswith('/music/player/')):
        return None
    block = {'type': 'song', 'id': uid(), 'url': target}
    if label != target:
        block['title'] = label
    return block


def direct_marks(properties):
    marks = {}
    if properties is not None:
        for el in properties:
            key = {'b': 'bold', 'i': 'italic'}.get(local(el.tag))
            if key:
                marks[key] = attr(el, 'val', 'true').lower() not in ('false', 'off', '0')
            elif local(el.tag) == 'highlight':
                color = attr(el, 'val').lower()
                marks['_highlight'] = WORD_HIGHLIGHTS.get(color, '')
                if re.fullmatch(r'#?[0-9a-f]{6}', color):
                    marks['_highlight'] = '#' + color.lstrip('#').upper()
    return marks


def run_shading(properties):
    shading = child_named(properties, 'shd')
    if shading is None:
        return ''
    pattern = attr(shading, 'val', 'clear')
    color = attr(shading, 'color') if pattern == 'solid' else attr(shading, 'fill')
    if pattern in ('clear', 'solid') and re.fullmatch('[0-9a-fA-F]{6}', color):
        return '#' + color.upper()
    return ''


def child_named(el, name):
    return next((child for child in el if local(child.tag) == name), None) if el is not None else None


def child_value(el, name):
    child = child_named(el, name)
    return attr(child, 'val') if child is not None else None


CHART_NAMESPACES = {
    'http://schemas.openxmlformats.org/drawingml/2006/chart',
    'http://purl.oclc.org/ooxml/drawingml/chart',
    'http://schemas.microsoft.com/office/drawing/2014/chartex',
}
OFFICE_RELATIONSHIPS = {
    'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
    'http://purl.oclc.org/ooxml/officeDocument/relationships',
}
CHART_TYPES = {'lineChart':'line', 'line3DChart':'line', 'barChart':'column', 'bar3DChart':'column',
               'areaChart':'area', 'area3DChart':'area', 'pieChart':'pie', 'pie3DChart':'pie',
               'ofPieChart':'pie', 'doughnutChart':'doughnut', 'scatterChart':'scatter',
               'bubbleChart':'bubble', 'radarChart':'radar', 'stockChart':'stock',
               'surfaceChart':'surface', 'surface3DChart':'surface'}


def chart_references(node):
    return [el for el in node.iter() if local(el.tag) == 'chart' and
            el.tag[1:].partition('}')[0] in CHART_NAMESPACES]


def cached_points(source, available):
    """Read indexed cache/literal values. Never resolve a workbook or its formulas."""
    if source is None:
        return []
    cache = next((part for part in source.iter() if local(part.tag) in
                  ('numLit','strLit','numCache','strCache','multiLvlStrCache')), None)
    if cache is None:
        return []
    count = int(child_value(cache, 'ptCount') or '0')
    level = child_named(cache, 'lvl')  # The first level supplies the labels closest to the axis.
    points = {}
    for point in level if level is not None else cache:
        if local(point.tag) != 'pt':
            continue
        index = int(attr(point, 'idx'))
        if index < 0:
            raise ValueError('Invalid chart point index')
        value = child_named(point, 'v')
        points[index] = value.text if value is not None else None
        count = max(count, index+1)
    if not 0 <= count <= available:
        raise ValueError('Chart cache exceeds the import size limit')
    return [points.get(i) for i in range(count)]


def chart_number(value):
    try:
        number = float(value)
    except (TypeError, ValueError, OverflowError):
        return None
    return number if math.isfinite(number) else None


def chart_label(text):
    if text is None:
        return ''
    value = child_named(text, 'v')
    if value is not None:
        return (value.text or '').strip()
    paragraphs = text.findall('.//{*}p')
    if paragraphs:
        return ' '.join(''.join(t.text or '' for t in p.iterfind('.//{*}t')) for p in paragraphs).strip()
    return next((v.text.strip() for v in text.iterfind('.//{*}pt/{*}v') if v.text), '')


def parse_chart(root):
    chart = child_named(root, 'chart')
    plot = child_named(chart, 'plotArea')
    result = {'chartType':'unknown', 'title':chart_label(child_named(child_named(chart, 'title'), 'tx')),
              'legend':child_named(chart, 'legend') is not None, 'series':[]}
    if plot is None:
        return result
    types, budget = [], 100_000
    for group in plot:
        kind = CHART_TYPES.get(local(group.tag))
        if not kind:
            continue
        if kind == 'column' and child_value(group, 'barDir') == 'bar':
            kind = 'bar'
        types.append(kind)
        grouping = child_value(group, 'grouping')
        for source in group.findall('{*}ser'):
            def points(name):
                return cached_points(child_named(source, name), budget)
            xy = kind in ('scatter', 'bubble')
            categories = points('xVal' if xy else 'cat')
            values = [chart_number(v) for v in points('yVal' if xy else 'val')]
            sizes = [chart_number(v) for v in points('bubbleSize')] if kind == 'bubble' else []
            count = max(len(values), len(categories), len(sizes))
            budget -= count
            series = {'name':chart_label(child_named(source, 'tx')), 'chartType':kind,
                      'labels':[v or '' for v in categories], 'values':values + [None]*(count-len(values))}
            if xy:
                series['xValues'] = [chart_number(v) for v in categories]
            if sizes:
                series['bubbleSizes'] = sizes
            if grouping in ('stacked','percentStacked'):
                series['grouping'] = grouping
            result['series'].append(series)
    if types:
        result['chartType'] = types[0] if len(set(types)) == 1 else 'combo'
    if result['chartType'] != 'combo':
        for series in result['series']:
            series.pop('chartType')
        groupings = {series.get('grouping') for series in result['series']}
        if len(groupings) == 1 and None not in groupings:
            result['grouping'] = groupings.pop()
    return result


def document_part(target, folder='word'):
    path = unquote(target)
    if not path or path.startswith('//') or '?' in target or '#' in target or re.search(r'^[a-z][a-z0-9+.-]*:|[\\\x00]', path, re.I):
        return None
    member = posixpath.normpath(path.lstrip('/') if path.startswith('/') else posixpath.join(folder, path))
    return member if member not in ('.', '..') and not member.startswith('../') else None


def grid_value(properties, name, default):
    value = child_value(properties, name) or ''
    return max(default, min(1000, int(value))) if re.fullmatch(r'[0-9]{1,5}', value) else default


def table_members(element, tag, audit):
    # Rows and cells can be wrapped in tracked insertions or content controls.
    for child in element:
        name = local(child.tag)
        if name == tag or name in ('bookmarkStart', 'bookmarkEnd'):
            yield child
        elif name in ('ins', 'moveTo', 'customXml', 'sdt', 'sdtContent'):
            yield from table_members(child, tag, audit)
        elif name not in {'tblPr', 'tblPrEx', 'trPr', 'tblGrid', 'sdtPr', 'sdtEndPr'}:
            audit(child)


def first_row_header(table):
    look = child_named(child_named(table, 'tblPr'), 'tblLook')
    if look is None:
        return False
    value = attr(look, 'firstRow')
    if value:
        return value.lower() in ('1', 'true', 'on')
    flags = attr(look, 'val')
    return bool(re.fullmatch(r'[0-9a-fA-F]{1,4}', flags) and int(flags, 16) & 0x20)


def list_properties(ppr):
    num = child_named(ppr, 'numPr')
    if num is None:
        return {}
    return {local(el.tag): attr(el, 'val') for el in num if local(el.tag) in ('numId', 'ilvl')}


def list_number(value, fmt):
    if fmt == 'decimal':
        return str(value)
    if fmt == 'decimalZero':
        return f'{value:02d}'
    if fmt in ('upperLetter', 'lowerLetter') and 1 <= value <= 26 * 30:
        # Word continues Z with AA, BB, CC, etc. Bound expansion for untrusted start values.
        repeat, letter = divmod(value - 1, 26)
        return chr(ord('A' if fmt == 'upperLetter' else 'a') + letter) * (repeat + 1)
    if fmt in ('upperRoman', 'lowerRoman') and 1 <= value <= 3999:
        label = ''
        for amount, symbol in ((1000,'M'), (900,'CM'), (500,'D'), (400,'CD'), (100,'C'), (90,'XC'),
                               (50,'L'), (40,'XL'), (10,'X'), (9,'IX'), (5,'V'), (4,'IV'), (1,'I')):
            count, value = divmod(value, amount)
            label += symbol * count
        return label if fmt == 'upperRoman' else label.lower()
    return None


def make_text_block(runs, quote=False, bullet_depth=0):
    block = {'type': 'text', 'id': uid(), 'text': ''.join(r['text'] for r in runs)}
    if quote:
        block['quote'] = True
    elif bullet_depth:
        block['bulletDepth'] = bullet_depth
    if any(len(r) > 1 for r in runs):
        block['runs'] = runs
    return block


def document_lines(pieces):
    start = 0
    for i, piece in enumerate(pieces):
        if piece.get('text') == '\n':
            yield pieces[start:i], piece
            start = i + 1
    yield pieces[start:], None


def place_drawings(line):
    """Keep positioned drawings out of the prose used for text and heading recognition."""
    if not any('drawing' in piece for piece in line):
        return line, []
    # An unknown embedded object is a real boundary. Adjacent positioned drawings
    # share an offset in the surrounding text and retain their order.
    text = ''.join(piece.get('text', '' if 'drawing' in piece else '\ufffc') for piece in line)
    first_gap, last_gap = len(text), 0
    for gap in re.finditer(r'(?<=\S)\s+(?=\S)', text):
        first_gap = min(first_gap, gap.start())
        last_gap = gap.end()
    visible, deferred = [], []
    offset = 0
    for piece in line:
        if 'drawing' in piece:
            # Some Pages exports mark a photo inline in the middle of a word.
            # Require adjacent letters, a lower-case continuation, and surrounding
            # words on this same line. No whitespace or punctuation is inferred.
            midword = (first_gap < offset < last_gap and text[offset-1].isalpha()
                       and text[offset].isalpha() and text[offset].islower())
            if piece['floating'] or midword:
                deferred.extend(piece['drawing'])
                continue
            items = piece['drawing']
        else:
            offset += len(piece.get('text', '\ufffc'))
            if 'text' in piece:
                visible.append(piece)
                continue
            items = [piece]
        # An intentionally inline object ends this run of prose.
        visible.extend(deferred)
        deferred.clear()
        visible.extend(items)
    return visible, deferred


WORD_DRAWING_NAMESPACES = {
    'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing',
    'http://purl.oclc.org/ooxml/drawingml/wordprocessingDrawing',
}


def drawing_geometry(root, *, chart=False):
    """Scratch-only PDF hints. A Word anchor doesn't identify a physical page."""
    ns = root.tag[1:].partition('}')[0]
    if ns not in WORD_DRAWING_NAMESPACES or local(root.tag) not in ('anchor', 'inline'):
        return {}
    wp = '{' + ns + '}'
    extents = root.findall(wp + 'extent')
    if len(extents) != 1 or root.get('hidden', '0') not in ('0', 'false', 'off'):
        return {}

    def points(value):
        # EMUs to PDF points. Reject malformed or implausibly large coordinates.
        value = value.strip()
        if re.fullmatch(r'[+]?[0-9]{1,10}', value):
            amount = int(value) / 12700
            if amount < 100000:
                return amount
        return None

    size = [points(extents[0].get(key, '')) for key in ('cx', 'cy')]
    if not all(size):
        return {}
    # One pure shape group is one diagram marker. Never give a child chart
    # or a partial drawing the enclosing group's rectangle.
    groups = 0
    for node in root.iter():
        tag = local(node.tag)
        if tag in ('wgp', 'grpSp', 'group'):
            groups += 1
            if chart or groups > 1:
                return {}
        if node is not root and tag in ('anchor', 'inline', 'pic', 'blip', 'imagedata'):
            return {}
        if chart and tag in ('wsp', 'sp', 'cxnSp', 'shape'):
            return {}
        if tag == 'xfrm' and node.get('rot', '0') != '0':
            return {}
        if tag in ('pctWidth', 'pctHeight') and (node.text or '').strip() != '0':
            return {}

    hint = {'objectSize':size}
    # A placeholder simplePos element is common even with paragraph-relative
    # offsets. Only explicit page-relative offsets on both axes locate a box.
    if local(root.tag) != 'anchor' or root.get('simplePos', '0') not in ('0', 'false', 'off'):
        return hint
    origin = []
    for axis in ('positionH', 'positionV'):
        nodes = root.findall(wp + axis)
        if len(nodes) != 1 or nodes[0].get('relativeFrom') != 'page':
            return hint
        position = nodes[0]
        if len(position) != 1 or position[0].tag != wp + 'posOffset':
            return hint
        offset = points(position[0].text or '')
        if offset is None:
            return hint
        origin.append(offset)
    return {'objectBounds':origin + size}


def connector_hint(root):
    """Classify an empty Word shape even when its height is zero."""
    shapes = [local(node.tag) for node in root.iter() if local(node.tag) in
              {'sp', 'wsp', 'cxnSp', 'shape', 'rect', 'roundrect', 'oval', 'line', 'polyline', 'curve', 'arc'}]
    if len(shapes) != 1:
        return False
    if shapes[0] in {'line', 'cxnSp'}:
        return True
    preset = root.find('.//{*}prstGeom')
    if preset is None:
        return None if shapes[0] in {'sp', 'wsp', 'shape'} else False
    return bool(re.fullmatch(r'line|lineInv|straightConnector1|(?:bent|curved)Connector[2-5]|'
                             r'(?:left|right|up|down|leftRight|upDown)Arrow', preset.get('prst', '')))


def diagram_labels(root):
    """Recognize editable shapes, excluding ordinary pictures and their VML wrappers."""
    shapes = {'sp', 'wsp', 'cxnSp', 'shape', 'rect', 'roundrect', 'oval', 'line',
              'polyline', 'curve', 'arc', 'textpath'}
    native_shape = False
    labels = []
    for node in root.iter():
        tag = local(node.tag)
        if tag in shapes:
            if tag != 'shape' or node.find('.//{*}imagedata') is None:
                native_shape = True
        if tag in ('txBody', 'txbxContent'):
            native_shape = True
            paragraphs = []
            for p in node.iterfind('.//{*}p'):
                words = [part.text or '' if local(part.tag) == 't' else ' '
                         for part in p.iter() if local(part.tag) in ('t', 'tab', 'br', 'cr')]
                paragraphs.append(''.join(words))
            label = ' '.join(' '.join(paragraphs).split())
            if label:
                labels.append(label)
    return list(dict.fromkeys(labels)) if native_shape else None


def plain_heading(label, *, sentence_case=True):
    words = label.split()
    if not 1 <= len(words) <= 7 or not words[0][0].isupper() or any(c in label for c in '\n\t'):
        return False
    if words[0].casefold() in {'i','we','you','she','he','they','it','this','that','these','those','if','because'}:
        return False
    if label.casefold() in {'example','for example','for instance','note','reminder','warning','context'}:
        return False
    for i, word in enumerate(words):
        if 0 < i < len(words)-1 and word in {'a','an','and','as','at','by','for','from','in','of','on','or','the','to','with','&'}:
            continue
        if not word.replace('-', '').replace('‑', '').replace('’', '').replace("'", '').isalpha():
            return False
        # For yearless titles without a colon, require title case even for two words.
        if (len(words) > 2 or not sentence_case) and not word[0].isupper():
            return False
    return True


def oversized_heading(subject):
    # Match the existing cap on stand-alone titles. Shorter prose often has
    # multiple sentences on a single line after a date.
    return len(subject) > 120 or (len(subject.split()) >= 12 and
                                  bool(re.search(r"""[.!?][”’"']?\s+\S""", subject)))


def title_after_date(line, label, heading_style):
    if heading_style and label and len(label) <= 120 and not any(c in label for c in '\n\t'):
        return label.removesuffix(':').rstrip() or None, []
    # Only examine the prefix. Pages can put a title, styled prose, links and photos on the same line.
    prefix = ''
    for i, run in enumerate(line):
        if 'text' not in run or 'href' in run:
            break
        head, colon, tail = run['text'].partition(':')
        if len(prefix) + len(head) > 120:
            break
        prefix += head
        if not colon:
            continue
        title = prefix.strip()
        if not plain_heading(title):
            break
        remainder = ([slice_run(run, len(head)+1)] if tail else []) + [part for part in line[i+1:] if part.get('text') != '']
        if not any('text' not in part or part['text'].strip() for part in remainder):
            return title, []
        first = remainder[0]
        if 'text' in first:
            if not first['text'][0].isspace():
                break
            # Consume a single separating space. Preserve indentation and the rest of each original run.
            if first['text'].startswith(' '):
                remainder = ([slice_run(first, 1)] if len(first['text'])>1 else []) + remainder[1:]
        return title, remainder
    return None, []


def slice_run(run, start, end=None):
    part = {**run, 'text': run['text'][start:end]}
    if '_source' in part:
        part['_source'] += start
    return part


def separate_dated_prose(line, label, subject, day):
    """Keep only the date syntax and a clear short heading out of the body audit."""
    direct = DATE.fullmatch(label)
    tail = SUBJECT_DATE.fullmatch(label) if not direct else None
    date = direct or (tail and DATE.fullmatch(tail[2].strip()))
    text = ''.join(run['text'] for run in line)
    start = text.rfind(subject) if direct else text.find(subject)
    end = start + len(subject)
    # If the boundaries cannot be reconstructed, keep every original run.
    partial = day.startswith('--') and tail is not None
    if start < 0 or (not partial and (not date or bool(direct) != bool(date[3]))):
        return day, [], line
    title = tail[2].strip() if partial else date[1]
    prefix = None if partial else re.match(r'([^:\t]{1,120}?)(?::|\s+[-–—])(?=\s) ?', subject)
    if prefix and plain_heading(prefix[1].strip().rstrip('?!')):
        title = prefix[1].strip()
        start += prefix.end()
    # Slice the original runs rather than building plain text. The body keeps
    # the exact offsets needed by bookmarks, highlights and source checking.
    header, body, offset = [], [], 0
    for run in line:
        length = len(run['text'])
        if offset < start:
            header.append(slice_run(run, 0, start-offset))
        if offset < end and offset+length > start:
            body.append(slice_run(run, max(start-offset,0), end-offset))
        if offset+length > end:
            header.append(slice_run(run, max(end-offset,0)))
        offset += length
    return title, header, body


def task_segment(field_id, line, offset):
    raw = line.strip()
    indent = line[:len(line)-len(line.lstrip())]
    start = offset + len(indent.encode('utf-16-le'))//2
    return {'fieldId':field_id, 'start':start, 'end':start+len(raw.encode('utf-16-le'))//2, 'raw':raw}


def todo_revisits(field_id, text):
    if not TODO.search(text):
        return
    offset = 0
    for line in text.splitlines(keepends=True):
        # A URL or email address can contain an isolated "todo" path or account name.
        # Check words independently so a real marker beside a link still counts.
        if any(TODO.search(word) and not re.search(r'://|\bwww\.|\S@\S', word, re.I) for word in line.split()):
            yield {'id':uid(), 'kind':'revisit', 'resolved':False,
                   'segments':[task_segment(field_id, line, offset)]}
        offset += len(line.encode('utf-16-le'))//2


class SavedPassages:
    """Map source character intervals to fields after titles, media and entries have been split."""
    def __init__(self):
        self.position = 0
        self.open_bookmarks = {}
        self.point_bookmarks = 0
        self.ranges = []
        self.yellow_ranges = []
        self.unmapped = bytearray()
        self.fields = {}

    def marker(self, element):
        key = attr(element, 'id')
        if not key:
            return
        if local(element.tag) == 'bookmarkStart':
            name = attr(element, 'name').strip()
            if name and not name.startswith('_'):
                self.open_bookmarks[key] = self.position
        elif key in self.open_bookmarks:
            start = self.open_bookmarks.pop(key)
            if start == self.position:
                # A location marker does not identify a passage. Expanding it
                # would invent a selection, sometimes in an adjacent entry.
                self.point_bookmarks += 1
            else:
                self.ranges.append((start, self.position))

    def locate(self, pieces):
        for part in pieces:
            if '_marker' in part:
                self.marker(part['_marker'])
                continue
            if 'drawing' in part:
                part['drawing'] = list(self.locate(part['drawing']))
            elif 'diagram' in part:
                part['parts'] = list(self.locate(part['parts']))
                self.position += 1
            elif 'text' in part:
                start = self.position
                self.position += len(part['text'])
                part['_source'] = start
                self.unmapped.extend(bytes(start - len(self.unmapped)))
                self.unmapped.extend(0 if c.isspace() else 1 for c in part['text'])
                color = part.pop('_highlight', None)
                if part.pop('_saveHighlight', False) and self.position > start:
                    if self.yellow_ranges and self.yellow_ranges[-1][1] == start:
                        start = self.yellow_ranges.pop()[0]
                    self.yellow_ranges.append((start, self.position))
                elif color:
                    part['highlightColor'] = color
            else:
                self.position += 1
            yield part

    def field(self, entry, field_id, runs):
        text = ''.join(run['text'] for run in runs)
        spans, offset = [], 0
        for run in runs:
            if run.get('_listMarker'):
                # Generated labels take up editor space but have no source text.
                offset += len(run['text'])
                continue
            start = run['_source']
            length = len(run['text'])
            if length:
                if spans and spans[-1][1] == start:
                    spans[-1] = (spans[-1][0], start + length, spans[-1][2])
                else:
                    spans.append((start, start + length, offset))
                offset += length
        self.fields[entry, field_id] = text, spans

    def title(self, index, entry, line, dated=False):
        title = entry['title']
        runs = [part for part in line if 'text' in part]
        text = ''.join(run['text'] for run in runs)
        # Date syntax becomes metadata. For a separate title only the separator
        # after its label is consumed. Keep any following prose in the audit.
        if dated:
            for run in runs:
                left = run['_source']
                self.unmapped[left:left+len(run['text'])] = bytes(len(run['text']))
        elif text.lstrip().startswith(title):
            delimiter = len(text) - len(text.lstrip()) + len(title)
            while delimiter < len(text) and text[delimiter].isspace():
                delimiter += 1
            if text[delimiter:delimiter+1] == ':':
                for run in runs:
                    if delimiter < len(run['text']):
                        self.unmapped[run['_source'] + delimiter] = 0
                        break
                    delimiter -= len(run['text'])
        # A dated heading with an inline subject takes its title from the suffix.
        start = text.rfind(title) if dated and DATE.fullmatch(text.strip()) else text.find(title)
        offset, saved = 0, []
        if start >= 0:
            for run in runs:
                length = len(run['text'])
                left, right = max(0, start-offset), min(length, start+len(title)-offset)
                if right > left:
                    saved.append(slice_run(run, left, right))
                offset += length
        self.field(index, 'title', saved)
        if any(run.get('highlightColor') for run in saved):
            entry['titleRuns'] = [{k:v for k,v in run.items() if k in ('text', 'highlightColor')} for run in saved]
        else:
            entry.pop('titleRuns', None)

    def check_fields(self, entries):
        # Count a span only if its field survived assembly with the expected text.
        # Use source offsets so repeated words cannot conceal a dropped passage.
        remaining = self.unmapped.copy()
        for index, entry in enumerate(entries):
            def account(field, actual, song=False):
                expected, spans = self.fields.get((index, field), ('', []))
                if (expected.strip() if song else expected) == actual:
                    for left, right, _ in spans:
                        remaining[left:right] = bytes(right-left)
            account('title', entry['title'])
            for block in entry['blocks']:
                if block['type'] == 'text':
                    account(block['id'], block['text'])
                elif block['type'] == 'song':
                    account(block['id'], block.get('title', block['url']), song=True)
        return self.unmapped.count(1), remaining.count(1)

    def apply(self, entries):
        if not self.ranges and not self.yellow_ranges:
            return 0
        # Source order can differ from the rendered field order for positioned drawings.
        spans = sorted((a, b, key, offset) for key, (_, runs) in self.fields.items()
                       for a, b, offset in runs)
        starts = [span[0] for span in spans]
        ends = [span[1] for span in spans]
        field_order = {key:i for i,key in enumerate(self.fields)}
        astral = {}
        seen = set()
        unmapped = 0
        intervals = set(self.ranges)
        intervals.update(self.yellow_ranges)
        for a, b in sorted(intervals):
            segments = {}
            for i in range(bisect_right(ends, a), bisect_left(starts, b)):
                start, end, key, offset = spans[i]
                left, right = offset + max(a-start, 0), offset + min(b, end)-start
                segments.setdefault(key, []).append((left, right))
            by_entry = {}
            for key in sorted(segments, key=field_order.__getitem__):
                entry, field_id = key
                text = self.fields[key][0]
                if key not in astral:
                    astral[key] = [i for i,c in enumerate(text) if ord(c) > 0xffff]
                for left, right in sorted(segments[key]):
                    raw = text[left:right]
                    start = left + bisect_left(astral[key], left)
                    end = right + bisect_left(astral[key], right)
                    result = by_entry.setdefault(entry, [])
                    if result and result[-1]['fieldId'] == field_id and result[-1]['end'] == start:
                        result[-1]['end'] = end
                        result[-1]['raw'] += raw
                    else:
                        result.append({'fieldId':field_id, 'start':start, 'end':end, 'raw':raw})
            by_entry = {entry: result for entry, result in by_entry.items()
                        if any(segment['raw'].strip() for segment in result)}
            if not by_entry:
                unmapped += 1
            for entry, result in by_entry.items():
                identity = (entry, tuple((s['fieldId'],s['start'],s['end']) for s in result))
                if identity not in seen:
                    seen.add(identity)
                    entries[entry].setdefault('bookmarks', []).append({'id':uid(), 'segments':result})

        return unmapped


# The report contains only fixed descriptions and counts, never source text, XML names or targets.
COVERAGE_WARNINGS = {
    'oversizedHeadings': 'Long headings kept as entry text for review',
    'incompleteHeadings': 'Entries with incomplete date headings kept under Undated for review',
    'unsupportedClips': 'Separate Pages movie or audio files skipped because their format is unsupported',
    'recoveredMedia': 'Exported clips placed in the undated Recovered media entry because their original positions were unavailable',
    'externalMedia': 'Externally linked media references skipped',
    'unresolvedMedia': 'Embedded media references that could not be resolved',
    'unsupportedMedia': 'Unsupported media or object references skipped',
    'missingMedia': 'References to missing media files',
    'emptyCharts': 'Charts with no readable embedded data',
    'emptySeries': 'Chart series with no readable embedded data',
    'emptyDrawings': 'Word drawings or objects with no readable text, media or links',
    'subdocuments': 'Embedded subdocuments skipped',
    'nestedTables': 'Nested tables converted to paragraphs in their containing cell',
    'excludedRevisions': 'Deleted or moved-from revision sections excluded',
    'unmappedText': 'Non-whitespace characters that could not be verified in the converted text',
    'unreadText': 'Nonblank Word text elements the importer did not read',
    'unmappedRanges': 'Bookmark or yellow highlight ranges with no matching imported passage',
    'pointBookmarks': 'Bookmarks with no selected text skipped',
    'unclosedBookmarks': 'Named Word bookmarks without an imported end marker',
    'symbols': 'Font-specific symbol characters skipped',
    'listItems': 'List paragraphs imported without their Word numbering or bullet marker',
    'unreadHighlights': 'Text runs with a Word highlight color the importer could not read',
    'plainLinks': 'Non-web hyperlinks kept as plain text',
    'unresolvedLinks': 'Hyperlinks whose destinations could not be imported',
    'headers': 'Header parts excluded from the journal body',
    'footers': 'Footer parts excluded from the journal body',
    'footnotes': 'Footnote parts excluded from the journal body',
    'endnotes': 'Endnote parts excluded from the journal body',
    'comments': 'Comment parts excluded from the journal body',
    'storyMedia': 'Media or objects linked from excluded headers, footers, comments or notes',
}
COVERAGE_LIMITATIONS = {
    'unknownElements': 'Word content elements with unverified import behavior',
    'unknownGraphics': 'Drawing objects whose full content could not be verified',
    'shapeAppearance': 'Word drawings containing editable shapes whose geometry was not preserved',
    'duplicateParts': 'Extra files identical to imported attachments, with no additional placement verified',
}

FORMAT_LABELS = {
    'rFonts':'font', 'sz':'font size', 'szCs':'font size', 'color':'color', 'u':'underline',
    'strike':'strikethrough', 'dstrike':'strikethrough', 'shd':'shading', 'spacing':'spacing',
    'jc':'alignment', 'ind':'indentation', 'tabs':'tab stops', 'vertAlign':'superscript or subscript',
    'vanish':'hidden text', 'caps':'capitalization', 'smallCaps':'capitalization',
    'bdr':'borders', 'pBdr':'borders', 'keepNext':'pagination', 'keepLines':'pagination',
    'pageBreakBefore':'pagination', 'widowControl':'pagination',
}
RUN_PROPERTIES = {'rStyle', 'b', 'i', 'highlight', 'lang', 'noProof', 'rPrChange'}
# Paragraph-mark properties describe the end marker, not the text runs in the paragraph.
PARAGRAPH_PROPERTIES = {'pStyle', 'outlineLvl', 'numPr', 'pPrChange', 'rPr', 'sectPr'}


def formatting_details(props, paragraph, shade):
    """Report only fixed feature names, never source values or extension names."""
    handled = PARAGRAPH_PROPERTIES if paragraph else RUN_PROPERTIES
    for prop in props:
        name = local(prop.tag)
        if name in handled:
            continue
        value = attr(prop, 'val')
        if name in {'strike', 'dstrike', 'caps', 'smallCaps', 'vanish', 'bCs', 'iCs', 'shadow',
                    'outline', 'emboss', 'imprint', 'keepNext', 'keepLines', 'pageBreakBefore',
                    'widowControl', 'contextualSpacing', 'bidi', 'rtl'} and value in ('off', 'false', '0'):
            continue
        if (name, value) in {('u', 'none'), ('vertAlign', 'baseline')}:
            continue
        if name == 'color' and value == 'auto' and not attr(prop, 'themeColor'):
            continue
        if name == 'shd':
            if shade or value == 'nil':
                continue
            if value in ('', 'clear') and attr(prop, 'fill', 'auto') == 'auto' and not attr(prop, 'themeFill'):
                continue
        if paragraph:
            if name == 'jc' and value in ('left', 'start'):
                continue
            if name == 'ind' and all(v == '0' for v in prop.attrib.values()):
                continue
            if name == 'spacing' and all(v == {'line':'240', 'lineRule':'auto'}.get(local(k), '0')
                                         for k, v in prop.attrib.items()):
                continue
        elif name in ('position', 'spacing') and value == '0':
            continue
        yield FORMAT_LABELS.get(name, 'other formatting')


def blank_story(root, category):
    # Only skip recognizable empty containers. Fields, objects and unknown content still warn.
    if local(root.tag) != {'headers':'hdr', 'footers':'ftr'}.get(category, category):
        return False
    pending = [root]
    while pending:
        node = pending.pop()
        if (node.text or '').strip() or (node.tail or '').strip():
            return False
        tag = local(node.tag)
        if tag in {'pPr', 'rPr'}:
            continue
        if node is not root and tag not in {
            'p', 'r', 't', 'tab', 'br', 'cr', 'comment', 'footnote', 'endnote', 'annotationRef',
            'separator', 'continuationSeparator', 'proofErr', 'bookmarkStart', 'bookmarkEnd'
        }:
            return False
        pending.extend(node)
    return True


def story_targets(root, rels, folder):
    # A relationship can be stale. Require a corresponding media reference in this part.
    used = {value for node in root.iter() if local(node.tag) in REFERENCE
            for key, value in node.attrib.items() if local(key) in ('id', 'embed', 'link')}
    return {document_part(rel.get('Target', ''), folder) for rel in rels
            if rel.get('Id') in used and rel.get('TargetMode') != 'External'}


def package_type(name):
    # Never echo an arbitrary suffix from the document.
    ext = posixpath.splitext(name)[1][1:].lower()
    if (any(ext in types for types in SUPPORTED.values()) or ext in UNSUPPORTED_CLIPS or
            ext in {'pdf', 'svg', 'emf', 'wmf', 'xlsx', 'xls', 'pptx', 'docx'}):
        return ext.upper()
    return 'embedded object' if name.startswith('word/embeddings/') else 'other media'


def media_digest(stream, size, *, output=None):
    """Hash exactly the expected bytes, optionally staging the same bytes as we go."""
    digest = hashlib.sha256()
    remaining = size
    while remaining:
        chunk = stream.read(min(MB, remaining))
        if not chunk:
            raise ValueError('The source media changed during import.')
        if output is not None:
            output.write(chunk)
        digest.update(chunk)
        remaining -= len(chunk)
    if stream.read(1):
        raise ValueError('The source media changed during import.')
    return digest.digest()


# These wrappers carry children which the importer visits, or metadata with no editable body content.
CONTENT_WRAPPERS = {'body', 'p', 'r', 'tc', 'tbl', 'tr', 'ins', 'moveTo', 'customXml', 'sdt',
                    'sdtContent', 'smartTag', 'Choice', 'Fallback', 'dir', 'bdo'}
CONTENT_METADATA = {'tcPr', 'trPr', 'tblPr', 'tblPrEx', 'tblGrid', 'sdtPr', 'sdtEndPr',
                    'customXmlPr', 'smartTagPr', 'proofErr', 'lastRenderedPageBreak',
                    'fldChar', 'commentRangeStart', 'commentRangeEnd', 'commentReference',
                    'permStart', 'permEnd', 'moveFromRangeStart', 'moveFromRangeEnd',
                    'moveToRangeStart', 'moveToRangeEnd'}


class Importer:
    def __init__(self, archive, dest, title, *, defer_diagrams=False, pages_media_directory=None, progress=None):
        self.progress = progress
        self.archive = archive
        self.dest = dest
        self.title = title
        self.notes = set()
        self.coverage = Counter()
        self.format_features = {'textFormatting': set(), 'paragraphFormatting': set()}
        self.story_parts = {}
        self.unread_text = set()
        self.entries = []
        self.current = None
        self.field_links = {}
        self.rels = {}
        self.styles = {}
        self.style_lists = {}
        self.abstract_lists = {}
        self.numbered_lists = {}
        self.resolved_levels = {}
        self.list_starts = {}
        self.list_counters = {}
        self.numbering_part = 'word/numbering.xml'
        self.quote_styles = set(QUOTE_STYLES)
        self.copied = {}
        self.staged_signatures = {}
        self.total_media = 0
        self.pages_media_directory = pages_media_directory
        self.pages_clips = {}
        self.staged_clips = {}
        self.stats = Counter(photos=0, audio=0, videos=0, paragraphs=0, tables=0, revisits=0)
        self.date_count = 0
        self.explicit_dates = []
        self.partial_dates = {}
        self.todo_title_actions = {}
        self.awaiting_title = False
        self.pending_heading = None
        self.heading_styles = set()
        self.saved = SavedPassages()
        self.song_candidates = {}
        self.generated_labels = {}
        self.defer_diagrams = defer_diagrams
        self.diagrams = []
        self.chart_fallbacks = {}
        self.chart_posters = set()
        self.chart_data_refs = {}
        self.in_cell = False

    def load_styles(self):
        try:
            sheet = xml(self.archive, 'word/styles.xml')
        except KeyError:
            return
        for style in sheet:
            if local(style.tag) == 'style':
                base = child_named(style, 'basedOn')
                style_id = attr(style, 'styleId')
                name = child_named(style, 'name')
                if name is not None and ''.join(attr(name, 'val').lower().split()) in QUOTE_STYLES:
                    self.quote_styles.add(''.join(style_id.lower().split()))
                if name is not None and HEADING_STYLE.fullmatch(''.join(attr(name, 'val').split())):
                    self.heading_styles.add(style_id)
                self.styles[style_id] = (
                    attr(base, 'val') if base is not None else '',
                    direct_marks(child_named(style, 'rPr')),
                )
                self.style_lists[style_id] = list_properties(child_named(style, 'pPr'))

    def load_numbering(self):
        try:
            numbering = xml(self.archive, self.numbering_part)
        except KeyError:
            return
        for element in numbering:
            tag = local(element.tag)
            if tag == 'abstractNum':
                levels = {attr(level, 'ilvl'): level for level in element if local(level.tag) == 'lvl'}
                self.abstract_lists[attr(element, 'abstractNumId')] = (levels, child_value(element, 'numStyleLink'))
            elif tag == 'num':
                overrides, starts = {}, {}
                for item in element:
                    if local(item.tag) != 'lvlOverride':
                        continue
                    key = attr(item, 'ilvl')
                    level = child_named(item, 'lvl')
                    if level is not None:
                        overrides[key] = level
                    start = child_value(item, 'startOverride')
                    if start is not None:
                        starts[key] = start
                self.numbered_lists[attr(element, 'numId')] = (child_value(element, 'abstractNumId'), overrides, starts)

    def numbering_levels(self, num_id):
        if num_id not in self.resolved_levels:
            layers, seen, starts = [], set(), {}
            current = num_id
            while current in self.numbered_lists and current not in seen:
                seen.add(current)
                abstract_id, overrides, start_overrides = self.numbered_lists[current]
                levels, style_link = self.abstract_lists.get(abstract_id, ({}, None))
                for key, value in start_overrides.items():
                    starts.setdefault(key, value)
                for key, level in levels.items():
                    starts.setdefault(key, child_value(level, 'start'))
                layers.extend([overrides, levels])
                if not style_link:
                    break
                current = next((self.style_lists[s]['numId'] for s in self.style_chain(style_link)
                                if 'numId' in self.style_lists.get(s, {})), None)
            result = {}
            for layer in reversed(layers):
                result.update(layer)
            self.resolved_levels[num_id] = result
            self.list_starts[num_id] = starts
        return self.resolved_levels[num_id]

    def list_marker(self, num_id, levels, key):
        """Return native bullet depth and editable prefix, or None for an unresolved prefix."""
        level = levels.get(key)
        if level is None or not re.fullmatch('[0-8]', key):
            return 0, None
        counters = self.list_counters.setdefault(num_id, {})
        for child in list(counters):
            if child > key:
                restart = child_value(levels[child], 'lvlRestart')
                if restart is None or restart == str(int(key) + 1):
                    del counters[child]
        fmt = child_value(level, 'numFmt')
        if fmt == 'bullet':
            return int(key) + 1, ''
        if fmt == 'none' and not child_value(level, 'lvlText'):
            return 0, ''
        restart = child_value(level, 'lvlRestart')
        if restart is not None and not re.fullmatch('[0-8]', restart):
            return 0, None
        if key not in counters:
            start = self.list_starts[num_id].get(key)
            if start is not None and not re.fullmatch('[0-9]{1,9}', start):
                return 0, None
            counters[key] = int(start or '0')
        else:
            counters[key] += 1
        template = child_value(level, 'lvlText')
        if not template or len(template) > 64 or not re.fullmatch(r'(?:%[1-9](?![0-9])|[^%\r\n])+', template):
            return 0, None
        if f'%{int(key) + 1}' not in template:
            return 0, None
        legal = child_named(level, 'isLgl')
        decimal = legal is not None and attr(legal, 'val') not in ('0', 'off', 'false')
        for placeholder in set(re.findall('%[1-9]', template)):
            source = str(int(placeholder[1]) - 1)
            if source > key or source not in counters:
                return 0, None
            number = list_number(counters[source], 'decimal' if decimal else child_value(levels[source], 'numFmt'))
            if number is None:
                return 0, None
            template = template.replace(placeholder, number)
        suffix = '' if child_value(level, 'suff') == 'nothing' else ' '
        return 0, '  ' * int(key) + template + suffix

    def paragraph_list(self, props, style_id):
        direct = list_properties(props)
        if not direct and not style_id:
            return False, 0, ''
        styles = list(self.style_chain(style_id))
        settings = {}
        for style in reversed(styles):
            settings.update(self.style_lists.get(style, {}))
        settings.update(direct)
        num_id = settings.get('numId')
        if not num_id or num_id == '0':
            return False, 0, ''
        levels = self.numbering_levels(num_id)
        level_id = direct.get('ilvl')
        if level_id is None:
            # A paragraph style can select a specific level within a multilevel list.
            style_levels = {child_value(level, 'pStyle'): key for key, level in levels.items()}
            level_id = next((style_levels[s] for s in styles if s in style_levels), settings.get('ilvl', '0'))
        depth, marker = self.list_marker(num_id, levels, level_id)
        return True, depth, marker

    def style_chain(self, name):
        seen = set()
        while name and name not in seen:
            yield name
            seen.add(name)
            name = self.styles.get(name, ('', {}))[0]

    def style_marks(self, name):
        chain = [self.styles[key][1] for key in self.style_chain(name) if key in self.styles]
        result = {}
        for marks in reversed(chain):
            for key, enabled in marks.items():
                if key == '_highlight':
                    result[key] = enabled
                elif enabled:
                    result[key] = not result.get(key, False)
        return result

    def relationships(self):
        try:
            rels = xml(self.archive, 'word/_rels/document.xml.rels', 6 * MB)
        except KeyError:
            return
        for r in rels:
            self.rels[r.attrib['Id']] = (r.attrib.get('Target', ''), r.attrib.get('TargetMode') == 'External')
            kind = r.attrib.get('Type', '').rsplit('/', 1)[-1]
            if kind in {'header', 'footer', 'footnotes', 'endnotes', 'comments'} and r.attrib.get('TargetMode') != 'External':
                member = document_part(r.attrib.get('Target', ''))
                if member:
                    self.story_parts[member] = {'header': 'headers', 'footer': 'footers'}.get(kind, kind)
            if r.attrib.get('Type', '').endswith('/numbering') and r.attrib.get('TargetMode') != 'External':
                target = unquote(r.attrib.get('Target', ''))
                self.numbering_part = posixpath.normpath(posixpath.join('word', target)).lstrip('/')

    def media(self, rid, tag=None):
        target, external = self.rels.get(rid, ('', False))
        clip = None
        if self.pages_clips and tag in {'videoFile', 'quickTimeFile', 'movie', 'audioFile', 'media'}:
            name = self.pages_clip_target(target)
            if name and (tag == 'media' or self.pages_clips[name] == ('audio' if tag == 'audioFile' else 'video')):
                clip = name
        if external:
            if clip:
                return self.stage_pages_clip(clip)
            self.coverage['externalMedia'] += 1
            return None
        member = document_part(target)
        if not member:
            self.coverage['unresolvedMedia'] += 1
            return None
        ext = posixpath.splitext(member)[1][1:].lower()
        kind = next((k for k, types in SUPPORTED.items() if ext in types), None)
        if not kind:
            self.coverage['unsupportedMedia'] += 1
            return None
        if member in self.copied:
            return self.copied[member]
        try:
            info = self.archive.getinfo(member)
        except KeyError:
            if clip:
                return self.stage_pages_clip(clip)
            self.coverage['missingMedia'] += 1
            return None
        with self.archive.open(info) as src:
            item = self.stage_media(src, info.file_size, posixpath.basename(member), kind)
        self.copied[member] = item
        return item

    def stage_media(self, src, size, original_name, kind):
        if size > 512 * MB or self.total_media + size > 2 * 1024 * MB:
            raise ValueError('Import exceeds the media limit (512 MB per attachment, 2 GB total).')
        name = uid() + Path(original_name).suffix.lower()
        with (self.dest / name).open('xb') as output:
            signature = media_digest(src, size, output=output)
        self.total_media += size
        source = '../media/' + name
        self.staged_signatures[source] = (size, signature)
        return {'type': kind, 'src': source, 'name': original_name}

    def index_pages_media(self):
        # Pages creates these files alongside its Word export inside our private conversion directory.
        with os.scandir(self.pages_media_directory) as children:
            for index, child in enumerate(children):
                if index >= MAX_PARTS:
                    raise ValueError('Too many files beside the Pages Word export.')
                ext = Path(child.name).suffix[1:].lower()
                if child.name.startswith('.') or not child.is_file(follow_symlinks=False):
                    continue
                if ext in SUPPORTED['audio'] or ext in SUPPORTED['video']:
                    self.pages_clips[child.name] = 'audio' if ext in SUPPORTED['audio'] else 'video'
                elif ext in UNSUPPORTED_CLIPS:
                    self.coverage['unsupportedClips'] += 1

    def pages_clip_target(self, target):
        # Only match exported filenames. Never follow a document-supplied URL or path.
        if '?' in target or '#' in target:
            return None
        folder, name = posixpath.split(unquote(target))
        if folder in ('', '.', 'media', '/word/media') and name in self.pages_clips:
            return name
        return None

    def stage_pages_clip(self, name, seen=()):
        if name in self.staged_clips:
            item = self.staged_clips[name]
            return None if self.staged_signatures[item['src']][1] in seen else item
        fd = os.open(self.pages_media_directory / name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        with os.fdopen(fd, 'rb') as stream:
            info = os.fstat(fd)
            if not stat.S_ISREG(info.st_mode) or info.st_size > 512 * MB:
                raise ValueError('Unsupported file or oversized clip beside the Pages Word export.')
            signature = media_digest(stream, info.st_size)
            if signature in seen:
                return None
            stream.seek(0)
            item = self.stage_media(stream, info.st_size, name, self.pages_clips[name])
            if self.staged_signatures[item['src']][1] != signature:
                raise ValueError('The source media changed during import.')
            self.staged_clips[name] = item
            return item

    def recover_pages_media(self):
        if not self.pages_clips:
            return

        seen = {self.staged_signatures[item['src']][1] for entry in self.entries for block in entry['blocks']
                for item in block.get('items', []) if item['type'] in ('audio', 'video')}

        recovered = []
        for name in sorted(self.pages_clips):
            item = self.stage_pages_clip(name, seen)
            if not item:
                continue
            recovered.append({'type': 'media', 'id': uid(), 'items': [item]})
            seen.add(self.staged_signatures[item['src']][1])
            self.stats['videos' if item['type'] == 'video' else 'audio'] += 1
        if recovered:
            self.coverage['recoveredMedia'] = len(recovered)
            self.entry('Recovered media', '')
            self.current['blocks'] = recovered + [{'type':'text', 'id':uid(), 'text':''}]

    def chart(self, reference, drawing):
        target, external = self.rels.get(attr(reference, 'id'), ('', False))
        path = document_part(target) if not external else None
        parsed = {'chartType':'unknown', 'title':'', 'legend':False, 'series':[]}
        data = None
        if path:
            try:
                root = xml(self.archive, path)
                parsed = parse_chart(root)
                data = child_named(root, 'externalData')
            except (KeyError, ValueError, ET.ParseError):
                pass
        labels = list(dict.fromkeys(s for s in [parsed['title'], *(s['name'] for s in parsed['series'])] if s))
        has_data = [any(v is not None for v in series['values']) for series in parsed['series']]
        block = {'type':'chart', 'id':uid(), **parsed}
        # Word can put the same poster beside the chart or in an alternate drawing branch.
        poster_ids = {}
        for source in (drawing, self.chart_fallbacks.get(reference)):
            if source is not None:
                for item in source.iter():
                    if local(item.tag) in ('blip','imagedata'):
                        rid = attr(item,'embed') or attr(item,'id')
                        if rid:
                            poster_ids[rid] = None
        for rid in poster_ids:
            target, linked = self.rels.get(rid, ('', False))
            member = document_part(target)
            if not linked and member:
                self.chart_posters.add(member)
        if not any(has_data):
            self.coverage['emptyCharts'] += 1
            block['series'] = []
            for rid in poster_ids:
                target, linked = self.rels.get(rid, ('', False))
                if not linked and posixpath.splitext(target)[1][1:].lower() in SUPPORTED['image']:
                    image = self.media(rid)
                    if image:
                        block = {'type':'media', 'id':block['id'], 'items':[image]}
                        break
        elif not all(has_data):
            self.coverage['emptySeries'] += has_data.count(False)
        piece = {'chart':block, 'labels':labels}
        if any(has_data) and data is not None and data.tag[1:].partition('}')[0] in CHART_NAMESPACES:
            for namespace in OFFICE_RELATIONSHIPS:
                rid = data.get(f'{{{namespace}}}id')
                if rid:
                    piece['workbook'] = (path, rid)
                    break
        return piece

    def alternate_branch(self, element):
        branch = next(iter(element), None)
        fallback = child_named(element, 'Fallback')
        if branch is not None and fallback is not None and branch is not fallback:
            references = chart_references(branch)
            if references and all('chartex}' in ref.tag for ref in references) and chart_references(fallback):
                return fallback
            for reference in references:
                self.chart_fallbacks[reference] = fallback
        return branch

    def place_pages_clip(self, root, parts):
        # A single poster or empty drawing can still name its movie or link to it.
        # Matching stems alone would confuse photos with similarly named movies.
        if len(parts) > 1 or (parts and (parts[0].get('href') or parts[0].get('type') != 'image')):
            return False
        names = set()
        for node in root.iter():
            tag = local(node.tag)
            if tag in {'group', 'grpSp', 'wgp'} or (tag in REFERENCE and tag not in {'blip', 'imagedata'}):
                return False
            if tag in {'docPr', 'cNvPr'}:
                names.update(node.get(key) for key in ('name', 'title', 'descr') if node.get(key) in self.pages_clips)
            elif tag in {'hlinkClick', 'hyperlink'}:
                target, _ = self.rels.get(attr(node, 'id'), ('', False))
                name = self.pages_clip_target(target)
                if not name:
                    return False
                names.add(name)
        if len(names) != 1:
            return False
        parts[:] = [self.stage_pages_clip(names.pop())]
        return True

    def drawing(self, root, inherited, diagram=False):
        parents = {child: parent for parent in root.iter() for child in parent}
        links = {}
        for element in root.iter():
            tag = local(element.tag)
            if tag == 'hlinkClick':
                target, external = self.rels.get(attr(element, 'id'), ('', False))
                if not external or not web_link(target):
                    continue
            elif element.tag == '{http://schemas.microsoft.com/office/word/2012/wordprocessingDrawing}webVideoPr':
                frame = YouTubeFrame()
                try:
                    frame.feed(attr(element, 'embeddedHtml'))
                    frame.close()
                except (ValueError, AssertionError):
                    continue
                target = frame.url
                if not target:
                    continue
            else:
                continue
            owner = parents.get(element)
            while owner is not None and owner is not root and local(owner.tag) not in {
                'blip', 'pic', 'sp', 'shape', 'grpSp', 'graphicFrame', 'inline', 'anchor'
            }:
                owner = parents.get(owner)
            links.setdefault(owner, target)

        def destination(element):
            while element is not None and element not in links:
                element = parents.get(element)
            return links.get(element, inherited)

        items, runs = [], []
        last_paragraph = None
        for element in root.iter():
            tag = local(element.tag)
            if tag == 'graphicData' and any(local(child.tag) not in {
                'pic', 'chart', 'wsp', 'wgp', 'grpSp', 'sp', 'cxnSp', 'graphicFrame', 'lockedCanvas'
            } for child in element):
                self.coverage['unknownGraphics'] += 1
            if tag in REFERENCE:
                rid = attr(element, 'embed') or attr(element, 'link') or attr(element, 'id')
                item = self.media(rid, tag) if rid else None
                if item:
                    href = destination(element)
                    item = {**item, 'href': href} if href else item
                    if item not in items:
                        items.append(item)
            elif (tag == 't' and element.text) or (diagram and tag in ('tab', 'br', 'cr')):
                self.unread_text.discard(element)
                paragraph = element
                if diagram:
                    while paragraph in parents and local(paragraph.tag) != 'p':
                        paragraph = parents[paragraph]
                if runs and (not diagram or paragraph is not last_paragraph):
                    runs.append({'text': ' '})
                last_paragraph = paragraph
                href = destination(element)
                value = element.text if tag == 't' else ('\t' if tag == 'tab' else '\n')
                runs.append({'text': value, **({'href': href} if href else {})})
        if self.pages_clips and not diagram and not links and not inherited and not runs:
            self.place_pages_clip(root, items)
        # Word may store a poster and its playable file in one drawing.
        output = [item for item in items if item['type'] != 'image'] or items
        yield from output
        yield from runs
        # Preserve a clickable destination even when Word exports no usable poster.
        represented = {part.get('href') for part in output + runs}
        for href in dict.fromkeys(links.values()):
            if href not in represented and href != inherited:
                yield {'text': href, 'href': href}
        if not items and not runs and not links and not inherited:
            self.coverage['emptyDrawings'] += 1

    def check_formatting(self, props, *, paragraph=False, shade=''):
        features = set(formatting_details(props, paragraph, shade))
        if features:
            key = 'paragraphFormatting' if paragraph else 'textFormatting'
            self.coverage[key] += 1
            self.format_features[key].update(features)

    def content(self, el, marks=None):
        marks = marks or {}
        if el in self.field_links:
            marks = {**marks, 'href': self.field_links[el]}
        tag = local(el.tag)
        if tag in ('bookmarkStart', 'bookmarkEnd'):
            yield {'_marker': el}
            return
        if tag in ('del', 'moveFrom'):
            self.coverage['excludedRevisions'] += 1
            return
        if tag == 'sym':
            self.coverage['symbols'] += 1
            return
        if tag in CONTENT_METADATA or tag in {'pPr', 'rPr', 'instrText', 'drawingPr'}:
            return
        if tag in {'t', 'tab', 'br', 'cr', 'noBreakHyphen', 'softHyphen'}:
            self.unread_text.discard(el)
            value = {'t': el.text or '', 'tab': '\t', 'br': '\n', 'cr': '\n', 'noBreakHyphen': '‑', 'softHyphen': '\u00ad'}[tag]
            marks = {k: v for k, v in marks.items() if v}
            if tag == 't' and ('\n' in value or '\r' in value):
                # A Word text run can carry the line endings directly instead of w:br.
                for i, line in enumerate(re.split(r'\r\n|[\r\n]', value)):
                    if i:
                        yield {**marks, 'text': '\n', 'softBreak': True}
                    if line:
                        yield {**marks, 'text': line}
                return
            if tag == 'cr' or (tag == 'br' and attr(el, 'type', 'textWrapping') == 'textWrapping'):
                marks = {**marks, 'softBreak': True}
            yield dict(text=value, **marks)
            return
        if tag == 'AlternateContent':
            branch = self.alternate_branch(el)
            if branch is not None:
                yield from self.content(branch, marks)
            return
        if tag in {'drawing', 'pict', 'object'}:
            def placed(element, floating, positioned=True):
                references = chart_references(element)
                if references:
                    charts = [self.chart(ref, element) for ref in references]
                    if self.defer_diagrams and len(charts) == 1:
                        charts[0]['_geometry'] = drawing_geometry(element, chart=True)
                    yield {'drawing':charts, 'floating':floating}
                    return
                labels = diagram_labels(element)
                if labels is not None and not self.defer_diagrams:
                    self.coverage['shapeAppearance'] += 1
                    labels = None
                empty_before = self.coverage["emptyDrawings"]
                parts = list(self.drawing(element, marks.get('href'), diagram=labels is not None))
                if labels is not None:
                    marker = {'diagram': labels, 'parts': parts, '_geometry':drawing_geometry(element)}
                    if not parts:
                        marker['empty'] = True
                        connector = connector_hint(element)
                        if connector is not None:
                            marker['connector'] = connector
                    if self.coverage['emptyDrawings'] > empty_before:
                        marker['countedEmpty'] = True
                    yield {'drawing': [marker], 'floating': floating}
                elif positioned and parts and (floating or any('text' not in part for part in parts)):
                    yield {'drawing': parts, 'floating': floating}
                else:
                    yield from parts

            if tag == 'drawing' and any(local(child.tag) in ('inline', 'anchor') for child in el):
                for child in el:
                    name = local(child.tag)
                    if name in ('inline', 'anchor'):
                        yield from placed(child, name == 'anchor')
                    else:
                        yield from placed(child, False, positioned=False)
            elif tag in {'pict', 'object'} and any(
                (local(node.tag) != 'shapetype' and re.search(
                    r'(?:^|;)\s*position\s*:\s*(?:absolute|relative)\s*(?:;|$)', attr(node, 'style'), re.I))
                or (local(node.tag) == 'wrap' and attr(node, 'type').lower() in {'square', 'tight', 'through', 'topandbottom'})
                for node in el.iter()
            ):
                yield from placed(el, True)
            else:
                yield from placed(el, False, positioned=False)
            return
        if tag == 'r':
            props = child_named(el, 'rPr')
            if props is not None:
                style = child_named(props, 'rStyle')
                inherited = self.style_marks(attr(style, 'val')) if style is not None else {}
                direct = direct_marks(props)
                if direct.get('_highlight') == '' and (child_value(props, 'highlight') or '').lower() != 'none':
                    self.coverage['unreadHighlights'] += 1
                marks = {**marks, **inherited, **direct}
                # The same yellow can come from a style or background fill.
                # Preserve those colors inline. Only a direct text highlight
                # represents a selection to add to Saved.
                if direct.get('_highlight') == '#FFFF00':
                    marks['_saveHighlight'] = True
                shade = run_shading(props)
                if shade and not marks.get('_highlight'):
                    marks['_highlight'] = shade
                if any((local(child.tag) == 't' and child.text) or
                       local(child.tag) in {'tab', 'noBreakHyphen', 'softHyphen'} for child in el):
                    self.check_formatting(props, shade=shade)
        if tag in ('hyperlink', 'fldSimple'):
            if tag == 'hyperlink':
                target, external = self.rels.get(attr(el, 'id'), ('', False))
            else:
                match = re.match(r'\s*HYPERLINK\s+"([^"]+)"', attr(el, 'instr'), re.I)
                target, external = (match[1], True) if match else ('', False)
            web = external and web_link(target)
            if web:
                marks = {**marks, 'href': target}
            elif not (external and target) and tag == 'hyperlink' and (attr(el, 'id') or attr(el, 'anchor')):
                self.coverage['unresolvedLinks'] += 1
            children = [p for child in el for p in self.content(child, marks)]
            if external and target and not web:
                name = self.pages_clip_target(target) if self.pages_clips and tag == 'hyperlink' else None
                if name and len(children) == 1:
                    parts = children[0].get('drawing', children)
                    if parts and (parts == [self.staged_clips.get(name)] or self.place_pages_clip(el, parts)):
                        yield from children
                        return
                self.coverage['plainLinks'] += 1
            yield from children
            if external and target and not any(p.get('text') == target for p in children):
                if not children:
                    yield dict(text=target, **marks)
                elif not web:
                    yield {'text': ' (' + target + ')'}
            return
        if tag not in CONTENT_WRAPPERS:
            self.coverage['unknownElements'] += 1
        for child in el:
            yield from self.content(child, marks)

    def entry(self, title, date, written_at=None):
        entry = {'id': uid(), 'date': date, 'title': title, 'blocks': []}
        if written_at:
            entry['writtenAt'] = written_at
        self.entries.append(entry)
        self.current = entry

    def finish_incomplete_heading(self):
        if not self.pending_heading:
            return
        label, line, deferred = self.pending_heading
        self.pending_heading = None
        self.entry(label, '')
        self.partial_dates[len(self.entries)-1] = (label, line)
        self.saved.title(len(self.entries)-1, self.current, line)
        self.date_count += 1
        if deferred:
            self.append_body(deferred)

    def paragraph(self, p):
        props = child_named(p, 'pPr')
        if props is not None:
            self.check_formatting(props, paragraph=True)
        style = child_named(props, 'pStyle') if props is not None else None
        style_id = attr(style, 'val') if style is not None else ''
        marks = self.style_marks(style_id)
        quote = any(''.join(key.lower().split()) in self.quote_styles for key in self.style_chain(style_id))
        listed, bullet_depth, marker = self.paragraph_list(props, style_id)
        if marker is None:
            self.coverage['listItems'] += 1
        pieces = list(self.saved.locate(self.content(p, marks)))
        self.saved.position += 1  # A paragraph boundary is a source position, even for empty paragraphs.
        self.stats['paragraphs'] += 1
        if self.progress and self.stats['paragraphs'] % 100 == 0:
            self.progress.write_text(str(self.stats['paragraphs']), encoding='ascii')
        if quote or listed or self.in_cell:
            self.finish_incomplete_heading()
            self.awaiting_title = False
            ordered = []
            for line, separator in document_lines(pieces):
                visible, deferred = place_drawings(line)
                ordered.extend(visible)
                ordered.extend(deferred)
                if separator:
                    ordered.append(separator)
            # A quote cannot also render a native bullet. Media need a preceding text block.
            if quote and bullet_depth:
                marker = '  ' * (bullet_depth - 1) + '• '
                bullet_depth = 0
            if marker or (bullet_depth and ordered and 'text' not in ordered[0]):
                ordered.insert(0, {'text':marker, '_listMarker':True})
            self.append_body(ordered, quote, listed, bullet_depth, allow_song=not self.in_cell)
            return

        heading_style = (child_value(props, 'outlineLvl') in tuple('012345678') or
                         any(s in self.heading_styles or HEADING_STYLE.fullmatch(s) for s in self.style_chain(style_id)))
        body, has_line, separator = [], False, None
        for line, next_break in document_lines(pieces):
            line, deferred = place_drawings(line)
            # A date heading must occupy a plain line. A following title can precede rich body content.
            plain = all('text' in piece and 'href' not in piece for piece in line)
            label = ''.join(piece['text'] for piece in line).strip() if plain else None
            heading = None
            if self.pending_heading:
                prefix, previous, images = self.pending_heading
                # Require the closing parenthesis so a separate date cannot be taken as a continuation.
                if label and '(' not in label and label.rstrip(':').rstrip().endswith(')'):
                    heading = dated_heading(prefix + ' ' + label)
                if heading:
                    # Both a paragraph boundary and a soft break occupy one source position.
                    space = {'text':' ', '_source':previous[-1]['_source'] + len(previous[-1]['text'])}
                    line = previous + [space] + line
                    label = ''.join(piece['text'] for piece in line).strip()
                    deferred = images + deferred
                    self.pending_heading = None
                else:
                    self.finish_incomplete_heading()
            prefix = OPEN_WEEKDAY.fullmatch(label) if label and label.endswith(',') else None
            if prefix and (heading_style or plain_heading(prefix[1].rstrip().rstrip('?!'), sentence_case=False)):
                if has_line:
                    self.append_body(body)
                    body, has_line = [], False
                self.awaiting_title = False
                self.pending_heading = (label, line, deferred)
                separator = next_break
                continue
            if label and not heading:
                heading = dated_heading(label)
            styled_title = self.awaiting_title and not heading and heading_style and separator is None
            if styled_title and label and oversized_heading(label):
                styled_title = False
                self.current['reviewHeading'] = True
                self.coverage['oversizedHeadings'] += 1
            title, remainder = (title_after_date(line, label, styled_title)
                                if self.awaiting_title and not heading else (None, []))
            if heading or title:
                if has_line:
                    self.append_body(body)
                    body, has_line = [], False
                if heading:
                    day, subject, written_at = heading
                    oversized = oversized_heading(subject)
                    if oversized:
                        subject, line, remainder = separate_dated_prose(line, label, subject, day)
                    self.entry(subject, day, written_at)
                    if oversized:
                        self.current['reviewHeading'] = True
                        self.coverage['oversizedHeadings'] += 1
                    if day.startswith('--'):
                        self.partial_dates[len(self.entries)-1] = (label, line)
                    else:
                        self.explicit_dates.append(len(self.entries)-1)
                    self.saved.title(len(self.entries)-1, self.current, line, dated=True)
                    self.date_count += 1
                    self.awaiting_title = not oversized and subject == label.removesuffix(':').rstrip()
                else:
                    self.current['title'] = title
                    self.saved.title(len(self.entries)-1, self.current, line)
                    self.awaiting_title = False
                body, has_line = remainder, bool(remainder)
                if remainder and TODO.fullmatch(self.current['title']) and 'text' in remainder[0]:
                    # A source line such as "TODO: Call harbor" can supply both fields.
                    remainder[0]['_todoTitle'] = True
                if deferred:
                    if has_line:
                        body.extend(deferred)
                    else:
                        self.append_body(deferred)
            else:
                if has_line:
                    body.append(separator)
                body.extend(line)
                body.extend(deferred)
                has_line = True
                if not plain or label or deferred:
                    self.awaiting_title = False
            separator = next_break
        if has_line:
            self.append_body(body)

    def append_text(self, runs, quote, bullet_depth):
        clean = [{k:v for k,v in run.items() if not k.startswith('_')} for run in runs]
        block = make_text_block(clean, quote, bullet_depth)
        if runs and runs[0].get('_listMarker') and runs[0]['text']:
            self.generated_labels[block['id']] = runs[0]['text']
        if runs and runs[0].get('_todoTitle'):
            first_line = block['text'].partition('\n')[0]
            if first_line.strip():
                self.todo_title_actions[len(self.entries)-1] = task_segment(block['id'], first_line, 0)
        self.saved.field(len(self.entries)-1, block['id'], runs)
        self.current['blocks'].append(block)
        return block

    def append_body(self, pieces, quote=False, listed=False, bullet_depth=0, *, allow_song=True):
        text_only = all('text' in v for v in pieces)
        text = ''.join(v['text'] for v in pieces) if text_only else ''
        if not self.current:
            if not pieces or (text_only and not text.strip()):
                return
            self.entry(self.title, datetime.date.today().isoformat())
        blocks = self.current['blocks']
        if text_only:
            song = song_block(text, pieces) if allow_song and not (quote or listed) else None
            block = self.append_text(pieces, quote, bullet_depth)
            if song and not any(run.get('highlightColor') for run in pieces):
                song["id"] = block["id"]
                self.song_candidates[block['id']] = song
            return
        buffer = []
        for piece in pieces:
            if 'text' in piece:
                buffer.append(piece)
            else:
                if buffer:
                    self.append_text(buffer, quote, bullet_depth)
                    bullet_depth = 0
                    buffer.clear()
                if 'diagram' in piece:
                    index = len(blocks)
                    self.append_body(piece['parts'], quote, listed, bullet_depth, allow_song=False)
                    anchors = [block['id'] for block in blocks[index:]]
                    self.diagrams.append({'entryId':self.current['id'], 'blockId':anchors[0],
                                          'blockIds':anchors, 'labels':piece['diagram'], **piece['_geometry']})
                    for flag in ('empty', 'countedEmpty', 'connector'):
                        if flag in piece:
                            self.diagrams[-1][flag] = piece[flag]
                    continue
                if 'chart' in piece:
                    block = piece['chart']
                    blocks.append(block)
                    if 'workbook' in piece:
                        path, rid = piece['workbook']
                        self.chart_data_refs[path] = rid
                    self.stats['charts'] += 1
                    if block['type'] == 'media':
                        self.stats['photos'] += 1
                    if self.defer_diagrams:
                        self.diagrams.append({'kind':'chart', 'entryId':self.current['id'], 'blockId':block['id'],
                                              'blockIds':[block['id']], 'labels':piece['labels'], **piece.get('_geometry', {})})
                    continue
                blocks.append({'type':'media','id':uid(),'items':[piece]})
                self.stats[{'image':'photos','video':'videos','audio':'audio'}[piece['type']]] += 1
        if buffer:
            self.append_text(buffer, quote, bullet_depth)

    def table(self, table):
        self.finish_incomplete_heading()
        table_id = uid()
        has_header = first_row_header(table)
        previous_vertical = {}
        cells = {}
        row_index = 0
        self.awaiting_title = False
        for row in table_members(table, 'tr', self.unread_table_member):
            if local(row.tag) != 'tr':
                self.saved.marker(row)
                continue
            props = child_named(row, 'trPr')
            repeat = child_named(props, 'tblHeader')
            header = ((repeat is not None and attr(repeat, 'val', 'true').lower() not in ('off', '0', 'false'))
                      or (row_index == 0 and has_header))
            column = grid_value(props, 'gridBefore', 0)
            horizontal, vertical = None, {}
            for cell in table_members(row, 'tc', self.unread_table_member):
                if local(cell.tag) != 'tc':
                    self.saved.marker(cell)
                    continue
                if not self.current:
                    self.entry(self.title, datetime.date.today().isoformat())
                props = child_named(cell, 'tcPr')
                width = grid_value(props, 'gridSpan', 1)
                hmerge, vmerge = child_value(props, 'hMerge'), child_value(props, 'vMerge')
                origin = previous_vertical.get((column, width)) if vmerge in ('', 'continue') else None
                if origin is not None:
                    origin['rowSpan'] = row_index - origin['row'] + 1
                elif horizontal is not None and hmerge in ('', 'continue'):
                    origin = horizontal
                    origin['colSpan'] += width
                continuation = origin is not None
                if not continuation:
                    origin = {'id':table_id, 'row':row_index, 'column':column,
                              'rowSpan':1, 'colSpan':width, 'header':header}
                    shade = child_named(props, 'shd')
                    if shade is not None and attr(shade, 'val', 'clear') != 'nil':
                        fill = attr(shade, 'color') if attr(shade, 'val') == 'solid' else attr(shade, 'fill')
                        if re.fullmatch(r'[0-9a-fA-F]{6}', fill):
                            origin['fill'] = '#' + fill.upper()
                if vmerge in ('', 'restart', 'continue'):
                    vertical[column, width] = origin
                horizontal = origin if hmerge in ('', 'restart', 'continue') else None
                column += width

                blocks = self.current['blocks']
                start = len(blocks)
                self.in_cell = True
                self.body(cell)
                self.in_cell = False
                content = blocks[start:]
                del blocks[start:]
                key = origin['row'], origin['column']
                if not continuation:
                    cells[key] = origin, []
                # Word puts an empty paragraph into each vertical-merge continuation.
                if not continuation or any(b.get('type') != 'text' or b.get('text') for b in content):
                    cells[key][1].extend(content)
            previous_vertical = vertical
            row_index += 1
        if cells:
            self.stats['tables'] += 1
            for origin, content in cells.values():
                if not content or content[-1]['type'] != 'text':
                    content.append({'type':'text', 'id':uid(), 'text':''})
                for block in content:
                    block['table'] = origin
                self.current['blocks'].extend(content)

    def unread_table_member(self, el):
        # The table reader only visits rows/cells through Word's supported wrappers.
        if local(el.tag) in ('del', 'moveFrom'):
            self.coverage['excludedRevisions'] += 1
        elif local(el.tag) not in CONTENT_METADATA:
            self.coverage['unknownElements'] += 1

    def body(self, el):
        tag = local(el.tag)
        if tag == 'AlternateContent':
            branch = self.alternate_branch(el)
            if branch is not None:
                self.body(branch)
            return
        if tag in ('bookmarkStart', 'bookmarkEnd'):
            self.saved.marker(el)
            return
        if tag in {'del', 'moveFrom'}:
            self.coverage['excludedRevisions'] += 1
            return
        if tag in CONTENT_METADATA or tag == 'sectPr':
            return
        if tag == 'p':
            self.paragraph(el)
            return
        if tag == 'altChunk':
            self.coverage['subdocuments'] += 1
            return
        if tag == 'tbl':
            if not self.in_cell:
                self.table(el)
                return
            self.coverage['nestedTables'] += 1
        if tag not in CONTENT_WRAPPERS:
            self.coverage['unknownElements'] += 1
        for child in el:
            self.body(child)

    def source_text(self, body):
        # Independent inventory catches text under an unhandled parent, even if the
        # reader never enters that subtree. Audit only the selected document view.
        pending = [body]
        while pending:
            element = pending.pop()
            tag = local(element.tag)
            if tag in CONTENT_METADATA or tag in {'del', 'moveFrom', 'sectPr', 'pPr', 'rPr', 'drawingPr'}:
                continue
            if tag == 'AlternateContent':
                branch = self.alternate_branch(element)
                if branch is not None:
                    pending.append(branch)
            elif tag == 't' and element.text and element.text.strip():
                yield element
            else:
                pending.extend(element)

    def pages_body_review(self, body):
        unavailable = 'Pages body text could not be verified against the Word export.'
        path = self.dest.parent / 'pages-body.utf8'
        try:
            fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
            with os.fdopen(fd, 'rb') as stream:
                info = os.fstat(fd)
                if not stat.S_ISREG(info.st_mode) or info.st_size > 32 * MB:
                    return unavailable
                raw = stream.read(info.st_size + 1)
                if len(raw) != info.st_size:
                    return unavailable
                native = raw.decode('utf-8-sig')
        except (OSError, UnicodeError):
            return unavailable

        def main_text():
            # The Pages body-text property omits floating objects and table cells.
            # Word's visible field results remain part of its body, unlike field instructions.
            namespace = body.tag[:-len('body')]
            pending = [body]
            while pending:
                element = pending.pop()
                tag = local(element.tag)
                if tag in CONTENT_METADATA or tag in {
                    'tbl', 'drawing', 'pict', 'object', 'txbxContent', 'altChunk', 'del', 'moveFrom',
                    'sectPr', 'pPr', 'rPr', 'drawingPr', 'instrText', 'delInstrText'
                }:
                    continue
                if tag == 'AlternateContent':
                    branch = self.alternate_branch(element)
                    if branch is not None:
                        pending.append(branch)
                elif element.tag == namespace + 't':
                    yield element.text or ''
                elif element.tag == namespace + 'noBreakHyphen':
                    yield '‑'
                elif element.tag == namespace + 'softHyphen':
                    yield '\u00ad'
                else:
                    pending.extend(reversed(element))

        def normalized(value):
            return unicodedata.normalize('NFC', re.sub(r'[\s\ufffc]+', '', value))

        native_text = normalized(native)
        word_text = normalized(''.join(main_text()))
        if native_text == word_text:
            self.stats['pagesBodyMatched'] = 1
            return None
        return (f'The main body text differs between Pages and its Word export '
                f'({len(native_text)} non-whitespace characters in Pages, {len(word_text)} in Word). '
                'Keep the original Pages document.')

    def diagram_context(self):
        # Only unlabeled drawings need an adjoining prose excerpt to identify their source page.
        before = {item['blockId']:item for item in self.diagrams if not item['labels'] or item.get('kind') == 'chart'}
        if not before:
            return
        after = {item['blockIds'][-1]:item for item in before.values()}
        fallback = {block_id for item in self.diagrams for block_id in item['blockIds']}
        for entry in self.entries:
            for blocks, lookup, name in ((entry['blocks'], before, 'contextBefore'),
                                         (reversed(entry['blocks']), after, 'contextAfter')):
                context = ''
                for block in blocks:
                    key = block['id']
                    if key in lookup and context:
                        lookup[key][name] = context
                    if key not in fallback and block.get('text', '').strip():
                        prose = block['text'].strip()
                        context = prose[-100:] if name == 'contextBefore' else prose[:100]

    def review_package(self, paths):
        # Bound optional inspection separately from the body. Unverified files stay flagged.
        xml_budget = 32 * MB

        def optional_xml(name):
            nonlocal xml_budget
            try:
                size = self.archive.getinfo(name).file_size
                if size <= xml_budget:
                    xml_budget -= size
                    return xml(self.archive, name)
            except Exception:  # Includes codec-specific errors for corrupt optional parts.
                return None

        unused, story_media = [], set()
        for name in paths:
            category = self.story_parts.get(name)
            if not category:
                match = re.fullmatch(r'word/(header|footer)[0-9]+\.xml', name)
                if match:
                    category = match[1] + 's'
                elif name in ('word/footnotes.xml', 'word/endnotes.xml', 'word/comments.xml'):
                    category = name[5:-4]
            if category:
                root = optional_xml(name)
                if root is not None:
                    if blank_story(root, category):
                        continue
                    folder, part = posixpath.split(name)
                    rels = optional_xml(posixpath.join(folder, '_rels', part + '.rels'))
                    if rels is not None:
                        story_media.update(story_targets(root, rels, folder))
                self.coverage[category] += 1
            elif (not name.endswith('/') and name.startswith(('word/media/', 'word/embeddings/'))
                  and name not in self.copied and name not in self.chart_posters):
                unused.append(name)
        if not unused:
            return

        # Follow only the chart's own externalData link. Never open the workbook.
        chart_workbooks = set()
        for path, rid in self.chart_data_refs.items():
            folder, part = posixpath.split(path)
            rels = optional_xml(posixpath.join(folder, '_rels', part + '.rels'))
            if rels is None:
                continue
            matches = [rel for rel in rels if local(rel.tag) == 'Relationship' and rel.get('Id') == rid]
            if len(matches) != 1:
                continue
            rel = matches[0]
            if (rel.get('TargetMode', 'Internal') == 'Internal'
                    and rel.get('Type') in {ns + '/package' for ns in OFFICE_RELATIONSHIPS}):
                member = document_part(rel.get('Target', ''), folder)
                if member and member.startswith('word/embeddings/') and member.lower().endswith('.xlsx'):
                    chart_workbooks.add(member)

        # A staged poster may have been superseded by a playable clip. Match only attachments
        # that actually appear in the entries, including clips recovered from Pages.
        imported = {self.staged_signatures[item['src']] for entry in self.entries
                    for block in entry['blocks'] for item in block.get('items', [])}
        sizes = {size for size, _ in imported if size}
        types = Counter()
        budget = 2 * 1024 * MB
        for name in unused:
            if name in story_media:
                self.coverage['storyMedia'] += 1
                continue
            if name in chart_workbooks:
                self.coverage['chartWorkbooks'] += 1
                continue
            info = self.archive.getinfo(name)
            size = info.file_size
            if size in sizes and size <= budget:
                budget -= size
                try:
                    with self.archive.open(info) as stream:
                        signature = media_digest(stream, size)
                except Exception:
                    signature = None
                if (size, signature) in imported:
                    self.coverage['duplicateParts'] += 1
                    continue
            types[package_type(name)] += 1
        if types:
            self.coverage['unlinkedParts'] = sum(types.values())
            details = ', '.join(f'{count} {kind}' for kind, count in sorted(types.items()))
            self.notes.add(f'Check the original for files missing from the import ({details}).')

    def run(self):
        paths = self.archive.namelist()
        if len(paths) > MAX_PARTS or len(set(paths)) != len(paths):
            raise ValueError('Unsupported archive structure.')
        if any(not name or '\\' in name or any(part in ('', '.', '..') for part in name.rstrip('/').split('/'))
               for name in paths):
            raise ValueError('The Word package contains an invalid part name.')
        if isinstance(self.archive, zipfile.ZipFile) and any(stat.S_ISLNK(info.external_attr >> 16) for info in self.archive.infolist()):
            raise ValueError('The Word package contains a symbolic link.')
        if 'word/document.xml' not in paths:
            raise ValueError('This Word export does not contain a document body. Export a new Word (.docx) copy.')
        document = xml(self.archive, 'word/document.xml')
        body = next((n for n in document if local(n.tag)=='body'), None)
        if body is None:
            raise ValueError('The Word document has no editable body.')
        self.relationships()
        self.load_styles()
        self.load_numbering()
        self.unread_text = set(self.source_text(body))
        self.field_links = complex_field_links(body)
        if self.pages_media_directory is not None:
            self.index_pages_media()
        self.body(body)
        self.finish_incomplete_heading()
        if not self.entries and not self.defer_diagrams and self.pages_media_directory is None:
            raise ValueError('No editable journal content found.')
        for index, (label, line) in self.partial_dates.items():
            pos = bisect_left(self.explicit_dates, index)
            before = self.entries[self.explicit_dates[pos-1]]['date'] if pos else None
            after = self.entries[self.explicit_dates[pos]]['date'] if pos < len(self.explicit_dates) else None
            entry = self.entries[index]
            fragment = OPEN_WEEKDAY.fullmatch(label)
            if fragment:
                day = infer_heading_date('', before, after, fragment[2][:3].lower())
                if day:
                    entry.update(date=day, title=fragment[1].strip(), inferredDateHeading=label)
                    self.saved.title(index, entry, line, dated=True)
                else:
                    self.coverage['incompleteHeadings'] += 1
                continue
            subject = SUBJECT_DATE.fullmatch(label.strip())
            weekday = re.match(WEEKDAY, subject[2].strip(), re.I)[0][:3].lower() if subject else ''
            entry['date'] = infer_heading_date(entry['date'], before, after, weekday) or ''
            if entry.get('reviewHeading') and subject:
                # The prose already belongs to a block, even if the year remains unknown.
                label = subject[2].strip()
            clock = entry.pop('writtenAt', None)
            if entry['date']:
                if clock:
                    entry['writtenAt'] = entry['date'] + 'T' + clock.partition('T')[2]
                entry['inferredDateHeading'] = label.rstrip(':').rstrip()
            else:
                entry['title'] = label.rstrip(':').rstrip()
                self.saved.title(index, entry, line)
                self.notes.add('Some titles contain a month and day without a clear year. Their original dates are kept in their titles under Undated.')
        for category, count in [('unreadText', len(self.unread_text)),
                                ('unmappedRanges', self.saved.apply(self.entries)),
                                ('pointBookmarks', self.saved.point_bookmarks),
                                ('unclosedBookmarks', len(self.saved.open_bookmarks))]:
            if count:
                self.coverage[category] += count
        for index, entry in enumerate(self.entries):
            self.stats['highlights'] += len(entry.get('bookmarks', []))
            fields = [(b['id'], b['text']) for b in entry['blocks'] if b['type'] == 'text']
            if (index, 'title') in self.saved.fields:
                fields.insert(0, ('title', entry['title']))
            revisits = [mark for field_id, text in fields for mark in todo_revisits(field_id, text)]
            if revisits:
                action = self.todo_title_actions.get(index)
                if action and TODO.fullmatch(entry['title']) and revisits[0]['segments'][0]['fieldId'] == 'title':
                    revisits = [mark for mark in revisits if mark['segments'] != [action]]
                    revisits[0]['segments'].append(action)
                entry.setdefault('bookmarks', []).extend(revisits)
                self.stats['revisits'] += len(revisits)
            if self.song_candidates:
                marked = {s['fieldId'] for m in entry.get('bookmarks', []) for s in m['segments']}
                entry['blocks'] = [self.song_candidates.get(b['id'], b) if b['id'] not in marked else b
                                   for b in entry['blocks']]
            if not entry['blocks'] or entry['blocks'][-1]['type']!='text':
                entry['blocks'].append({'type':'text','id':uid(),'text':''})
        checked, missing = self.saved.check_fields(self.entries)
        if missing:
            self.coverage['unmappedText'] = missing
        elif checked and not self.coverage['unreadText']:
            self.stats['verifiedTextCharacters'] = checked
        if self.entries and not self.date_count:
            self.notes.add('No full date headings recognized. The Word body is kept together in an entry dated today.')
        if self.pages_media_directory is not None:
            self.recover_pages_media()
            if not self.entries and not self.defer_diagrams:
                raise ValueError('No editable journal content found.')
        self.review_package(paths)
        self.stats['entries'] = len(self.entries)
        self.notes.update(f'{label} ({self.coverage[key]}).' for key, label in COVERAGE_WARNINGS.items() if self.coverage[key])
        limitations = [f'{label} ({self.coverage[key]}).' for key, label in COVERAGE_LIMITATIONS.items() if self.coverage[key]]
        count = self.coverage['chartWorkbooks']
        if count:
            omitted = 'original Excel workbook was' if count == 1 else f'{count:,} original Excel workbooks were'
            limitations.append(f'Imported the available chart values. The {omitted} left out.')
        for key, unit in [('textFormatting', 'text run'), ('paragraphFormatting', 'paragraph')]:
            count = self.coverage[key]
            if count:
                details = ', '.join(sorted(self.format_features[key]))
                plural = '' if count == 1 else 's'
                limitations.append(f'Formatting may differ in {count:,} {unit}{plural} ({details}).')
        if self.pages_media_directory is not None:
            body_review = self.pages_body_review(body)
            if body_review:
                limitations.append(body_review)
        result = {'entries': self.entries, 'warnings': sorted(self.notes), 'stats': dict(self.stats),
                  'coverage': dict(self.coverage), 'limitations': limitations}
        if self.generated_labels:
            result['generatedLabels'] = self.generated_labels
        if self.defer_diagrams:
            self.diagram_context()
            result['diagrams'] = self.diagrams
        return result


def pages_source_geometry(scratch):
    """Optional source hints for PDF recovery, separate from saved entries."""
    try:
        source, pdf = scratch / 'Selected.pages', scratch / 'diagrams.pdf'
        if source.is_symlink() or pdf.is_symlink() or not source.exists() or not pdf.is_file():
            return []
        # Isolated Python omits the script directory from sys.path. Load only
        # the bundled reader, never a module supplied by an exported package.
        script = Path(__file__).resolve().with_name('pages_geometry.py')
        if script.is_symlink() or not script.is_file():
            return []
        rows = runpy.run_path(str(script))['read_geometry'](source)
        if isinstance(rows, list) and all(isinstance(row, dict) for row in rows):
            json.dumps(rows, allow_nan=False)
            return rows
    except Exception:
        # PDF and Word recovery still work if this optional reader fails.
        pass
    return []


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('source', type=Path)
    parser.add_argument('staging', type=Path)
    parser.add_argument('--title')
    parser.add_argument('--progress', type=Path)
    parser.add_argument('--preserve-diagrams', action='store_true')
    parser.add_argument('--pages-export-media', action='store_true',
                        help='Recover sibling clips from a private Pages conversion directory.')
    args = parser.parse_args()
    try:
        args.staging.mkdir(parents=True, exist_ok=True)
        with open_word_package(args.source) as archive:
            result = Importer(archive, args.staging, args.title or args.source.stem,
                              defer_diagrams=args.preserve_diagrams, progress=args.progress,
                              pages_media_directory=args.source.parent if args.pages_export_media else None).run()
        if args.pages_export_media and args.preserve_diagrams:
            result['sourceGeometry'] = pages_source_geometry(args.staging.parent)
        json.dump(result, sys.stdout, ensure_ascii=False)
    except (ValueError, OSError, KeyError, ET.ParseError, zipfile.BadZipFile, RuntimeError) as error:
        print('Could not import this Word document: ' + str(error), file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
