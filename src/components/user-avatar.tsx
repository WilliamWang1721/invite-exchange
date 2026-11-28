import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import { canOpenLinuxdoProfile, linuxdoProfileUrl, MAPP, openLinuxdoProfile } from '@/lib/mapp'
import { cn } from '@/lib/utils'

// 用户头像：管理员状态下点击可跳转到该用户的 LINUX DO 主页（同时支持网页版与微应用）
export function UserAvatar({
  username,
  avatarUrl,
  isAdmin = false,
  className = 'size-6',
  fallbackClassName = 'text-xs',
}: {
  username: string
  avatarUrl: string | null | undefined
  isAdmin?: boolean
  className?: string
  fallbackClassName?: string
}) {
  const avatar = (
    <Avatar className={className}>
      {avatarUrl ? <AvatarImage src={avatarUrl} alt={username} /> : null}
      <AvatarFallback className={fallbackClassName}>{username.slice(0, 1).toUpperCase()}</AvatarFallback>
    </Avatar>
  )

  if (!isAdmin || !canOpenLinuxdoProfile(username)) return avatar

  const label = `打开 ${username} 的 LINUX DO 主页`
  const interactiveClass = cn(
    'inline-flex shrink-0 rounded-full transition-opacity hover:opacity-80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
  )

  if (MAPP) {
    return (
      <button
        type="button"
        title={label}
        aria-label={label}
        className={cn(interactiveClass, 'cursor-pointer')}
        onClick={(e) => {
          e.stopPropagation()
          void openLinuxdoProfile(username)
        }}
      >
        {avatar}
      </button>
    )
  }

  return (
    <a
      href={linuxdoProfileUrl(username)}
      target="_blank"
      rel="noopener noreferrer"
      title={label}
      aria-label={label}
      className={interactiveClass}
      onClick={(e) => e.stopPropagation()}
    >
      {avatar}
    </a>
  )
}
