import { useEffect, useState } from 'react'
import { ShieldCheck } from 'lucide-react'

import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { UserLink } from '@/components/user-profile-dialog'
import { timeAgo } from '@/lib/api'
import { extrasApi, type AdminAuditLog } from '@/lib/extras-api'

/** 管理员操作审计日志面板 */
export function AdminAuditPanel({ version }: { version: number }) {
  const [logs, setLogs] = useState<AdminAuditLog[] | null>(null)

  useEffect(() => {
    let cancelled = false
    extrasApi.admin
      .auditLogs()
      .then((r) => {
        if (!cancelled) setLogs(r.logs)
      })
      .catch(() => {
        if (!cancelled) setLogs([])
      })
    return () => {
      cancelled = true
    }
  }, [version])

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <ShieldCheck className="size-4" />
          管理员操作审计日志
        </CardTitle>
        <CardDescription>自动记录最近 200 条管理员写操作，便于多人协作追溯与争议排查。</CardDescription>
      </CardHeader>
      <CardContent>
        {logs === null ? (
          <Skeleton className="h-32 w-full" />
        ) : logs.length === 0 ? (
          <p className="py-8 text-center text-sm text-muted-foreground">暂无管理员操作记录。</p>
        ) : (
          <>
            {/* 窄屏/移动端卡片视图 */}
            <div className="flex flex-col gap-2.5 sm:hidden">
              {logs.map((l) => (
                <div key={l.id} className="flex flex-col gap-1.5 rounded-lg border p-3 text-sm">
                  <div className="flex items-center justify-between gap-2">
                    <UserLink username={l.admin_username} avatar={l.admin_avatar} size="xs" />
                    <div className="flex items-center gap-1.5">
                      <Badge variant={l.status_code < 400 ? 'outline' : 'destructive'}>{l.status_code}</Badge>
                      <span className="text-xs text-muted-foreground whitespace-nowrap">{timeAgo(l.created_at)}</span>
                    </div>
                  </div>
                  <div className="font-medium">{l.action}</div>
                  <div className="break-all font-mono text-xs text-muted-foreground">
                    {l.method} {l.path}
                  </div>
                </div>
              ))}
            </div>
            {/* 桌面端表格视图 */}
            <div className="hidden sm:block">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>管理员</TableHead>
                    <TableHead>操作</TableHead>
                    <TableHead>接口路径</TableHead>
                    <TableHead>状态</TableHead>
                    <TableHead className="text-right">时间</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {logs.map((l) => (
                    <TableRow key={l.id}>
                      <TableCell>
                        <UserLink username={l.admin_username} avatar={l.admin_avatar} size="xs" />
                      </TableCell>
                      <TableCell className="font-medium text-sm">{l.action}</TableCell>
                      <TableCell className="font-mono text-xs text-muted-foreground">
                        {l.method} {l.path}
                      </TableCell>
                      <TableCell>
                        <Badge variant={l.status_code < 400 ? 'outline' : 'destructive'}>{l.status_code}</Badge>
                      </TableCell>
                      <TableCell className="text-right text-xs text-muted-foreground whitespace-nowrap">
                        {timeAgo(l.created_at)}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  )
}
