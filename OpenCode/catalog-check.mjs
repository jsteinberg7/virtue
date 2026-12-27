import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'

const catalog = JSON.parse(readFileSync(process.argv[2],'utf8'))
assert.deepEqual(Object.keys(catalog).sort(), ['anthropic','chatgpt','openai'])
for (const models of Object.values(catalog)) {
    assert.equal(new Set(models.map(m => m.id)).size, models.length)
    assert.equal(new Set(models.map(m => m.name)).size, models.length)
    for (const model of models) {
        assert.deepEqual(Object.keys(model).sort(), ['id','name'])
        assert.match(model.id, /^(?!sk-)[A-Za-z0-9][A-Za-z0-9._-]{0,159}$/)
        assert.ok(model.name.trim() && model.name !== model.id)
    }
}
// Match the models exercised by the synthetic cloud route tests. The API
// catalog must not leak into the ChatGPT list during asynchronous startup.
assert.ok(catalog.openai.some(m => m.id === 'gpt-5.4' && m.name === 'GPT-5.4'))
assert.ok(catalog.chatgpt.some(m => m.id === 'gpt-6.2-sol' && m.name === 'GPT-6.2 Sol'))
assert.ok(!catalog.chatgpt.some(m => m.id === 'gpt-5.4'))
assert.ok(catalog.anthropic.some(m => m.id === 'claude-sonnet-4-6' && m.name === 'Claude Sonnet 4.6'))
console.log('PASS OpenCode offline model names and account-specific catalogs')
