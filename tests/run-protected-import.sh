#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
scratch=$(mktemp -d "${TMPDIR:-/tmp}/virtue-protected-import.XXXXXX")
trap 'rm -rf "$scratch"' EXIT
/usr/bin/python3 - "$scratch" <<'PY'
import sys
from pathlib import Path
from zipfile import ZipFile
import wave
with wave.open(str(Path(sys.argv[1]) / "Preview.wav"), "wb") as audio:
    audio.setparams((1,2,8000,0,"NONE",""))
    audio.writeframes(bytes(16000))

for name in ("Harbor", "Public"):
    drawing = '<w:p><w:r><w:drawing><a:blip r:embed="photo"/></w:drawing></w:r></w:p>' if name == "Harbor" else ""
    with ZipFile(Path(sys.argv[1]) / (name + ".docx"), "w") as doc:
        doc.writestr("word/document.xml", f"""
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
 xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
 xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><w:body>
 <w:p><w:r><w:t>2026-02-03: {name}</w:t></w:r></w:p>
 <w:p><w:r><w:t>Synthetic journal entry.</w:t></w:r></w:p>{drawing}
</w:body></w:document>""")
        if drawing:
            doc.writestr("word/_rels/document.xml.rels", '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="photo" Target="media/photo.png"/></Relationships>')
            doc.writestr("word/media/photo.png", b"\x89PNG\r\n\x1a\n")
PY
VIRTUE_PROTECTED_IMPORT_TEST=1 ./build.sh "$scratch/ProtectedImportCheck.app"
"$scratch/ProtectedImportCheck.app/Contents/MacOS/Virtue" --smoke-test
