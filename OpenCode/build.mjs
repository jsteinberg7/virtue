import { readFileSync, readdirSync, lstatSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const outdir = process.argv[2]
await Bun.build({
    entrypoints: [join(process.cwd(), 'host.mjs')],
    outdir,
    target: 'bun',
    plugins: [{
        name: 'disable-external-tools',
        setup(build) {
            // Use OpenCode's no-terminal implementation. The Bun version resolves
            // a platform-specific PTY package at startup, even without shell tools.
            build.onLoad({filter: /\/persistent-pty\/binary\.bun\.js$/}, ({path}) => ({
                contents: readFileSync(path.replace(/binary\.bun\.js$/, 'binary.workerd.js'), 'utf8'),
                loader: 'js'
            }))
            // The Anthropic API uses OpenCode's own client.
            build.onLoad({filter: /\/claude-agent\/claude\/agent-sdk\.js$/}, () => ({
                contents: 'export function query() { throw Error("External Claude Code agent disabled") }',
                loader: 'js'
            }))
        }
    }]
})

const notices = ['LICENSE-OpenCode.txt', 'LICENSE-Bun.txt'].map(file => readFileSync(file, 'utf8'))
const {packages} = JSON.parse(readFileSync('package-lock.json', 'utf8'))
for (const [path, pkg] of Object.entries(packages)) {
    if (!path || !Bun.file(join(path, 'package.json')).size) continue
    notices.push(path.slice('node_modules/'.length) + ' ' + pkg.version + ' ' + (pkg.license || ''))
    for (const file of readdirSync(path).sort()) {
        if (!/^(license|licence|notice|copying)(\.(md|txt))?$/i.test(file)) continue
        const source = join(path, file)
        if (lstatSync(source).isFile()) notices.push(readFileSync(source, 'utf8'))
    }
}
writeFileSync(join(outdir, 'NOTICES.txt'), notices.join('\n\n'))

// Bun inlines the build machine's __dirname in some unused package-manager
// branches. These modules are never installed into a user's project.
const script = join(outdir, 'host.js')
const bundle = readFileSync(script,'utf8').replaceAll(JSON.stringify(process.cwd()).slice(1,-1)+'/node_modules/', '/__virtue__/node_modules/')
if (bundle.includes(process.cwd())) throw Error('Unexpected build path in OpenCode bundle')
writeFileSync(script, bundle)
