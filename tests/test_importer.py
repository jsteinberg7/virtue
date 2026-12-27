import io
import json
import subprocess
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path
from xml.sax.saxutils import escape, quoteattr

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from importer import SavedPassages, COMPOUND_FILE, MB, Importer, dated_heading, open_word_package

W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
A = 'http://schemas.openxmlformats.org/drawingml/2006/main'
WP = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing'
PIC = 'http://schemas.openxmlformats.org/drawingml/2006/picture'
C = 'http://schemas.openxmlformats.org/drawingml/2006/chart'
WPG = 'http://schemas.microsoft.com/office/word/2010/wordprocessingGroup'
WPS = 'http://schemas.microsoft.com/office/word/2010/wordprocessingShape'
REL = '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
def p(text):
    return '<w:p><w:r><w:t>' + escape(text) + '</w:t></w:r></w:p>'


def field_marker(kind):
    return '<w:r><w:fldChar w:fldCharType="' + kind + '"/></w:r>'


def field_instruction(text):
    return '<w:r><w:instrText xml:space="preserve">' + escape(text) + '</w:instrText></w:r>'


def picture_run(placement, relationship_id, drawing_id, link_id=None):
    link = f'<a:hlinkClick r:id="{link_id}"/>' if link_id else ''
    position = ('<wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="column"><wp:posOffset>0</wp:posOffset></wp:positionH>'
                '<wp:positionV relativeFrom="paragraph"><wp:posOffset>0</wp:posOffset></wp:positionV>') if placement == 'anchor' else ''
    wrap = '<wp:wrapSquare wrapText="bothSides"/>' if placement == 'anchor' else ''
    return (f'<w:r><w:drawing><wp:{placement} xmlns:wp="{WP}" xmlns:pic="{PIC}">{position}'
            f'<wp:extent cx="540000" cy="380000"/>{wrap}<wp:docPr id="{drawing_id}" name="Fixture {drawing_id}">{link}</wp:docPr>'
            f'<a:graphic><a:graphicData uri="{PIC}"><pic:pic><pic:blipFill><a:blip r:embed="{relationship_id}"/>'
            f'</pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:{placement}></w:drawing></w:r>')


def reading_order(entry):
    return [value for block in entry['blocks'] for value in
            ([block['text']] if block['type'] == 'text' else [item['name'] for item in block['items']])]


def diagram_shape(geometry, *runs):
    label = ''.join('<w:r><w:t xml:space="preserve">' + escape(text) + '</w:t></w:r>' for text in runs)
    text_box = '<wps:txbx><w:txbxContent><w:p>' + label + '</w:p></w:txbxContent></wps:txbx>' if label else ''
    return (f'<wps:wsp><wps:cNvSpPr/><wps:spPr><a:prstGeom prst="{geometry}"><a:avLst/></a:prstGeom>'
            f'</wps:spPr>{text_box}<wps:bodyPr/></wps:wsp>')


def anchored_shapes(drawing_id, *shapes):
    grouped = len(shapes) > 1
    drawing = ('<wpg:wgp><wpg:cNvGrpSpPr/><wpg:grpSpPr/>' + ''.join(shapes) + '</wpg:wgp>'
               if grouped else shapes[0])
    return (f'<w:r><w:drawing><wp:anchor xmlns:wp="{WP}" xmlns:wps="{WPS}" xmlns:wpg="{WPG}">'
            '<wp:positionH relativeFrom="column"><wp:posOffset>0</wp:posOffset></wp:positionH>'
            '<wp:positionV relativeFrom="paragraph"><wp:posOffset>0</wp:posOffset></wp:positionV>'
            f'<wp:extent cx="1200000" cy="500000"/><wp:wrapNone/><wp:docPr id="{drawing_id}" name="Figure"/>'
            f'<a:graphic><a:graphicData uri="{WPG if grouped else WPS}">{drawing}</a:graphicData></a:graphic>'
            '</wp:anchor></w:drawing></w:r>')


class ImportTest(unittest.TestCase):
    def test_empty_pages_export_can_recover_charts_from_its_pdf(self):
        body = '<w:p/><w:sectPr/>'
        pending = self.convert(body, defer_diagrams=True)
        self.assertEqual((pending['entries'],pending['diagrams'],pending['stats']['entries']), ([],[],0))
        with self.assertRaisesRegex(ValueError, 'No editable'):
            self.convert(body)

    def test_chart_cached_data_and_poster_survive_in_document_order(self):
        chart = f'<w:r><w:drawing><wp:inline xmlns:wp="{WP}"><a:graphic><a:graphicData><c:chart xmlns:c="{C}" r:id="chart"/></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>'
        alternate = ('<mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006">'
                     '<mc:Choice Requires="c">'+chart+'</mc:Choice><mc:Fallback><w:r><w:pict>'
                     '<v:imagedata xmlns:v="urn:schemas-microsoft-com:vml" r:id="preview"/>'
                     '</w:pict></w:r></mc:Fallback></mc:AlternateContent>')
        body = '<w:p><w:r><w:t>Before.</w:t></w:r>'+alternate+'<w:r><w:t>After.</w:t></w:r></w:p>'
        xml = (f'<c:chartSpace xmlns:c="{C}" xmlns:a="{A}"><c:chart><c:title><c:tx><c:rich>'
               '<a:p><a:r><a:t>Harbor </a:t></a:r><a:r><a:t>traffic</a:t></a:r></a:p>'
               '</c:rich></c:tx></c:title><c:legend/><c:plotArea><c:barChart><c:barDir val="col"/>'
               '<c:grouping val="stacked"/><c:ser><c:tx><c:strRef><c:f>Sheet1!A1</c:f><c:strCache>'
               '<c:pt idx="0"><c:v>Ferries</c:v></c:pt></c:strCache></c:strRef></c:tx>'
               '<c:cat><c:strLit><c:pt idx="0"><c:v>Mon</c:v></c:pt><c:pt idx="2"><c:v>Wed</c:v></c:pt>'
               '</c:strLit></c:cat><c:val><c:numRef><c:numCache><c:ptCount val="4"/>'
               '<c:pt idx="2"><c:v>7.5</c:v></c:pt><c:pt idx="0"><c:v>0</c:v></c:pt>'
               '<c:pt idx="3"><c:v>#N/A</c:v></c:pt></c:numCache></c:numRef></c:val></c:ser>'
               '</c:barChart></c:plotArea></c:chart></c:chartSpace>')
        files = {'word/charts/one.xml':xml, 'word/media/poster.png':b'fixture'}
        rels = '<Relationship Id="chart" Target="charts/one.xml"/><Relationship Id="preview" Target="media/poster.png"/>'
        result = self.convert(body,files,rels,defer_diagrams=True)
        entry, = result['entries']
        first, block, last = entry['blocks']
        self.assertEqual((first['text'], block['type'], last['text']), ('Before.', 'chart', 'After.'))
        self.assertEqual((block['chartType'], block['title'], block['legend'], block['grouping']),
                         ('column', 'Harbor traffic', True, 'stacked'))
        series, = block['series']
        self.assertEqual((series['name'],series['labels'],series['values']), ('Ferries',['Mon','','Wed'],[0,None,7.5,None]))
        marker, = result['diagrams']
        self.assertEqual((marker['kind'], marker['entryId'], marker['blockIds'], marker['labels']),
                         ('chart',entry['id'],[block['id']],['Harbor traffic','Ferries']))
        self.assertEqual((marker['contextBefore'],marker['contextAfter']), ('Before.','After.'))
        self.assertEqual((result['stats']['charts'],result['stats']['photos']), (1,0))
        self.assertFalse(list(Path(self.temp.name).iterdir()))
        for target in ('charts/missing.xml','../../bad.xml','https://example.org/chart.xml'):
            with self.subTest(target=target):
                result = self.convert(body,files,rels.replace('charts/one.xml', target),defer_diagrams=True)
                blocks = result['entries'][0]['blocks']
                self.assertEqual([b['type'] for b in blocks],['text','media','text'])
                self.assertEqual((result['stats']['photos'],result['diagrams'][0]['blockId']), (1,blocks[1]['id']))
                self.assertEqual(len(list(Path(self.temp.name).iterdir())),1)
                self.assertTrue(any('no readable embedded data' in w for w in result['warnings']))
        result = self.convert(body,files,rels.replace('Id="chart"', 'Id="chart" TargetMode="External"'))
        self.assertEqual(result['entries'][0]['blocks'][1]['type'], 'media')

    def test_floating_combo_chart_and_uncached_chart_placeholder(self):
        drawing = (f'<w:r><w:drawing><wp:anchor xmlns:wp="{WP}"><a:graphic><a:graphicData>'
                   f'<c:chart xmlns:c="{C}" r:id="data"/></a:graphicData></a:graphic></wp:anchor></w:drawing></w:r>')
        body = '<w:p><w:r><w:t>The </w:t></w:r>'+drawing+'<w:r><w:t>tide rises.</w:t></w:r></w:p>'
        def literal(tag, value):
            return f'<c:{tag}><c:numLit><c:pt idx="0"><c:v>{value}</c:v></c:pt></c:numLit></c:{tag}>'
        xml = (f'<c:chartSpace xmlns:c="{C}"><c:chart><c:plotArea><c:bubbleChart><c:ser>'
               +literal('xVal','2')+literal('yVal','-3')+literal('bubbleSize','4')+'</c:ser></c:bubbleChart>'
               '<c:lineChart><c:ser>'+literal('val','8')+'</c:ser></c:lineChart></c:plotArea></c:chart></c:chartSpace>')
        files = {'word/charts/chart.xml':xml}
        rels = '<Relationship Id="data" Target="/word/charts/chart.xml"/>'
        result = self.convert(body,files,rels)
        text, chart, ending = result['entries'][0]['blocks']
        self.assertEqual((text['text'],chart['chartType'],ending['text']), ('The tide rises.','combo',''))
        bubble, line = chart['series']
        self.assertEqual((bubble['chartType'],bubble['xValues'],bubble['values'],bubble['bubbleSizes']),
                         ('bubble',[2],[-3],[4]))
        self.assertEqual((line['chartType'],line['values']), ('line',[8]))
        bad = xml.replace('idx="0"', 'idx="999999999"')
        result = self.convert(body,{'word/charts/chart.xml':bad},rels)
        chart = result['entries'][0]['blocks'][1]
        self.assertEqual((chart['type'],chart['series']), ('chart',[]))
        self.assertTrue(any('no readable embedded data' in w for w in result['warnings']))

    def test_embedded_chart_workbooks_require_imported_values_and_an_internal_reference(self):
        drawing = f'<w:p><w:r><w:drawing><c:chart xmlns:c="{C}" r:id="chart"/></w:drawing></w:r></w:p>'
        rels = '<Relationship Id="chart" Target="charts/one.xml"/>'
        chart = (f'<c:chartSpace xmlns:c="{C}" xmlns:r="{R}"><c:chart><c:plotArea><c:lineChart>'
                 '<c:ser><c:val><c:numRef><c:numCache><c:pt idx="0"><c:v>0</c:v></c:pt></c:numCache>'
                 '</c:numRef></c:val></c:ser></c:lineChart></c:plotArea></c:chart>'
                 '<c:externalData r:id="data"/></c:chartSpace>')
        link = f'<Relationship Id="data" Type="{R}/package" Target="../embeddings/Private%20sheet.XLSX"/>'

        def convert(xml=chart, relationship=link, extra=None):
            files = {'word/charts/one.xml': xml, 'word/embeddings/Private sheet.XLSX': b'workbook',
                     'word/charts/_rels/one.xml.rels': REL + relationship + '</Relationships>'}
            return self.convert(p('2026-04-07') + drawing * 2, {**files, **(extra or {})}, rels)

        result = convert()
        self.assertEqual(result['coverage'], {'chartWorkbooks': 1})
        self.assertEqual(result['entries'][0]['blocks'][0]['series'][0]['values'], [0])
        self.assertEqual(result['warnings'], [])
        self.assertEqual(result['limitations'], [
            'Imported the available chart values. The original Excel workbook was left out.'])
        self.assertNotIn('Private', str(result))
        result = convert(extra={'word/embeddings/Other.xlsx': b'unrelated'})
        self.assertEqual(result['coverage'], {'chartWorkbooks': 1, 'unlinkedParts': 1})
        self.assertIn('1 XLSX', str(result['warnings']))

        for xml, relationship in (
            (chart.replace('<c:v>0</c:v>', ''), link),
            (chart.replace('<c:externalData r:id="data"/>', ''), link),
            (chart.replace('r:id=', 'id='), link),
            (chart, link.replace('Id="data"', 'Id="other"')),
            (chart, link.replace(R, 'https://example.org')),
            (chart, link.replace('/package', '/image')),
            (chart, link.replace('Target=', 'TargetMode="External" Target=')),
            (chart, link + link),
            (chart, '<broken'),
        ):
            with self.subTest(xml=xml, relationship=relationship):
                result = convert(xml, relationship)
                self.assertNotIn('chartWorkbooks', result['coverage'])
                self.assertIn('1 XLSX', str(result['warnings']))

    def directory_export(self, target='media/sunset.png'):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(temp.name) / 'Export.docx'
        (root / 'word/_rels').mkdir(parents=True)
        (root / 'word/media').mkdir()
        destination = Path(temp.name) / 'attachments'
        destination.mkdir()
        photo = '<w:p><w:r><w:drawing><a:blip r:embed="pic"/></w:drawing></w:r></w:p>'
        body = p('Tides (Tuesday, February 3rd, 2026, at 9:15 PM):') + p('Dusk at the inlet') + photo
        (root / 'word/document.xml').write_text(
            '<w:document xmlns:w="%s" xmlns:a="%s" xmlns:r="%s"><w:body>%s</w:body></w:document>' %
            (W, A, R, body))
        (root / 'word/_rels/document.xml.rels').write_text(
            REL + '<Relationship Id="pic" Target="%s"/></Relationships>' % target)
        (root / 'word/media/sunset.png').write_bytes(b'sample PNG fixture')
        return root, destination

    def test_expanded_word_export_with_image(self):
        root, destination = self.directory_export()
        with open_word_package(root) as archive:
            result = Importer(archive, destination, 'Tides').run()
        entry, = result['entries']
        self.assertEqual((entry['title'], entry['writtenAt']), ('Tides', '2026-02-03T21:15'))
        self.assertEqual(entry['blocks'][0]['text'], 'Dusk at the inlet')
        photo, = entry['blocks'][1]['items']
        self.assertEqual((destination / Path(photo['src']).name).read_bytes(), (root / 'word/media/sunset.png').read_bytes())
        self.assertEqual(result['stats']['photos'], 1)

    def test_expanded_word_export_rejects_symlinks_and_outside_relationships(self):
        root, destination = self.directory_export('../../outside.png')
        other = root.parent / 'outside.png'
        other.write_bytes(b'separate file')
        with open_word_package(root) as archive:
            result = Importer(archive, destination, 'Tides').run()
        self.assertEqual(result['stats']['photos'], 0)
        self.assertEqual(list(destination.iterdir()), [])
        (root / 'word/media/link.png').symlink_to(other)
        with self.assertRaisesRegex(ValueError, 'symbolic link'):
            with open_word_package(root):
                pass

    def test_expanded_word_export_observes_xml_and_attachment_limits(self):
        root, destination = self.directory_export()
        with (root / 'word/media/sunset.png').open('wb') as image:
            image.truncate(512*MB + 1)
        with self.assertRaisesRegex(ValueError, 'media limit'), open_word_package(root) as archive:
            Importer(archive, destination, 'Tides').run()
        with (root / 'word/document.xml').open('wb') as body:
            body.truncate(32*MB + 1)
        with self.assertRaisesRegex(ValueError, 'metadata'), open_word_package(root) as archive:
            Importer(archive, destination, 'Tides').run()
        self.assertEqual(list(destination.iterdir()), [])

    def test_compound_office_export_explains_how_to_import_a_copy(self):
        with tempfile.TemporaryDirectory() as temp:
            source = Path(temp) / 'Export.docx'
            content = COMPOUND_FILE + bytes(64)
            source.write_bytes(content)
            with self.assertRaisesRegex(ValueError, r'separate Word .* without a password'):
                with open_word_package(source):
                    pass
            self.assertEqual(source.read_bytes(), content)

    def convert(self, body, files=None, relationships='', staging=None, **options):
        archive = io.BytesIO()
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        with zipfile.ZipFile(archive, 'w') as z:
            z.writestr('word/document.xml', '<w:document xmlns:w="%s" xmlns:r="%s" xmlns:a="%s"><w:body>%s</w:body></w:document>' % (W, R, A, body))
            z.writestr('word/_rels/document.xml.rels', REL + relationships + '</Relationships>')
            for name, data in (files or {}).items():
                z.writestr(name, data)
        if staging is None:
            staging = Path(self.temp.name)
            if options.get('pages_media_directory') is not None:
                staging = staging / 'attachments'
        staging.mkdir(exist_ok=True)
        with zipfile.ZipFile(archive) as z:
            return Importer(z, staging, 'Old Journal', **options).run()

    def test_pages_cli_loads_only_the_bundled_geometry_reader_from_isolated_python(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            script = root / 'importer.py'
            script.write_bytes((Path(__file__).resolve().parents[1] / 'importer.py').read_bytes())
            reader = root / 'pages_geometry.py'
            scratch = root / 'scratch'
            folder = scratch / 'Export.docx'
            folder.mkdir(parents=True)
            source = folder / 'Document.docx'
            with zipfile.ZipFile(source, 'w') as package:
                package.writestr('word/document.xml', f'<w:document xmlns:w="{W}"><w:body>'
                                 + p('2026-04-07') + p('Fixture') + '</w:body></w:document>')
            (scratch / 'Selected.pages').write_bytes(b'placeholder')
            (folder / 'pages_geometry.py').write_text('raise SystemExit(1)')
            expected = [{'page':1,'kind':'drawing','bounds':[10,20,30,40]}]
            reader.write_text("def read_geometry(path):\n"
                              "    assert path.name == 'Selected.pages' and path.read_bytes() == b'placeholder'\n"
                              f"    return {expected!r}\n")
            def run(*flags):
                result = json.loads(subprocess.check_output(
                    [sys.executable, '-I', str(script), str(source), str(scratch / 'attachments'), *flags], cwd=folder))
                self.assertEqual(reading_order(result['entries'][0]), ['Fixture'])
                self.assertNotIn('sourceGeometry', json.dumps(result['entries']))
                return result

            flags = ('--preserve-diagrams', '--pages-export-media')
            self.assertEqual(run(*flags)['sourceGeometry'], [])
            (scratch / 'diagrams.pdf').write_bytes(b'PDF placeholder')
            self.assertEqual(run(*flags)['sourceGeometry'], expected)
            self.assertNotIn('sourceGeometry', run('--preserve-diagrams'))
            reader.write_text("def read_geometry(path): raise ValueError('Unreadable')")
            self.assertEqual(run(*flags)['sourceGeometry'], [])
            reader.unlink()
            self.assertEqual(run(*flags)['sourceGeometry'], [])
            reader.symlink_to(folder / 'pages_geometry.py')
            self.assertEqual(run(*flags)['sourceGeometry'], [])

    def test_pages_export_recovers_only_distinct_sibling_clips_without_guessing_placement(self):
        with tempfile.TemporaryDirectory() as root:
            folder = Path(root) / 'Export.docx'
            folder.mkdir()
            word = folder / 'Document.docx'
            before = p('2026-04-07') + p('Before clip') + '<w:p><w:r><w:drawing><a:videoFile r:link="clip"/></w:drawing></w:r></w:p>'
            with zipfile.ZipFile(word, 'w') as package:
                package.writestr('word/document.xml',
                                 f'<w:document xmlns:w="{W}" xmlns:a="{A}" xmlns:r="{R}"><w:body>'
                                 + before + p('After clip') + '</w:body></w:document>')
                package.writestr('word/_rels/document.xml.rels', REL + '<Relationship Id="clip" Target="media/body.mov"/></Relationships>')
                package.writestr('word/media/body.mov', b'embedded clip')
            (folder / 'duplicate.mp4').write_bytes(b'embedded clip')
            (folder / 'movie.MOV').write_bytes(b'separate movie')
            (folder / 'sound.m4a').write_bytes(b'separate recording')
            (folder / 'sound-copy.aac').write_bytes(b'separate recording')
            (folder / 'poster.jpg').write_bytes(b'poster')
            (folder / 'old-recording.caf').write_bytes(b'unsupported')
            (folder / '.thumbnail.mp4').write_bytes(b'hidden')
            (folder / 'shortcut.mp4').symlink_to(folder / '.thumbnail.mp4')
            (folder / 'nested').mkdir()
            (folder / 'nested' / 'other.mov').write_bytes(b'nested')
            for pages in (False, True):
                output = Path(root) / ('pages-attachments' if pages else 'word-attachments')
                command = [sys.executable, '-I', str(Path(__file__).resolve().parents[1] / 'importer.py'),
                           str(word), str(output)]
                if pages:
                    command += ['--preserve-diagrams', '--pages-export-media']
                result = json.loads(subprocess.check_output(command))
                first = result['entries'][0]
                self.assertEqual(reading_order(first), ['Before clip', 'body.mov', 'After clip'])
                self.assertEqual(result['stats']['entries'], 2 if pages else 1)
                self.assertEqual(result['stats']['videos'], 2 if pages else 1)
                self.assertEqual(result['stats']['audio'], 1 if pages else 0)
                if pages:
                    recovered = result['entries'][1]
                    self.assertEqual((recovered['title'], recovered['date']), ('Recovered media', ''))
                    items = [b['items'][0] for b in recovered['blocks'] if b['type'] == 'media']
                    self.assertEqual([(i['type'], (output / Path(i['src']).name).read_bytes()) for i in items],
                                     [('video', b'separate movie'), ('audio', b'separate recording')])
                    self.assertEqual(result['coverage']['recoveredMedia'], 2)
                    self.assertEqual(result['coverage']['unsupportedClips'], 1)
                    self.assertTrue(any('original positions' in note for note in result['warnings']))
                self.assertEqual(len(list(output.iterdir())), 3 if pages else 1)

    def test_pages_resolves_exact_sibling_relationships_in_reading_order(self):
        with tempfile.TemporaryDirectory() as root:
            folder = Path(root)
            (folder / 'Evening walk.MOV').write_bytes(b'movie')
            (folder / 'voice.m4a').write_bytes(b'sound')
            movie = '<w:p><w:r><w:drawing><a:videoFile r:link="film"/></w:drawing></w:r></w:p>'
            sound = '<w:p><w:r><w:drawing><a:audioFile r:link="sound"/></w:drawing></w:r></w:p>'
            rels = ('<Relationship Id="film" Target="Evening%20walk.MOV" TargetMode="External"/>'
                    '<Relationship Id="sound" Target="media/voice.m4a"/>')
            body = p('2026-04-07') + p('Before') + movie + p('After') + p('2026-04-08') + sound + movie
            result = self.convert(body, relationships=rels, pages_media_directory=folder)
            first, second = result['entries']
            self.assertEqual(reading_order(first), ['Before', 'Evening walk.MOV', 'After'])
            self.assertEqual(reading_order(second), ['voice.m4a', 'Evening walk.MOV', ''])
            self.assertEqual(result['coverage'], {})
            self.assertEqual(len(list((Path(self.temp.name) / 'attachments').iterdir())), 2)
            word = self.convert(body, relationships=rels)
            self.assertEqual(word['stats']['videos'], 0)
            self.assertEqual(word['coverage']['externalMedia'], 2)

    def test_pages_recognizes_the_full_clip_name_on_a_single_poster(self):
        with tempfile.TemporaryDirectory() as root:
            folder = Path(root)
            (folder / 'River.MOV').write_bytes(b'movie')
            poster = picture_run('inline', 'pic', 1)
            rels = '<Relationship Id="pic" Target="media/river.jpg"/>'
            for drawing in (poster.replace('Fixture 1', 'River.MOV'),
                            picture_run('inline', 'pic', 1, 'clip'),
                            f'<w:r><w:drawing><wp:inline xmlns:wp="{WP}"><wp:docPr id="1" name="River.MOV"/>'
                            '</wp:inline></w:drawing></w:r>',
                            '<w:hyperlink r:id="clip">' + poster.replace('Fixture 1', 'River.MOV') + '</w:hyperlink>',
                            '<w:hyperlink r:id="clip">' + poster + '</w:hyperlink>'):
                body = p('2026-04-07') + p('Before') + '<w:p>' + drawing + '</w:p>' + p('After')
                result = self.convert(body, {'word/media/river.jpg': b'poster'},
                                      rels + '<Relationship Id="clip" Target="River.MOV" TargetMode="External"/>',
                                      pages_media_directory=folder)
                self.assertEqual(reading_order(result['entries'][0]), ['Before', 'River.MOV', 'After'])
                self.assertEqual(result['stats']['photos'], 0)
                self.assertEqual(result['stats']['videos'], 1)
                self.assertNotIn('recoveredMedia', result['coverage'])
                self.assertNotIn('plainLinks', result['coverage'])
                self.assertNotIn('emptyDrawings', result['coverage'])

    def test_pages_embedded_movie_wins_and_conflicting_poster_names_do_not_replace_images(self):
        with tempfile.TemporaryDirectory() as root:
            folder = Path(root)
            (folder / 'River.MOV').write_bytes(b'sidecar')
            (folder / 'Trail.MOV').write_bytes(b'other')
            poster = picture_run('inline', 'pic', 1, 'clip').replace('Fixture 1', 'Trail.MOV')
            movie = '<w:p><w:r><w:drawing><a:videoFile r:link="film"/></w:drawing></w:r></w:p>'
            body = p('2026-04-07') + '<w:p>' + poster + '</w:p>' + movie + p('After')
            rels = ('<Relationship Id="pic" Target="media/image.jpg"/>'
                    '<Relationship Id="film" Target="media/River.MOV"/>'
                    '<Relationship Id="clip" Target="River.MOV" TargetMode="External"/>')
            files = {'word/media/River.MOV': b'embedded', 'word/media/image.jpg': b'photo'}
            result = self.convert(body, files, rels, pages_media_directory=folder)
            first, recovered = result['entries']
            self.assertEqual(reading_order(first), ['image.jpg', 'River.MOV', 'After'])
            movie_src = first['blocks'][1]['items'][0]['src']
            self.assertEqual((Path(self.temp.name) / 'attachments' / Path(movie_src).name).read_bytes(), b'embedded')
            self.assertEqual(reading_order(recovered), ['River.MOV', 'Trail.MOV', ''])

    def test_pages_retains_unmatched_clip_without_guessing_from_a_stem_or_path(self):
        with tempfile.TemporaryDirectory() as root:
            folder = Path(root)
            (folder / 'River.MOV').write_bytes(b'movie')
            poster = picture_run('inline', 'pic', 1).replace('Fixture 1', 'River.jpg')
            movie = '<w:p><w:r><w:drawing><a:videoFile r:link="film"/></w:drawing></w:r></w:p>'
            body = p('2026-04-07') + '<w:p>' + poster + '</w:p>' + movie + p('After')
            for target in ('https://example.org/River.MOV', 'file:///private/River.MOV',
                           '../../River.MOV', 'other/River.MOV', 'other.MOV'):
                with self.subTest(target=target):
                    rels = ('<Relationship Id="pic" Target="media/River.jpg"/>'
                            f'<Relationship Id="film" Target="{target}" TargetMode="External"/>')
                    result = self.convert(body, {'word/media/River.jpg': b'photo'}, rels, pages_media_directory=folder)
                    first, recovered = result['entries']
                    self.assertEqual(reading_order(first), ['River.jpg', '', 'After'])
                    self.assertEqual(reading_order(recovered), ['River.MOV', ''])
                    self.assertEqual(result['coverage']['emptyDrawings'], 1)

    def test_media_only_pages_export_does_not_invent_a_date(self):
        with tempfile.TemporaryDirectory() as root:
            directory = Path(root)
            (directory / 'recording.m4a').write_bytes(b'synthetic recording')
            result = self.convert('<w:p/>', defer_diagrams=True, pages_media_directory=directory)
            self.assertEqual([(e['title'], e['date']) for e in result['entries']], [('Recovered media', '')])
            self.assertFalse(any('dated today' in warning for warning in result['warnings']))

    def test_pages_body_comparison_follows_word_flow_and_normalizes_without_logging_text(self):
        with tempfile.TemporaryDirectory() as root:
            directory = Path(root)
            native = directory / 'pages-body.utf8'
            staging = directory / 'attachments'
            body = (p('2026-04-07') + '<w:p><w:r><w:t>Cafe</w:t></w:r><w:r><w:t>\u0301</w:t>'
                    '<w:t> now</w:t><w:noBreakHyphen/><w:t>then.</w:t></w:r>'
                    '<w:del><w:r><w:t>Removed</w:t></w:r></w:del>'
                    '<w:r><w:drawing><a:t>Drawing label</a:t></w:drawing></w:r></w:p>'
                    '<w:tbl><w:tr><w:tc>' + p('Cell text') + '</w:tc></w:tr></w:tbl>'
                    '<mc:AlternateContent xmlns:mc="urn:compat"><mc:Choice>' + p('Shown')
                    + '</mc:Choice><mc:Fallback>' + p('Hidden') + '</mc:Fallback></mc:AlternateContent>'
                    '<w:p>' + field_marker('begin') + field_instruction('INSTRUCTION') + field_marker('separate')
                    + '<w:r><w:t>Result</w:t></w:r>' + field_marker('end') + '</w:p>')
            options = {'pages_media_directory': directory, 'staging': staging}
            native.write_text('2026-04-07\nCafé\u00a0now‑then.\ufffc\r\nShown\tResult', encoding='utf-8')
            result = self.convert(body, {'word/header1.xml': p('Header')}, **options)
            self.assertEqual(result['stats']['pagesBodyMatched'], 1)
            self.assertFalse(any('body text' in note for note in result['limitations']))
            native.write_text('2026-04-07 Café now‑then. Shown Secret', encoding='utf-8')
            result = self.convert(body, **options)
            self.assertNotIn('pagesBodyMatched', result['stats'])
            mismatch, = [note for note in result['limitations'] if 'body text differs' in note]
            self.assertIn('Keep the original Pages document', mismatch)
            self.assertNotIn('Secret', mismatch)
            self.assertNotIn('Result', mismatch)
            self.assertNotIn('body text differs', str(self.convert(body, staging=staging)['limitations']))

    def test_pages_body_missing_invalid_and_oversized_sources_are_unverified(self):
        with tempfile.TemporaryDirectory() as root:
            directory = Path(root)
            source = directory / 'pages-body.utf8'
            for state in ('missing', 'invalid', 'large', 'symlink'):
                with self.subTest(state=state):
                    if state == 'invalid':
                        source.write_bytes(b'\xff')
                    elif state == 'large':
                        with source.open('wb') as stream:
                            stream.truncate(32 * MB + 1)
                    elif state == 'symlink':
                        source.unlink()
                        source.symlink_to(directory / 'no-file')
                    result = self.convert(p('2026-04-07') + p('Body'), staging=directory / 'attachments',
                                          pages_media_directory=directory)
                    self.assertNotIn('pagesBodyMatched', result['stats'])
                    self.assertIn('Pages body text could not be verified against the Word export.', result['limitations'])

    def test_coverage_reports_unknown_structures_and_unread_text_without_source_details(self):
        tag = 'privateExtensionName'
        body = (p('2026-04-07') + f'<w:{tag}>' + p('Visible fixture') + f'</w:{tag}>'
                + f'<w:tbl><w:{tag}><w:tr><w:tc>' + p('Unread fixture')
                + f'</w:tc></w:tr></w:{tag}></w:tbl>'
                + '<w:p><w:r><w:rPr><w:u/><w:strike/></w:rPr><w:t>Styled fixture</w:t>'
                '<w:sym w:font="PrivateFont" w:char="F099"/><w:sym w:char="F099"/></w:r></w:p>'
                '<w:del>' + p('Deleted fixture') + '</w:del><w:altChunk r:id="privateId"/>')
        result = self.convert(body)
        self.assertEqual(result['coverage'], {'unknownElements': 2, 'unreadText': 1, 'textFormatting': 1,
                                              'symbols': 2, 'excludedRevisions': 1, 'subdocuments': 1})
        self.assertEqual([b['text'] for b in result['entries'][0]['blocks']], ['Visible fixture', 'Styled fixture'])
        self.assertEqual(len(result['warnings']), 4)
        self.assertEqual(len(result['limitations']), 2)
        for private in [tag, 'fixture', 'PrivateFont', 'privateId']:
            self.assertNotIn(private, str([result[k] for k in ('warnings', 'coverage', 'limitations')]))

    def test_coverage_uses_only_the_selected_branch_and_excludes_metadata(self):
        body = (p('2026-04-07') + '<w:sdt><w:sdtPr><w:alias w:val="private"/></w:sdtPr>'
                '<w:sdtContent><mc:AlternateContent xmlns:mc="urn:compat"><mc:Choice>'
                + p('First fixture') + '</mc:Choice><mc:Fallback><w:unknown>'
                + p('Unused fixture') + '</w:unknown></mc:Fallback></mc:AlternateContent>'
                '</w:sdtContent></w:sdt><w:sectPr><w:pgSz/></w:sectPr>')
        result = self.convert(body)
        self.assertEqual(result['coverage'], {})
        self.assertEqual(result['warnings'], [])
        self.assertEqual(result['limitations'], [])
        self.assertEqual(result['entries'][0]['blocks'][0]['text'], 'First fixture')

    def test_formatting_ignores_metadata_defaults_and_nontext_runs(self):
        body = (p('2026-04-07') + '<w:p><w:pPr><w:sectPr/><w:rPr><w:sz w:val="22"/></w:rPr>'
                '<w:ind w:left="0"/><w:jc w:val="left"/><w:spacing w:after="0" w:line="240" w:lineRule="auto"/>'
                '</w:pPr><w:r><w:rPr><w:rFonts w:ascii="PrivateFont"/></w:rPr><w:fldChar w:fldCharType="begin"/></w:r>'
                '<w:r><w:rPr><w:lang w:val="en-US"/><w:color w:val="auto"/><w:strike w:val="off"/>'
                '<w:u w:val="none"/><w:spacing w:val="0"/><w:shd w:fill="auto"/><w:b/></w:rPr>'
                '<w:t>Words</w:t></w:r></w:p>')
        result = self.convert(body)
        self.assertEqual(result['coverage'], {})
        self.assertEqual(result['limitations'], [])
        self.assertEqual(result['entries'][0]['blocks'][0]['runs'], [{'text':'Words', 'bold':True}])

    def test_formatting_reports_visible_differences_once_per_run_or_paragraph(self):
        body = (p('2026-04-07') + '<w:p><w:pPr><w:jc w:val="center"/><w:spacing w:after="80"/>'
                '<w:ind w:left="240"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="PrivateFont"/>'
                '<w:color w:val="ED1234"/><w:u/><w:privateProperty/></w:rPr><w:t>Words</w:t></w:r>'
                '<w:r><w:rPr><w:shd w:val="pct25" w:fill="ED1234"/></w:rPr><w:t>More</w:t></w:r></w:p>')
        result = self.convert(body)
        self.assertEqual(result['coverage'], {'textFormatting': 2, 'paragraphFormatting': 1})
        self.assertEqual(len(result['limitations']), 2)
        details = ' '.join(result['limitations'])
        for feature in ('font', 'color', 'underline', 'shading', 'alignment', 'spacing', 'indentation'):
            self.assertIn(feature, details)
        for source in ('PrivateFont', 'ED1234', 'privateProperty', 'Words'):
            self.assertNotIn(source, details)

    def test_blank_story_parts_and_note_separators_are_not_omissions(self):
        files = {'word/header1.xml': f'<w:hdr xmlns:w="{W}"><w:p><w:pPr><w:pStyle w:val="Header"/>'
                                     '</w:pPr><w:r><w:t>   </w:t></w:r></w:p></w:hdr>',
                 'word/footer1.xml': f'<w:ftr xmlns:w="{W}"><w:p/></w:ftr>',
                 'word/comments.xml': f'<w:comments xmlns:w="{W}"/>',
                 'word/footnotes.xml': f'<w:footnotes xmlns:w="{W}"><w:footnote w:type="separator">'
                                       '<w:p><w:r><w:separator/></w:r></w:p></w:footnote></w:footnotes>'}
        result = self.convert(p('2026-04-07') + p('Body'), files)
        self.assertEqual(result['coverage'], {})
        self.assertEqual(result['warnings'], [])

    def test_story_parts_with_text_fields_objects_or_unknown_content_still_warn(self):
        files = {'word/custom.xml': f'<w:hdr xmlns:w="{W}"><w:p><w:r><w:drawing/></w:r></w:p></w:hdr>',
                 'word/header1.xml': f'<w:hdr xmlns:w="{W}"><w:extension/></w:hdr>',
                 'word/footer1.xml': f'<w:ftr xmlns:w="{W}"><w:p><w:fldSimple w:instr="PAGE"/></w:p></w:ftr>',
                 'word/comments.xml': f'<w:comments xmlns:w="{W}"><w:comment>{p("Private comment")}'
                                      f'</w:comment><w:comment>{p("Another")}</w:comment></w:comments>',
                 'word/endnotes.xml': f'<w:endnotes xmlns:w="{W}"><w:endnote>{p("Private note")}</w:endnote></w:endnotes>'}
        rels = f'<Relationship Id="head" Type="{R}/header" Target="custom.xml"/>'
        result = self.convert(p('2026-04-07') + p('Body'), files, rels)
        self.assertEqual(result['coverage'], {'headers': 2, 'footers': 1, 'comments': 1, 'endnotes': 1})
        self.assertEqual(len(result['warnings']), 4)
        self.assertNotIn('Private', str(result))

    def test_package_counts_excluded_parts_and_media_references_separately(self):
        files = {'word/custom-header.xml': 'unread', 'word/header2.xml': 'unread', 'word/comments.xml': 'unread',
                 'word/media/private.name': b'fixture', 'word/media/': b''}
        rels = f'<Relationship Id="head" Type="{R}/header" Target="custom-header.xml"/>'
        missing = '<w:p><w:r><w:drawing><a:blip r:embed="lost"/></w:drawing></w:r></w:p>'
        result = self.convert(p('2026-04-07') + p('Words') + 2 * missing, files, rels)
        self.assertEqual(result['coverage'], {'headers': 2, 'comments': 1, 'unlinkedParts': 1,
                                              'unresolvedMedia': 2, 'emptyDrawings': 2})
        self.assertNotIn('private.name', str(result['warnings']))

    def test_unused_media_distinguishes_duplicates_and_describes_only_known_types(self):
        body = p('2026-04-07') + '<w:p><w:r><w:drawing><a:blip r:embed="photo"/></w:drawing></w:r></w:p>'
        rels = '<Relationship Id="photo" Target="media/body.png"/>'
        files = {'word/media/body.png': b'photo', 'word/media/copy.PNG': b'photo',
                 'word/media/Private.JPG': b'other', 'word/media/Secret.privateExt': b'test',
                 'word/embeddings/Secret.xlsx': b'table'}
        result = self.convert(body, files, rels)
        self.assertEqual(result['coverage'], {'duplicateParts': 1, 'unlinkedParts': 3})
        self.assertEqual(result['stats']['photos'], 1)
        self.assertIn('JPG', str(result['warnings']))
        self.assertIn('XLSX', str(result['warnings']))
        self.assertIn('other media', str(result['warnings']))
        self.assertNotIn('Private', str(result))
        self.assertNotIn('Secret', str(result))
        self.assertNotIn('privateExt', str(result))

    def test_duplicate_media_alone_has_no_missing_file_warning(self):
        body = p('2026-04-07') + '<w:p><w:r><w:drawing><a:blip r:embed="photo"/></w:drawing></w:r></w:p>'
        rels = '<Relationship Id="photo" Target="media/body.png"/>'
        files = {'word/media/body.png': b'photo', 'word/media/copy.png': b'photo'}
        result = self.convert(body, files, rels)
        self.assertEqual(result['coverage'], {'duplicateParts': 1})
        self.assertEqual(result['warnings'], [])
        self.assertIn('identical', str(result['limitations']))

    def test_unused_copy_of_a_replaced_video_poster_is_not_an_imported_attachment(self):
        body = (p('2026-04-07') + '<w:p><w:r><w:drawing><a:blip r:embed="poster"/>'
                '<a:videoFile r:link="clip"/></w:drawing></w:r></w:p>')
        rels = ('<Relationship Id="poster" Target="media/poster.png"/>'
                '<Relationship Id="clip" Target="media/movie.mov"/>')
        files = {'word/media/poster.png': b'photo', 'word/media/movie.mov': b'video',
                 'word/media/copy.png': b'photo'}
        result = self.convert(body, files, rels)
        self.assertEqual(result['coverage'], {'unlinkedParts': 1})
        self.assertIn('PNG', str(result['warnings']))

    def test_only_referenced_internal_story_media_is_accounted_for(self):
        files = {'word/parts/banner.xml': f'<w:hdr xmlns:w="{W}" xmlns:a="{A}" xmlns:r="{R}">'
                                         '<w:p><w:r><w:drawing><a:blip r:embed="logo"/><a:blip r:link="external"/>'
                                         '</w:drawing></w:r></w:p></w:hdr>',
                 'word/parts/_rels/banner.xml.rels': REL +
                     '<Relationship Id="logo" Target="../media/Private%20logo.png"/>'
                     '<Relationship Id="external" TargetMode="External" Target="../media/external.png"/>'
                     '<Relationship Id="unused" Target="../media/unused.png"/></Relationships>',
                 'word/media/Private logo.png': b'header', 'word/media/external.png': b'external',
                 'word/media/unused.png': b'other'}
        rels = f'<Relationship Id="head" Type="{R}/header" Target="parts/banner.xml"/>'
        result = self.convert(p('2026-04-07') + p('Body'), files, rels)
        self.assertEqual(result['coverage'], {'headers': 1, 'storyMedia': 1, 'unlinkedParts': 2})
        self.assertNotIn('Private', str(result))

    def test_reports_unmapped_ranges_and_ignores_internal_word_bookmarks(self):
        body = (p('2026-04-07') + '<w:bookmarkStart w:id="1" w:name="_Internal"/>'
                '<w:bookmarkStart w:id="2" w:name="Private"/><w:p><w:r><w:rPr>'
                '<w:highlight w:val="yellow"/></w:rPr><w:t>   </w:t></w:r></w:p>')
        result = self.convert(body)
        self.assertEqual(result['coverage'], {'unclosedBookmarks': 1, 'unmappedRanges': 1})

    def test_splits_and_preserves_inline_media(self):
        photo = '<w:r><w:drawing><a:blip r:embed="rId1"/></w:drawing></w:r>'
        body = p('Prelude') + p('Monday, November 30, 2026 — Home') + '<w:p><w:r><w:t>Before</w:t></w:r>' + photo + '<w:r><w:t>After</w:t></w:r></w:p>' + p('2026-12-01') + p('https://music.amazon.com/test')
        result = self.convert(body, {'word/media/a.jpg':b'fixture-JPEG'}, '<Relationship Id="rId1" Target="media/a.jpg"/>')
        first, second, third = result['entries']
        self.assertEqual(first['blocks'][0]['text'], 'Prelude')
        self.assertEqual((second['title'], third['date']), ('Home', '2026-12-01'))
        before, image, after = second['blocks']
        self.assertEqual((before['text'], after['text']), ('Before', 'After'))
        attachment = image['items'][0]
        self.assertEqual((Path(self.temp.name)/Path(attachment['src']).name).read_bytes(), b'fixture-JPEG')
        self.assertEqual(third['blocks'][0]['type'], 'song')
        self.assertTrue(all(e['blocks'][-1]['type']=='text' for e in result['entries']))
        self.assertEqual(result['stats']['photos'], 1)

    def test_saved_highlights_span_formatting_runs_and_use_editor_offsets(self):
        body = ('<w:p><w:r><w:t>🌊 </w:t></w:r>'
                '<w:r><w:rPr><w:highlight w:val="yellow"/></w:rPr><w:t>Sea </w:t></w:r>'
                '<w:r><w:rPr><w:b/><w:highlight w:val="yellow"/></w:rPr><w:t>🪸</w:t></w:r>'
                '<w:r><w:rPr><w:highlight w:val="none"/></w:rPr><w:t> and </w:t></w:r>'
                '<w:r><w:rPr><w:shd w:val="clear" w:fill="FBE29A"/></w:rPr><w:t>sand</w:t></w:r>'
                '<w:r><w:rPr><w:shd w:val="clear" w:fill="auto"/></w:rPr><w:t>.</w:t></w:r></w:p>')
        entry, = self.convert(body)['entries']
        block, = entry['blocks']
        self.assertEqual(block['text'], '🌊 Sea 🪸 and sand.')
        self.assertEqual(''.join(r['text'] for r in block['runs'] if r.get('bold')), '🪸')
        marks = entry['bookmarks']
        self.assertEqual(len(marks), 1)
        self.assertCountEqual([m['segments'] for m in marks], [
            [{'fieldId': block['id'], 'start': 3, 'end': 9, 'raw': 'Sea 🪸'}],
        ])
        self.assertEqual([r for r in block['runs'] if r.get('highlightColor')], [
            {'text':'sand','highlightColor':'#FBE29A'}])

    def test_named_bookmark_spans_blocks_but_word_navigation_marker_is_ignored(self):
        body = ('<w:p><w:r><w:t>Before. </w:t></w:r><w:bookmarkStart w:id="1" w:name="Harbor"/>'
                '<w:r><w:t>Low tide.</w:t></w:r></w:p>'
                '<w:p><w:r><w:t>Rock pools.</w:t></w:r><w:bookmarkEnd w:id="1"/>'
                '<w:bookmarkStart w:id="2" w:name="_GoBack"/><w:bookmarkEnd w:id="2"/>'
                '<w:r><w:t> After.</w:t></w:r></w:p>')
        entry, = self.convert(body)['entries']
        first, second = entry['blocks']
        mark, = entry['bookmarks']
        self.assertEqual(mark['segments'], [
            {'fieldId': first['id'], 'start': 8, 'end': 17, 'raw': 'Low tide.'},
            {'fieldId': second['id'], 'start': 0, 'end': 11, 'raw': 'Rock pools.'},
        ])

    def test_promoted_title_and_body_keep_their_highlight_ranges(self):
        body = (p('4/16/2021:') + '<w:p><w:r><w:rPr><w:highlight w:val="yellow"/></w:rPr>'
                '<w:t>Harbor Walk:</w:t></w:r><w:r><w:rPr><w:highlight w:val="cyan"/></w:rPr>'
                '<w:t> Low tide</w:t></w:r><w:r><w:t> today.</w:t></w:r></w:p>')
        entry, = self.convert(body)['entries']
        block, = entry['blocks']
        self.assertEqual((entry['title'], block['text']), ('Harbor Walk', 'Low tide today.'))
        self.assertCountEqual([m['segments'] for m in entry['bookmarks']], [
            [{'fieldId': 'title', 'start': 0, 'end': 11, 'raw': 'Harbor Walk'}],
        ])
        self.assertEqual(block['runs'][0], {'text':'Low tide', 'highlightColor':'#00FFFF'})

    def test_nondefault_color_stays_local_with_an_overlapping_named_bookmark(self):
        body = (p('2026-01-04') + '<w:p><w:r><w:rPr><w:highlight w:val="darkBlue"/></w:rPr>'
                '<w:t>Harbor</w:t></w:r><w:r><w:t> Walk:</w:t></w:r></w:p>'
                '<w:p><w:r><w:rPr><w:highlight w:val="green"/></w:rPr><w:t>Before </w:t></w:r>'
                '<w:bookmarkStart w:name="Named" w:id="1"/><w:r><w:rPr><w:shd w:fill="00ff00"/></w:rPr>'
                '<w:t>inside</w:t></w:r><w:bookmarkEnd w:id="1"/>'
                '<w:r><w:rPr><w:shd w:fill="ffff00"/></w:rPr><w:t> and yellow</w:t></w:r>'
                '<w:r><w:rPr><w:highlight w:val="not-a-color"/></w:rPr><w:t>.</w:t></w:r></w:p>')
        entry, = self.convert(body)['entries']
        self.assertEqual(entry['titleRuns'], [{'text':'Harbor','highlightColor':'#000080'}, {'text':' Walk'}])
        block, = entry['blocks']
        self.assertEqual([r.get('highlightColor') for r in block['runs']], ['#00FF00','#00FF00','#FFFF00',None])
        self.assertEqual([m['segments'][0]['raw'] for m in entry['bookmarks']], ['inside'])

    def test_point_bookmarks_never_invent_a_selection(self):
        def point(key):
            return (f'<w:bookmarkStart w:id="{key}" w:name="Private_{key}"/>'
                    f'<w:bookmarkEnd w:id="{key}"/>')
        body = (point(1) + '<w:p>' + point(2) + '<w:r><w:t>“Low tide”</w:t></w:r></w:p>'
                '<w:p>' + point(3) + '<w:r><w:t>Our har</w:t></w:r>' + point(4) +
                '<w:r><w:t>bor.</w:t></w:r>' + point(5) + '</w:p>')
        result = self.convert(body)
        entry, = result['entries']
        self.assertEqual(reading_order(entry), ['“Low tide”', 'Our harbor.'])
        self.assertNotIn('bookmarks', entry)
        self.assertEqual(result['coverage'], {'pointBookmarks':5})
        self.assertIn('Bookmarks with no selected text skipped (5).', result['warnings'])
        self.assertNotIn('Private_', str(result))

    def test_only_explicit_yellow_highlight_or_selected_bookmark_is_saved(self):
        styles = (f'<w:styles xmlns:w="{W}"><w:style w:styleId="Bright">'
                  '<w:rPr><w:highlight w:val="yellow"/></w:rPr></w:style></w:styles>')
        body = ('<w:p><w:pPr><w:pStyle w:val="Bright"/></w:pPr>'
                '<w:r><w:t>Styled</w:t></w:r>'
                '<w:r><w:rPr><w:highlight w:val="none"/></w:rPr><w:t>plain</w:t></w:r></w:p>'
                '<w:p><w:r><w:rPr><w:rStyle w:val="Bright"/></w:rPr><w:t>Style</w:t></w:r>'
                '<w:r><w:rPr><w:shd w:val="solid" w:color="FFFF00"/></w:rPr><w:t>Shade</w:t></w:r>'
                '<w:r><w:rPr><w:highlight w:val="yellow"/></w:rPr><w:t>It</w:t></w:r>'
                '<w:bookmarkStart w:id="1" w:name="Real"/><w:r><w:t>!</w:t></w:r>'
                '<w:bookmarkEnd w:id="1"/></w:p>')
        result = self.convert(body, {'word/styles.xml': styles})
        entry, = result['entries']
        first, second = entry['blocks']
        self.assertEqual([r.get('highlightColor') for r in first['runs']], ['#FFFF00',None])
        self.assertEqual([r.get('highlightColor') for r in second['runs']], ['#FFFF00','#FFFF00',None,None])
        self.assertEqual([m['segments'][0]['raw'] for m in entry['bookmarks']], ['It','!'])
        self.assertEqual(result['stats']['highlights'], 2)

    def test_todo_revisits_preserve_titles_task_lines_and_overlapping_marks(self):
        body = (p('2026-05-01 — 🌊 TODO charts') +
                '<w:p><w:r><w:t>🌊 Notes</w:t><w:br/><w:t>  </w:t></w:r>'
                '<w:bookmarkStart w:id="12" w:name="Keep"/><w:r><w:rPr><w:highlight w:val="cyan"/></w:rPr>'
                '<w:t>[tO</w:t></w:r><w:r><w:t>Do] Send 🪸 map (TODO)</w:t></w:r><w:bookmarkEnd w:id="12"/>'
                '<w:r><w:t>  </w:t><w:cr/><w:t>Two calls: todo.</w:t></w:r></w:p>' +
                p('Methodology, todos, todo_list, todo2, Étodo, https://example.org/todo or todo@example.org.'))
        result = self.convert(body)
        entry, = result['entries']
        block, plain = entry['blocks']
        self.assertEqual(block['text'], '🌊 Notes\n  [tODo] Send 🪸 map (TODO)  \nTwo calls: todo.')
        self.assertTrue(any(run.get('highlightColor') == '#00FFFF' for run in block['runs']))
        saved, *revisits = entry['bookmarks']
        self.assertNotIn('kind', saved)
        self.assertEqual(len({mark['id'] for mark in entry['bookmarks']}), 4)
        self.assertEqual((result['stats']['highlights'],result['stats']['revisits']), (1,3))
        self.assertTrue(all(mark['kind']=='revisit' and mark['resolved'] is False for mark in revisits))
        title, first, second = [mark['segments'][0] for mark in revisits]
        self.assertEqual(title, {'fieldId':'title','raw':'🌊 TODO charts','start':0,'end':14})
        self.assertEqual(first, saved['segments'][0])
        self.assertEqual([first['raw'],second['raw']], ['[tODo] Send 🪸 map (TODO)','Two calls: todo.'])
        self.assertEqual(first['start'], 11)
        data = block['text'].encode('utf-16-le')
        for seg in (first,second):
            self.assertEqual(seg['fieldId'], block['id'])
            self.assertEqual(data[2*seg['start']:2*seg['end']].decode('utf-16-le'), seg['raw'])
        self.assertNotEqual(plain['id'], first['fieldId'])

    def test_todo_revisits_in_bullets_and_cells_stay_with_their_entry(self):
        numbering = (f'<w:numbering xmlns:w="{W}"><w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0">'
                     '<w:numFmt w:val="bullet"/></w:lvl></w:abstractNum><w:num w:numId="1">'
                     '<w:abstractNumId w:val="1"/></w:num></w:numbering>')
        bullet = ('<w:p><w:pPr><w:numPr><w:numId w:val="1"/></w:numPr></w:pPr>'
                  '<w:r><w:t>todo: Call harbor</w:t></w:r></w:p>')
        body = (p('2026-05-01') + bullet + p('2026-05-02') + '<w:tbl><w:tr><w:tc>' +
                p('No task.') + '</w:tc><w:tc>' + p('🌊\n  TODO') + '</w:tc></w:tr></w:tbl>')
        result = self.convert(body, {'word/numbering.xml':numbering})
        first, second = result['entries']
        bullet, = first['blocks']
        self.assertEqual(bullet['bulletDepth'], 1)
        self.assertEqual(first['bookmarks'][0]['segments'][0], {
            'fieldId':bullet['id'], 'raw':'todo: Call harbor', 'start':0, 'end':17})
        cell = second['blocks'][1]
        self.assertEqual(cell['table']['column'], 1)
        self.assertEqual(second['bookmarks'][0]['segments'][0], {
            'fieldId':cell['id'], 'raw':'TODO', 'start':5, 'end':9})
        self.assertEqual((result['stats']['highlights'],result['stats']['revisits']), (0,2))

    def test_todo_title_prefix_and_its_action_form_one_revisit(self):
        result = self.convert(p('2026-05-01') + p('TODO: Call harbor (TODO)\nLater notes.'))
        entry, = result['entries']
        block, = entry['blocks']
        self.assertEqual((entry['title'],block['text']), ('TODO','Call harbor (TODO)\nLater notes.'))
        mark, = entry['bookmarks']
        self.assertEqual(mark['segments'], [
            {'fieldId':'title','start':0,'end':4,'raw':'TODO'},
            {'fieldId':block['id'],'start':0,'end':18,'raw':'Call harbor (TODO)'}])
        self.assertEqual(result['stats']['revisits'], 1)

    def test_cross_entry_bookmark_splits_and_deduplicates_a_matching_highlight(self):
        body = (p('2026-02-01 — Dusk') +
                '<w:p><w:bookmarkStart w:id="7" w:name="Overnight"/>'
                '<w:r><w:rPr><w:highlight w:val="yellow"/></w:rPr><w:t>Evening.</w:t></w:r></w:p>' +
                p('2026-02-02 — Dawn') + '<w:p><w:r><w:t>Morning.</w:t></w:r><w:bookmarkEnd w:id="7"/>'
                '<w:r><w:t> More.</w:t></w:r></w:p>')
        result = self.convert(body)
        dusk, dawn = result['entries']
        mark1, = dusk['bookmarks']
        mark2, = dawn['bookmarks']
        self.assertEqual(mark1['segments'], [
            {'fieldId': dusk['blocks'][0]['id'], 'start': 0, 'end': 8, 'raw': 'Evening.'},
        ])
        self.assertEqual(mark2['segments'], [
            {'fieldId': 'title', 'start': 0, 'end': 4, 'raw': 'Dawn'},
            {'fieldId': dawn['blocks'][0]['id'], 'start': 0, 'end': 8, 'raw': 'Morning.'},
        ])
        self.assertEqual(result['stats']['highlights'], 2)

    def test_floating_photos_inside_words_preserve_reading_order_rich_text_and_links(self):
        photo_link = 'https://example.org/photo'
        text_link = 'https://example.org/essay'
        body = (p('2026-02-01 — The shore') +
                '<w:p><w:r><w:t xml:space="preserve">The </w:t></w:r><w:hyperlink r:id="essay">'
                '<w:r><w:rPr><w:b/></w:rPr><w:t>light</w:t></w:r>' + picture_run('anchor','one',1,'photo') +
                '<w:r><w:rPr><w:b/></w:rPr><w:t>house</w:t></w:r></w:hyperlink>'
                '<w:r><w:t xml:space="preserve"> near the </w:t></w:r>'
                '<w:r><w:rPr><w:i/></w:rPr><w:t>sea</w:t></w:r>' + picture_run('anchor','two',2) +
                '<w:r><w:rPr><w:i/></w:rPr><w:t>wall</w:t></w:r><w:r><w:t>.</w:t></w:r></w:p>' + p('Later.'))
        files = {'word/media/first.png':b'first fixture', 'word/media/second.png':b'second fixture'}
        rels = ('<Relationship Id="one" Target="media/first.png"/><Relationship Id="two" Target="media/second.png"/>'
                f'<Relationship Id="photo" Target="{photo_link}" TargetMode="External"/>'
                f'<Relationship Id="essay" Target="{text_link}" TargetMode="External"/>')
        result = self.convert(body,files,rels)
        entry, = result['entries']
        self.assertEqual(reading_order(entry), ['The lighthouse near the seawall.', 'first.png', 'second.png', 'Later.'])
        runs = entry['blocks'][0]['runs']
        self.assertEqual(''.join(r['text'] for r in runs if r.get('bold') and r.get('href') == text_link), 'lighthouse')
        self.assertEqual(''.join(r['text'] for r in runs if r.get('italic')), 'seawall')
        items = [item for block in entry['blocks'] for item in block.get('items',[])]
        self.assertEqual([i.get('href') for i in items], [photo_link,None])
        for item in items:
            self.assertEqual((Path(self.temp.name)/Path(item['src']).name).read_bytes(), files['word/media/'+item['name']])
        self.assertEqual(result['stats']['photos'], 2)

    def test_standalone_inline_and_soft_break_pictures_keep_their_positions(self):
        body = (p('First paragraph.') + '<w:p>'+picture_run('inline','photo',1)+'</w:p>' +
                '<w:p><w:r><w:t>Second paragraph.</w:t><w:br/></w:r>'+picture_run('inline','photo',2)+
                '<w:r><w:br/><w:t>On the next line.</w:t></w:r></w:p>' +
                '<w:p><w:r><w:t xml:space="preserve">Before </w:t></w:r>'+picture_run('inline','photo',3)+
                '<w:r><w:t xml:space="preserve"> after.</w:t></w:r></w:p>' + p('Final paragraph.'))
        result = self.convert(body,{'word/media/inline.png':b'inline fixture'},
                              '<Relationship Id="photo" Target="media/inline.png"/>')
        entry, = result['entries']
        self.assertEqual(reading_order(entry), ['First paragraph.', 'inline.png', 'Second paragraph.\n', 'inline.png',
                                               '\nOn the next line.', 'Before ', 'inline.png', ' after.', 'Final paragraph.'])
        self.assertEqual(result['stats']['photos'], 3)

    def test_inline_picture_interrupting_a_prose_word_keeps_the_complete_sentence(self):
        body = ('<w:p><w:r><w:t xml:space="preserve">My </w:t></w:r>'
                '<w:r><w:rPr><w:b/></w:rPr><w:t>com</w:t></w:r>'+picture_run('inline','photo',1)+
                '<w:r><w:rPr><w:b/></w:rPr><w:t>pass</w:t></w:r>'
                '<w:r><w:t xml:space="preserve"> points north.</w:t></w:r></w:p>'+p('Next paragraph.'))
        entry, = self.convert(body,{'word/media/compass.png':b'compass fixture'},
                              '<Relationship Id="photo" Target="media/compass.png"/>')['entries']
        self.assertEqual(reading_order(entry), ['My compass points north.', 'compass.png', 'Next paragraph.'])
        self.assertEqual(''.join(r['text'] for r in entry['blocks'][0]['runs'] if r.get('bold')), 'compass')

    def test_floating_photo_stays_with_its_entry_across_a_soft_break_heading(self):
        body = (p('2026-02-01 — Dusk') + '<w:p><w:r><w:t>Night</w:t></w:r>'+picture_run('anchor','photo',1)+
                '<w:r><w:t>fall.</w:t><w:br/><w:t>2026-02-02 — Dawn</w:t><w:br/>'
                '<w:t>First light.</w:t></w:r></w:p>')
        result = self.convert(body,{'word/media/dusk.png':b'dusk fixture'},
                              '<Relationship Id="photo" Target="media/dusk.png"/>')
        dusk, dawn = result['entries']
        self.assertEqual((dusk['title'],dawn['title']), ('Dusk','Dawn'))
        self.assertEqual(reading_order(dusk), ['Nightfall.', 'dusk.png', ''])
        self.assertEqual(reading_order(dawn), ['First light.'])

    def test_floating_group_retains_its_caption_outside_the_interrupted_word(self):
        group_ns = 'http://schemas.microsoft.com/office/word/2010/wordprocessingGroup'
        shape_ns = 'http://schemas.microsoft.com/office/word/2010/wordprocessingShape'
        picture = picture_run('anchor','photo',1)
        picture = picture.replace(f'<a:graphicData uri="{PIC}">',
                                  f'<a:graphicData uri="{group_ns}"><wpg:wgp xmlns:wpg="{group_ns}" xmlns:wps="{shape_ns}">')
        picture = picture.replace('</a:graphicData>','<wps:wsp><wps:txbx><w:txbxContent>'+
                                  p('Figure 1. Old harbor wall.')+'</w:txbxContent></wps:txbx></wps:wsp></wpg:wgp></a:graphicData>')
        body = ('<w:p><w:r><w:t>The harbor</w:t></w:r>'+picture+
                '<w:r><w:t>side was quiet.</w:t></w:r></w:p>'+p('I went home.'))
        result = self.convert(body,{'word/media/wall.png':b'wall'},
                              '<Relationship Id="photo" Target="media/wall.png"/>')
        entry, = result['entries']
        self.assertEqual(reading_order(entry), ['The harborside was quiet.', 'wall.png',
                                               'Figure 1. Old harbor wall.', 'I went home.'])
        self.assertEqual(result['stats']['photos'], 1)

    def test_scratch_drawing_geometry_distinguishes_page_offsets_from_size_hints(self):
        relative = anchored_shapes(1, diagram_shape('rect', 'Beacons'), diagram_shape('rightArrow'))
        relative = relative.replace('cx="1200000" cy="500000"', 'cx="914400" cy="457200"')
        absolute = relative.replace('"paragraph"', '"page"').replace('"column"', '"page"')
        absolute = absolute.replace('>0</wp:posOffset>', '>25400</wp:posOffset>', 1)
        absolute = absolute.replace('<wpg:grpSpPr/>',
                                    '<wpg:grpSpPr><a:xfrm><a:ext cx="20" cy="30"/></a:xfrm></wpg:grpSpPr>')
        for drawing, expected in [
                (absolute, {'objectBounds':[2,0,72,36]}),
                (relative, {'objectSize':[72,36]}),
                (absolute.replace('"page"', '"margin"', 1), {'objectSize':[72,36]}),
                (absolute.replace('<wp:anchor ', '<wp:anchor simplePos="1" '), {'objectSize':[72,36]}),
                (absolute.replace('>25400<', '>bad<'), {'objectSize':[72,36]}),
                (absolute.replace('>25400<', '>-25400<'), {'objectSize':[72,36]}),
                (absolute.replace('<wp:posOffset>0</wp:posOffset>', '<wp:align>center</wp:align>'),
                 {'objectSize':[72,36]}),
                (absolute.replace('<a:xfrm>', '<a:xfrm rot="5400000">'), {}),
                (absolute.replace('<wp:extent ', '<wp:extent cx="100" cy="200"/><wp:extent '), {}),
                (absolute.replace('<wp:extent cx="914400" cy="457200"/>', ''), {}),
                (absolute.replace('cy="457200"', 'cy="0"'), {}),
                (absolute.replace('cy="457200"', 'cy="' + '9'*5000 + '"'), {}),
                (absolute.replace('<wpg:cNvGrpSpPr/>', '<wpg:wgp/>'), {})]:
            with self.subTest(drawing=drawing[:350]):
                result = self.convert('<w:p>' + drawing + '</w:p>', defer_diagrams=True)
                marker, = result['diagrams']
                self.assertEqual({k:v for k,v in marker.items() if k.startswith('object')},expected)
                self.assertNotRegex(json.dumps(result['entries']),r'objectBounds|objectSize|_geometry')

    def test_chart_geometry_requires_one_unambiguous_outer_extent(self):
        ref = f'<c:chart xmlns:c="{C}" r:id="chart"/>'
        position = ('<wp:positionH relativeFrom="page"><wp:posOffset>457200</wp:posOffset></wp:positionH>'
                    '<wp:positionV relativeFrom="page"><wp:posOffset>914400</wp:posOffset></wp:positionV>')
        def chart(kind, content):
            return (f'<w:p><w:r><w:drawing><wp:{kind} xmlns:wp="{WP}">'
                    + (position if kind == 'anchor' else '')
                    + '<wp:extent cx="2540000" cy="1270000"/>'
                    + f'<a:graphic><a:graphicData>{content}</a:graphicData></a:graphic>'
                    + f'</wp:{kind}></w:drawing></w:r></w:p>')
        for kind,content,expected in [
                ('anchor', ref, {'objectBounds':[36,72,200,100]}),
                ('inline', ref, {'objectSize':[200,100]}),
                ('anchor', ref + ref, {}),
                ('anchor', ref + '<a:sp/>', {}),
                ('anchor', f'<wpg:wgp xmlns:wpg="{WPG}">{ref}</wpg:wgp>', {})]:
            with self.subTest(kind=kind,content=content):
                result = self.convert(chart(kind,content),defer_diagrams=True)
                self.assertEqual(len(result['diagrams']),content.count('<c:chart'))
                for marker in result['diagrams']:
                    self.assertEqual(marker['kind'],'chart')
                    self.assertEqual({k:v for k,v in marker.items() if k.startswith('object')},expected)
                self.assertNotRegex(json.dumps(result['entries']),r'objectBounds|objectSize|_geometry')
                self.assertNotRegex(json.dumps(self.convert(chart(kind,content))),r'objectBounds|objectSize|_geometry')

    def test_grouped_diagram_identifies_its_fallback_blocks_and_preserves_surrounding_prose(self):
        group = anchored_shapes(1, diagram_shape('rect', 'Rolling ', 'hills'),
                                diagram_shape('rightArrow'), diagram_shape('ellipse', 'Harbor'))
        body = (p('Before the figure.') + '<w:p>' + group + '</w:p>' +
                '<w:p>' + picture_run('inline', 'photo', 2) + '</w:p>' + p('After the figure.'))
        media = {'word/media/shore.png': b'generated image fixture'}
        rels = '<Relationship Id="photo" Target="media/shore.png"/>'
        result = self.convert(body, media, rels, defer_diagrams=True)
        entry, = result['entries']
        figure, = result['diagrams']
        self.assertEqual(figure['entryId'], entry['id'])
        self.assertEqual(figure['labels'], ['Rolling hills', 'Harbor'])
        self.assertEqual(figure['blockId'], figure['blockIds'][0])
        blocks = entry['blocks']
        fallback = [b for b in blocks if b['id'] in figure['blockIds']]
        self.assertEqual([b['id'] for b in fallback], figure['blockIds'])
        self.assertEqual(blocks[1:1 + len(fallback)], fallback)
        self.assertIn('Rolling hills', ' '.join(b.get('text', '') for b in fallback))
        self.assertIn('Harbor', ' '.join(b.get('text', '') for b in fallback))
        self.assertEqual(reading_order({'blocks': [b for b in blocks if b not in fallback]}),
                         ['Before the figure.', 'shore.png', 'After the figure.'])
        self.assertNotIn('diagrams', self.convert(body, media, rels))

    def test_character_audit_counts_duplicate_and_mutated_fields_by_position(self):
        mapping = SavedPassages()
        parts = list(mapping.locate([{'text':'echo'}, {'text':'echo'}, {'text':'A B'}]))
        for key, part in zip(('a','b','c'), parts):
            mapping.field(0, key, [part])
        # One repeated instance was dropped and another field changed after extraction.
        entry = {'title':'', 'blocks':[{'id':'b','type':'text','text':'echo'}, {'id':'c','type':'text','text':'A C'}]}
        self.assertEqual(mapping.check_fields([entry]), (10, 6))

    def test_character_audit_includes_body_cells_and_music_link(self):
        url = 'https://music.apple.com/us/song/123'
        body = (p('2026-04-03') + p('Log: Next') + p(url)
                + '<w:tbl><w:tr><w:tc>' + p('Cell 🌊') + '</w:tc></w:tr></w:tbl>')
        result = self.convert(body)
        self.assertEqual(result['stats']['verifiedTextCharacters'], len('LogNextCell🌊'+url))
        self.assertNotIn('unmappedText',result['coverage'])

    def test_empty_shape_overlaps_empty_drawing_warning(self):
        shape = anchored_shapes(1, diagram_shape('rect'))
        result = self.convert('<w:p>' + shape + '</w:p>' + p('Next.'), defer_diagrams=True)
        marker, = result['diagrams']
        self.assertTrue(marker['empty'] and marker['countedEmpty'])
        self.assertEqual(result['coverage']['emptyDrawings'], 1)

    def test_preserve_empty_shape_identity_for_diagram_matching(self):
        for shape, expected in [('line', True), ('straightConnector1', True),
                                ('rightArrow', True), ('rect', False)]:
            with self.subTest(shape=shape):
                anchor = anchored_shapes(1, diagram_shape(shape)).replace('cy="500000"', 'cy="0"')
                body = p('Example.') + '<w:p><w:r><w:br/></w:r>' + anchor + '</w:p>'
                result = self.convert(body, defer_diagrams=True)
                marker, = result['diagrams']
                self.assertIs(marker['connector'], expected)
                self.assertTrue(marker['empty'] and marker['countedEmpty'])
                self.assertEqual(reading_order(result['entries'][0]), ['Example.', '\n', ''])
                self.assertNotIn('connector', result['entries'][0]['blocks'][-1])
        group = anchored_shapes(2, diagram_shape('line'), diagram_shape('rect'))
        result = self.convert('<w:p>' + group + '</w:p>', defer_diagrams=True)
        self.assertIs(result['diagrams'][0]['connector'], False)

    def test_separately_anchored_shapes_expose_distinct_ordered_fallbacks(self):
        first = anchored_shapes(1, diagram_shape('rect', 'Left'))
        second = anchored_shapes(2, diagram_shape('ellipse', 'Right'))
        body = '<w:p>' + first + second + '</w:p>' + p('Following paragraph.')
        result = self.convert(body, defer_diagrams=True)
        entry, = result['entries']
        diagrams = result['diagrams']
        self.assertEqual([d['labels'] for d in diagrams], [['Left'], ['Right']])
        self.assertEqual([d['entryId'] for d in diagrams], [entry['id'], entry['id']])
        self.assertTrue(set(diagrams[0]['blockIds']).isdisjoint(diagrams[1]['blockIds']))
        self.assertEqual(reading_order(entry), ['Left', 'Right', 'Following paragraph.'])

    def test_floating_and_inline_photos_together_preserve_both_photos_and_the_inline_boundary(self):
        body = ('<w:p><w:r><w:t>Our back</w:t></w:r>'+picture_run('anchor','float',1)+
                '<w:r><w:t xml:space="preserve">packs were heavy. </w:t></w:r>'+picture_run('inline','inline',2)+
                '<w:r><w:t>We rested.</w:t></w:r></w:p>'+p('Home again.'))
        result = self.convert(body,{'word/media/trail.png':b'trail','word/media/rest.png':b'rest'},
                              '<Relationship Id="float" Target="media/trail.png"/><Relationship Id="inline" Target="media/rest.png"/>')
        entry, = result['entries']
        self.assertEqual(reading_order(entry), ['Our backpacks were heavy. ', 'trail.png', 'rest.png', 'We rested.', 'Home again.'])
        self.assertEqual(result['stats']['photos'], 2)

    def test_positioned_photos_preserve_spaces_and_unpositioned_vml_keeps_its_inline_boundary(self):
        vml = ('<w:r><w:pict xmlns:v="urn:schemas-microsoft-com:vml">'
               '<v:shapetype id="example" style="position:absolute"/>'
               '<v:shape type="#example" style="{}"><v:imagedata r:id="photo"/></v:shape></w:pict></w:r>')
        joined = ['We walked home.', 'wall.png', 'Later.']
        cases = [
            ('Word anchor', picture_run('anchor', 'photo', 1), joined),
            ('positioned VML shape', vml.format('width:48pt;position:absolute'), joined),
            ('ordinary VML shape', vml.format('width:48pt'), ['We walked ', 'wall.png', 'home.', 'Later.']),
        ]
        for name, picture, expected in cases:
            with self.subTest(name=name):
                body = ('<w:p><w:r><w:t xml:space="preserve">We walked </w:t></w:r>'+picture+
                        '<w:r><w:t>home.</w:t></w:r></w:p>'+p('Later.'))
                result = self.convert(body, {'word/media/wall.png': b'wall'},
                                      '<Relationship Id="photo" Target="media/wall.png"/>')
                entry, = result['entries']
                self.assertEqual(reading_order(entry), expected)
                self.assertEqual(result['stats']['photos'], 1)

    def test_table_unsupported_missing_external_and_link(self):
        body = '<w:tbl><w:tr><w:tc>'+ p('table text')+'</w:tc></w:tr></w:tbl>'
        body += '<w:p><w:hyperlink r:id="url"><w:r><w:t>source</w:t></w:r></w:hyperlink></w:p>'
        for rid in ('bad', 'external', 'missing'):
            body += '<w:p><w:r><w:drawing><a:blip r:embed="'+rid+'"/></w:drawing></w:r></w:p>'
        body += '<w:p><w:r><w:t>after drawings</w:t></w:r></w:p>'
        rels = '<Relationship Id="bad" Target="media/ole.bin"/><Relationship Id="missing" Target="media/no.jpg"/><Relationship Id="external" Target="https://example.org/photo.jpg" TargetMode="External"/><Relationship Id="url" Target="https://example.org" TargetMode="External"/>'
        result = self.convert(body, relationships=rels)
        entry, = result['entries']
        self.assertEqual(entry['title'], 'Old Journal')
        self.assertEqual(next(b for b in entry['blocks'] if b.get('text') == 'source')['runs'], [{'text':'source','href':'https://example.org'}])
        self.assertIn('after drawings',[b.get('text') for b in entry['blocks']])
        self.assertEqual(result['stats']['photos'],0)
        self.assertEqual(result['stats']['tables'], 1)
        self.assertEqual(entry['blocks'][0]['table']['column'], 0)
        self.assertTrue(any('missing' in w for w in result['warnings']))
        self.assertTrue(any('Externally' in w for w in result['warnings']))

    def test_table_preserves_cells_merges_fills_and_editable_contents(self):
        def cell(contents, props=''):
            return '<w:tc><w:tcPr>' + props + '</w:tcPr>' + contents + '</w:tc>'
        top = ('<w:tr><w:trPr><w:tblHeader/></w:trPr>' +
               cell(p('2026-06-15') + p('More'), '<w:gridSpan w:val="2"/><w:vMerge w:val="restart"/>'
                    '<w:shd w:val="clear" w:fill="a0B1c2"/>') +
               cell('', '<w:shd w:val="clear" w:fill="auto"/>') + '</w:tr>')
        link = ('<w:p><w:hyperlink r:id="link"><w:r><w:rPr><w:b/><w:highlight w:val="yellow"/></w:rPr>'
                '<w:t>Harbor</w:t></w:r></w:hyperlink></w:p>')
        bottom = ('<w:tr>' + cell('<w:p/>', '<w:gridSpan w:val="2"/><w:vMerge/>') +
                  cell(link + '<w:p><w:r><w:drawing><a:blip r:embed="photo"/></w:drawing></w:r></w:p>') + '</w:tr>')
        rels = ('<Relationship Id="link" TargetMode="External" Target="https://example.org/"/>'
                '<Relationship Id="photo" Target="media/harbor.png"/>')
        result = self.convert(p('4/16/2021:') + '<w:tbl>' + top + bottom + '</w:tbl>' + p('After.') +
                              p('4/17/2021:') + p('Tomorrow.'), {'word/media/harbor.png':b'fixture'}, rels)
        first, second = result['entries']
        self.assertEqual((first['title'], second['date'], result['stats']['tables']), ('4/16/2021', '2021-04-17', 1))
        date, more, empty, linked, media, editable, after = first['blocks']
        self.assertEqual((date['text'], more['text'], empty['text'], editable['text'], after['text']),
                         ('2026-06-15', 'More', '', '', 'After.'))
        table_id = date['table']['id']
        self.assertEqual(date['table'], {'id':table_id,'row':0,'column':0,'colSpan':2,'rowSpan':2,
                                         'header':True,'fill':'#A0B1C2'})
        self.assertEqual(more['table'], date['table'])
        self.assertEqual(empty['table'], {'id':table_id,'row':0,'column':2,'colSpan':1,'rowSpan':1,'header':True})
        self.assertEqual(linked['table'], {'id':table_id,'row':1,'column':2,'colSpan':1,'rowSpan':1,'header':False})
        self.assertEqual(media['table'], editable['table'])
        self.assertEqual(editable['table'], linked['table'])
        self.assertEqual(media['items'][0]['type'], 'image')
        self.assertEqual(linked['runs'], [{'text':'Harbor','bold':True,'href':'https://example.org/'}])
        self.assertEqual(first['bookmarks'][0]['segments'][0]['fieldId'], linked['id'])
        self.assertNotIn('table', after)

    def test_table_legacy_horizontal_merge_wrapped_rows_and_nested_contents(self):
        def cell(mark, body):
            return '<w:tc><w:tcPr>'+mark+'</w:tcPr>'+body+'</w:tc>'
        nested = '<w:tbl><w:tr>' + cell('',p('Nested.')) + '</w:tr></w:tbl>'
        table = ('<w:tbl><w:tblPr><w:tblLook w:val="0020"/></w:tblPr><w:sdt><w:sdtContent><w:tr>'
                 '<w:trPr><w:gridBefore w:val="1"/></w:trPr>' +
                 cell('<w:hMerge w:val="restart"/>', p('Left.')) + cell('<w:hMerge/>', nested) +
                 cell('<w:shd w:fill="not-a-color"/>', p('Right.')) + '</w:tr></w:sdtContent></w:sdt></w:tbl>')
        result = self.convert(table)
        left, nested, right = result['entries'][0]['blocks']
        self.assertEqual([left['text'],nested['text'],right['text']], ['Left.','Nested.','Right.'])
        self.assertEqual((left['table']['column'], left['table']['colSpan'], left['table']['header']), (1,2,True))
        self.assertEqual(left['table'], nested['table'])
        self.assertEqual(right['table']['column'], 3)
        self.assertNotIn('fill', right['table'])

    def test_complex_hyperlink_field_preserves_formatted_results_and_per_picture_links(self):
        field = 'https://example.org/article?lang=en&n=2'
        direct = 'https://example.org/nested'
        picture = 'https://example.org/poster'
        body = ('<w:p>' + field_marker('begin') + field_instruction(' HYPER') +
                field_instruction('LINK "' + field + '" \\* MERGEFORMAT ') + field_marker('separate') +
                '<w:r><w:rPr><w:i/></w:rPr><w:t>Read </w:t></w:r>'
                '<w:hyperlink r:id="direct"><w:r><w:t>here</w:t></w:r></w:hyperlink>' +
                picture_run('inline','photo',1) + picture_run('inline','photo',2,'own') +
                field_marker('end') + picture_run('inline','photo',3) + '<w:r><w:t>After</w:t></w:r></w:p>')
        rels = ('<Relationship Id="photo" Target="media/field.png"/>'
                f'<Relationship Id="direct" Target="{direct}" TargetMode="External"/>'
                f'<Relationship Id="own" Target="{picture}" TargetMode="External"/>')
        entry, = self.convert(body, {'word/media/field.png':b'generated'}, rels)['entries']
        first, inherited, own, outside, last = entry['blocks']
        self.assertEqual(first['runs'], [{'text':'Read ', 'italic':True, 'href':field},
                                         {'text':'here','href':direct}])
        self.assertEqual([b['items'][0].get('href') for b in (inherited,own,outside)], [field,picture,None])
        self.assertEqual(last['text'], 'After')
        self.assertNotIn('runs', last)

    def test_complex_field_across_paragraphs_and_after_an_unrelated_field(self):
        url = 'http://example.org/field'
        date_field = field_marker('begin') + field_instruction(' DATE ') + field_marker('separate')
        body = ('<w:p>'+date_field+'<w:r><w:t>Monday</w:t></w:r>'+field_marker('end')+
                field_marker('begin')+field_instruction(' hyperlink '+url)+field_marker('separate')+
                '<w:r><w:t>first</w:t></w:r></w:p><w:p><w:r><w:t>second</w:t></w:r>'+field_marker('end')+
                '<w:r><w:t>after</w:t></w:r></w:p>')
        first, second = self.convert(body)['entries'][0]['blocks']
        self.assertEqual(first['runs'], [{'text':'Monday'},{'text':'first','href':url}])
        self.assertEqual(second['runs'], [{'text':'second','href':url},{'text':'after'}])

    def test_simple_field_keeps_its_own_target_inside_a_complex_field(self):
        outer, inner = 'https://example.org/outer', 'https://example.org/inner'
        simple = ('<w:fldSimple w:instr='+quoteattr('HYPERLINK "'+inner+'"')+
                  '><w:r><w:t>simple</w:t></w:r></w:fldSimple>')
        code = field_instruction('HYPERLINK "'+outer+'" \\o "Example tip" \\t "_blank"')
        body = ('<w:p>'+field_marker('begin')+code+field_marker('separate')+simple+
                '<w:r><w:t>complex</w:t></w:r>'+field_marker('end')+'</w:p>')
        block, = self.convert(body)['entries'][0]['blocks']
        self.assertEqual(block['runs'], [{'text':'simple','href':inner},{'text':'complex','href':outer}])

    def test_unsafe_or_ambiguous_complex_fields_keep_their_visible_text(self):
        begin, separate, end = map(field_marker, ('begin','separate','end'))
        code = field_instruction('HYPERLINK "https://example.org/ok"')
        label = '<w:r><w:t>Label</w:t></w:r>'
        for inner in [
            begin+field_instruction('HYPERLINK "file:///tmp/example"')+separate+label+end,
            begin+field_instruction('HYPERLINK "https://example.org/" \\l "other"')+separate+label+end,
            begin+field_instruction('HYPERLINK "https://example.org/" second')+separate+label+end,
            begin+code+separate+label, begin+code+label+end,
            begin+code+separate+label+separate+end,
            begin+code+separate+begin+code+separate+label+end+end,
            begin+code+separate+'<w:hyperlink w:anchor="Here">'+label+'</w:hyperlink>'+end,
            '<w:del>'+begin+code+separate+'</w:del>'+label+end,
            begin+code+separate+'<w:del>'+end+'</w:del>'+label,
        ]:
            with self.subTest(field=inner):
                block, = self.convert('<w:p>'+inner+'</w:p>')['entries'][0]['blocks']
                self.assertEqual(block['text'],'Label')
                self.assertNotIn('runs',block)

    def test_image_hyperlinks_belong_to_each_occurrence(self):
        first = 'https://youtu.be/dQw4w9WgXcQ'
        second = 'https://example.org/reference'
        rels = ('<Relationship Id="img" Target="media/poster.png"/>'
                '<Relationship Id="first" TargetMode="External" Target="' + first + '"/>'
                '<Relationship Id="second" TargetMode="External" Target="' + second + '"/>')
        plain = '<w:r><w:drawing><a:blip r:embed="img"/></w:drawing></w:r>'
        wrapped = '<w:p><w:hyperlink r:id="first">' + plain + '</w:hyperlink></w:p>'
        drawing = ('<w:p><w:r><w:drawing><a:inline><a:docPr><a:hlinkClick r:id="second"/></a:docPr>'
                   '<a:graphic><a:pic><a:blip r:embed="img"/></a:pic></a:graphic></a:inline></w:drawing></w:r></w:p>')
        res = self.convert(wrapped + drawing + '<w:p>' + plain + '</w:p>', {'word/media/poster.png':b'poster'}, rels)
        items = [block['items'][0] for block in res['entries'][0]['blocks'] if block['type'] == 'media']
        self.assertEqual([item.get('href') for item in items], [first, second, None])
        self.assertEqual(len({item['src'] for item in items}), 1)
        self.assertEqual(res['stats']['photos'], 3)

    def test_grouped_images_and_missing_thumbnail_link(self):
        files = {'word/media/poster.jpg': b'thumbnail'}
        root = '<w:p><w:r><w:drawing><a:graphic>'
        end = '</a:graphic></w:drawing></w:r></w:p>'
        def picture(link, img='img'):
            return ('<a:pic><a:nvPicPr><a:cNvPr><a:hlinkClick r:id="' + link + '"/></a:cNvPr></a:nvPicPr>'
                    '<a:blip r:embed="' + img + '"/></a:pic>')
        first, second = 'https://youtube.com/watch?v=AAAAAAAAAAA', 'https://youtu.be/BBBBBBBBBBB'
        rels = ('<Relationship Id="a" TargetMode="External" Target="' + first + '"/>'
                '<Relationship Id="b" TargetMode="External" Target="' + second + '"/>'
                '<Relationship Id="img" Target="media/poster.jpg"/>')
        blocks = self.convert(root + picture('a') + picture('b') + end + root + picture('b','missing') + end,
                              files, rels)['entries'][0]['blocks']
        self.assertEqual([b['items'][0]['href'] for b in blocks if b['type'] == 'media'], [first,second])
        self.assertEqual(blocks[2]['runs'], [{'text':second,'href':second}])

    def test_word_web_video_html_keeps_only_the_video_link(self):
        def drawing(src, html=None):
            html = html or '<iframe src="' + src + '" onload="ignore()"></iframe>'
            return ('<w:p><w:r><w:drawing><a:blip r:embed="img"><a:extLst>'
                    '<wp15:webVideoPr xmlns:wp15="http://schemas.microsoft.com/office/word/2012/wordprocessingDrawing"'
                    ' embeddedHtml=' + quoteattr(html) + '/></a:extLst></a:blip></w:drawing></w:r></w:p>')
        body = (drawing('//www.youtube-nocookie.com/embed/AAAAAAAAAAA?start=42&amp;unrelated=1')
                + drawing('https://youtube.com.example.org/embed/AAAAAAAAAAA')
                + drawing('https://www.youtube.com@other.example/embed/AAAAAAAAAAA')
                + drawing('https://youtube.com/redirect')
                + drawing('', '<script src="https://youtube.com/embed/AAAAAAAAAAA"></script>'))
        result = self.convert(body, {'word/media/poster.jpg':b'JPEG'}, '<Relationship Id="img" Target="media/poster.jpg"/>')
        items = [b['items'][0] for b in result['entries'][0]['blocks'] if b['type']=='media']
        self.assertEqual([i.get('href') for i in items], ['https://www.youtube.com/watch?v=AAAAAAAAAAA&t=42',None,None,None,None])
        self.assertNotIn('onload',str(items))

    def test_invalid_drawing_links_and_caption_do_not_spawn_extra_links(self):
        pic = '<w:r><w:drawing><a:hlinkClick r:id="a"/><a:blip r:embed="absent"/></w:drawing></w:r>'
        url = 'https://example.org/video'
        body = ('<w:p><w:hyperlink r:id="a">' + pic + '<w:r><w:t>Watch</w:t></w:r></w:hyperlink></w:p>')
        blocks = self.convert(body, relationships='<Relationship Id="a" TargetMode="External" Target="'+url+'"/>')['entries'][0]['blocks']
        self.assertEqual(blocks[0]['runs'], [{'text':'Watch','href':url}])
        for href in ('javascript:bad()', 'file:///private.mov', 'https://example.org:invalid/play'):
            with self.subTest(href=href):
                res = self.convert('<w:p>'+pic+'</w:p>'+p('After'),
                                   relationships='<Relationship Id="a" TargetMode="External" Target="'+href+'"/>')
                self.assertEqual([b['text'] for b in res['entries'][0]['blocks']], ['After'])

    def test_formatting_and_named_links(self):
        body = ('<w:p><w:r><w:t>Keep </w:t></w:r><w:hyperlink r:id="url"><w:r>'
                '<w:rPr><w:i/><w:b/></w:rPr><w:t>both</w:t></w:r></w:hyperlink>'
                '<w:r><w:rPr><w:b w:val="off"/></w:rPr><w:t> plain</w:t></w:r></w:p>')
        result = self.convert(body, relationships='<Relationship Id="url" Target="https://example.org/" TargetMode="External"/>')
        block = result['entries'][0]['blocks'][0]
        self.assertEqual(block['text'], 'Keep both plain')
        self.assertEqual(block['runs'], [{'text':'Keep '}, {'text':'both','italic':True,'bold':True,'href':'https://example.org/'}, {'text':' plain'}])

    def test_manual_line_breaks_stay_in_their_paragraph(self):
        body = ('<w:p><w:r><w:t>One</w:t><w:br/><w:t>Two</w:t><w:cr/><w:t>Three</w:t>'
                '<w:br w:type="page"/><w:t>Four</w:t></w:r></w:p>') + p('Next paragraph')
        first, second = self.convert(body)['entries'][0]['blocks']
        self.assertEqual(first['text'], 'One\nTwo\nThree\nFour')
        self.assertEqual([r['text'] for r in first['runs'] if r.get('softBreak')], ['\n', '\n'])
        self.assertEqual(second['text'], 'Next paragraph')

    def test_bullets_nested_numbered_and_date_items(self):
        numbering = ('<w:numbering xmlns:w="%s"><w:abstractNum w:abstractNumId="12">'
            '<w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/></w:lvl>'
            '<w:lvl w:ilvl="1"><w:numFmt w:val="bullet"/></w:lvl>'
            '<w:lvl w:ilvl="2"><w:numFmt w:val="decimal"/></w:lvl></w:abstractNum>'
            '<w:num w:numId="7"><w:abstractNumId w:val="12"/>'
            '<w:lvlOverride w:ilvl="0"><w:startOverride w:val="1"/></w:lvlOverride></w:num>'
            '<w:num w:numId="8"><w:abstractNumId w:val="12"/><w:lvlOverride w:ilvl="1">'
            '<w:lvl w:ilvl="1"><w:numFmt w:val="lowerLetter"/></w:lvl></w:lvlOverride></w:num></w:numbering>' % W)
        def item(text, level='0', num='7'):
            return ('<w:p><w:pPr><w:numPr><w:ilvl w:val="%s"/><w:numId w:val="%s"/></w:numPr></w:pPr>'
                    '<w:r><w:rPr><w:b/></w:rPr><w:t>%s</w:t></w:r></w:p>' % (level, num, text))
        body = (p('2026-04-01') + item('Ideas') + item('2026-07-03', '1') + item('2026-08-04', '2')
                + item('Letter', '1', '8') + item('Unresolved', '8') + p('After') + p('2026-04-02') + p('Tomorrow'))
        first, second = self.convert(body, {'word/numbering.xml': numbering})['entries']
        self.assertEqual([b.get('bulletDepth') for b in first['blocks']], [1, 2, None, None, None, None])
        self.assertEqual([b['text'] for b in first['blocks']], ['Ideas','2026-07-03','2026-08-04','Letter','Unresolved','After'])
        self.assertEqual(first['blocks'][1]['runs'], [{'text':'2026-07-03','bold':True}])
        self.assertEqual(second['blocks'][0]['text'], 'Tomorrow')
        entry, = self.convert(item('2026-07-03') + p('Body'))['entries']
        self.assertEqual([b['text'] for b in entry['blocks']], ['2026-07-03','Body'])
        self.assertNotIn('bulletDepth', entry['blocks'][0])

    def test_numbered_lists_keep_labels_restarts_and_saved_offsets(self):
        numbering = (f'<w:numbering xmlns:w="{W}"><w:abstractNum w:abstractNumId="1">'
            '<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl>'
            '<w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="lowerLetter"/><w:lvlText w:val="%1.%2)"/></w:lvl>'
            '<w:lvl w:ilvl="2"><w:start w:val="4"/><w:numFmt w:val="upperRoman"/><w:lvlRestart w:val="0"/>'
            '<w:lvlText w:val="(%3)"/></w:lvl></w:abstractNum>'
            '<w:num w:numId="1"><w:abstractNumId w:val="1"/><w:lvlOverride w:ilvl="0">'
            '<w:startOverride w:val="3"/></w:lvlOverride></w:num>'
            '<w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num></w:numbering>')
        def item(text, level=0, num=1):
            return (f'<w:p><w:pPr><w:numPr><w:ilvl w:val="{level}"/><w:numId w:val="{num}"/></w:numPr></w:pPr>'
                    f'<w:r><w:rPr><w:b/><w:highlight w:val="yellow"/></w:rPr><w:t>{text}</w:t></w:r></w:p>')
        body = (p('2026-04-01') + item('First') + item('🌱 seeds', 1) + item('Small', 2) +
                p('Aside.') + item('2026-09-01', 1) + item('Separate', num=2) +
                item('Next') + item('Again', 1) + item('More', 2))
        result = self.convert(body, {'word/numbering.xml':numbering})
        self.assertNotIn('listItems', result['coverage'])
        entry, = result['entries']
        self.assertEqual(reading_order(entry), ['3. First','  3.a) 🌱 seeds','    (IV) Small','Aside.',
                         '  3.b) 2026-09-01','1. Separate','4. Next','  4.a) Again','    (V) More'])
        block = entry['blocks'][1]
        self.assertEqual(block['runs'], [{'text':'  3.a) '}, {'text':'🌱 seeds','bold':True}])
        self.assertEqual(entry['bookmarks'][1]['segments'], [
            {'fieldId':block['id'],'raw':'🌱 seeds','start':7,'end':15}])

    def test_bullets_survive_quotes_and_image_only_items(self):
        numbering = (f'<w:numbering xmlns:w="{W}"><w:abstractNum w:abstractNumId="1">'
                     '<w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/></w:lvl></w:abstractNum>'
                     '<w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num></w:numbering>')
        props = '<w:numPr><w:numId w:val="1"/></w:numPr></w:pPr>'
        body = ('<w:p><w:pPr><w:pStyle w:val="Quote"/>' + props + '<w:r><w:t>Words</w:t></w:r></w:p>'
                '<w:p><w:pPr>' + props + picture_run('inline', 'image', 1) + '</w:p>')
        result = self.convert(body, {'word/numbering.xml':numbering,'word/media/a.jpg':b'fixture-JPEG'},
                              '<Relationship Id="image" Target="media/a.jpg"/>')
        quote, bullet, photo, _ = result['entries'][0]['blocks']
        self.assertEqual((quote['quote'], quote['text']), (True, '• Words'))
        self.assertEqual((bullet['bulletDepth'], bullet['text'], photo['type']), (1, '', 'media'))

    def test_unresolved_list_markers_still_report_missing_items(self):
        numbering = (f'<w:numbering xmlns:w="{W}"><w:abstractNum w:abstractNumId="1">'
            '<w:lvl w:ilvl="0"><w:numFmt w:val="ordinalText"/><w:lvlText w:val="%1."/></w:lvl>'
            '<w:lvl w:ilvl="1"><w:numFmt w:val="decimal"/><w:lvlText w:val="%9."/></w:lvl>'
            '<w:lvl w:ilvl="2"><w:numFmt w:val="decimal"/><w:lvlText w:val="%3."/>'
            '<w:start w:val="invalid"/></w:lvl></w:abstractNum>'
            '<w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num></w:numbering>')
        body = ''.join(f'<w:p><w:pPr><w:numPr><w:ilvl w:val="{i}"/><w:numId w:val="1"/></w:numPr></w:pPr>'
                       f'<w:r><w:t>Item {i}</w:t></w:r></w:p>' for i in range(4))
        result = self.convert(body, {'word/numbering.xml':numbering})
        self.assertEqual(result['coverage']['listItems'], 4)
        self.assertEqual(reading_order(result['entries'][0]), [f'Item {i}' for i in range(4)])

    def test_inherited_list_styles_levels_and_cancellation(self):
        def num_props(value):
            return '<w:numPr><w:numId w:val="%s"/></w:numPr>' % value
        styles = ('<w:styles xmlns:w="%s"><w:style w:type="numbering" w:styleId="ListDefinition">'
                  '<w:pPr>%s</w:pPr></w:style><w:style w:type="paragraph" w:styleId="BaseList">'
                  '<w:pPr>%s</w:pPr></w:style><w:style w:type="paragraph" w:styleId="Nested">'
                  '<w:basedOn w:val="BaseList"/></w:style></w:styles>' % (W, num_props('2'), num_props('3')))
        numbering = ('<w:numbering xmlns:w="%s"><w:abstractNum w:abstractNumId="9">'
                     '<w:lvl w:ilvl="0"><w:numFmt w:val="decimal"/></w:lvl>'
                     '<w:lvl w:ilvl="2"><w:numFmt w:val="bullet"/><w:pStyle w:val="Nested"/></w:lvl></w:abstractNum>'
                     '<w:abstractNum w:abstractNumId="10"><w:numStyleLink w:val="ListDefinition"/></w:abstractNum>'
                     '<w:num w:numId="2"><w:abstractNumId w:val="9"/></w:num>'
                     '<w:num w:numId="3"><w:abstractNumId w:val="10"/></w:num></w:numbering>' % W)
        def styled(text, direct=''):
            return ('<w:p><w:pPr><w:pStyle w:val="Nested"/>%s</w:pPr><w:r><w:t>%s</w:t></w:r></w:p>'
                    % (direct, text))
        body = styled('Embedded') + styled('Explicit level', '<w:numPr><w:ilvl w:val="0"/></w:numPr>') + styled('Ordinary', num_props('0'))
        files = {'word/styles.xml':styles, 'word/lists.xml':numbering}
        rels = '<Relationship Id="lists" Type="%s/numbering" Target="lists.xml"/>' % R
        entry, = self.convert(body, files, rels)['entries']
        self.assertEqual([b.get('bulletDepth') for b in entry['blocks']], [3, None, None])

    def test_quote_styles_preserve_text_formatting_and_entry_boundaries(self):
        styles = ('<w:styles xmlns:w="%s"><w:style w:styleId="ImportedStyle">'
                  '<w:name w:val="Block Quote"/><w:rPr><w:i/></w:rPr></w:style>'
                  '<w:style w:styleId="Speech"><w:basedOn w:val="ImportedStyle"/></w:style></w:styles>' % W)
        def styled(style, text):
            return '<w:p><w:pPr><w:pStyle w:val="' + style + '"/></w:pPr><w:r><w:t>' + text + '</w:t></w:r></w:p>'
        url = 'https://music.amazon.com/tracks/example'
        result = self.convert(p('My thoughts') + styled('Speech', '2026-12-01') + styled('IntenseQuote', url)
                              + p('My next thought'), {'word/styles.xml': styles})
        entry, = result['entries']
        before, date, link, after = entry['blocks']
        self.assertNotIn('quote', before)
        self.assertNotIn('quote', after)
        self.assertEqual((date['text'], date['quote'], date['runs']), ('2026-12-01', True, [{'text':'2026-12-01','italic':True}]))
        self.assertEqual((link['type'], link['quote'], link['text']), ('text', True, url))

    def test_imports_music_cards_without_converting_prose_or_store_links(self):
        song = 'https://music.amazon.co.uk/albums/B000000001?trackAsin=B000000002'
        link = '<w:hyperlink r:id="track"><w:r><w:t>Night Drive</w:t></w:r></w:hyperlink>'
        body = '<w:p>' + link + '</w:p><w:p><w:r><w:t>Remember </w:t></w:r>' + link + '</w:p>'
        ordinary = ['https://www.amazon.com/dp/book', 'https://a.co/something', 'https://open.spotify.com:bad/track/a']
        links = ['https://www.amazon.com/music/player/tracks/B000000002', 'https://music.apple.com/us/song/123']
        result = self.convert(body + ''.join(p(s) for s in ordinary + links),
                              relationships='<Relationship Id="track" Target="' + song + '" TargetMode="External"/>')
        blocks = result['entries'][0]['blocks']
        self.assertEqual((blocks[0]['type'], blocks[0]['url'], blocks[0]['title']), ('song', song, 'Night Drive'))
        self.assertEqual(blocks[1]['text'], 'Remember Night Drive')
        self.assertEqual(blocks[1]['runs'][-1]['href'], song)
        self.assertEqual([b['text'] for b in blocks[2:5]], ordinary)
        self.assertEqual([b['url'] for b in blocks[5:7]], links)

    def test_entity_and_empty(self):
        with self.assertRaisesRegex(ValueError, 'declarations'):
            self.convert('<!-- <!DOCTYPE -->')
        with self.assertRaisesRegex(ValueError,'No editable'):
            self.convert('<w:p/>')

    def test_heading_with_subject_and_writing_time(self):
        result = self.convert(p('Tides (Tuesday, February 3rd, 2026, at 9:15 PM):')
                              + p('The evening sky.') + p('December 7, 2026 — Morning') + p('A walk.'))
        evening, morning = result['entries']
        self.assertEqual((evening['title'], evening['date'], evening['writtenAt']),
                         ('Tides', '2026-02-03', '2026-02-03T21:15'))
        self.assertEqual(evening['blocks'][0]['text'], 'The evening sky.')
        self.assertNotIn('writingTimes', evening['blocks'][0])
        self.assertEqual(morning['title'], 'Morning')
        self.assertNotIn('writtenAt', morning)
        self.assertIsNone(dated_heading('Dinner (Sunday, December 6th, 2026, at 15:10 AM):'))
        self.assertEqual(dated_heading('2026-12-07 at 12:05:37 AM — Midnight')[2],
                         '2026-12-07T00:05:37')

    def test_weekday_heading_continues_across_paragraphs_and_soft_breaks(self):
        start = ('<w:p><w:bookmarkStart w:id="8" w:name="fixture"/><w:r><w:rPr>'
                 '<w:highlight w:val="cyan"/></w:rPr><w:t>Where Next?</w:t></w:r>'
                 '<w:bookmarkEnd w:id="8"/><w:r><w:t> (Tuesday,</w:t>')
        end = ('<w:t>February 3rd, 2026 at 9 PM):</w:t><w:br/><w:t>First line.</w:t>'
               '<w:br/><w:t>Second line.</w:t></w:r></w:p>')
        for split in ('</w:r></w:p><w:p><w:r>', '<w:br/>'):
            with self.subTest(split=split):
                result = self.convert(p('2026-02-02') + p('Before.') + start + split + end)
                earlier, entry = result['entries']
                self.assertEqual([b['text'] for b in earlier['blocks']], ['Before.'])
                self.assertEqual((entry['title'], entry['date'], entry['writtenAt']),
                                 ('Where Next?', '2026-02-03', '2026-02-03T21:00'))
                self.assertEqual(entry['titleRuns'], [{'text':'Where Next?', 'highlightColor':'#00FFFF'}])
                self.assertEqual(entry['bookmarks'][0]['segments'][0]['raw'], 'Where Next?')
                self.assertEqual([b['text'] for b in entry['blocks']], ['First line.\nSecond line.'])
                self.assertEqual(result['coverage'], {})
                self.assertEqual(result['warnings'], [])

    def test_split_weekday_heading_with_missing_year_uses_the_same_date_rules(self):
        heading = p('Where Next? (Tuesday,') + p('February 3rd at 9 PM):')
        _, entry = self.convert(p('2026-02-02') + heading + p('Body.'))['entries']
        self.assertEqual((entry['title'], entry['writtenAt']), ('Where Next?', '2026-02-03T21:00'))
        result = self.convert(heading + p('Body.'))
        entry, = result['entries']
        self.assertEqual((entry['title'], entry['date']), ('Where Next? (Tuesday, February 3rd at 9 PM)', ''))
        self.assertNotIn('writtenAt', entry)
        self.assertEqual(result['coverage'], {})

    def test_incomplete_weekday_heading_keeps_original_title_and_following_prose(self):
        heading = 'Where Next? (Tuesday,'
        body = ('<w:p><w:r><w:rPr><w:highlight w:val="yellow"/></w:rPr>'
                f'<w:t>{heading}</w:t></w:r></w:p>'
                '<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>Perhaps tomorrow.</w:t></w:r></w:p>')
        result = self.convert(body)
        entry, = result['entries']
        self.assertEqual((entry['title'], entry['date']), (heading, ''))
        self.assertNotIn('writtenAt', entry)
        self.assertEqual(entry['bookmarks'][0]['segments'][0]['raw'], heading)
        self.assertEqual(entry['blocks'][0]['runs'], [{'text':'Perhaps tomorrow.', 'bold':True}])
        self.assertEqual(result['coverage'], {'incompleteHeadings': 1})
        self.assertEqual(result['warnings'], [
            'Entries with incomplete date headings kept under Undated for review (1).'])
        result = self.convert(p('2026-02-02') + p('Before.\n' + heading + '\nBody.') +
                              p('2026-02-04') + p('After.') + p('Another Walk (Friday,'))
        self.assertEqual([(e['date'], e['blocks'][0]['text']) for e in result['entries']],
                         [('2026-02-02','Before.'), ('2026-02-03','Body.'), ('2026-02-04','After.'), ('','')])
        self.assertEqual(result['coverage'], {'incompleteHeadings': 1})

    def test_weekday_alone_requires_a_unique_day_between_two_explicit_dates(self):
        heading = 'What Do I See? (Tuesday,'
        for before, after, expected in [
            ('2026-02-02', '2026-02-04', '2026-02-03'),
            ('2026-01-02', '2025-12-28', '2025-12-30'),
            ('2026-02-02', '2026-02-11', ''),  # Two Tuesdays
            ('2026-02-04', '2026-02-06', ''),  # No Tuesday
            ('2026-02-02', '', ''),
            ('', '2026-02-04', ''),
        ]:
            with self.subTest(before=before, after=after):
                result = self.convert((p(before) if before else '') + p(heading) + p('Body.') +
                                      (p(after) if after else ''))
                entry = result['entries'][1 if before else 0]
                self.assertEqual(entry['date'], expected)
                self.assertEqual(entry['blocks'][0]['text'], 'Body.')
                self.assertNotIn('writtenAt', entry)
                if expected:
                    self.assertEqual(entry['title'], 'What Do I See?')
                    self.assertEqual(entry['inferredDateHeading'], heading)
                    self.assertEqual(result['coverage'], {})
                    self.assertEqual(result['warnings'], [])
                else:
                    self.assertEqual(entry['title'], heading)
                    self.assertNotIn('inferredDateHeading', entry)
                    self.assertEqual(result['coverage'], {'incompleteHeadings': 1})

    def test_inferred_weekday_preserves_title_highlights_and_bookmarks(self):
        heading = ('<w:p><w:bookmarkStart w:id="8" w:name="fixture"/><w:r><w:rPr>'
                   '<w:highlight w:val="cyan"/></w:rPr><w:t>Where Next?</w:t></w:r>'
                   '<w:bookmarkEnd w:id="8"/><w:r><w:t> (Tue,</w:t></w:r></w:p>')
        result = self.convert(p('2026-02-02') + heading + p('Body.') + p('2026-02-04'))
        _, entry, _ = result['entries']
        self.assertEqual(entry['titleRuns'], [{'text':'Where Next?', 'highlightColor':'#00FFFF'}])
        self.assertEqual(entry['bookmarks'][0]['segments'][0]['raw'], 'Where Next?')
        self.assertEqual(result['coverage'], {})

    def test_weekday_fragments_in_prose_lists_and_tables_stay_in_the_body(self):
        label = 'Where Next? (Tuesday,'
        body = (p('2026-02-02') + p('We left the harbor (Tuesday,') + p('before noon).') +
                p('A different day (Tuesday,') + p('but still in February).') +
                '<w:p><w:pPr><w:numPr><w:numId w:val="5"/></w:numPr></w:pPr>'
                f'<w:r><w:t>{label}</w:t></w:r></w:p>'
                '<w:tbl><w:tr><w:tc>' + p(label) + p('February 3rd, 2026):') + '</w:tc></w:tr></w:tbl>')
        result = self.convert(body)
        entry, = result['entries']
        self.assertEqual([b['text'] for b in entry['blocks']].count(label), 2)
        self.assertNotIn('incompleteHeadings', result['coverage'])
        self.assertNotIn('unmappedText', result['coverage'])

    def test_date_parser(self):
        self.assertIsNone(dated_heading('2026-04-31'))
        self.assertIsNone(dated_heading('December 3 is cold'))
        for v in ('Thu, Dec. 3rd, 2026', '12/3/2026', '3 December 2026','2026-12-03'):
            with self.subTest(v=v):
                self.assertEqual(dated_heading(v)[0], '2026-12-03')

    def test_compact_and_yearless_titles_use_surrounding_dates(self):
        result = self.convert(p('Beacon (12/29):') + p('First body.') +
                              p('Harbor(1/2/24):') + p('Second body.') +
                              p('Low Tide (1/5):') + p('Third body.') +
                              p('1/7/2024 — Estuary') + p('A number (4/10)') +
                              p('An invalid date (2/30):'))
        entries = result['entries']
        self.assertEqual([(e['title'], e['date']) for e in entries], [
            ('Beacon', '2023-12-29'), ('Harbor', '2024-01-02'),
            ('Low Tide', '2024-01-05'), ('Estuary', '2024-01-07')])
        self.assertEqual([b['text'] for b in entries[-1]['blocks']], ['A number (4/10)', 'An invalid date (2/30):'])
        self.assertEqual([e['blocks'][0]['text'] for e in entries[:3]], ['First body.', 'Second body.', 'Third body.'])

    def test_ambiguous_year_retains_original_month_and_day(self):
        entries = self.convert(p('2020-01-01') + p('A day.') + p('Estuary (5/14):') +
                               p('Next day.') + p('2025-01-01'))['entries']
        self.assertEqual((entries[1]['title'], entries[1]['date']), ('Estuary (5/14)', ''))
        self.assertEqual(entries[1]['blocks'][0]['text'], 'Next day.')

    def test_yearless_headings_can_be_slightly_out_of_order(self):
        entries = self.convert(p('2024-11-04') + p('First body.') +
                               p('Beacon (10/23)') + p('Second body.') +
                               p('Low Tide (11/18):') + p('Third body.') +
                               p('2024-11-06'))['entries']
        self.assertEqual([(e['title'], e['date'], e['blocks'][0]['text']) for e in entries[1:-1]], [
            ('Beacon', '2024-10-23', 'Second body.'), ('Low Tide', '2024-11-18', 'Third body.')])

    def test_yearless_headings_use_both_neighbors_across_new_year(self):
        for before, after, expected in [
            ('2025-01-05', '2024-12-26', '2024-12-30'),
            ('2025-01-02', '2025-01-05', '2024-12-30'),
            ('2024-12-31', '2025-01-03', '2024-12-30'),
            ('2024-04-01', '2024-10-01', ''),
            ('2023-12-01', '2025-01-01', ''),
        ]:
            with self.subTest(before=before, after=after):
                _, entry, _ = self.convert(p(before) + p('Beacon (12/30)') + p(after))['entries']
                self.assertEqual(entry['date'], expected)
                self.assertEqual(entry['title'], 'Beacon' if expected else 'Beacon (12/30)')

    def test_yearless_weekday_titles_keep_time_and_use_neighbors(self):
        body = (p('2026-04-17') + p('Earlier.') +
                p('Why Go? (Monday, April 20th, at 12:03 AM):') + p('A') +
                p('A Walk (Wednesday, April 22nd, at 3:07 AM):') + p('B') +
                p('Coast (Saturday, April 25th, at 1:36 AM):') + p('C') + p('2026-05-02'))
        result = self.convert(body)
        entries = result['entries'][1:-1]
        self.assertEqual([x['title'] for x in entries], ['Why Go?', 'A Walk', 'Coast'])
        self.assertEqual([x['writtenAt'] for x in entries],
                         ['2026-04-20T00:03', '2026-04-22T03:07', '2026-04-25T01:36'])
        self.assertEqual([x['blocks'][0]['text'] for x in entries], ['A','B','C'])
        self.assertEqual(self.convert(p('2025-12-30') + p('Walk (Friday, January 2nd at 3 PM):'))['entries'][1]['writtenAt'],
                         '2026-01-02T15:00')
        for context in ('',p('2025-04-18'),p('2026-04-18')+p('2032-01-01')):
            row = self.convert(context + p('Walk (Monday, April 20th, at 12:03 AM):'))['entries'][-1]
            self.assertEqual(row['date'], '')
            self.assertNotIn('writtenAt',row)
            self.assertIn('12:03 AM',row['title'])
        for label in ('Check back (April 99th, at 9 PM):', 'Text (May 7th, at 14:71):', 'we can go (May 7)'):
            self.assertIsNone(dated_heading(label))

    def test_hour_only_heading_splits_entries_and_keeps_local_time(self):
        body = (p('2026-02-21') + p('Earlier.') +
                p('Sunday Walk (Sunday, February 22nd, 2026 at 3 PM):') + p('Later.'))
        first, second = self.convert(body)['entries']
        self.assertEqual([b['text'] for b in first['blocks']], ['Earlier.'])
        self.assertEqual(second['title'], 'Sunday Walk')
        self.assertEqual(second['writtenAt'], '2026-02-22T15:00')
        self.assertEqual(second['blocks'][0]['text'], 'Later.')
        for clock, expected in [('3pm','15:00'), ('9\u202fa.m.','09:00'), ('12 AM','00:00'),
                                ('12 PM','12:00'), ('3:15 p.m.', '15:15')]:
            self.assertEqual(dated_heading('2026-02-22 at ' + clock)[2], '2026-02-22T' + expected)
        for clock in ('3', '13 PM', '0 AM', '9 PM here', 'nine'):
            self.assertIsNone(dated_heading('2026-02-22 at ' + clock))

    def test_redundant_meridiem_must_agree_with_the_24_hour_clock(self):
        first, second = self.convert(p('Dinner (Sunday, December 6th, 2026, at 17:30 PM):') +
                                     p('Supper.') + p('2026-12-07 at 00:04:09 am — Early') +
                                     p('Midnight.') + p('2026-12-07 at 17:30 AM'))['entries']
        self.assertEqual((first['title'],first['writtenAt']),('Dinner','2026-12-06T17:30'))
        self.assertEqual((second['title'],second['writtenAt']),('Early','2026-12-07T00:04:09'))
        self.assertEqual(second['blocks'][-1]['text'],'2026-12-07 at 17:30 AM')
        for clock, expected in [('12:04 AM','00:04'),('12:04 PM','12:04'),('7:30 PM','19:30'),
                                ('23:59','23:59'),('00:04','00:04'),('15:10 pm','15:10')]:
            self.assertEqual(dated_heading('2026-12-07 at '+clock)[2], '2026-12-07T'+expected)
        for clock in ('00:04 PM','24:00 PM','13:70 PM','19:15:62 PM'):
            self.assertIsNone(dated_heading('2026-12-07 at '+clock))

    def test_pages_date_colon_and_following_title(self):
        body = (p('4/15/2021:') + p('Words from Thursday.') +
                p('4/16/2021:') + p('Lake Notes:') + p('Words from Friday.') +
                p('April 17, 2021 at 4:30 PM:') + p('An ordinary opening.') + p('Lake Notes:'))
        result = self.convert(body)
        a, b, c = result['entries']
        self.assertEqual((a['title'], a['date'], [v['text'] for v in a['blocks']]),
                         ('4/15/2021', '2021-04-15', ['Words from Thursday.']))
        self.assertEqual((b['title'], b['date'], [v['text'] for v in b['blocks']]),
                         ('Lake Notes', '2021-04-16', ['Words from Friday.']))
        self.assertEqual((c['writtenAt'], [v['text'] for v in c['blocks']]),
                         ('2021-04-17T16:30', ['An ordinary opening.', 'Lake Notes:']))
        self.assertFalse(result['warnings'])
        for text in ('4/31/2021:', '4/16/2021::', 'On 4/16/2021:', '4/16/2021???'):
            with self.subTest(text=text):
                self.assertIsNone(dated_heading(text))

    def test_pages_date_soft_breaks_keep_runs_and_media(self):
        body = (p('4/15/2021') + '<w:p><w:r><w:t>Before</w:t><w:br/><w:t>this date</w:t>'
                '<w:br/><w:t>4/16/2021:</w:t><w:br/><w:t>Lake </w:t></w:r>'
                '<w:r><w:rPr><w:b/></w:rPr><w:t>Notes:</w:t></w:r>'
                '<w:r><w:cr/><w:t>Friday </w:t></w:r><w:hyperlink r:id="url"><w:r>'
                '<w:t>link</w:t></w:r></w:hyperlink><w:r><w:br/><w:t>here</w:t>'
                '<w:drawing><a:blip r:embed="photo"/></w:drawing><w:t>after photo</w:t></w:r></w:p>')
        rels = ('<Relationship Id="url" Target="https://example.org/" TargetMode="External"/>'
                '<Relationship Id="photo" Target="media/m.png"/>')
        a, b = self.convert(body, {'word/media/m.png': b'fixture'}, rels)['entries']
        self.assertEqual(a['blocks'][0]['text'], 'Before\nthis date')
        self.assertTrue(a['blocks'][0]['runs'][1]['softBreak'])
        self.assertEqual((b['date'], b['title']), ('2021-04-16', 'Lake Notes'))
        first, media, last = b['blocks']
        self.assertEqual((first['text'], last['text']), ('Friday link\nhere', 'after photo'))
        self.assertEqual(first['runs'][1], {'text':'link', 'href':'https://example.org/'})
        self.assertTrue(first['runs'][2]['softBreak'])
        self.assertEqual(media['items'][0]['type'], 'image')

    def test_plain_prose_links_quotes_and_list_items_are_not_titles(self):
        def styled(properties, text):
            return '<w:p><w:pPr>'+properties+'</w:pPr><w:r><w:t>'+escape(text)+'</w:t></w:r></w:p>'
        for markup, text in [
            (p('I realized this:'), 'I realized this:'),
            (p('I Learned:'), 'I Learned:'),
            (p('Example:'), 'Example:'),
            (p('I thought: I had something to say.'), 'I thought: I had something to say.'),
            (p('For example: a few notes.'), 'For example: a few notes.'),
            (p('Around noon I thought: this is prose.'), 'Around noon I thought: this is prose.'),
            (p('The time is 4:30.'), 'The time is 4:30.'),
            (p('Timer:30 seconds'), 'Timer:30 seconds'),
            (styled('<w:pStyle w:val="Quote"/>','Lake Notes:'), 'Lake Notes:'),
            (styled('<w:numPr><w:numId w:val="42"/></w:numPr>', 'Lake Notes:'), 'Lake Notes:'),
            ('<w:p><w:hyperlink r:id="web"><w:r><w:t>Lake Notes:</w:t></w:r></w:hyperlink></w:p>', 'Lake Notes:'),
        ]:
            with self.subTest(text=text,markup=markup):
                entry, = self.convert(p('4/16/2021:') + markup + p('Next Heading:'),
                    relationships='<Relationship Id="web" Target="https://example.org/" TargetMode="External"/>')['entries']
                self.assertEqual(entry['title'], '4/16/2021')
                self.assertEqual([b['text'] for b in entry['blocks']], [text, 'Next Heading:'])
        styles = ('<w:styles xmlns:w="%s"><w:style w:styleId="MyTitle"><w:name w:val="Heading 2"/>'
                  '</w:style></w:styles>' % W)
        entry, = self.convert(p('4/16/2021:')+styled('<w:pStyle w:val="MyTitle"/>', 'a quiet afternoon')+
                              p('Body.'), {'word/styles.xml':styles})['entries']
        self.assertEqual((entry['title'], entry['blocks'][0]['text']), ('a quiet afternoon', 'Body.'))

    def test_literal_line_breaks_can_separate_entries_in_one_text_run(self):
        body = (p('4/15/2021:') + '<w:p><w:r><w:rPr><w:i/></w:rPr><w:t xml:space="preserve">'
                'Earlier words.\n4/16/2021:\nLake Notes:\nFriday words.&#13;Second line.</w:t></w:r>'
                '<w:hyperlink r:id="link"><w:r><w:t> Link</w:t></w:r></w:hyperlink>'
                '<w:r><w:drawing><a:blip r:embed="photo"/></w:drawing><w:t>After photo</w:t></w:r></w:p>')
        rels = ('<Relationship Id="link" TargetMode="External" Target="https://example.org/"/>'
                '<Relationship Id="photo" Target="media/p.png"/>')
        earlier, friday = self.convert(body, {'word/media/p.png':b'fixture'}, rels)['entries']
        self.assertEqual([b['text'] for b in earlier['blocks']], ['Earlier words.'])
        self.assertEqual((friday['date'], friday['title']), ('2021-04-16','Lake Notes'))
        text, media, after = friday['blocks']
        self.assertEqual((text['text'],media['items'][0]['type'],after['text']), ('Friday words.\nSecond line. Link','image','After photo'))
        self.assertTrue(text['runs'][0]['italic'])
        self.assertEqual(text['runs'][-1]['href'], 'https://example.org/')

    def test_literal_newlines_keep_nonstructural_prose_quotes_and_links(self):
        prose = 'Before.\nOn 4/16/2021:\nLake Notes:\nAfter.'
        literal = 'Quoted text.\n4/17/2021:\nLake Notes:\nStill quoted.'
        body = (p('4/15/2021:') + p(prose)
                + '<w:p><w:pPr><w:pStyle w:val="Quote"/></w:pPr><w:r><w:t>'+literal+'</w:t></w:r></w:p>'
                + '<w:p><w:hyperlink r:id="link"><w:r><w:t>'+literal+'</w:t></w:r></w:hyperlink></w:p>'
                + p('4/18/2021:\nLake Notes: I kept this sentence together.'))
        first, last = self.convert(body, relationships='<Relationship Id="link" TargetMode="External" Target="https://example.org/"/>')['entries']
        self.assertEqual([b['text'] for b in first['blocks']], [prose,literal,literal])
        self.assertTrue(first['blocks'][1]['quote'])
        self.assertTrue(all(r['href']=='https://example.org/' for r in first['blocks'][2]['runs']))
        self.assertEqual((last['title'],last['blocks'][0]['text']), ('Lake Notes','I kept this sentence together.'))

    def test_pages_dated_headings_promote_plain_labels_and_keep_inline_prose(self):
        labels = [('Lake Notes', ''), ('Aster Ideas', 'An idea.'),
                  ('The Ideal Path','Where to start: at home.'), ('Juniper', '  An indented opening.'),
                  ('Free-write', ''), ('Post-Harbor Reflection', ''), ('Quiet mornings', ''), ('Flaws', '')]
        body = p('March 31, 2021') + p('A previously recognized entry.')
        for day, (title, prose) in enumerate(labels, 1):
            body += p(f'4/{day}/2021:') + p(title + ':' + (' '+prose if prose else '')) + p('Second paragraph.')
        earlier, *found = self.convert(body)['entries']
        self.assertEqual(earlier['blocks'][0]['text'], 'A previously recognized entry.')
        self.assertEqual(len(found),len(labels))
        for day, ((title, prose), entry) in enumerate(zip(labels,found),1):
            with self.subTest(title=title):
                self.assertEqual((entry['date'],entry['title']), (f'2021-04-{day:02d}',title))
                self.assertEqual([b['text'] for b in entry['blocks']], ([prose] if prose else [])+['Second paragraph.'])

    def test_split_heading_preserves_prose_runs_links_images_and_source_spacing(self):
        body = (p('2021-04-01') + p('Body.') + '<w:p/>' * 14
                + '<w:p><w:r><w:t>Last line.</w:t><w:br w:type="page"/><w:t>4/16/2021:</w:t>'
                '<w:br/><w:t>Harbor </w:t></w:r><w:r><w:t>Walk:</w:t></w:r>'
                '<w:r><w:rPr><w:b/></w:rPr><w:t> We read </w:t></w:r>'
                '<w:hyperlink r:id="url"><w:r><w:t>this</w:t></w:r></w:hyperlink>'
                '<w:r><w:br/><w:t>And saw </w:t><w:drawing><a:blip r:embed="pic"/></w:drawing></w:r></w:p>'
                + '<w:p/>' * 3 + p('Same entry: prose.'))
        rels = ('<Relationship Id="url" Target="https://example.org/" TargetMode="External"/>'
                '<Relationship Id="pic" Target="media/fixture.png"/>')
        first, second = self.convert(body, {'word/media/fixture.png':b'fixture'},rels)['entries']
        self.assertEqual([b['text'] for b in first['blocks']], ['Body.']+['']*14+['Last line.'])
        self.assertEqual((second['date'],second['title']), ('2021-04-16','Harbor Walk'))
        prose, media, *remaining = second['blocks']
        self.assertEqual(prose['text'], 'We read this\nAnd saw ')
        self.assertEqual(prose['runs'], [{'text':'We read ','bold':True},{'text':'this','href':'https://example.org/'},
                                         {'text':'\n','softBreak':True},{'text':'And saw '}])
        self.assertEqual(media['items'][0]['type'], 'image')
        self.assertEqual([b['text'] for b in remaining], ['']*3+['Same entry: prose.'])

    def test_oversized_dated_prose_is_audited_as_entry_text(self):
        prose = 'A walk along the water. ' * 12 + 'The end.'
        for label in ('2026-02-03 at 9 PM: ' + prose, prose + ' (2026-02-03 at 9 PM):'):
            with self.subTest(label=label):
                result = self.convert(p(label) + p('Later.') + p('2026-02-04 — Normal'))
                entry, normal = result['entries']
                self.assertEqual((entry['title'], entry['date'], entry['writtenAt']),
                                 ('2026-02-03', '2026-02-03', '2026-02-03T21:00'))
                self.assertEqual(reading_order(entry), [prose, 'Later.'])
                self.assertTrue(entry['reviewHeading'])
                self.assertNotIn('reviewHeading', normal)
                self.assertEqual(result['coverage'], {'oversizedHeadings':1})
                self.assertEqual(result['stats']['verifiedTextCharacters'], len(''.join((prose+'Later.').split())))
                self.assertNotIn(prose, str(result['warnings']))

    def test_oversized_heading_keeps_title_body_boundaries_formatting_and_marks(self):
        prose = 'The path was quiet. ' * 9 + 'We kept walking.'
        body = ('<w:p><w:r><w:t>2026-02-03 — </w:t></w:r>'
                '<w:bookmarkStart w:id="1" w:name="Keep"/>'
                '<w:r><w:rPr><w:highlight w:val="cyan"/></w:rPr><w:t>Quiet </w:t></w:r>'
                '<w:r><w:t>Morning:   🌊 </w:t></w:r>'
                f'<w:r><w:rPr><w:b/></w:rPr><w:t>{prose}</w:t></w:r>'
                '<w:bookmarkEnd w:id="1"/><w:r><w:br/><w:t>Next line</w:t></w:r></w:p>')
        result = self.convert(body)
        entry, = result['entries']
        self.assertEqual(entry['title'], 'Quiet Morning')
        self.assertEqual(entry['titleRuns'][0], {'text':'Quiet ', 'highlightColor':'#00FFFF'})
        block, = entry['blocks']
        self.assertEqual(block['text'], '  🌊 '+prose+'\nNext line')
        self.assertIn({'text':prose, 'bold':True}, block['runs'])
        segments = entry['bookmarks'][0]['segments']
        self.assertEqual([(s['fieldId'],s['raw']) for s in segments],
                         [('title','Quiet Morning'), (block['id'],'  🌊 '+prose)])
        self.assertEqual(segments[1]['end'],5+len(prose))
        self.assertEqual(result['coverage'],{'oversizedHeadings':1})

    def test_check_multisentence_headings_but_leave_real_titles_alone(self):
        prose = 'On the way we saw the sea. We stopped to study the birds.'
        body = (p('2026-02-01: ' + prose) + p('2026-02-02: Morning. Evening.')
                + p('2026-02-03:') + '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr>'
                '<w:r><w:t>' + prose + '</w:t></w:r></w:p>' + p('2026-02-04 — ' + 'a'*120))
        result = self.convert(body)
        first, second, third, fourth = result['entries']
        self.assertEqual([first['title'],second['title'],third['title'],fourth['title']],
                         ['2026-02-01','Morning. Evening.','2026-02-03','a'*120])
        self.assertEqual(reading_order(first),[prose])
        self.assertEqual(reading_order(third),[prose])
        self.assertEqual(result['coverage'],{'oversizedHeadings':2})

    def test_oversized_yearless_heading_never_reintroduces_prose_into_title(self):
        prose = 'On the way we saw the sea. We stopped to study the birds.'
        heading = p(prose + ' (April 3rd at 9 PM):')
        for prior, date in [('', ''), (p('2026-04-02'), '2026-04-03')]:
            result = self.convert(prior + heading)
            entry = result['entries'][-1]
            self.assertEqual((entry['title'],entry['date']),('April 3rd at 9 PM',date))
            self.assertEqual(reading_order(entry),[prose])
            self.assertNotIn(prose,entry.get('inferredDateHeading',''))
            self.assertEqual(result['coverage'],{'oversizedHeadings':1})

    def test_explicit_styled_title_can_contain_a_colon(self):
        entry, = self.convert(p('4/16/2021:') + '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr>'
                              '<w:r><w:t>Travels: A Quiet Morning</w:t></w:r></w:p>'+p('Prose.'))['entries']
        self.assertEqual((entry['title'],entry['blocks'][0]['text']), ('Travels: A Quiet Morning','Prose.'))


if __name__ == '__main__':
    unittest.main()
