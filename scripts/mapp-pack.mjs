// 把 vite.mapp.config.ts 的产物打成 LINUX DO 微应用的 app.zip。
// 打包器用官方开发手册仓库里固定版本的 sdk/pack.mjs，下载后核对 sha256，不对就停。
// 环境变量：MAPP_APP_ID（必填，个人主页「应用」里建好的应用 ID）、MAPP_VERSION（默认 manifest 里的）、MAPP_SITE（默认 https://exchange.fshark.cloud）
import { createHash } from 'node:crypto'
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const PACK_URL =
  'https://raw.githubusercontent.com/linux-do/mapp-developer-guide/44141fbee68fd5f783f5c2bd0e662fad28cf3556/sdk/pack.mjs'
const PACK_SHA256 = '96a30b6812efd82f5c7b5ba615c0699e3a6574a8f54cddd749f304616b620b4b'
const cache = 'node_modules/.cache/mapp-sdk/pack.mjs'

const appId = process.env.MAPP_APP_ID
if (!appId || !/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(appId)) {
  console.error('缺 MAPP_APP_ID：先在 LINUX DO 个人主页的「应用」里建应用，把应用 ID 填进来（UUIDv7）')
  process.exit(1)
}
const site = (process.env.MAPP_SITE || 'https://exchange.fshark.cloud').replace(/\/+$/, '')
if (!/^https:\/\/[a-z0-9.-]+(:\d+)?$/i.test(site)) {
  console.error('MAPP_SITE 要是 https:// 开头、不带路径的站点地址')
  process.exit(1)
}

const sha = (b) => createHash('sha256').update(b).digest('hex')
let packSrc = existsSync(cache) ? await readFile(cache) : null
if (!packSrc || sha(packSrc) !== PACK_SHA256) {
  const res = await fetch(PACK_URL)
  if (!res.ok) throw new Error(`下载打包器失败：${res.status}`)
  packSrc = Buffer.from(await res.arrayBuffer())
  if (sha(packSrc) !== PACK_SHA256) throw new Error('打包器校验值对不上，停止')
  await mkdir('node_modules/.cache/mapp-sdk', { recursive: true })
  await writeFile(cache, packSrc)
}
const { pack } = await import(pathToFileURL(cache).href)

const manifest = JSON.parse((await readFile('mapp/manifest.json', 'utf8')).replaceAll('%SITE%', site))
manifest.id = appId
manifest.version = process.env.MAPP_VERSION || manifest.version

await copyFile('mapp/index.html', 'dist/mapp/web/index.html')
await copyFile('mapp/strings.json', 'dist/mapp/web/strings.json')
const files = {}
for (const name of ['index.html', 'app.js', 'app.css', 'strings.json']) files[name] = await readFile(`dist/mapp/web/${name}`)

const result = await pack({ manifest, files, outputDirectory: 'dist/mapp/package' })
console.log(`已生成 ${result.file}（${result.size} 字节），应用 ${manifest.id}，版本 ${manifest.version}，接口 ${site}`)
