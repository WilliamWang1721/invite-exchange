import type { Env } from './index'

// 负数 id 和中文用户名不会与真实 LinuxDO 账号重合。
export const TEST_ACCOUNT = { id: -2, username: '测试用户' } as const

export function isTestPayment(env: Env, user: { linuxdo_id: number; username: string }) {
  return Boolean(env.TEST_LOGIN_SECRET) && user.linuxdo_id === TEST_ACCOUNT.id && user.username === TEST_ACCOUNT.username
}
