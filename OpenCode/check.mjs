import assert from 'node:assert/strict'

assert.ok(process.env.HOME && process.env.HOME === process.env.TMPDIR)
globalThis.fetch = async () => { throw Error('Network disabled') }
const {providerFetch, providerFor, runTurn} = await import('./harness.mjs')
const turn = {
    type:'start',model:'fixture:latest',system:'Synthetic journal assistant',window:8192,
    message:'Count that word.',history:[{role:'user',content:'Look for iris.'},{role:'assistant',content:'Okay.'}],
    tools:[{name:'grep_journal',description:'Search the journal.', parameters:{
        type:'object',properties:{pattern:{type:'string'}},required:['pattern'],additionalProperties:false
    }}]
}
assert.throws(()=>providerFor({...turn,model:'opencode:openai/gpt-5.4'}), /auth/)
assert.throws(()=>providerFor({...turn,auth:{type:'key',key:'sample'}}), /auth/)
const deny = providerFetch(turn, () => assert.fail('Unexpected network'))
for (const target of ['https://api.openai.com/v1/responses','http://127.0.0.1:11434/api/pull',
                      'http://127.0.0.1:1234/api/v1/models','http://localhost:11434/api/show']) {
    await assert.rejects(deny(target), /unsupported/)
}

const requests = [], executed = [], stream = [], scripted = []
async function transport(request,options) {
    const url = new URL(request.url)
    assert.equal(url.origin,'http://127.0.0.1:11434')
    assert.equal(options.redirect,'error')
    if (url.pathname==='/api/tags') return Response.json({models:[{
        name:turn.model,model:turn.model,digest:'abc',size:500,modified_at:'2026-01-01T00:00:00Z',
        details:{format:'gguf',family:'llama',parameter_size:'4B',quantization_level:'Q4'}
    }]})
    if (url.pathname==='/api/show') return Response.json({
        capabilities:['completion','tools'],model_info:{'llama.context_length':8192}
    })
    assert.equal(url.pathname,'/v1/chat/completions')
    requests.push(await request.json())
    const delta = scripted.length ? scripted.shift() : requests.length===1 ? {role:'assistant',tool_calls:[
        {index:0,id:'call_1',type:'function',function:{name:'grep_journal',arguments:'{"pattern":"iris"}'}}
    ]} : {role:'assistant',content:'Found 17.'}
    function chunk(delta,finish_reason) {
        return 'data: '+JSON.stringify({id:'abc',object:'chat.completion.chunk',created:12345,model:turn.model,
            choices:[{index:0,delta,finish_reason}]})+'\n\n'
    }
    return new Response(chunk(delta,null)+chunk({},delta.tool_calls?'tool_calls':'stop')+'data: [DONE]\n\n',
        {headers:{'Content-Type':'text/event-stream'}})
}
const answer = await runTurn(turn,{transport,call:async(name,input)=>{
    executed.push([name,input]); return {count:17}
},text:value=>stream.push(value)})
assert.equal(requests.length,2)
for (const body of requests) {
    assert.deepEqual(body.tools.map(t=>t.function.name),['grep_journal'])
    assert.deepEqual(body.messages.slice(0,4).map(m=>[m.role,m.content]),[
        ['system',turn.system],['user','Look for iris.'],['assistant','Okay.'],['user',turn.message]
    ])
}
assert.deepEqual(executed,[['grep_journal',{pattern:'iris'}]])
assert.equal(requests[1].messages.at(-1).role,'tool')
assert.match(requests[1].messages.at(-1).content,/"count":17/)
assert.equal(answer,'Found 17.')
assert.equal(stream.at(-1),answer)
console.log('PASS OpenCode tool isolation, history, search, streamed answer and network boundaries')

const malformed = () => Response.json({error:{message:"expected 'call:' prefix"}},{status:500})
const attempts = []
const retry = providerFetch(turn, async (req,options)=>{
    assert.equal(req.url,'http://127.0.0.1:11434/v1/chat/completions')
    assert.equal(options.redirect,'error')
    attempts.push(await req.json())
    return malformed()
})
const request = {method:'POST',body:JSON.stringify({
    model:turn.model,tools:turn.tools,messages:[{role:'system',content:turn.system},{role:'user',content:turn.message}]
})}
const url = 'http://127.0.0.1:11434/v1/chat/completions'
assert.equal((await retry(url,request)).status,500)
assert.equal(attempts.length,2)
assert.equal(attempts[0].messages[0].content,turn.system)
assert.match(attempts[1].messages[0].content,/call:tool_name/)
assert.deepEqual(attempts[1].messages.slice(1),attempts[0].messages.slice(1))
assert.deepEqual(attempts[1].tools,attempts[0].tools)
let failures=0
const unrelated=providerFetch(turn, async ()=>{ failures++; return new Response('error',{status:500}) })
assert.equal(await (await unrelated(url,request)).text(),'error')
assert.equal(failures,1)
console.log('PASS Ollama malformed tool-call recovery is bounded and specific')

const plan = {role:'assistant',content:'I will check the journal to list the most recent entries.'}
const printed = {role:'assistant',content:'call:grep_journal{pattern:<|"|>iris<|"|>}<tool_call|>'}
const lookup = {role:'assistant',tool_calls:[{index:0,id:'call_2',type:'function',function:{name:'grep_journal',arguments:'{"pattern":"iris"}'}}]}
for (const unfinished of [plan,printed]) {
    scripted.push(unfinished,lookup,{role:'assistant',content:'Verified 17.'})
    const before=requests.length
    const result=await runTurn(turn,{transport,call:async(name,input)=>{
        executed.push([name,input]); return {count:17}
    },text:value=>stream.push(value)})
    assert.equal(result,'Verified 17.')
    assert.equal(requests.length,before+3)
    assert.equal(requests.at(-1).messages.at(-1).role,'tool')
    assert(!stream.includes(printed.content))
}
assert.equal(executed.length,3)
scripted.push(plan,plan)
const before=requests.length
await assert.rejects(runTurn(turn,{transport,call:()=>assert.fail(),text:()=>{}}),/provider/)
assert.equal(requests.length,before+2)
console.log('PASS unfinished local lookups get one read-only continuation and require real tool results')

const edit = {role:'assistant',tool_calls:[{index:0,id:'call_edit',type:'function',function:{name:'replace_text',arguments:'{}'}}]}
const editable={...turn,tools:[...turn.tools,{name:'replace_text',description:'Change an entry',parameters:{type:'object',properties:{}}}]}
let edits=0
scripted.push(plan,edit,{role:'assistant',content:'Done.'})
await assert.rejects(runTurn(editable,{transport,call:async()=>{edits++; return {ok:true}},text:()=>{}}),/provider/)
assert.equal(edits,0)
assert.equal(scripted.length,0)
console.log('PASS lookup recovery cannot execute an edit')

// A continuation can issue a scoped batch read without 25 individual lookups.
const rangeArgs={count:25,order:'newest',question:'What changed on the trip?'}
const batchTurn={...turn,message:'Read my last 25 entries.',tools:[{
    name:'read_entries',description:'Read a range of entries.',parameters:{type:'object',properties:{
        count:{type:'integer',minimum:1},question:{type:'string'},order:{type:'string',enum:['newest','oldest']}
    },required:['count','question'],additionalProperties:false}
}]}
scripted.push(plan,{role:'assistant',tool_calls:[{index:0,id:'call_batch',type:'function',function:{
    name:'read_entries',arguments:JSON.stringify(rangeArgs)
}}]},{role:'assistant',content:'The weather cleared.'})
let reviews=0
const reviewed=await runTurn(batchTurn,{transport,call:async(name,input)=>{
    assert.equal(name,'read_entries')
    assert.deepEqual(input,rangeArgs)
    reviews++
    return {entriesReviewed:25,order:'newest',offset:0,total:30,answer:'The weather cleared.'}
},text:()=>{}})
assert.equal(reviews,1)
assert.match(requests.at(-1).messages.at(-1).content,/"entriesReviewed":25/)
assert.equal(reviewed,'The weather cleared.')
console.log('PASS scoped reading in one read-only OpenCode tool call')
