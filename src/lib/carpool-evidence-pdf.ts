// DO Exchange 拼车纠纷证据 PDF 自动生成器（纯前端零依赖，高清 Canvas 渲染完整中文与 SHA-256 哈希链并封装为标准 PDF 1.4 文件自动下载）

export type CarpoolEvidencePackage = {
  generated_at: number
  ride: {
    id: string
    title: string
    product_name: string
    status: string
    driver_username: string
    total_seats: number
    occupied_seats: number
    price_per_seat: string
    price_currency: string
    payment_method: string
    payment_plan_type: string
    period_start: string
    period_end: string
    subscription_cycle: string
    delivery_method: string
    departed_at: number | null
    departure_block_hash: string | null
    agreement_modified: boolean
    agreement_text: string
    agreement_diff: { type: 'equal' | 'add' | 'remove'; text: string }[]
    custom_params: Record<string, string>
  }
  driver_credit: {
    score: number
    grade: string
    recommendation: string
  }
  members: {
    seat_no: number
    username: string
    status: string
    payment_status: string
    joined_at: number
  }[]
  chain_verified: {
    valid: boolean
    checked: number
    latest_hash: string | null
    reason?: string
  }
  chain_blocks: {
    block_index: number
    event_type: string
    timestamp: number
    prev_hash: string
    payload_hash: string
    block_hash: string
  }[]
  dispute?: {
    reporter: string
    reason: string
    details: string
    reported_at: number
  }
}

function wrapText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const out: string[] = []
  for (const para of text.replace(/\r\n/g, '\n').split('\n')) {
    if (!para) {
      out.push('')
      continue
    }
    let line = ''
    for (const ch of para) {
      const test = line + ch
      if (ctx.measureText(test).width > maxWidth && line) {
        out.push(line)
        line = ch
      } else {
        line = test
      }
    }
    if (line) out.push(line)
  }
  return out
}

/** 将多张 JPEG 字节流封装为标准 PDF 1.4 文档（A4 尺寸 595 x 842 pt） */
function buildPdfFromJpegs(pages: { bytes: Uint8Array; width: number; height: number }[]): Blob {
  const chunks: Uint8Array[] = []
  const offsets: number[] = [0]
  let totalLen = 0
  const enc = new TextEncoder()

  const pushStr = (s: string) => {
    const b = enc.encode(s)
    chunks.push(b)
    totalLen += b.length
  }
  const pushBytes = (b: Uint8Array) => {
    chunks.push(b)
    totalLen += b.length
  }
  const startObj = (id: number) => {
    offsets[id] = totalLen
    pushStr(`${id} 0 obj\n`)
  }

  pushStr('%PDF-1.4\n%\xFF\xFF\xFF\xFF\n')

  // Obj 1: Catalog, Obj 2: Pages
  // Each page uses 3 objects: Page (3 + i*3), Image XObject (4 + i*3), Content Stream (5 + i*3)
  const pageIds = pages.map((_, i) => 3 + i * 3)
  startObj(1)
  pushStr('<< /Type /Catalog /Pages 2 0 R >>\nendobj\n')

  startObj(2)
  pushStr(`<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pages.length} >>\nendobj\n`)

  for (let i = 0; i < pages.length; i++) {
    const p = pages[i]
    const pageId = 3 + i * 3
    const imgId = 4 + i * 3
    const contentId = 5 + i * 3
    const pdfW = 595
    const pdfH = 842

    startObj(pageId)
    pushStr(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pdfW} ${pdfH}] /Resources << /XObject << /Im0 ${imgId} 0 R >> >> /Contents ${contentId} 0 R >>\nendobj\n`,
    )

    startObj(imgId)
    pushStr(
      `<< /Type /XObject /Subtype /Image /Width ${p.width} /Height ${p.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${p.bytes.length} >>\nstream\n`,
    )
    pushBytes(p.bytes)
    pushStr('\nendstream\nendobj\n')

    const drawCmd = `q\n${pdfW} 0 0 ${pdfH} 0 0 cm\n/Im0 Do\nQ\n`
    startObj(contentId)
    pushStr(`<< /Length ${drawCmd.length} >>\nstream\n${drawCmd}endstream\nendobj\n`)
  }

  const xrefOffset = totalLen
  const objCount = 3 + pages.length * 3
  pushStr(`xref\n0 ${objCount}\n0000000000 65535 f \n`)
  for (let id = 1; id < objCount; id++) {
    pushStr(`${String(offsets[id] ?? 0).padStart(10, '0')} 00000 n \n`)
  }
  pushStr(`trailer\n<< /Size ${objCount} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`)

  return new Blob(chunks as BlobPart[], { type: 'application/pdf' })
}

async function canvasToJpegBytes(canvas: HTMLCanvasElement): Promise<Uint8Array> {
  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('toBlob failed'))), 'image/jpeg', 0.92)
  })
  return new Uint8Array(await blob.arrayBuffer())
}

/** 自动生成包含车辆全部信息、协议 Diff 与区块链存证校验结果的 PDF 证据文件并触发下载 */
export async function downloadCarpoolEvidencePdf(ev: CarpoolEvidencePackage): Promise<string> {
  const W = 1240
  const H = 1754 // A4 @ 150dpi
  const PAD = 72
  const CONTENT_W = W - PAD * 2

  const pages: { bytes: Uint8Array; width: number; height: number }[] = []

  const newPage = () => {
    const canvas = document.createElement('canvas')
    canvas.width = W
    canvas.height = H
    const ctx = canvas.getContext('2d')!
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, W, H)
    return { canvas, ctx, y: PAD }
  }

  let cur = newPage()

  const flushPage = async () => {
    // 页脚
    cur.ctx.fillStyle = '#64748b'
    cur.ctx.font = '20px system-ui, -apple-system, sans-serif'
    cur.ctx.fillText(
      `DO Exchange 拼车纠纷存证报告 · 车次 ${ev.ride.id} · 第 ${pages.length + 1} 页`,
      PAD,
      H - 36,
    )
    const bytes = await canvasToJpegBytes(cur.canvas)
    pages.push({ bytes, width: W, height: H })
  }

  const ensureSpace = async (need: number) => {
    if (cur.y + need > H - 80) {
      await flushPage()
      cur = newPage()
    }
  }

  const drawHeading = async (title: string) => {
    await ensureSpace(56)
    cur.y += 12
    cur.ctx.fillStyle = '#0f172a'
    cur.ctx.fillRect(PAD, cur.y, 6, 28)
    cur.ctx.font = 'bold 26px system-ui, -apple-system, sans-serif'
    cur.ctx.fillText(title, PAD + 18, cur.y + 23)
    cur.y += 42
  }

  const drawLines = async (
    text: string,
    opts: { font?: string; color?: string; bg?: string; lineHeight?: number; indent?: number } = {},
  ) => {
    const font = opts.font ?? '22px system-ui, -apple-system, sans-serif'
    const lh = opts.lineHeight ?? 32
    const indent = opts.indent ?? 0
    cur.ctx.font = font
    const lines = wrapText(cur.ctx, text, CONTENT_W - indent - 16)
    for (const line of lines) {
      await ensureSpace(lh + 8)
      if (opts.bg) {
        cur.ctx.fillStyle = opts.bg
        cur.ctx.fillRect(PAD + indent, cur.y - 22, CONTENT_W - indent, lh)
      }
      cur.ctx.fillStyle = opts.color ?? '#1e293b'
      cur.ctx.font = font
      cur.ctx.fillText(line, PAD + indent + 8, cur.y)
      cur.y += lh
    }
  }

  // 顶部标题头
  cur.ctx.fillStyle = '#0f172a'
  cur.ctx.fillRect(PAD, cur.y, CONTENT_W, 118)
  cur.ctx.fillStyle = '#ffffff'
  cur.ctx.font = 'bold 34px system-ui, -apple-system, sans-serif'
  cur.ctx.fillText('DO Exchange 拼车纠纷存证审查报告', PAD + 28, cur.y + 52)
  cur.ctx.fillStyle = '#cbd5e1'
  cur.ctx.font = '20px system-ui, -apple-system, sans-serif'
  cur.ctx.fillText(
    `生成时间：${new Date(ev.generated_at).toLocaleString()} · 适用于提交社区管理员（如 NEO）审查`,
    PAD + 28,
    cur.y + 90,
  )
  cur.y += 148

  // 1. 纠纷申报信息
  if (ev.dispute) {
    await drawHeading('一、纠纷申报信息')
    await drawLines(
      `申报人（LinuxDO）：@${ev.dispute.reporter}\n申报时间：${new Date(ev.dispute.reported_at).toLocaleString()}\n纠纷类型：${ev.dispute.reason}\n详细说明：${ev.dispute.details || '无补充说明'}`,
      { bg: '#fef2f2', color: '#991b1b' },
    )
    cur.y += 8
  }

  // 2. 拼车核心信息
  await drawHeading('二、拼车车辆核心信息')
  await drawLines(
    [
      `车次 ID：${ev.ride.id}`,
      `产品名称：${ev.ride.product_name} ｜ 车次标题：${ev.ride.title}`,
      `当前状态：${ev.ride.status} ｜ 车位：${ev.ride.occupied_seats} / ${ev.ride.total_seats}`,
      `车主 LinuxDO 账号：@${ev.ride.driver_username}（信用评级 ${ev.driver_credit.grade} 级 · ${ev.driver_credit.score} 分 · ${ev.driver_credit.recommendation}）`,
      `单人费用：${ev.ride.price_per_seat} ${ev.ride.price_currency}（收款方式：${ev.ride.payment_method} ｜ 付款节奏：${ev.ride.payment_plan_type}）`,
      `预订周期：${ev.ride.period_start || '-'} 至 ${ev.ride.period_end || '-'}（周期：${ev.ride.subscription_cycle || '-'} ｜ 发放方式：${ev.ride.delivery_method || '-'}）`,
      `发车时间：${ev.ride.departed_at ? new Date(ev.ride.departed_at).toLocaleString() : '尚未发车'}`,
      `发车封链哈希：${ev.ride.departure_block_hash || '暂无'}`,
    ].join('\n'),
    { bg: '#f8fafc' },
  )

  // 3. 参与成员与付款状态
  await drawHeading('三、参与成员名单（LinuxDO 账户）与付款状态')
  if (ev.members.length === 0) {
    await drawLines('暂无已上车成员记录。')
  } else {
    for (const m of ev.members) {
      await drawLines(
        `座位 #${m.seat_no} ｜ LinuxDO：@${m.username} ｜ 状态：${m.status} ｜ 付款状态：${m.payment_status} ｜ 加入时间：${new Date(m.joined_at).toLocaleString()}`,
      )
    }
  }

  // 4. 协议正文与 Diff 改动记录
  await drawHeading('四、拼车协议正文与修改 Diff 存证')
  await drawLines(
    ev.ride.agreement_modified ? '【注意】车主对平台标准协议进行了增删改动（+ 为新增，- 为删减）：' : '本车完全采用平台标准协议，无增删改动：',
    { color: ev.ride.agreement_modified ? '#b45309' : '#047857' },
  )
  for (const line of ev.ride.agreement_diff) {
    if (line.type === 'add') {
      await drawLines(`+ ${line.text}`, { bg: '#ecfdf5', color: '#065f46', font: '20px monospace' })
    } else if (line.type === 'remove') {
      await drawLines(`- ${line.text}`, { bg: '#fff1f2', color: '#9f1239', font: '20px monospace' })
    } else {
      await drawLines(`  ${line.text}`, { color: '#334155', font: '20px monospace' })
    }
  }

  // 5. 区块链存证与完整性实时校验
  await drawHeading('五、DO Exchange 区块链存证与完整性校验结果')
  await drawLines(
    `校验结论：${ev.chain_verified.valid ? '✅ 完整无篡改（SHA-256 哈希链与平台签名校验通过）' : `❌ 校验异常：${ev.chain_verified.reason ?? ''}`}\n核验区块数：${ev.chain_verified.checked} 个\n最新区块哈希：${ev.chain_verified.latest_hash ?? '无'}`,
    { bg: ev.chain_verified.valid ? '#ecfdf5' : '#fef2f2', color: ev.chain_verified.valid ? '#065f46' : '#991b1b' },
  )
  for (const b of ev.chain_blocks) {
    await drawLines(
      `区块 #${b.block_index} [${b.event_type}] ${new Date(b.timestamp).toLocaleString()}\n  BlockHash:   ${b.block_hash}\n  PrevHash:    ${b.prev_hash}\n  PayloadHash: ${b.payload_hash}`,
      { font: '17px monospace', lineHeight: 26, bg: '#f8fafc' },
    )
    cur.y += 4
  }

  await flushPage()

  const pdfBlob = buildPdfFromJpegs(pages)
  const filename = `DO-Exchange-拼车纠纷证据-${ev.ride.id.slice(0, 8)}.pdf`
  const url = URL.createObjectURL(pdfBlob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
  return filename
}
