// 代码内置更新日志：提交代码 / 发版时可以直接把新版本说明写在这里，部署后自动向每个用户弹窗展示一次（通过 Cookie 记录）。
// 也支持通过管理员界面或 API（POST /api/admin/changelogs 或 /api/v1/admin/changelogs）由管理员或 AI Agent 动态写入。

export type ChangelogKind = 'changelog' | 'announcement'

export type BuiltinChangelog = {
  id: string
  version: string
  kind: ChangelogKind
  title: string
  /** 支持换行分点展示 */
  content: string
  /** 是否强制展示（公告模式下通常为 true） */
  force_show?: boolean
  created_at: number
}

export const BUILTIN_CHANGELOGS: BuiltinChangelog[] = [
  {
    id: 'builtin-2026-11-28',
    version: '2026.11.28',
    kind: 'changelog',
    title: '功能更新：兑换确认、补充式格式、有效期与问题处理升级',
    content: [
      '- 所有产品领码前统一增加兑换确认弹窗，避免误领',
      '- 产品模式统一为「一次性码（支持一次提交多个）」与「一码多用式（提交时选择可用次数）」',
      '- 格式限制新增「格式限制提示」与「固定前缀补充式填写」',
      '- 邀请码有效期升级为「可提供 / 强制提供（过期自动销毁）」',
      '- 新增二次分享申诉、全局点击头像/用户名查看用户详情与站内私信、网站反馈与统一「问题处理」中心',
      '- 新增更新日志与全站公告弹窗',
    ].join('\n'),
    force_show: false,
    created_at: Date.parse('2026-11-28T00:00:00Z'),
  },
]
