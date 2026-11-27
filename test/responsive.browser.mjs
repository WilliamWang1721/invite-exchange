// With the dev server running: playwright-cli run-code --filename=test/responsive.browser.mjs
// eslint-disable-next-line no-unused-expressions -- The Playwright CLI invokes this function.
async (page) => {
  const check = (ok, message) => { if (!ok) throw new Error(message) }
  const origin = 'http://127.0.0.1:5173'
  const product = {
    key: 'mobile', name: 'MobileProduct'.repeat(8), description: '长产品说明，用于检查手机排版。'.repeat(8),
    mode: 'multi', max_uses: 10, min_trust_level: 1, max_codes_per_user: null,
    available: 12, available_codes: 2, claimed: 34, mine_available: 0, mine_codes: 0,
    i_claimed: 0, deposit_base_cents: null, deposit_cents: null, has_deposit: 0,
    share_reward_cents: 0, claim_reward_cents: 0, redeem_window_minutes: 0,
  }
  let loggedIn = false
  const user = { id: 1, linuxdo_id: -1, username: 'mobile_user_'.repeat(8), trust_level: 2, is_admin: true }
  const level = { level: 2, name: '普通', min: 0, max: 100, can_share: true, can_claim: true, can_moderate: false, limit_pct: 100, reward_pct: 100, deposit_pct: 100 }
  await page.unrouteAll()
  await page.route('**/api/**', (route) => {
    const path = new URL(route.request().url()).pathname
    const bodies = {
      '/api/me': { user: loggedIn ? user : null, limits: { minTrustLevel: 1, maxClaimsPerDay: 5, maxSharesPerDay: 30 }, test_login: true },
      '/api/products': { products: [product], totals: { available: 12, claimed: 34, sharers: 2, users: 1234, rewarded_cents: loggedIn ? 10000 : 0 } },
      '/api/my/prefs': { onboarded: true, show_on_leaderboard: false, accept_tips: false, tip_url: null },
      '/api/my/shared': {
        codes: [{ id: 'code', product: product.name, code: 'https://example.com/' + 'x'.repeat(200), mode: 'multi', max_uses: 10, used: 1, status: 'available' }],
        claimers: [], payouts: [], summary: { available: 9, claimed: 1, thanks: 0 },
      },
      '/api/my/claimed': { claims: [] },
      '/api/my/deposits': { deposits: [{ id: 'deposit', product: product.name, status: 'paid', amount_cents: 100, created_at: Date.now() }] },
      '/api/my/product-requests': { requests: [{ id: 'request', status: 'pending', name: product.name }] },
      '/api/my/queue': { offers: [], served: [], notices: [], redeem_extra_minutes: 0 },
      '/api/leaderboard': { entries: [{ rank: 1, username: user.username, contributions: 123, codes: 12 }], me: { show_on_leaderboard: false, contributions: 123, rank: null } },
      '/api/trust/me': {
        trust: { score: 50, level: 2, name: '普通', computed_at: Date.now(), breakdown: { community: 50, shares: 0, relays: 0, fakes: 0, cap: 0, stake: 0, adjust: 0 }, details: { trust_level: 2, good_shares: 0, relays: {}, stake_cents: 0 } },
        effects: level, levels: [level], stakes: [], stake_tiers: [], stake_period_days: 30, enforced: true, ldc_configured: false,
      },
      '/api/search': { page: 1, has_more: false, took_ms: 1, results: [{ kind: 'user', ref: '1', title: user.username, snippet: 'https://example.com/' + 'x'.repeat(200), meta: '用户', mine: false }] },
      '/api/admin/search/user/1': { label: '用户详情', fields: [{ label: '用户名', value: user.username }] },
      '/api/admin/summary': { open_reports: 0, pending_requests: 2 },
      '/api/admin/products': { products: [] },
      '/api/admin/product-requests': { requests: [], has_more: false },
    }
    return route.fulfill({ json: bodies[path] ?? {} })
  })

  const fit = async (label) => {
    const bounds = await page.evaluate(() => {
      const width = document.documentElement.clientWidth
      const outside = [...document.querySelectorAll('header, main, [data-slot="card"], [data-slot="table-container"], [data-slot="dialog-content"]')]
        .filter((e) => { const r = e.getBoundingClientRect(); return r.width && (r.left < -1 || r.right > width + 1) })
        .map((e) => e.getAttribute('data-slot') ?? e.tagName)
      return { width, scroll: document.documentElement.scrollWidth, outside }
    })
    check(bounds.scroll <= bounds.width + 1 && !bounds.outside.length, `${label}: ${JSON.stringify(bounds)}`)
  }
  let cases = 0
  for (const signedIn of [false, true]) {
    loggedIn = signedIn
    for (const colorScheme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme })
      for (const width of [320, 375, 390, 430, 768, 1280]) {
        await page.setViewportSize({ width, height: 844 })
        await page.goto(origin)
        await page.getByRole('button', { name: signedIn ? '用户菜单' : '用 Passkey 登录', exact: true }).waitFor()
        await page.getByText(product.name, { exact: true }).first().waitFor()
        await page.locator('[data-slot="card"]').filter({ hasText: '注册用户' }).getByText('1234', { exact: true }).waitFor()
        check(await page.evaluate(() => document.documentElement.classList.contains('dark')) === (colorScheme === 'dark'), 'System theme did not update')
        check(await page.evaluate(() => getComputedStyle(document.documentElement).colorScheme) === colorScheme, 'Native controls use the wrong color scheme')
        await fit(`square ${width} ${colorScheme} ${signedIn}`)
        if (width === 390 && !signedIn) await page.screenshot({ path: `output/playwright/mobile-${colorScheme}.png`, scale: 'css' })
        for (const [tab, heading] of [['share', signedIn ? '分享邀请码' : '登录后才能分享'], ['mine', signedIn ? '分享记录' : '登录后查看'], ['rank', '贡献排行榜'], ['trust', 'Exchange Trust 信用']]) {
          const names = { share: width < 1024 ? '分享' : '分享邀请码', mine: '我的', rank: width < 1024 ? '排行' : '排行榜', trust: '信用' }
          await page.locator('header').getByRole('tab', { name: names[tab], exact: true }).click()
          await page.locator('main').getByText(heading, { exact: true }).first().waitFor()
          if (signedIn && tab === 'share') await page.getByRole('button', { name: product.name, exact: true }).click()
          if (signedIn && (tab === 'mine' || tab === 'rank')) await page.locator('[data-slot="table"]').waitFor()
          if (signedIn && tab === 'trust') await page.getByText('分数构成', { exact: true }).waitFor()
          await fit(`${tab} ${width} ${colorScheme} ${signedIn}`)
          if (signedIn && width === 390 && colorScheme === 'dark' && tab === 'mine') await page.screenshot({ path: 'output/playwright/mobile-table-dark.png', scale: 'css' })
          cases++
        }
        await page.getByRole('button', { name: '站内搜索', exact: true }).click()
        await page.locator('main input').fill('mobile')
        await page.locator('main').getByRole('button', { name: '搜索', exact: true }).click()
        await page.locator('main').getByText(user.username, { exact: true }).waitFor()
        await fit(`search ${width} ${colorScheme} ${signedIn}`)
        cases++
        if (signedIn) {
          await page.locator('header').getByRole('tab', { name: '管理', exact: true }).click()
          await page.getByText('产品申请', { exact: true }).waitFor()
          await fit(`admin ${width} ${colorScheme}`)
        }
      }
    }
  }
  await page.setViewportSize({ width: 320, height: 480 })
  await page.getByRole('button', { name: '使用指南', exact: true }).click()
  await page.screenshot({ path: 'output/playwright/mobile-dialog-initial-dark.png', scale: 'css', animations: 'disabled' })
  for (let step = 0; step < 5; step++) {
    await page.getByRole('button', { name: '下一步', exact: true }).click()
    await fit(`onboarding ${step}`)
  }
  const dialog = page.getByRole('dialog')
  const box = await dialog.boundingBox()
  check(box.y >= 0 && box.y + box.height <= 480, 'Dialog is taller than the mobile viewport')
  check(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), 'Dialog content overflows horizontally')
  await page.screenshot({ path: 'output/playwright/mobile-dialog-dark.png', scale: 'css' })
  await page.getByRole('button', { name: '开始使用', exact: true }).click()
  await page.getByRole('dialog').waitFor({ state: 'hidden' })
  for (const colorScheme of ['light', 'dark', 'light']) {
    await page.emulateMedia({ colorScheme })
    await page.waitForFunction((dark) => document.documentElement.classList.contains('dark') === dark, colorScheme === 'dark')
  }
  return { cases, widths: [320, 375, 390, 430, 768, 1280], themes: ['light', 'dark'], authenticated: [false, true] }
}
