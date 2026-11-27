import assert from 'node:assert/strict'
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

const unit = readFileSync(new URL('../deploy/invite-exchange.service', import.meta.url), 'utf8')
const config = Object.fromEntries(unit.split('\n').filter((l) => l.includes('=') && !l.startsWith('#')).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]))
assert.ok(Number.parseFloat(config.CPUQuota) > 0 && Number.parseFloat(config.CPUQuota) < 100, '必须给单核主机留下 CPU 余量')
assert.ok(config.MemoryHigh.endsWith('%') && config.MemoryMax.endsWith('%'))
assert.ok(Number.parseFloat(config.MemoryHigh) > 0 && Number.parseFloat(config.MemoryHigh) < Number.parseFloat(config.MemoryMax))
assert.ok(Number.parseFloat(config.MemoryMax) <= 50, '至少给宿主机留下半数内存')
assert.equal(config.MemorySwapMax, '0')
assert.ok(Number(config.TasksMax) > 0 && Number(config.TasksMax) <= 256)
assert.ok(Number(config.LimitNOFILE) > 0 && Number(config.LimitNOFILE) <= 8192)
assert.equal(config.OOMPolicy, 'kill')
assert.equal(config.KillMode, 'control-group')
assert.equal(config.Restart, 'on-failure')
assert.ok(Number(config.RestartSec) >= 5 && Number(config.StartLimitBurst) <= 10 && Number(config.StartLimitIntervalSec) >= 60)
assert.equal(spawnSync('bash', ['-n', 'deploy/install.sh'], { encoding: 'utf8' }).status, 0)
console.log('✓ 资源上限给单核/小内存主机留余量；OOM 限在服务组，重启受限，安装脚本语法通过')

if (process.platform === 'linux') {
  const dir = mkdtempSync(path.join(tmpdir(), 'invite-unit-'))
  try {
    const file = path.join(dir, 'invite-exchange.service')
    writeFileSync(file, unit.replaceAll('__DIR__', dir).replaceAll('__USER__', 'root'))
    const checked = spawnSync('systemd-analyze', ['verify', file], { encoding: 'utf8' })
    assert.equal(checked.status, 0, checked.stderr || String(checked.error))
    console.log('✓ systemd-analyze verify 通过')
  } finally { rmSync(dir, { recursive: true, force: true }) }
} else {
  console.log('跳过 systemd 解析和运行时限额验证：当前不是 Linux；CI 在 Linux 上解析服务文件')
}
