import assert from 'node:assert/strict'

// Run from a fresh directory with HOME, TMPDIR and CFFIXED_USER_HOME set to it.
assert.ok(process.env.HOME && process.env.HOME===process.env.CFFIXED_USER_HOME &&
          process.env.HOME===process.env.TMPDIR, 'Run the cloud fixture in an isolated home')
const direct = []
globalThis.fetch = async () => { direct.push('unexpected'); throw Error('No network in tests') }
const {runTurn} = await import('./harness.mjs')

const key = {type:'key',key:'synthetic-key'}
const oauth = {type:'oauth',methodID:'chatgpt-browser',access:'synthetic-access',refresh:'',
    expires:Date.now()+600000,metadata:{accountID:'synthetic-account'}}
const studio = 'fixture/local'
// Local provider discovery runs once per SDK process.
const scenarios = [
    ['lmstudio/'+studio,undefined,'http://127.0.0.1:1234/v1/chat/completions'],
    ['openai/gpt-5.4',key, 'https://api.openai.com/v1/responses'],
    ['openai/gpt-6.2-sol',oauth,'https://chatgpt.com/backend-api/codex/responses'],
    ['anthropic/claude-sonnet-4-6',key,'https://api.anthropic.com/v1/messages?beta=true']
]
for (const [model,auth,url] of scenarios) {
    const calls = []
    const turn = {type:'start',model:'opencode:'+model,auth,message:'Hello',history:[],system:'Reply briefly.',
        tools:[{name:'count',description:'Count',parameters:{type:'object',properties:{},additionalProperties:false}}],window:8192}
    const transport = async (request,options) => {
        if (request.url==='http://127.0.0.1:1234/api/v1/models') return Response.json({models:[{
            type:'llm',key:studio,display_name:'Sample',loaded_instances:[{id:studio,config:{context_length:8192}}],
            max_context_length:8192,capabilities:{vision:false,trained_for_tool_use:true}
        }]})
        calls.push({url:request.url,method:request.method,model:(await request.json()).model,
            token:request.headers.get('authorization'),key: request.headers.get('x-api-key'),
            account:request.headers.get('chatgpt-account-id'),redirect:options.redirect})
        return Response.json({error:{message:'Unauthorized',type:'authentication_error'}},{status:401})
    }
    const result = await runTurn(turn,{transport,call:()=>assert.fail(),text:()=>assert.fail()}).catch(error=>error.message)
    assert.equal(result,'auth')
    assert.deepEqual(direct,[])
    assert.deepEqual(calls,[{
        url,method:'POST',model:model.slice(model.indexOf('/')+1),
        token:auth===oauth ? 'Bearer synthetic-access' : model.startsWith('openai/') ? 'Bearer synthetic-key' : null,
        key:model.startsWith('anthropic/') ? 'synthetic-key' : null,
        account:auth===oauth ? 'synthetic-account' : null, redirect:'error'
    }])
}
console.log('PASS OpenCode LM Studio, OpenAI API, ChatGPT and Anthropic routes with mocked authentication errors')
