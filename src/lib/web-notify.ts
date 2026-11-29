// 浏览器内网页推送通知（Web Notification API）封装，状态保存在 localStorage。
const ENABLED_KEY = 'ie_web_notify_enabled'

export type BrowserNotifyStatus = 'unsupported' | 'denied' | 'default' | 'granted'

export function getBrowserNotifyStatus(): BrowserNotifyStatus {
  if (typeof window === 'undefined' || !('Notification' in window)) return 'unsupported'
  return Notification.permission as BrowserNotifyStatus
}

export function isBrowserNotifyEnabled(): boolean {
  try {
    return localStorage.getItem(ENABLED_KEY) === '1' && getBrowserNotifyStatus() === 'granted'
  } catch {
    return false
  }
}

export function setBrowserNotifyEnabled(on: boolean) {
  try {
    localStorage.setItem(ENABLED_KEY, on ? '1' : '0')
  } catch {
    /* 忽略无痕模式写入失败 */
  }
}

export async function requestBrowserNotifyPermission(): Promise<BrowserNotifyStatus> {
  if (typeof window === 'undefined' || !('Notification' in window)) return 'unsupported'
  const perm = (await Notification.requestPermission()) as BrowserNotifyStatus
  if (perm === 'granted') setBrowserNotifyEnabled(true)
  return perm
}

export function sendBrowserNotify(title: string, body: string, tag?: string): boolean {
  if (!isBrowserNotifyEnabled()) return false
  try {
    new Notification(title, { body, tag })
    return true
  } catch {
    return false
  }
}
