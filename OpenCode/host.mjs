import {createInterface} from 'node:readline'
import {runTurn} from './harness.mjs'

// One process per turn. Serialize calls to the editor even if a model
// requests several tools in one step. Never send raw exceptions over stdout.
const input = createInterface({input:process.stdin,crlfDelay:Infinity})[Symbol.asyncIterator]()
const send = event => process.stdout.write(JSON.stringify(event)+'\n')
function finish(event) {
    process.stdout.write(JSON.stringify(event)+'\n',()=>process.exit(0))
}
let tail=Promise.resolve(), sequence=0
function call(name,args) {
    const id=String(++sequence)
    return tail=tail.then(async()=>{
        send({type:'tool',id,name,args})
        const reply=JSON.parse((await input.next()).value)
        if (reply.type!=='result' || reply.id!==id) throw Error('provider')
        return reply.result
    })
}
try {
    const start=JSON.parse((await input.next()).value)
    const answer=await runTurn(start,{call,text:text=>send({type:'text',text})})
    finish({type:'done',answer})
} catch (error) {
    const code=['context','auth','model','unsupported','stalled','timeout'].includes(error.message) ? error.message : 'provider'
    finish({type:'error',code})
}
