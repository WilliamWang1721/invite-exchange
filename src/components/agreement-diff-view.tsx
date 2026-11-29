import { useState } from 'react'
import { AlertTriangle, CheckCircle2, Link2, ShieldCheck } from 'lucide-react'
import { toast } from 'sonner'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { carpoolApi, type AgreementDiffLine, type ChainBlock, type ChainVerifyResult } from '@/lib/carpool-api'

/**
 * 协议 Diff 高亮视图：将车主相对标准协议新增与删除的条款以 Git Diff 风格着重标记，提醒拼车成员重点核对。
 */
export function AgreementDiffView({
  lines,
  modified,
  compact = false,
}: {
  lines: AgreementDiffLine[]
  modified: boolean
  compact?: boolean
}) {
  const added = lines.filter((l) => l.type === 'add').length
  const removed = lines.filter((l) => l.type === 'remove').length

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        {modified ? (
          <div className="flex items-center gap-1.5 text-xs font-medium text-amber-700 dark:text-amber-400">
            <AlertTriangle className="size-3.5 shrink-0" />
            <span>车主修改了标准协议（新增 {added} 行 / 删减 {removed} 行），请重点核对高亮部分</span>
          </div>
        ) : (
          <div className="flex items-center gap-1.5 text-xs font-medium text-emerald-700 dark:text-emerald-400">
            <CheckCircle2 className="size-3.5 shrink-0" />
            <span>完全采用平台标准协议，无任何增删改动</span>
          </div>
        )}
        {modified ? (
          <div className="flex items-center gap-1.5 text-[11px]">
            <Badge className="bg-emerald-600/15 text-emerald-700 hover:bg-emerald-600/15 dark:text-emerald-300">
              +{added} 新增
            </Badge>
            <Badge className="bg-rose-600/15 text-rose-700 hover:bg-rose-600/15 dark:text-rose-300">
              -{removed} 删减
            </Badge>
          </div>
        ) : null}
      </div>

      <div
        className={`overflow-x-auto rounded-lg border bg-muted/20 font-mono text-xs leading-relaxed ${
          compact ? 'max-h-52 overflow-y-auto' : 'max-h-80 overflow-y-auto'
        }`}
      >
        {lines.length === 0 ? (
          <div className="p-3 text-muted-foreground">暂无协议内容</div>
        ) : (
          lines.map((line, idx) => {
            if (line.type === 'add') {
              return (
                <div
                  key={idx}
                  className="flex gap-2 border-l-4 border-emerald-500 bg-emerald-500/15 px-3 py-1.5 text-emerald-950 dark:text-emerald-100"
                >
                  <span className="shrink-0 select-none font-bold text-emerald-600 dark:text-emerald-400">+</span>
                  <span className="break-words whitespace-pre-wrap">{line.text}</span>
                </div>
              )
            }
            if (line.type === 'remove') {
              return (
                <div
                  key={idx}
                  className="flex gap-2 border-l-4 border-rose-500 bg-rose-500/15 px-3 py-1.5 text-rose-950 line-through opacity-90 dark:text-rose-200"
                >
                  <span className="shrink-0 select-none font-bold text-rose-600 dark:text-rose-400">-</span>
                  <span className="break-words whitespace-pre-wrap">{line.text}</span>
                </div>
              )
            }
            return (
              <div key={idx} className="flex gap-2 border-l-4 border-transparent px-3 py-1 text-foreground/85">
                <span className="shrink-0 select-none text-muted-foreground">&nbsp;</span>
                <span className="break-words whitespace-pre-wrap">{line.text}</span>
              </div>
            )
          })
        )}
      </div>
    </div>
  )
}

/** 前端本地实时计算行级 Diff，供车主编辑协议时即时预览 */
export function computeLocalDiff(standardText: string, editedText: string): {
  lines: AgreementDiffLine[]
  modified: boolean
} {
  const a = standardText.replace(/\r\n/g, '\n').trim() ? standardText.replace(/\r\n/g, '\n').trim().split('\n') : []
  const b = editedText.replace(/\r\n/g, '\n').trim() ? editedText.replace(/\r\n/g, '\n').trim().split('\n') : []
  const n = a.length
  const m = b.length
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0))
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1])
    }
  }
  const lines: AgreementDiffLine[] = []
  let i = 0
  let j = 0
  let modified = false
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      lines.push({ type: 'equal', text: a[i++] })
      j++
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      lines.push({ type: 'remove', text: a[i++] })
      modified = true
    } else {
      lines.push({ type: 'add', text: b[j++] })
      modified = true
    }
  }
  while (i < n) {
    lines.push({ type: 'remove', text: a[i++] })
    modified = true
  }
  while (j < m) {
    lines.push({ type: 'add', text: b[j++] })
    modified = true
  }
  return { lines, modified }
}

const EVENT_LABELS: Record<ChainBlock['event_type'], string> = {
  ride_created: '发起拼车 · 初始协议上链',
  agreement_amended: '车主修订协议 · Diff 上链（触发重签锁）',
  member_joined: '成员签署同意协议上车',
  member_reconsented: '成员重新同意新版协议 Diff',
  member_left: '成员支付双重违约金退车',
  member_kicked: '车主移出未付款占位成员',
  ride_cancelled: '车主取消未发车车次',
  ride_departed: '车满发车 · 周期与协议封链存证',
  ride_delivered: '车主标记已发放拼车权益',
  ride_completed: '拼车周期履约完结',
  redpacket_confirmed: '支付宝口令红包确认收款（密文已销毁）',
}

export function ChainProofCard({
  rideId,
  blocks,
  initialVerify,
}: {
  rideId: string
  blocks: ChainBlock[]
  initialVerify?: ChainVerifyResult
}) {
  const [verifying, setVerifying] = useState(false)
  const [verifyRes, setVerifyRes] = useState<ChainVerifyResult | undefined>(initialVerify)

  const runVerify = async () => {
    setVerifying(true)
    try {
      const r = await carpoolApi.verifyChain(rideId)
      setVerifyRes(r)
      if (r.valid) toast.success(`区块链存证校验通过（共 ${r.checked} 个区块完整无篡改）`)
      else toast.error(r.reason ?? '存证链校验失败')
    } catch {
      toast.error('验链失败，请稍后再试')
    } finally {
      setVerifying(false)
    }
  }

  return (
    <div className="flex flex-col gap-2.5 rounded-lg border bg-muted/20 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-sm font-medium">
          <Link2 className="size-4 text-primary" />
          <span>区块链式协议存证（SHA-256 哈希链）</span>
          {verifyRes ? (
            verifyRes.valid ? (
              <Badge className="bg-emerald-600/15 text-emerald-700 hover:bg-emerald-600/15 dark:text-emerald-300">
                <ShieldCheck className="mr-1 size-3" />
                校验通过 · {verifyRes.checked} 区块
              </Badge>
            ) : (
              <Badge variant="destructive">校验异常</Badge>
            )
          ) : null}
        </div>
        <Button size="sm" variant="outline" onClick={runVerify} disabled={verifying}>
          {verifying ? '校验中…' : '实时验链'}
        </Button>
      </div>

      {blocks.length === 0 ? (
        <p className="text-xs text-muted-foreground">暂无上链记录</p>
      ) : (
        <div className="flex flex-col gap-2">
          {blocks.map((b) => (
            <div key={b.block_index} className="rounded-md border bg-background p-2.5 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-1">
                <span className="font-medium">
                  区块 #{b.block_index} · {EVENT_LABELS[b.event_type] ?? b.event_type}
                </span>
                <span className="text-muted-foreground">{new Date(b.timestamp).toLocaleString()}</span>
              </div>
              <div className="mt-1 grid gap-0.5 font-mono text-[11px] text-muted-foreground">
                <div className="truncate">Block Hash: {b.block_hash}</div>
                <div className="truncate">Prev Hash: {b.prev_hash}</div>
                <div className="truncate">Payload SHA-256: {b.payload_hash}</div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
