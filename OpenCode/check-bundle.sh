#!/bin/sh
# Exercise exactly what ships, away from the source tree and its node_modules.
set -eu
bundle=$(cd "$1" && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cd "$work"
cat > fixture.mjs <<'JS'
globalThis.fetch = async request => {
    const model = 'fixture:latest'
    switch (request.url) {
    case 'http://127.0.0.1:11434/api/tags':
        return Response.json({models:[{name:model,model,digest:'abc',size:500,modified_at:'2026-01-01T00:00:00Z',
            details:{format:'gguf',family:'llama',parameter_size:'4B',quantization_level:'Q4'}}]})
    case 'http://127.0.0.1:11434/api/show':
        return Response.json({capabilities:['completion','tools'],model_info:{'llama.context_length':8192}})
    case 'http://127.0.0.1:11434/v1/chat/completions': {
        const body = await request.json()
        if (body.model !== model || body.messages.at(-1).content !== 'hello') throw Error('Unexpected input')
        const chunk = (delta,finish_reason=null) => 'data: '+JSON.stringify({id:'test',object:'chat.completion.chunk',
            created:12345,model,choices:[{index:0,delta,finish_reason}]})+'\n\n'
        return new Response(chunk({role:'assistant',content:'Hello!'})+chunk({},'stop')+'data: [DONE]\n\n',
            {headers:{'Content-Type':'text/event-stream'}})
    }
    default: throw Error('Unexpected request')
    }
}
JS
env -i PATH=/usr/bin:/bin HOME="$work" CFFIXED_USER_HOME="$work" TMPDIR="$work" BUN_RUNTIME_TRANSPILER_CACHE_PATH=0 \
    /usr/bin/sandbox-exec -p '(version 1)(allow default)(deny network*)' \
    "$bundle/runtime" --no-install --preload "$work/fixture.mjs" "$bundle/host.mjs" > output <<'JSON'
{"type":"start","model":"fixture:latest","message":"hello","system":"Reply briefly.","history":[],"window":8192,"tools":[{"name":"count","description":"Count","parameters":{"type":"object","properties":{},"additionalProperties":false}}]}
JSON
python3 - <<'PY'
import json
with open('output') as stream:
    frames = [json.loads(line) for line in stream]
if not frames or frames[-1] != {'type':'done', 'answer':'Hello!'} or any(f.get('type')!='text' for f in frames[:-1]):
    raise SystemExit('Packaged OpenCode failed the offline greeting test: ' + str(frames))
print('PASS packaged OpenCode greeting')
PY
