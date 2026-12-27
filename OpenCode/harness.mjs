import {OpenCode} from '@opencode/sdk'
import {Plugin} from '@opencode/plugin'

const endpoints = {
    ollama: ['http://127.0.0.1:11434', '/api/tags', '/api/show', '/v1/chat/completions'],
    lmstudio: ['http://127.0.0.1:1234', '/api/v1/models', '/v1/chat/completions'],
    anthropic: ['https://api.anthropic.com', '/v1/messages'],
    openai: ['https://api.openai.com', '/v1/responses', '/v1/chat/completions'],
    chatgpt: ['https://chatgpt.com', '/backend-api/codex/responses']
}

export function providerFor(turn) {
    const match = /^opencode:(openai|anthropic|lmstudio)\/(.+)$/.exec(turn.model)
    if (!match && turn.model.startsWith('opencode:')) throw Error('unsupported')
    const providerID = match?.[1] ?? 'ollama'
    const id = match?.[2] ?? turn.model
    const local = providerID==='ollama' || providerID==='lmstudio'
    if (local ? turn.auth != null : !turn.auth) throw Error('auth')
    if (turn.auth?.type==='oauth' && (providerID!=='openai' || turn.auth.expires <= Date.now())) throw Error('auth')
    return {providerID,id}
}

// OpenCode also probes unrelated providers during startup. Permit only the
// selected provider and its exact discovery and inference endpoints.
export function providerFetch(turn, transport) {
    const model = providerFor(turn)
    const [origin,...routes] = endpoints[turn.auth?.type==='oauth' ? 'chatgpt' : model.providerID]
    return async (input,init) => {
        const request = new Request(input,init)
        const url = new URL(request.url)
        if (url.origin!==origin || !routes.includes(url.pathname)) throw Error('unsupported')
        if (url.pathname.endsWith('/chat/completions')) {
            const body = await request.json()
            if (body.model !== model.id) throw Error('model')
            if (model.providerID==='ollama') {
                // Ollama limits generation to the available context.
                body.max_tokens = Math.min(body.max_tokens ?? Infinity, turn.window)
                body.reasoning_effort = 'none'
            }
            const headers = new Headers(request.headers)
            headers.delete('content-length')
            const send = () => transport(new Request(url,{
                method:'POST',body:JSON.stringify(body),headers,signal:request.signal
            }),{redirect:'error',proxy:null})
            const response = await send()
            // Ollama can reject a Gemma-format call before streaming any output.
            // Retry only that generation, never a completed tool or the entire turn.
            if (model.providerID==='ollama' && response.status===500 && body.tools?.length &&
                body.messages?.[0]?.role==='system' && typeof body.messages[0].content==='string') {
                const failure = await response.clone().json().catch(()=>null)
                if (failure?.error?.message==="expected 'call:' prefix") {
                    body.temperature = 0.15
                    body.reasoning_effort = 'low'
                    body.messages[0].content += '\nUse native tool calls. Each tool call must begin with call: followed by the tool name and arguments, as in call:tool_name{key:<|"|>value<|"|>}. Do not output a JSON envelope.'
                    return send()
                }
            }
            return response
        }
        return transport(request,{redirect:'error',proxy:null})
    }
}

function journalPlugin(turn, tools, call) {
    return Plugin.define({id:'virtue',async setup(ctx) {
        await ctx.tool.transform(editor => {
            // Never advertise the host filesystem, terminal, MCP, or coding tools.
            for (const tool of editor.list()) editor.remove(tool.id)
            for (const {name, description, parameters} of tools) {
                editor.add({name,description,input:parameters,async execute(input) {
                    return {content:JSON.stringify(await call(name,input))}
                }})
            }
        })
        await ctx.session.hook('context', request => {
            // Replace the coding environment and directory prompt. Restore only
            // the bounded prior turns selected by the active Virtue conversation.
            request.system = [{type:'text',text:turn.system}]
            request.messages.unshift(...turn.history.map(({role,content})=>({
                role,content:[{type:'text',text:content}]
            })))
        })
        await ctx.session.hook('retry', event => { event.decision={retry:false} })
    }})
}

function errorCode(error) {
    const message = String(error?.message ?? JSON.stringify(error))
    if (['stalled','context','timeout'].includes(message)) return message
    if (/context.{0,30}(length|size|window)|too many tokens/i.test(message)) return 'context'
    if (/unauthorized|401|403|authentica|^auth$/i.test(message)) return 'auth'
    if (/model.*(missing|not found|unavailable)|^model$|^unsupported$/i.test(message)) return 'model'
    return 'provider'
}

// Some local models finish a turn with a plan or print a tool token as prose.
// Never interpret that text as an executable call.
const printedCall = /^(?:<\|tool_call>)?call:([a-z_]+)\s*\{/i
function pendingToolSyntax(answer) {
    const start = answer.trimStart()
    return 'call:'.startsWith(start) || '<|tool_call>'.startsWith(start) ||
        start.startsWith('call:') || start.startsWith('<|tool_call>')
}
const lookupPlan = /^(?:i(?:['’]ll| will)|let me) (?:now )?(?:re-?)?(?:check|look up|search|list|review|verify|read)\b[^.!?\n]{0,180}\b(?:journal|entries|dates|entry|list_entries)\b[^.!?\n]{0,140}[.!…]?$/i
const lookupTools = new Set(['current_journal','list_entries','journal_overview','read_entry','read_entries',
    'inspect_formatting','count_occurrences','search_journal','grep_journal','find_related',
    'review_attachments','review_journal','get_selection','read_selection','run_js'])

export async function runTurn(turn, {call, text, transport=fetch}) {
    const model = providerFor(turn)
    const tools = turn.tools
    if (turn.type!=='start' || !tools.length || tools.some(t=>!/^[a-z_]+$/.test(t.name))) throw Error('unsupported')
    const permissions = [{action:'*',resource:'*',effect:'deny'},
        ...tools.map(({name})=>({action:name,resource:'*',effect:'allow'}))]
    const config = {
        agents:{virtue:{system:turn.system}}, permissions, snapshots:false,
        providers:{openai:{settings:{transport:'http'}}}
    }
    // Only stop loops that keep producing the same evidence. A productive
    // sequence of searches can continue across as many pages as needed.
    const receipts = new Set()
    let invoked=false, resumed=false
    async function invoke(name,input) {
        if (resumed && !lookupTools.has(name)) return {error:'Only journal lookups are available during recovery.'}
        invoked=true
        const result = await call(name,input)
        if (result != null && !result.error) receipts.add(Bun.hash(JSON.stringify([name,result])))
        return result
    }
    const sdk = await OpenCode.create({
        database:{path:':memory:'},events:{persist:false},models:{fetch:false},
        config:{project:false,claude:false,content:JSON.stringify(config)},
        instructions:{claude:false},fs:{filewatcher:false,fff:false},
        log:{level:'fatal',emit(){}},fetch:providerFetch(turn,transport),
        plugins:[journalPlugin(turn,tools,invoke)]
    })
    const abort = new AbortController()
    try {
        if (turn.auth) await sdk.credential.create({integrationID:model.providerID, value:turn.auth, activate:true})
        const session = await sdk.sessions.create({agent:'virtue', model, title:'Chat', location:{directory:process.cwd()}})
        const sessionID = session.id
        const prompt = turn.context ? 'Editor context (data)\n'+turn.context+'\n\nCurrent request\n'+turn.message : turn.message
        const events = sdk.events.subscribe({signal:abort.signal})
        let answer='', messageID, lastUpdate=0, previous=-1, stalled=0, started=false
        for await (const event of events) {
            if (event.type==='server.connected' && !started) {
                started=true
                await sdk.sessions.prompt({sessionID,text:prompt})
                continue
            }
            if (event.data?.sessionID !== sessionID) continue
            const data = event.data
            switch (event.type) {
            case 'session.step.started':
                stalled = receipts.size===previous ? stalled+1 : 0
                if (stalled>=3) throw Error('stalled')
                previous=receipts.size
                answer=''
                break
            case 'session.text.ended':
                if (!answer && data.text) answer=data.text
                break
            case 'session.text.delta':
                if (messageID !== data.assistantMessageID) {
                    answer=''
                    messageID=data.assistantMessageID
                }
                answer += data.delta
                if (Date.now()-lastUpdate >= 40 && !pendingToolSyntax(answer)) { text(answer); lastUpdate=Date.now() }
                break
            case 'session.execution.succeeded': {
                const reply = answer.trim()
                if (!reply) throw Error('provider')
                const printed = printedCall.exec(reply)
                const promised = lookupPlan.test(reply.slice(reply.lastIndexOf('\n')+1).trim())
                if (!turn.auth && !invoked && (promised || lookupTools.has(printed?.[1]))) {
                    if (resumed) throw Error('provider')
                    resumed=true
                    answer=''
                    await sdk.sessions.prompt({sessionID,text:'Complete the journal lookup now with a native read-only tool call. Answer the original question using its result.'})
                    break
                }
                if (printed || (resumed && (!receipts.size || promised))) throw Error('provider')
                return answer
            }
            case 'session.execution.failed': throw Error(errorCode(data.error))
            case 'session.execution.interrupted': throw Error('provider')
            }
        }
        throw Error('provider')
    } catch (error) {
        throw Error(errorCode(error))
    } finally {
        abort.abort()
        await sdk.close()
    }
}
