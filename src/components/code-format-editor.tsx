import { useState } from 'react'
import { Check, X } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'

import { applyFormatPrefix, checkAgainstFormat, DEFAULT_FORMAT, formatHint, type CodeFormat } from '../../worker/code-format'

type Props = {
  value: CodeFormat | null
  onChange: (v: CodeFormat | null) => void
  /** 旧产品还在用的正则（没设选项时生效） */
  legacyPattern: string | null
  /** 旧正则能自动看懂时对应的选项 */
  fromPattern: CodeFormat | null
}

// 两三个并排的选项按钮，选中的实心
function Choice<T extends string>({
  options,
  value,
  onPick,
}: {
  options: { v: T; label: string }[]
  value: T
  onPick: (v: T) => void
}) {
  return (
    <div className="flex flex-wrap gap-2">
      {options.map((o) => (
        <Button key={o.v} type="button" size="sm" variant={o.v === value ? 'default' : 'outline'} onClick={() => onPick(o.v)}>
          {o.label}
        </Button>
      ))}
    </div>
  )
}

// 开关按钮：按下是实心
function Toggle({ on, label, onToggle }: { on: boolean; label: string; onToggle: () => void }) {
  return (
    <Button type="button" size="sm" variant={on ? 'default' : 'outline'} aria-pressed={on} onClick={onToggle}>
      {on ? <Check /> : null}
      {label}
    </Button>
  )
}

const lenText = (n: number | null) => (n === null ? '' : String(n))
const lenOf = (s: string) => {
  const n = Number(s)
  return s.trim() === '' || !Number.isInteger(n) || n < 1 ? null : Math.min(n, 200)
}

export function CodeFormatEditor({ value, onChange, legacyPattern, fromPattern }: Props) {
  const [hosts, setHosts] = useState((value?.url_hosts ?? []).join(', '))
  const [sample, setSample] = useState('')
  const f = value
  const set = (patch: Partial<CodeFormat>) => f && onChange({ ...f, ...patch })

  const turnOn = () => {
    const start = fromPattern ?? DEFAULT_FORMAT
    setHosts(start.url_hosts.join(', '))
    onChange({ ...start })
  }

  const why = f && sample.trim() ? checkAgainstFormat(f, sample) : null

  return (
    <div className="flex flex-col gap-3">
      <Label>提交格式</Label>
      <Choice
        options={[
          { v: 'off', label: legacyPattern ? '沿用旧正则' : '不限制' },
          { v: 'on', label: '按选项检查' },
        ]}
        value={f ? 'on' : 'off'}
        onPick={(v) => (v === 'on' ? (f ? null : turnOn()) : onChange(null))}
      />
      {!f ? (
        <p className="text-xs text-muted-foreground">
          {legacyPattern ? (
            <>
              现在用的是旧正则 <code className="font-mono">{legacyPattern}</code>，仍然生效。
              {fromPattern ? '点「按选项检查」会换成对应的选项（已经帮你填好），保存后生效。' : '这个正则没法自动换成选项，点「按选项检查」自己选一下，保存后替换掉旧正则。'}
            </>
          ) : (
            '什么码都收。想挡住填错的码，就点「按选项检查」。'
          )}
        </p>
      ) : (
        <div className="flex flex-col gap-4 rounded-md border p-3">
          <div className="flex flex-col gap-2">
            <span className="text-sm">收什么</span>
            <Choice
              options={[
                { v: 'code', label: '邀请码' },
                { v: 'url', label: '邀请链接' },
                { v: 'both', label: '码和链接都行' },
              ]}
              value={f.accept}
              onPick={(accept) => set({ accept })}
            />
          </div>

          {f.accept !== 'url' ? (
            <>
              <div className="flex flex-col gap-2">
                <span className="text-sm">位数（留空不限，固定位数就两边填一样）</span>
                <div className="flex items-center gap-2">
                  <Input
                    type="number"
                    inputMode="numeric"
                    min={1}
                    max={200}
                    placeholder="最少"
                    className="w-24"
                    value={lenText(f.min_len)}
                    onChange={(e) => set({ min_len: lenOf(e.target.value) })}
                  />
                  <span className="text-muted-foreground">到</span>
                  <Input
                    type="number"
                    inputMode="numeric"
                    min={1}
                    max={200}
                    placeholder="最多"
                    className="w-24"
                    value={lenText(f.max_len)}
                    onChange={(e) => set({ max_len: lenOf(e.target.value) })}
                  />
                  <span className="text-sm text-muted-foreground">位</span>
                </div>
              </div>
              <div className="flex flex-col gap-2">
                <span className="text-sm">码里可以有</span>
                <div className="flex flex-wrap gap-2">
                  <Toggle on={f.digits} label="数字" onToggle={() => set({ digits: !f.digits })} />
                  <Toggle on={f.letters} label="英文字母" onToggle={() => set({ letters: !f.letters })} />
                  <Toggle on={f.chinese} label="中文" onToggle={() => set({ chinese: !f.chinese })} />
                  <Toggle on={f.symbols} label="符号 - _ ." onToggle={() => set({ symbols: !f.symbols })} />
                </div>
              </div>
              {f.letters ? (
                <div className="flex flex-col gap-2">
                  <span className="text-sm">英文字母大小写</span>
                  <Choice
                    options={[
                      { v: 'any', label: '不限' },
                      { v: 'upper', label: '只能大写' },
                      { v: 'lower', label: '只能小写' },
                    ]}
                    value={f.letter_case}
                    onPick={(letter_case) => set({ letter_case })}
                  />
                </div>
              ) : null}
              <div className="flex flex-col gap-2">
                <span className="text-sm">还要求</span>
                <div className="flex flex-wrap gap-2">
                  <Toggle
                    on={f.require_upper}
                    label="至少一个大写字母"
                    onToggle={() =>
                      set(
                        f.require_upper
                          ? { require_upper: false }
                          : { require_upper: true, letters: true, letter_case: f.letter_case === 'lower' ? 'any' : f.letter_case },
                      )
                    }
                  />
                  <Toggle
                    on={f.require_digit}
                    label="至少一个数字"
                    onToggle={() => set(f.require_digit ? { require_digit: false } : { require_digit: true, digits: true })}
                  />
                  <Toggle
                    on={f.require_cn_en}
                    label="中英混合"
                    onToggle={() =>
                      set(f.require_cn_en ? { require_cn_en: false } : { require_cn_en: true, chinese: true, letters: true })
                    }
                  />
                </div>
              </div>
            </>
          ) : null}

          {f.accept !== 'code' ? (
            <div className="flex flex-col gap-2">
              <span className="text-sm">链接只收这些域名（可选）</span>
              <Input
                placeholder="比如 example.com，多个用逗号隔开；留空 = 任何 http/https 链接"
                value={hosts}
                onChange={(e) => {
                  setHosts(e.target.value)
                  set({
                    url_hosts: e.target.value
                      .split(/[\s,，]+/)
                      .map((s) => s.trim().toLowerCase())
                      .filter(Boolean),
                  })
                }}
              />
            </div>
          ) : null}

          <div className="flex flex-col gap-2">
            <span className="text-sm">补充式填写：固定前缀（可选）</span>
            <Input
              className="font-mono"
              maxLength={200}
              placeholder="比如 CF- 或 https://example.com/invite/；留空不启用"
              value={f.prefix ?? ''}
              onChange={(e) => set({ prefix: e.target.value || null })}
            />
            <p className="text-xs text-muted-foreground">
              设了固定前缀后，页面会把前半部分固定展示给分享者，他们只需补充后半部分（直接粘贴完整码也会自动识别）。
              {f.accept !== 'url' ? ' 上方的位数和字符限制会按补充的后半部分检查。' : ''}
            </p>
          </div>

          <div className="flex flex-col gap-2">
            <span className="text-sm">格式限制提示（可选）</span>
            <Textarea
              maxLength={200}
              placeholder="给分享者看的输入提示，比如：从个人中心复制 8 位大写码，不要带前后空格或说明文字"
              value={f.hint ?? ''}
              onChange={(e) => set({ hint: e.target.value || null })}
            />
            <p className="text-xs text-muted-foreground">
              分享者在提交邀请码、输入内容时会看到这段提示，帮助他们按正确格式填写。
            </p>
          </div>

          <div className="flex flex-col gap-2">
            <span className="text-sm text-muted-foreground">分享的人会看到：{formatHint(f)}</span>
            {f.hint?.trim() ? (
              <span className="text-sm text-foreground">格式提示：{f.hint.trim()}</span>
            ) : null}
            <div className="flex items-center">
              {f.prefix ? (
                <span className="inline-flex h-9 max-w-[50%] shrink-0 items-center truncate rounded-l-md border border-r-0 bg-muted px-2.5 font-mono text-xs text-muted-foreground">
                  {f.prefix}
                </span>
              ) : null}
              <Input
                className={`font-mono ${f.prefix ? 'rounded-l-none' : ''}`}
                placeholder={f.prefix ? '试填后半部分，看看拼合后能不能通过' : '试一个码或链接，看看能不能通过'}
                value={sample}
                onChange={(e) => setSample(e.target.value)}
              />
            </div>
            {sample.trim() ? (
              <div className="flex flex-col gap-0.5">
                {f.prefix && !why ? (
                  <p className="truncate font-mono text-xs text-muted-foreground">
                    拼合结果：{applyFormatPrefix(f, sample)}
                  </p>
                ) : null}
                <p className={`flex items-center gap-1 text-xs ${why ? 'text-destructive' : 'text-foreground'}`}>
                  {why ? <X className="size-3" /> : <Check className="size-3" />}
                  {why ?? '可以通过'}
                </p>
              </div>
            ) : null}
          </div>
        </div>
      )}
    </div>
  )
}
