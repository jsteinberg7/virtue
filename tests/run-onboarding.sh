#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
scratch=$(mktemp -d "${TMPDIR:-/tmp}/virtue-onboarding.XXXXXX")
trap 'rm -rf "$scratch"' EXIT
/usr/bin/python3 - "$scratch/Harbor.docx" <<'PY'
import sys
from zipfile import ZipFile

with ZipFile(sys.argv[1], "w") as doc:
    doc.writestr("word/document.xml", """
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
 <w:p><w:r><w:t>2026-02-03: Lighthouse</w:t></w:r></w:p>
 <w:p><w:r><w:t>Synthetic first entry.</w:t></w:r></w:p>
 <w:p><w:r><w:t>Where Next? (Tuesday,</w:t></w:r></w:p>
 <w:p><w:r><w:t>Synthetic second entry.</w:t></w:r></w:p>
</w:body></w:document>""")
PY
app="$scratch/OnboardingCheck.app"
VIRTUE_BUNDLE_ID="com.virtue.OnboardingCheck.$(uuidgen)" VIRTUE_ONBOARDING_TEST=1 sh build.sh "$app"
"$app/Contents/MacOS/Virtue" --smoke-test
"$app/Contents/MacOS/Virtue" --smoke-test --first-import
"$app/Contents/MacOS/Virtue" --smoke-test --first-import --encrypted
"$app/Contents/MacOS/Virtue" --smoke-test --encrypted
