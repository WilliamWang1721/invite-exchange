// 邀请码提交格式：管理员用选项设置（几位、哪些字符、要不要大写、能不能交链接），不再手写正则。
// 存在 products.code_format（JSON）。旧产品的 code_pattern（正则）在没设选项时照旧生效。

export type CodeFormat = {
  /** code = 只收邀请码，url = 只收邀请链接，both = 码和链接都行 */
  accept: 'code' | 'url' | 'both'
  /** 码的长度（去掉首尾空白后的字符数）；null = 不限 */
  min_len: number | null
  max_len: number | null
  /** 码里允许出现的字符种类 */
  digits: boolean
  letters: boolean
  chinese: boolean
  /** 连字符、下划线、点 */
  symbols: boolean
  /** 英文字母大小写：any 不限，upper 只能大写，lower 只能小写 */
  letter_case: 'any' | 'upper' | 'lower'
  /** 必须至少有一个大写字母 */
  require_upper: boolean
  /** 必须至少有一个数字 */
  require_digit: boolean
  /** 中英混合：必须同时有中文和英文字母 */
  require_cn_en: boolean
  /** 链接只收这些域名（含子域名）；空 = 任何 http/https 链接 */
  url_hosts: string[]
}

export const FORMAT_LIMITS = { len: 200, hosts: 10, host: 100 }

export const DEFAULT_FORMAT: CodeFormat = {
  accept: 'code',
  min_len: null,
  max_len: null,
  digits: true,
  letters: true,
  chinese: false,
  symbols: true,
  letter_case: 'any',
  require_upper: false,
  require_digit: false,
  require_cn_en: false,
  url_hosts: [],
}

const bool = (v: unknown, d: boolean) => (v === undefined || v === null ? d : v === true || v === 1 || v === '1')

function lenIn(v: unknown): number | null | undefined {
  if (v === null || v === undefined || v === '') return null
  const n = typeof v === 'string' ? Number(v) : v
  return typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= FORMAT_LIMITS.len ? n : undefined
}

function hostOf(s: string) {
  const h = s
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/\/.*$/, '')
    .replace(/^\*\./, '')
  return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(h) && h.length <= FORMAT_LIMITS.host ? h : null
}

/** 校验并规范化管理员填的格式。null = 不限制；undefined = 填得不对（看 error） */
export function parseFormat(v: unknown): { value: CodeFormat | null } | { error: string } {
  if (v === null || v === undefined || v === '') return { value: null }
  let o = v
  if (typeof v === 'string') {
    try {
      o = JSON.parse(v)
    } catch {
      return { error: '格式设置读不懂' }
    }
  }
  if (!o || typeof o !== 'object' || Array.isArray(o)) return { error: '格式设置读不懂' }
  const b = o as Record<string, unknown>
  const accept = b.accept === 'url' || b.accept === 'both' ? b.accept : b.accept === 'code' || b.accept === undefined ? 'code' : null
  if (!accept) return { error: '提交内容只能是邀请码、邀请链接或两者都行' }
  const min = lenIn(b.min_len)
  const max = lenIn(b.max_len)
  if (min === undefined || max === undefined) return { error: `位数需要 1 到 ${FORMAT_LIMITS.len}，或者留空表示不限` }
  if (min !== null && max !== null && min > max) return { error: '最少位数不能比最多位数大' }
  const f: CodeFormat = {
    accept,
    min_len: min,
    max_len: max,
    digits: bool(b.digits, true),
    letters: bool(b.letters, true),
    chinese: bool(b.chinese, false),
    symbols: bool(b.symbols, true),
    letter_case: b.letter_case === 'upper' || b.letter_case === 'lower' ? b.letter_case : 'any',
    require_upper: bool(b.require_upper, false),
    require_digit: bool(b.require_digit, false),
    require_cn_en: bool(b.require_cn_en, false),
    url_hosts: [],
  }
  if (accept !== 'url') {
    if (!f.digits && !f.letters && !f.chinese && !f.symbols) return { error: '码里至少要允许一种字符' }
    if (f.require_upper && (!f.letters || f.letter_case === 'lower')) return { error: '要求有大写字母，就得允许英文字母且不能只要小写' }
    if (f.require_digit && !f.digits) return { error: '要求有数字，就得允许数字' }
    if (f.require_cn_en && (!f.letters || !f.chinese)) return { error: '要求中英混合，就得同时允许中文和英文字母' }
  }
  const hosts = Array.isArray(b.url_hosts)
    ? b.url_hosts
    : typeof b.url_hosts === 'string'
      ? b.url_hosts.split(/[\s,，]+/)
      : []
  for (const h of hosts) {
    if (typeof h !== 'string' || !h.trim()) continue
    const n = hostOf(h)
    if (!n) return { error: `「${String(h).slice(0, 40)}」不是有效的域名，比如 example.com` }
    if (!f.url_hosts.includes(n)) f.url_hosts.push(n)
  }
  if (f.url_hosts.length > FORMAT_LIMITS.hosts) return { error: `链接域名最多 ${FORMAT_LIMITS.hosts} 个` }
  return { value: f }
}

/** 读库里存的格式；坏数据当作没设 */
export function storedFormat(v: string | null | undefined): CodeFormat | null {
  if (!v) return null
  const r = parseFormat(v)
  return 'value' in r ? r.value : null
}

export function looksLikeUrl(s: string) {
  return /^https?:\/\//i.test(s.trim())
}

function checkUrl(f: CodeFormat, s: string): string | null {
  let u: URL
  try {
    u = new URL(s.trim())
  } catch {
    return '不是有效的链接'
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return '链接要以 http:// 或 https:// 开头'
  if (/\s/.test(s.trim())) return '链接里不能有空格'
  if (f.url_hosts.length) {
    const h = u.hostname.toLowerCase()
    if (!f.url_hosts.some((d) => h === d || h.endsWith('.' + d))) return `链接只能是 ${f.url_hosts.join('、')} 的`
  }
  return null
}

const CN = /\p{Script=Han}/u

function checkCode(f: CodeFormat, s: string): string | null {
  const chars = [...s]
  if (f.min_len !== null && f.max_len !== null && f.min_len === f.max_len && chars.length !== f.min_len) {
    return `要 ${f.min_len} 位，这个是 ${chars.length} 位`
  }
  if (f.min_len !== null && chars.length < f.min_len) return `至少 ${f.min_len} 位，这个是 ${chars.length} 位`
  if (f.max_len !== null && chars.length > f.max_len) return `最多 ${f.max_len} 位，这个是 ${chars.length} 位`
  for (const ch of chars) {
    if (/[0-9]/.test(ch)) {
      if (!f.digits) return '不能有数字'
    } else if (/[A-Za-z]/.test(ch)) {
      if (!f.letters) return '不能有英文字母'
      if (f.letter_case === 'upper' && ch !== ch.toUpperCase()) return '英文字母只能大写'
      if (f.letter_case === 'lower' && ch !== ch.toLowerCase()) return '英文字母只能小写'
    } else if (CN.test(ch)) {
      if (!f.chinese) return '不能有中文'
    } else if (/[-_.]/.test(ch)) {
      if (!f.symbols) return '不能有符号'
    } else {
      return `不能有「${ch}」这样的字符`
    }
  }
  if (f.require_upper && !/[A-Z]/.test(s)) return '至少要有一个大写字母'
  if (f.require_digit && !/[0-9]/.test(s)) return '至少要有一个数字'
  if (f.require_cn_en && !(CN.test(s) && /[A-Za-z]/.test(s))) return '要同时有中文和英文字母'
  return null
}

/** 检查一条提交是否符合格式。返回 null 表示通过，否则是中文原因。 */
export function checkAgainstFormat(f: CodeFormat, raw: string): string | null {
  const s = raw.trim()
  if (f.accept === 'url') return looksLikeUrl(s) ? checkUrl(f, s) : '要填邀请链接（https:// 开头）'
  if (f.accept === 'both' && looksLikeUrl(s)) return checkUrl(f, s)
  if (f.accept === 'code' && looksLikeUrl(s)) return '这个产品只收邀请码，不收链接'
  return checkCode(f, s)
}

/** 给分享的人看的一句话说明，比如「8 位，只能是数字和大写字母，或者 example.com 的邀请链接」 */
export function formatHint(f: CodeFormat | null): string | null {
  if (!f) return null
  const url = f.url_hosts.length ? `${f.url_hosts.join('、')} 的邀请链接` : '邀请链接（http/https）'
  if (f.accept === 'url') return `只收${url}`
  const parts: string[] = []
  if (f.min_len !== null && f.max_len !== null) parts.push(f.min_len === f.max_len ? `${f.min_len} 位` : `${f.min_len} 到 ${f.max_len} 位`)
  else if (f.min_len !== null) parts.push(`至少 ${f.min_len} 位`)
  else if (f.max_len !== null) parts.push(`最多 ${f.max_len} 位`)
  const kinds: string[] = []
  if (f.digits) kinds.push('数字')
  if (f.letters) kinds.push(f.letter_case === 'upper' ? '大写字母' : f.letter_case === 'lower' ? '小写字母' : '英文字母')
  if (f.chinese) kinds.push('中文')
  if (f.symbols) kinds.push('- _ .')
  const all = f.digits && f.letters && f.chinese && f.symbols && f.letter_case === 'any'
  if (!all && kinds.length) parts.push(`只能有${kinds.join('、')}`)
  const must: string[] = []
  if (f.require_upper) must.push('大写字母')
  if (f.require_digit) must.push('数字')
  if (must.length) parts.push(`至少有一个${must.join('和')}`)
  if (f.require_cn_en) parts.push('中英混合')
  const code = parts.length ? `邀请码：${parts.join('，')}` : '邀请码'
  return f.accept === 'both' ? `${code}；也可以填${url}` : code
}

/**
 * 旧正则尽量换成选项：只认最常见的写法，比如 [A-Z0-9]{8}、[a-zA-Z0-9-]{6,12}、\d{6}、\w+。
 * 认不出的返回 null，旧正则继续生效，管理员在页面上看到提示后自己改。
 */
export function formatFromPattern(p: string | null | undefined): CodeFormat | null {
  if (!p) return null
  const m = p.trim().match(/^\^?(?:\[([^\]]+)\]|(\\d|\\w))(?:\{(\d+)(?:,(\d*))?\}|(\+)|(\*))?\$?$/)
  if (!m) return null
  const cls = m[1] ?? m[2]
  let digits = false
  let upper = false
  let lower = false
  let symbols = false
  let rest = cls
  const take = (re: RegExp) => {
    const hit = re.test(rest)
    rest = rest.replace(re, '')
    return hit
  }
  if (take(/\\w/g)) {
    digits = upper = lower = true
    symbols = true
  }
  if (take(/\\d|0-9/g)) digits = true
  if (take(/A-Z/g)) upper = true
  if (take(/a-z/g)) lower = true
  if (take(/\\-|-|_|\\\.|\./g)) symbols = true
  if (rest.length) return null
  if (!digits && !upper && !lower) return null
  let min: number | null = null
  let max: number | null = null
  if (m[3] !== undefined) {
    min = Number(m[3])
    max = m[4] === undefined ? min : m[4] === '' ? null : Number(m[4])
  } else if (m[5]) {
    min = 1
  } else if (!m[6]) {
    min = max = 1
  }
  if ((min !== null && (min < 1 || min > FORMAT_LIMITS.len)) || (max !== null && (max < 1 || max > FORMAT_LIMITS.len))) return null
  return {
    ...DEFAULT_FORMAT,
    min_len: min,
    max_len: max,
    digits,
    letters: upper || lower,
    symbols,
    letter_case: upper && lower ? 'any' : upper ? 'upper' : lower ? 'lower' : 'any',
  }
}
