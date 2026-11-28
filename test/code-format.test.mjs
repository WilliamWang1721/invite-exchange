// 提交格式选项的单元测试：node test/code-format.test.mjs（Node 22 直接读 .ts，不用装依赖）
import assert from 'node:assert/strict'
import {
  applyFormatPrefix,
  checkAgainstFormat,
  DEFAULT_FORMAT,
  formatFromPattern,
  formatHint,
  parseFormat,
} from '../worker/code-format.ts'

let passed = 0
const ok = (name) => {
  passed++
  console.log(`  ✓ ${name}`)
}
const f = (o) => {
  const r = parseFormat(o)
  assert.ok('value' in r, JSON.stringify(r))
  return r.value
}

console.log('提交格式选项')

assert.deepEqual(parseFormat(null), { value: null })
assert.deepEqual(parseFormat(''), { value: null })
assert.equal(f({}).accept, 'code')
assert.ok('error' in parseFormat('{坏'))
assert.ok('error' in parseFormat({ accept: 'pdf' }))
assert.ok('error' in parseFormat({ min_len: 0 }))
assert.ok('error' in parseFormat({ min_len: 8, max_len: 6 }))
assert.ok('error' in parseFormat({ digits: false, letters: false, chinese: false, symbols: false }))
assert.ok('error' in parseFormat({ require_digit: true, digits: false }))
assert.ok('error' in parseFormat({ require_upper: true, letter_case: 'lower' }))
assert.ok('error' in parseFormat({ require_cn_en: true, chinese: false }))
assert.ok('error' in parseFormat({ accept: 'url', url_hosts: ['不是域名'] }))
ok('设置不对时给出中文原因，空值表示不限制')

const six = f({ min_len: 6, max_len: 6, letter_case: 'upper', symbols: false })
assert.equal(checkAgainstFormat(six, 'ABC123'), null)
assert.equal(checkAgainstFormat(six, '  ABC123 '), null)
assert.match(checkAgainstFormat(six, 'abc123'), /大写/)
assert.match(checkAgainstFormat(six, 'ABC12'), /6 位/)
assert.match(checkAgainstFormat(six, 'ABC-12'), /符号/)
assert.match(checkAgainstFormat(six, 'https://x.com/a'), /只收邀请码/)
assert.equal(formatHint(six), '邀请码：6 位，只能有数字、大写字母')
ok('固定位数 + 只要大写：对的通过，小写、位数不对、带符号、链接都拒绝')

const mustUpper = f({ require_upper: true, require_digit: true })
assert.equal(checkAgainstFormat(mustUpper, 'abC1'), null)
assert.match(checkAgainstFormat(mustUpper, 'abc1'), /大写字母/)
assert.match(checkAgainstFormat(mustUpper, 'abCd'), /数字/)
assert.match(checkAgainstFormat(mustUpper, 'ab C1'), /不能有/)
ok('要求至少一个大写字母、一个数字；空格这类字符不收')

const mix = f({ chinese: true, require_cn_en: true })
assert.equal(checkAgainstFormat(mix, '小豆ABC'), null)
assert.match(checkAgainstFormat(mix, 'ABC'), /中文和英文/)
const noCn = f({})
assert.match(checkAgainstFormat(noCn, '小豆'), /中文/)
assert.equal([...'小豆AB'].length, 4)
assert.equal(checkAgainstFormat(f({ chinese: true, min_len: 4, max_len: 4 }), '小豆AB'), null)
ok('中英混合：中文按一个字算一位')

const url = f({ accept: 'url', url_hosts: 'https://Example.com/, foo.cn' })
assert.deepEqual(url.url_hosts, ['example.com', 'foo.cn'])
assert.equal(checkAgainstFormat(url, 'https://example.com/invite/abc'), null)
assert.equal(checkAgainstFormat(url, 'https://app.example.com/i?c=1'), null)
assert.match(checkAgainstFormat(url, 'https://evil-example.com/x'), /只能是/)
assert.match(checkAgainstFormat(url, 'ABC123'), /邀请链接/)
assert.match(checkAgainstFormat(url, 'javascript:alert(1)'), /邀请链接/)
assert.match(formatHint(url), /example\.com、foo\.cn/)
const both = f({ accept: 'both', min_len: 4 })
assert.equal(checkAgainstFormat(both, 'http://any.site/x'), null)
assert.equal(checkAgainstFormat(both, 'ABCD'), null)
assert.match(checkAgainstFormat(both, 'AB'), /至少 4 位/)
ok('链接：只收 http/https，可以限定域名（含子域名），码和链接都行时分别检查')

assert.deepEqual(formatFromPattern('[A-Z0-9]{8}'), {
  ...DEFAULT_FORMAT,
  min_len: 8,
  max_len: 8,
  symbols: false,
  letter_case: 'upper',
})
const r2 = formatFromPattern('^[a-zA-Z0-9-]{6,12}$')
assert.equal(r2.min_len, 6)
assert.equal(r2.max_len, 12)
assert.equal(r2.letter_case, 'any')
assert.equal(r2.symbols, true)
assert.equal(formatFromPattern('\\d{6}').letters, false)
assert.equal(formatFromPattern('[A-Z]+').min_len, 1)
assert.equal(formatFromPattern('[0-9]{4,}').max_len, null)
assert.equal(formatFromPattern('CF-[A-Z0-9]{4}'), null)
assert.equal(formatFromPattern('(a|b)'), null)
assert.equal(formatFromPattern(null), null)
ok('常见的旧正则能自动换成选项，认不出的不乱猜')

const withHint = f({ accept: 'code', min_len: 6, max_len: 6, hint: '  从个人中心复制 6 位邀请码  ' })
assert.equal(withHint.hint, '从个人中心复制 6 位邀请码')
assert.equal(f({ accept: 'code', hint: '   ' }).hint, null)
assert.equal(f({ accept: 'code' }).hint, null)
assert.ok('error' in parseFormat({ accept: 'code', hint: 123 }))
assert.equal(f({ accept: 'code', hint: 'x'.repeat(250) }).hint.length, 200)
ok('格式限制提示：去首尾空白、最长 200 字、非文字拒绝，留空为 null')

const prefixedCode = f({ accept: 'code', prefix: 'CF-', min_len: 4, max_len: 4, letter_case: 'upper', symbols: false })
assert.equal(prefixedCode.prefix, 'CF-')
assert.equal(applyFormatPrefix(prefixedCode, 'AB12'), 'CF-AB12')
assert.equal(applyFormatPrefix(prefixedCode, 'CF-AB12'), 'CF-AB12')
assert.equal(checkAgainstFormat(prefixedCode, 'AB12'), null)
assert.equal(checkAgainstFormat(prefixedCode, 'CF-AB12'), null)
assert.match(checkAgainstFormat(prefixedCode, 'CF-'), /补充完整/)
assert.match(checkAgainstFormat(prefixedCode, 'ab12'), /大写/)
assert.match(formatHint(prefixedCode), /前缀固定为 CF-/)

const prefixedUrl = f({ accept: 'url', prefix: 'https://example.com/invite/', url_hosts: ['example.com'] })
assert.equal(applyFormatPrefix(prefixedUrl, 'xyz999'), 'https://example.com/invite/xyz999')
assert.equal(checkAgainstFormat(prefixedUrl, 'xyz999'), null)
assert.equal(checkAgainstFormat(prefixedUrl, 'https://example.com/invite/xyz999'), null)
assert.match(checkAgainstFormat(prefixedUrl, 'https://evil.com/xyz999'), /要以/)
assert.ok('error' in parseFormat({ accept: 'code', prefix: 123 }))
ok('补充式填写固定前缀：支持码和链接前缀自动拼合、兼容直接粘贴完整码、校验后半部分与错误前缀')

console.log(`\n全部通过：${passed} 项`)
