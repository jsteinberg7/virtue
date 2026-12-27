// Build-time only. package.sh runs this in an empty home without network access.
import assert from 'node:assert/strict'
import {writeFileSync} from 'node:fs'

const home = process.env.HOME
assert.ok(home && home === process.env.CFFIXED_USER_HOME && home === process.env.TMPDIR,
    'Generate the model catalog in an isolated home')
globalThis.fetch = async () => { throw Error('Model discovery is offline') }
const {OpenCode} = await import('@opencode/sdk')

async function models(providerID, value, baseURL) {
    const sdk = await OpenCode.create({
        database:{path:':memory:'}, events:{persist:false}, models:{fetch:false},
        config:{project:false,claude:false}, instructions:{claude:false},
        fs:{filewatcher:false,fff:false}, log:{level:'fatal',emit(){}}, fetch:globalThis.fetch
    })
    try {
        await sdk.credential.create({integrationID:providerID, value, activate:true})
        // Discovery starts on the first list call. Even for ChatGPT, OpenCode
        // can initially return the API-key catalog while loading the login.
        const deadline = Date.now() + 10000
        do {
            const {data} = await sdk.model.list({location:{directory:process.cwd()}, types:['chat']})
            const choices = data.filter(m =>
                m.providerID === providerID && m.settings?.baseURL === baseURL &&
                m.enabled && m.status === 'active' && m.capabilities.tools &&
                m.capabilities.input.includes('text') && m.capabilities.output.includes('text') &&
                // Skip pricing/speed aliases for the same underlying model.
                m.id === m.modelID)
            if (choices.length) {
                const specialized = m => Number(/-(healthcare|cyber|audio)(-|$)/.test(m.id))
                return choices.sort((a,b) => specialized(a) - specialized(b) ||
                    b.time.released - a.time.released || a.id.localeCompare(b.id, 'en'))
                    .map(({id,name}) => ({id,name}))
            }
            await Bun.sleep(25)
        } while (Date.now() < deadline)
        throw Error('No bundled OpenCode models for ' + baseURL)
    } finally {
        await sdk.close()
    }
}

const key = {type:'key',key:'synthetic-key'}
const oauth = {type:'oauth',methodID:'chatgpt-browser',access:'synthetic-access',
    refresh:'',expires:Date.now()+600000,metadata:{accountID:'synthetic-account'}}
const catalog = {
    openai:await models('openai',key,'https://api.openai.com/v1'),
    chatgpt:await models('openai',oauth,'https://chatgpt.com/backend-api/codex'),
    anthropic:await models('anthropic',key,'https://api.anthropic.com/v1')
}
writeFileSync(process.argv[2], JSON.stringify(catalog) + '\n')
