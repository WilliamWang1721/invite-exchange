// With the built frontend served on port 18897: playwright-cli run-code --filename=test/deposit-claim.browser.mjs
// eslint-disable-next-line no-unused-expressions -- The Playwright CLI invokes this function.
async (page) => {
  const check = (ok, message) => { if (!ok) throw new Error(message) }
  const user = { id: 1, linuxdo_id: 1001, username: 'depositor', trust_level: 2, is_admin: false }
  const product = {
    key: 'deposit-product', name: '押金测试产品', mode: 'single', max_uses: 1,
    available: 1, available_codes: 1, claimed: 0, mine_available: 0, mine_codes: 0,
    min_trust_level: 1, deposit_base_cents: 300, deposit_cents: 300, deposit_tiers: [],
    relay_chains: 1, queue_count: 0, my_queue_pos: null, queue_deposit_cents: 300,
    queue_lanes: { instant: 1, queue: 0 }, share_reward_cents: 0, claim_reward_cents: 0,
  }
  const claim = {
    id: 'claim', product: product.name, product_key: product.key, mode: 'single',
    code: 'PAID-DEPOSIT-CODE', sharer_username: 'sharer', claimed_at: Date.now(),
    deposit_cents: 300, deposit_status: 'used', redeem_by: null,
  }
  let paid = false
  let granted = false
  let stale = false
  let payCalls = 0
  let claimCalls = 0
  await page.addInitScript(() => {
    const fetch = window.fetch
    window.apiCacheModes = []
    window.fetch = (input, init) => {
      window.apiCacheModes.push(init?.cache)
      return fetch(input, init)
    }
  })
  await page.unrouteAll()
  await page.route('**/api/**', (route) => {
    const path = new URL(route.request().url()).pathname
    if (path === '/api/claim') {
      claimCalls++
      if (!paid) return route.fulfill({ status: 402, json: { error: 'deposit_required', message: '请先付押金' } })
      check(!granted, '领取接口被重复调用')
      granted = true
      return route.fulfill({ json: { claim } })
    }
    if (path === `/api/products/${product.key}/deposit`) {
      payCalls++
      check(paid, '测试不应发起实际付款')
      return route.fulfill({ status: 409, json: { error: 'has_deposit', message: '押金已经付过了，直接领取就行' } })
    }
    const bodies = {
      '/api/me': { user, limits: { minTrustLevel: 1, maxClaimsPerDay: 5, maxSharesPerDay: 30 } },
      '/api/products': { products: [{ ...product, has_deposit: Number(paid && !granted && !stale), i_claimed: Number(granted) }], totals: {} },
      '/api/my/prefs': { onboarded: true },
      '/api/my/queue': { offers: [], served: [], notices: [] },
      '/api/my/shared': { codes: [], claimers: [], payouts: [], summary: {} },
      '/api/my/claimed': { claims: granted ? [claim] : [] },
      '/api/my/deposits': { deposits: paid ? [{ id: 'deposit', product_key: product.key, product: product.name, amount_cents: 300, status: granted ? 'used' : 'paid', queued: 0 }] : [] },
      '/api/my/product-requests': { requests: [] },
    }
    return route.fulfill({ json: bodies[path] ?? {} })
  })
  const open = async () => {
    await page.goto('http://127.0.0.1:18897')
    await page.getByText(product.name, { exact: true }).waitFor()
  }
  const mine = async () => {
    await page.locator('header').getByRole('tab', { name: '我的', exact: true }).first().click()
  }
  const received = async () => {
    await mine()
    await page.getByRole('tab', { name: '我领到的', exact: true }).click()
    await page.getByText(claim.code, { exact: true }).waitFor()
    check(await page.getByRole('button', { name: '去领取', exact: true }).count() === 0, '领到后不应继续显示待领取入口')
  }
  const closeClaim = async () => {
    await page.getByRole('dialog').getByText(`领到了 ${product.name} 的邀请码`, { exact: true }).waitFor()
    await page.getByRole('button', { name: '好的', exact: true }).click()
  }

  // 未付款仍必须先付；打开付款确认框后到账，服务端回 has_deposit 时直接续领。
  await open()
  await page.getByRole('button', { name: '付 3 LDC 押金后领取', exact: true }).click()
  await page.getByRole('dialog').getByText(`领 ${product.name} 要先付押金`, { exact: true }).waitFor()
  check(claimCalls === 1 && payCalls === 0, '应先核验领取资格，未确认前不应创建付款单')
  paid = true
  await page.getByRole('button', { name: '去付 3 LDC', exact: true }).click()
  await closeClaim()
  await received()
  check(payCalls === 1 && claimCalls === 2, '已付押金应继续领取一次')

  // 广场个人状态过期时，旧的付款按钮也能核验并使用已付押金，不再要求付款。
  granted = false
  stale = true
  await open()
  await page.getByRole('button', { name: '付 3 LDC 押金后领取', exact: true }).click()
  await closeClaim()
  check(payCalls === 1, '旧列表不应导致再创建付款单')
  await received()

  // 「我领到的」和「押金」都能找到已付未领取的产品，返回广场后可以领码并找回。
  stale = false
  for (const tab of ['我领到的', '押金']) {
    granted = false
    await page.setViewportSize({ width: tab === '押金' ? 375 : 1280, height: 900 })
    await open()
    await mine()
    await page.getByRole('tab', { name: new RegExp(`^${tab}`) }).click()
    await page.getByRole('button', { name: '去领取', exact: true }).click()
    check(await page.locator('main input').inputValue() === product.name, '继续领取应定位到已付押金的产品')
    await page.getByRole('button', { name: '领一个', exact: true }).click()
    await closeClaim()
    await received()
    check(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), '领取入口导致页面横向溢出')
  }
  check(payCalls === 1, '继续领取不应重复创建付款单')
  check(await page.evaluate(() => window.apiCacheModes.length > 0 && window.apiCacheModes.every((mode) => mode === 'no-store')), 'API 请求不应复用浏览器缓存')
  await page.unrouteAll()
  return { passed: ['未付款校验', '已付押金续领', '旧广场按钮恢复', '我领到的入口', '押金入口', '领取记录', '手机布局', '禁用 API 浏览器缓存'], payCalls, claimCalls }
}
