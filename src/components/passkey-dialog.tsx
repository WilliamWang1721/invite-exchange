import { useCallback, useEffect, useState } from 'react'
import { KeyRound, Pencil, Plus, Trash2 } from 'lucide-react'
import { toast } from 'sonner'

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Separator } from '@/components/ui/separator'
import { Skeleton } from '@/components/ui/skeleton'

import { timeAgo } from '@/lib/api'
import { addPasskey, defaultPasskeyName, passkeyApi, passkeySupported, type Passkey } from '@/lib/passkey'

// 「Passkey 登录」设置：LinuxDO 登录后绑定、改名、删除 Passkey
export function PasskeyDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const [list, setList] = useState<Passkey[] | null>(null)
  const [max, setMax] = useState(10)
  const [canAdd, setCanAdd] = useState(true)
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [editing, setEditing] = useState<{ id: string; name: string } | null>(null)
  const [confirmId, setConfirmId] = useState<string | null>(null)
  const supported = passkeySupported()

  const load = useCallback(() => {
    passkeyApi
      .list()
      .then((r) => {
        setList(r.passkeys)
        setMax(r.max)
        setCanAdd(r.can_add)
      })
      .catch((e) => toast.error(e instanceof Error ? e.message : '读取 Passkey 失败'))
  }, [])

  useEffect(() => {
    if (!open) return
    setName(defaultPasskeyName())
    setEditing(null)
    setConfirmId(null)
    load()
  }, [open, load])

  const add = async () => {
    setBusy(true)
    try {
      const pk = await addPasskey(name.trim() || defaultPasskeyName())
      if (pk) {
        toast.success('Passkey 已添加，下次可以直接用它登录')
        load()
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '添加失败')
    } finally {
      setBusy(false)
    }
  }

  const saveName = async () => {
    if (!editing) return
    const n = editing.name.trim()
    if (!n) return
    setBusy(true)
    try {
      await passkeyApi.rename(editing.id, n)
      setEditing(null)
      load()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '改名失败')
    } finally {
      setBusy(false)
    }
  }

  const remove = async (id: string) => {
    setBusy(true)
    try {
      await passkeyApi.remove(id)
      setConfirmId(null)
      toast('已删除。这个 Passkey 不能再登录本站，设备里的记录可以在系统设置或密码管理器里删掉')
      load()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '删除失败')
    } finally {
      setBusy(false)
    }
  }

  const full = list !== null && list.length >= max

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <KeyRound className="size-5" />
            Passkey 登录
          </DialogTitle>
          <DialogDescription>
            绑定后，下次点「登录」并选择「Passkey 登录」，用指纹、面容或设备密码就能直接登录，不用再跳转 LINUX DO。
            私钥只在你的设备或密码管理器里，本站只保存公钥。
          </DialogDescription>
        </DialogHeader>

        {!supported ? (
          <Alert>
            <AlertTitle>这个浏览器不支持 Passkey</AlertTitle>
            <AlertDescription>换用新版 Safari、Chrome、Edge 或 Firefox 再试。</AlertDescription>
          </Alert>
        ) : !canAdd ? (
          <Alert>
            <AlertTitle>测试账号不能绑定 Passkey</AlertTitle>
            <AlertDescription>用 LINUX DO 账号登录后再来添加。</AlertDescription>
          </Alert>
        ) : full ? (
          <Alert>
            <AlertTitle>已经绑满 {max} 个</AlertTitle>
            <AlertDescription>先删掉不用的，再添加新的。</AlertDescription>
          </Alert>
        ) : (
          <form
            className="flex flex-col gap-2"
            onSubmit={(e) => {
              e.preventDefault()
              if (!busy) add()
            }}
          >
            <Label htmlFor="passkey-name">名字（方便以后认出是哪台设备）</Label>
            <div className="flex gap-2">
              <Input
                id="passkey-name"
                value={name}
                maxLength={40}
                onChange={(e) => setName(e.target.value)}
                placeholder={defaultPasskeyName()}
              />
              <Button type="submit" disabled={busy || list === null}>
                <Plus />
                添加 Passkey
              </Button>
            </div>
          </form>
        )}

        <Separator />

        <div className="flex flex-col gap-3">
          <div className="text-sm font-medium">已绑定的 Passkey</div>
          {list === null ? (
            <Skeleton className="h-14 w-full" />
          ) : list.length === 0 ? (
            <p className="text-sm text-muted-foreground">还没有绑定 Passkey。</p>
          ) : (
            list.map((p) => (
              <div key={p.id} className="flex flex-col gap-2 rounded-md border p-3">
                {editing?.id === p.id ? (
                  <form
                    className="flex gap-2"
                    onSubmit={(e) => {
                      e.preventDefault()
                      if (!busy) saveName()
                    }}
                  >
                    <Input
                      autoFocus
                      value={editing.name}
                      maxLength={40}
                      onChange={(e) => setEditing({ id: p.id, name: e.target.value })}
                    />
                    <Button type="submit" size="sm" disabled={busy || !editing.name.trim()}>
                      保存
                    </Button>
                    <Button type="button" size="sm" variant="ghost" onClick={() => setEditing(null)}>
                      取消
                    </Button>
                  </form>
                ) : (
                  <div className="flex items-start gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="truncate text-sm font-medium">{p.name}</span>
                        {p.backed_up ? <Badge variant="secondary">已同步</Badge> : null}
                      </div>
                      <div className="text-xs text-muted-foreground">
                        添加于 {timeAgo(p.created_at)} · {p.last_used_at ? `上次登录 ${timeAgo(p.last_used_at)}` : '还没用它登录过'}
                      </div>
                    </div>
                    <Button
                      size="icon"
                      variant="ghost"
                      aria-label="改名"
                      onClick={() => setEditing({ id: p.id, name: p.name })}
                    >
                      <Pencil />
                    </Button>
                    <Button size="icon" variant="ghost" aria-label="删除" onClick={() => setConfirmId(p.id)}>
                      <Trash2 />
                    </Button>
                  </div>
                )}
                {confirmId === p.id ? (
                  <div className="flex items-center justify-between gap-2 rounded-md bg-muted px-3 py-2 text-sm">
                    <span>删除后不能再用它登录，确定吗？</span>
                    <div className="flex gap-2">
                      <Button size="sm" variant="ghost" onClick={() => setConfirmId(null)}>
                        取消
                      </Button>
                      <Button size="sm" variant="destructive" disabled={busy} onClick={() => remove(p.id)}>
                        删除
                      </Button>
                    </div>
                  </div>
                ) : null}
              </div>
            ))
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
