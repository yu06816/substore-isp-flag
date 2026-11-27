/**
 * substore-isp-flag 回归测试（完全离线，不需要网络）
 *
 * 全部用例都通过真实的 operator(proxies, targetPlatform, context) 入口执行，
 * 只 mock Sub-Store 提供的运行环境：$substore.http / $.wait / $.info / $.error、
 * $arguments 与 scriptResourceCache。时间用假时钟推进，所以 429 退避、限流窗口、
 * 缓存 TTL 都不会真的等待。
 *
 * 运行：node test.mjs
 */

import fs from 'fs'
import vm from 'vm'
import assert from 'assert'

const SRC = fs.readFileSync(new URL('./main.js', import.meta.url), 'utf8')

let passed = 0
let failed = 0
const failures = []

function pass(name) {
  passed++
  console.log(`  PASS  ${name}`)
}

function fail(name, error) {
  failed++
  failures.push({ name, error })
  console.log(`  FAIL  ${name}\n        ${error && error.message ? error.message : error}`)
}

function test(name, fn) {
  try {
    fn()
    pass(name)
  } catch (error) {
    fail(name, error)
  }
}

async function testAsync(name, fn) {
  try {
    await fn()
    pass(name)
  } catch (error) {
    fail(name, error)
  }
}

const plain = value => JSON.parse(JSON.stringify(value))

/**
 * 构造一个隔离的脚本运行环境。
 * - 假时钟 clock.t：Date.now() 与 $.wait() 都作用于它，避免真实等待
 * - cacheStore：模拟 scriptResourceCache 的持久化 Map（跨 operator 调用可共享）
 * - requests：记录所有 HTTP 请求，用来断言「没有把域名交给明文端点」
 */
function makeEnv({ args = {}, http, cacheStore = new Map(), clock = { t: 1700000000000 }, logs } = {}) {
  const log = logs || { info: [], error: [] }
  const requests = []
  const waits = []
  const setCalls = []

  const call = (method, opts) => {
    requests.push({ method, url: String(opts && opts.url), body: opts && opts.body })
    try {
      return Promise.resolve(http(method, opts))
    } catch (error) {
      return Promise.reject(error)
    }
  }

  const $substore = {
    info: message => log.info.push(String(message)),
    error: message => log.error.push(String(message)),
    wait: ms => {
      const delay = Number(ms) || 0
      waits.push(delay)
      clock.t += delay
      return Promise.resolve()
    },
    http: {
      get: opts => call('get', opts),
      post: opts => call('post', opts),
    },
  }

  const scriptResourceCache = {
    store: cacheStore,
    get(id) {
      const hit = cacheStore.get(id)
      if (!hit) return null
      if (hit.expire <= clock.t) return null
      return hit.data
    },
    set(id, data, ttl) {
      setCalls.push({ id, ttl })
      cacheStore.set(id, { data, expire: clock.t + (Number(ttl) || 3600000), ttl })
    },
  }

  const sandbox = {
    $substore,
    $arguments: args,
    scriptResourceCache,
    console,
    setTimeout,
    clearTimeout,
    Date: { now: () => clock.t },
    Math,
    JSON,
  }
  vm.createContext(sandbox)
  vm.runInContext(`${SRC}\n;globalThis.__operator = operator;`, sandbox)

  return { sandbox, operator: sandbox.__operator, log, requests, waits, setCalls, cacheStore, clock }
}

function contextFn(env, name) {
  return vm.runInContext(name, env.sandbox)
}

// ==========================================
// 固定测试数据（全部使用文档保留地址，避免撞真实服务）
// ==========================================
const IPAPI = {
  '1.1.1.1': {
    status: 'success', query: '1.1.1.1', country: '澳大利亚', countryCode: 'AU',
    city: 'Sydney', isp: 'Cloudflare', org: 'Cloudflare', as: 'AS13335', asname: 'CLOUDFLARENET',
  },
  '203.0.113.7': {
    status: 'success', query: '203.0.113.7', country: '中国', countryCode: 'CN',
    city: '杭州市', regionName: '浙江省', isp: 'China Telecom', org: '',
    as: 'AS4134 Chinanet', asname: 'CHINANET-BACKBONE',
  },
  '198.51.100.9': {
    status: 'success', query: '198.51.100.9', country: '美国', countryCode: 'US',
    city: 'Ashburn', isp: 'Amazon.com', org: 'AWS EC2', as: 'AS16509', asname: 'AMAZON-02', hosting: true,
  },
  '192.0.2.5': {
    status: 'success', query: '192.0.2.5', country: '中国香港', countryCode: 'HK',
    city: 'Hong Kong', isp: 'China Mobile International', org: 'CMI', as: 'AS58453', asname: 'CMI-INT-HK',
  },
  '198.51.100.60': {
    status: 'success', query: '198.51.100.60', country: '美国', countryCode: 'US',
    city: 'Dallas', isp: 'Latitude.sh LTDA', org: 'Latitude.sh', as: 'AS137409 Latitude.sh',
    asname: 'LATITUDE-SH', hosting: true,
  },
  '198.51.100.61': {
    status: 'success', query: '198.51.100.61', country: '美国', countryCode: 'US',
    city: 'Seattle', isp: '', org: '', as: '', asname: '', hosting: true,
  },
  '10.0.0.1': { status: 'fail', query: '10.0.0.1', message: 'private range' },

  // 入口变化的用例：广州联通
  '10.10.10.1': {
    status: 'success', query: '10.10.10.1', country: '中国', countryCode: 'CN',
    city: '广州市', regionName: '广东省', isp: 'China Unicom', org: 'China Unicom',
    as: 'AS4837', asname: 'CHINA169',
  },
  // 运营商地名字样：Orange 本身是法国运营商，但不能改变节点落地
  '10.10.10.2': {
    status: 'success', query: '10.10.10.2', country: '美国', countryCode: 'US',
    city: 'Los Angeles', isp: 'Orange', org: 'Orange SA', as: 'AS5511', asname: 'ORANGE',
  },
  // 香港电讯 HKT
  '10.10.10.3': {
    status: 'success', query: '10.10.10.3', country: '中国香港', countryCode: 'HK',
    city: 'Hong Kong', isp: 'HKT', org: 'HKT', as: 'AS4760', asname: 'HKT',
  },
  // 原报实例：运营商名里带「Yunnan」，不得被二线云规则抢走
  '10.20.0.1': {
    status: 'success', query: '10.20.0.1', country: '中国', countryCode: 'CN',
    city: '昆明市', regionName: '云南省', isp: 'China Telecom Yunnan',
    org: 'China Telecom', as: 'AS4134', asname: 'CHINANET',
  },
  // 原报实例：运营商名里带「Wuxi」，不得被「无锡IDC」抢走
  '10.20.0.2': {
    status: 'success', query: '10.20.0.2', country: '中国', countryCode: 'CN',
    city: '无锡市', regionName: '江苏省', isp: 'China Unicom Wuxi',
    org: 'China Unicom', as: 'AS4837', asname: 'CHINA169',
  },
}

const failBody = target => ({ status: 'fail', query: target, message: 'invalid query' })

function ipapiHandler(state = {}, table = IPAPI) {
  state.batchCalls = state.batchCalls || 0
  state.singleCalls = state.singleCalls || 0
  return (method, opts) => {
    const url = String(opts.url)
    if (method === 'post' && /\/batch/.test(url)) {
      state.batchCalls++
      const ips = JSON.parse(opts.body)
      state.lastBatchSize = ips.length
      if (state.force429 && state.batchCalls <= state.force429) {
        return { statusCode: 429, headers: { 'x-ttl': '1', 'x-rl': '0' }, body: 'rate limited' }
      }
      return {
        statusCode: 200,
        headers: { 'x-rl': '14', 'x-ttl': '60' },
        body: JSON.stringify(ips.map(ip => table[ip] || failBody(ip))),
      }
    }
    state.singleCalls++
    const target = decodeURIComponent((url.match(/json\/([^?]*)/) || [])[1] || '')
    return { statusCode: 200, headers: {}, body: JSON.stringify(table[target] || failBody(target)) }
  }
}

async function probe(env, name, server = '198.51.100.9') {
  const proxies = [{ name, server }]
  await env.operator(proxies, 'Clash', {})
  return proxies[0].name
}

function countRequests(requests, predicate) {
  return requests.filter(predicate).length
}

// ==========================================
console.log('\n=== 1. 地区识别：CN 优先级 / 朝鲜半岛 ===')
// ==========================================
{
  const env = makeEnv({ args: { cache: 'false' }, http: ipapiHandler({}) })

  const cases = [
    ['North Korea', 'KP', '「North Korea」必须先于 KR 的 korea 命中'],
    ['朝鲜', 'KP', '中文朝鲜'],
    ['DPRK 01', 'KP', 'DPRK 缩写'],
    ['South Korea', 'KR', 'South Korea 仍是韩国'],
    ['韩国', 'KR', '中文韩国'],
    ['中国 香港', 'HK', 'CN 关键词不得抢走香港'],
    ['中国香港', 'HK', '中国香港 整体是 HK'],
    ['中国台湾', 'TW', 'CN 关键词不得抢走台湾'],
    ['中国电信 US01', 'US', '运营商名里的「中国」不得覆盖落地 US01'],
    ['🇯🇵 中国电信', 'JP', '旗帜与关键词冲突时，落地码优先'],
  ]

  for (const [input, expected, why] of cases) {
    await testAsync(`${why}: ${input} -> ${expected}`, async () => {
      assert.strictEqual(await probe(env, input), expected)
    })
  }

  await testAsync('大陆入口：城市+运营商 + 落地码', async () => {
    assert.strictEqual(await probe(env, '大陆 电信', '203.0.113.7'), '杭州电信 CN')
    assert.strictEqual(await probe(env, '中国电信', '203.0.113.7'), '杭州电信 CN')
  })
}

// ==========================================
console.log('\n=== 2. 协议短码 / 普通小写词不得覆盖落地码 ===')
// ==========================================
{
  const env = makeEnv({ args: { cache: 'false' }, http: ipapiHandler({}) })

  await testAsync('US 01 SS 仍是美国（SS 是协议缩写，不是南苏丹）', async () => {
    assert.strictEqual(await probe(env, 'US 01 SS'), 'US')
  })
  await testAsync('美国 洛杉矶 CF 仍是美国（CF 不是中非）', async () => {
    assert.strictEqual(await probe(env, '美国 洛杉矶 CF'), 'US')
  })
  await testAsync('单独的 SS01 不会被当成国家码，保留原名', async () => {
    assert.strictEqual(await probe(env, 'SS01'), 'SS01')
  })

  const untouched = [
    ['Casa de Campo', '小写 de 不得判成德国'],
    ['de la Cruz', '开头的 de 不得判成德国'],
    ['go to us', '普通英文句子里的小写 us 不得判成美国'],
    ['Example no', '小写 no 不得判成挪威'],
    ['Example no 1', '带编号的小写 no 也不得判成挪威'],
    ['Priority 01', 'Priority 里的 rio 不得判成巴西'],
    ['Ontario 01', 'Ontario 里的 rio 不得判成巴西'],
    ['Ma' + 'rio Relay', 'Mario 里的 rio 不得判成巴西'],
    ['Clima 01', 'Clima 里的 lima 不得判成秘鲁'],
    ['SE 直连', 'SE 直连 不得判成瑞典'],
    ['MA 节点', 'MA 节点 不得判成摩洛哥'],
    ['AO 节点', 'AO 节点 不得判成安哥拉'],
    ['游戏加速 CH', 'CH 在非本脚本生成的名称里不得判成瑞士'],
    ['Orange County', 'Orange County 是地名，不得判成法国'],
  ]

  for (const [input, why] of untouched) {
    await testAsync(`${why}: ${input} 保持原名`, async () => {
      assert.strictEqual(await probe(env, input), input)
    })
  }
}

// ==========================================
console.log('\n=== 3. 编号易撞码与历史紧凑名 ===')
// ==========================================
{
  const env = makeEnv({ args: { cache: 'false' }, http: ipapiHandler({}) })

  const cases = [
    ['IS01', 'IS', 'IS + 编号（历史易撞 is）'],
    ['IS 01', 'IS 01', 'IS 空格编号：识别为 IS 且不丢编号'],
    ['NO1', 'NO', 'NO + 编号'],
    ['IT2', 'IT', 'IT + 编号'],
    ['AT3', 'AT', 'AT + 编号'],
    ['CH01', 'CH', 'CH + 编号'],
    ['BZ01', 'BZ', '冷门 BZ + 编号'],
    ['SC2', 'SC', '冷门 SC + 编号'],
  ]

  for (const [input, expected, why] of cases) {
    await testAsync(`${why}: ${input} -> ${expected}`, async () => {
      assert.strictEqual(await probe(env, input), expected)
    })
  }

  const compact = [
    ['is H 0.2', 'IS 🏠 0.2'],
    ['hk H 0.05', 'HK 🏠 0.05'],
    ['杭州电信 uk H 1.50', '杭州电信 UK 🏠 1.50', '203.0.113.7'],
  ]
  for (const [input, expected, server] of compact) {
    await testAsync(`历史紧凑名归一化: ${input} -> ${expected}`, async () => {
      assert.strictEqual(await probe(env, input, server), expected)
    })
  }

  await testAsync('历史紧凑名重复运行稳定', async () => {
    const proxies = [{ name: 'hk H 0.05', server: '198.51.100.9' }]
    await env.operator(proxies, 'Clash', {})
    await env.operator(proxies, 'Clash', {})
    assert.strictEqual(proxies[0].name, 'HK 🏠 0.05')
  })
}

// ==========================================
console.log('\n=== 4. 运营商地名字样 / provider 不改变落地 ===')
// ==========================================
{
  const env = makeEnv({ args: { cache: 'false' }, http: ipapiHandler({}) })

  await testAsync('入口 ISP 叫 Orange 也不改变美国落地', async () => {
    assert.strictEqual(await probe(env, '美国 Orange', '10.10.10.2'), 'US')
  })
  await testAsync('香港电讯 HKT 入口仍显示 HK', async () => {
    assert.strictEqual(await probe(env, '香港 HKT 01', '10.10.10.3'), 'HK')
  })
  await testAsync('本脚本生成的大陆名称可重入，不会被「电信」字样干扰', async () => {
    const proxies = [{ name: '杭州电信 HK', server: '203.0.113.7' }]
    await env.operator(proxies, 'Clash', {})
    assert.strictEqual(proxies[0].name, '杭州电信 HK')
  })
  await testAsync('原报：ISP 含 Yunnan 仍归为电信，不误判二线云', async () => {
    assert.strictEqual(await probe(env, '香港 HK1', '10.20.0.1'), '昆明电信 HK')
  })
  await testAsync('原报：ISP 含 Wuxi 仍归为联通，不误判无锡IDC', async () => {
    assert.strictEqual(await probe(env, '香港 HK1', '10.20.0.2'), '无锡联通 HK')
  })
  await testAsync('region=false 去掉城市前缀但保留大陆运营商', async () => {
    const off = makeEnv({ args: { cache: 'false', region: 'false' }, http: ipapiHandler({}) })
    assert.strictEqual(await probe(off, '香港', '203.0.113.7'), '电信 HK')
  })
}

// ==========================================
console.log('\n=== 5. 批量端点 / 去重 / 分批 ===')
// ==========================================
await testAsync('100 个节点同一 IP 只发 1 次批量请求', async () => {
  const state = {}
  const env = makeEnv({ args: { cache: 'false' }, http: ipapiHandler(state) })
  const proxies = Array.from({ length: 100 }, (_, i) => ({ name: `香港 HK${i + 1}`, server: '198.51.100.9' }))
  await env.operator(proxies, 'Clash', {})
  assert.strictEqual(state.batchCalls, 1, `batchCalls=${state.batchCalls}`)
  assert.strictEqual(state.singleCalls, 0)
})
await testAsync('同一 server 去重后只提交 1 个 IP', async () => {
  const state = {}
  const env = makeEnv({ args: { cache: 'false' }, http: ipapiHandler(state) })
  const proxies = Array.from({ length: 50 }, (_, i) => ({ name: `香港 HK${i + 1}`, server: '192.0.2.5' }))
  await env.operator(proxies, 'Clash', {})
  assert.strictEqual(state.lastBatchSize, 1, `实际提交 ${state.lastBatchSize} 个 IP`)
})
await testAsync('250 个不同 IP 按 batch_size=100 分 3 批', async () => {
  const state = {}
  const env = makeEnv({ args: { cache: 'false' }, http: ipapiHandler(state) })
  const proxies = Array.from({ length: 250 }, (_, i) => ({
    name: `香港 HK${(i % 999) + 1}`,
    server: `10.0.${Math.floor(i / 250)}.${(i % 250) + 1}`,
  }))
  await env.operator(proxies, 'Clash', {})
  assert.strictEqual(state.batchCalls, 3, `batchCalls=${state.batchCalls}`)
})
await testAsync('batch_size=50 时 250 个 IP 分 5 批', async () => {
  const state = {}
  const env = makeEnv({ args: { cache: 'false', batch_size: '50' }, http: ipapiHandler(state) })
  const proxies = Array.from({ length: 250 }, (_, i) => ({
    name: `香港 HK${(i % 999) + 1}`,
    server: `10.0.${Math.floor(i / 250)}.${(i % 250) + 1}`,
  }))
  await env.operator(proxies, 'Clash', {})
  assert.strictEqual(state.batchCalls, 5, `batchCalls=${state.batchCalls}`)
})
await testAsync('batch=false 回退单条端点', async () => {
  const state = {}
  const env = makeEnv({ args: { cache: 'false', batch: 'false' }, http: ipapiHandler(state) })
  await env.operator([{ name: '香港 HK1', server: '192.0.2.5' }], 'Clash', {})
  assert.strictEqual(state.batchCalls, 0)
  assert.strictEqual(state.singleCalls, 1)
})

// ==========================================
console.log('\n=== 6. 家宽与倍率（含入口变化、倍率前编号） ===')
// ==========================================
{
  const env = makeEnv({ args: { cache: 'false' }, http: ipapiHandler({}) })

  const markers = [
    ['香港 HK01 [家宽] [0.5倍]', '杭州电信 HK 🏠 0.5'],
    ['香港 2x 家寬', '杭州电信 HK 🏠 2'],
    ['香港 家庭宽带 倍率: 1.5', '杭州电信 HK 🏠 1.5'],
    ['香港 [倍率：0.2倍]', '杭州电信 HK 0.2'],
    ['香港 [1.0X]', '杭州电信 HK 1.0'],
    ['香港 [× 0.5]', '杭州电信 HK 0.5'],
    ['香港 [2 ×]', '杭州电信 HK 2'],
    ['香港 [0.05倍]', '杭州电信 HK 0.05'],
    ['香港 [倍率=12.50]', '杭州电信 HK 12.50'],
    ['香港 [1.2.3倍] [.5x]', '杭州电信 HK'],
    ['香港 家宽', '杭州电信 HK 🏠'],
    ['香港 HK02 100Mbps 2026 VIP2 xray', '杭州电信 HK'],
    ['香港 v1.5x abc2x 2xyz -0.5Mbps', '杭州电信 HK'],
  ]

  for (const [input, expected] of markers) {
    await testAsync(`标记提取: ${input} -> ${expected}`, async () => {
      assert.strictEqual(await probe(env, input, '203.0.113.7'), expected)
    })
  }

  await testAsync('入口变化时保留旧倍率，丢弃过期的旧编号', async () => {
    assert.strictEqual(
      await probe(env, '杭州电信 HK 2 🏠 0.5', '10.10.10.1'),
      '广州联通 HK 🏠 0.5'
    )
  })
  await testAsync('倍率:0.2 前的编号不被当作倍率', async () => {
    assert.strictEqual(
      await probe(env, '杭州电信 HK 3 倍率:0.2', '10.10.10.1'),
      '广州联通 HK 0.2'
    )
  })
  await testAsync('入口变化后重复运行稳定', async () => {
    const proxies = [{ name: '杭州电信 HK 2 🏠 0.5', server: '10.10.10.1' }]
    await env.operator(proxies, 'Clash', {})
    assert.strictEqual(proxies[0].name, '广州联通 HK 🏠 0.5')
    await env.operator(proxies, 'Clash', {})
    assert.strictEqual(proxies[0].name, '广州联通 HK 🏠 0.5')
  })

  await testAsync('不同倍率分别编号，标记在编号后', async () => {
    const proxies = ['香港 HK01 家宽 0.5倍', '香港 HK02 家宽 0.5倍', '香港 HK03 家宽 2x']
      .map(name => ({ name, server: '203.0.113.7' }))
    const expected = ['杭州电信 HK 1 🏠 0.5', '杭州电信 HK 2 🏠 0.5', '杭州电信 HK 🏠 2']
    await env.operator(proxies, 'Clash', {})
    assert.deepStrictEqual(proxies.map(proxy => proxy.name), expected)
    await env.operator(proxies, 'Clash', {})
    assert.deepStrictEqual(proxies.map(proxy => proxy.name), expected)
  })

  await testAsync('number=false 仍保留标记，失败/跳过节点原名不变', async () => {
    const off = makeEnv({ args: { cache: 'false', number: 'false' }, http: ipapiHandler({}) })
    const proxies = [
      { name: '香港 家宽 0.5倍', server: '203.0.113.7' },
      { name: '香港 家宽 0.5倍', server: '10.0.0.1' },
      { name: '未知节点 家宽 2x', server: '203.0.113.7' },
      { name: '剩余流量 香港 家宽 2x', server: '203.0.113.7' },
    ]
    await off.operator(proxies, 'Clash', {})
    assert.deepStrictEqual(proxies.map(proxy => proxy.name), [
      '杭州电信 HK 🏠 0.5',
      '香港 家宽 0.5倍',
      '未知节点 家宽 2x',
      '剩余流量 香港 家宽 2x',
    ])
  })
}

// ==========================================
console.log('\n=== 7. 信息节点 / 失败兜底 / keep_original=false ===')
// ==========================================
await testAsync('信息节点不查询不改名', async () => {
  const state = {}
  const env = makeEnv({ args: { cache: 'false' }, http: ipapiHandler(state) })
  const proxies = [
    { name: '剩余流量：100GB', server: '203.0.113.7' },
    { name: '套餐到期：2026-01-01', server: '203.0.113.7' },
    { name: '官网 example.com', server: '203.0.113.7' },
    { name: '订阅失效', server: '203.0.113.7' },
  ]
  await env.operator(proxies, 'Clash', {})
  assert.deepStrictEqual(proxies.map(proxy => proxy.name), [
    '剩余流量：100GB', '套餐到期：2026-01-01', '官网 example.com', '订阅失效',
  ])
  assert.strictEqual(state.batchCalls + state.singleCalls, 0)
})
await testAsync('查询失败（status=fail）保留原名', async () => {
  const env = makeEnv({ args: { cache: 'false' }, http: ipapiHandler({}) })
  assert.strictEqual(await probe(env, '香港 HK1', '10.0.0.1'), '香港 HK1')
})
await testAsync('HTTP 抛异常且 retries=0 时保留原名，不影响其它节点', async () => {
  const base = ipapiHandler({})
  let n = 0
  const env = makeEnv({
    args: { cache: 'false', retries: '0' },
    http: (method, opts) => {
      if (method === 'post') {
        n++
        if (n === 1) throw new Error('socket hang up')
      }
      return base(method, opts)
    },
  })
  const proxies = [
    { name: '香港 HK1', server: '192.0.2.5' },
    { name: '香港 HK2', server: '192.0.2.5' },
  ]
  await env.operator(proxies, 'Clash', {})
  // 同一 IP 在同一批里，批请求失败则两个节点都保留原名
  assert.deepStrictEqual(proxies.map(proxy => proxy.name), ['香港 HK1', '香港 HK2'])
})
await testAsync('识别不出落地码时即使 keep_original=false 也保留原名', async () => {
  const state = {}
  const env = makeEnv({ args: { cache: 'false', keep_original: 'false' }, http: ipapiHandler(state) })
  const proxies = [
    { name: '未知节点', server: '203.0.113.7' },
    { name: '🌐 未知', server: '203.0.113.7' },
  ]
  await env.operator(proxies, 'Clash', {})
  assert.deepStrictEqual(proxies.map(proxy => proxy.name), ['未知节点', '🌐 未知'])
  assert.strictEqual(state.batchCalls + state.singleCalls, 0, '未识别节点不应查询')
})
await testAsync('空节点数组不报错', async () => {
  const env = makeEnv({ args: {}, http: ipapiHandler({}) })
  assert.deepStrictEqual(await env.operator([], 'Clash', {}), [])
})
await testAsync('$arguments 缺失时使用默认值', async () => {
  const state = {}
  const env = makeEnv({ args: {}, http: ipapiHandler(state) })
  vm.runInContext('$arguments = undefined', env.sandbox)
  const proxies = [{ name: '香港 HK1', server: '192.0.2.5' }]
  await env.operator(proxies, 'Clash', {})
  assert.strictEqual(proxies[0].name, 'HK')
})
await testAsync('emoji 兜底让脚本可重入；关闭后不查询', async () => {
  const state = {}
  const env = makeEnv({ args: { cache: 'false' }, http: ipapiHandler(state) })
  const proxies = [{ name: '杭州电信 🇭🇰', server: '203.0.113.7' }]
  await env.operator(proxies, 'Clash', {})
  assert.strictEqual(proxies[0].name, '杭州电信 HK')
  assert.ok(state.batchCalls + state.singleCalls > 0)

  const off = makeEnv({ args: { cache: 'false', emoji_fallback: 'false' }, http: ipapiHandler({}) })
  const skipped = [{ name: '杭州电信 🇭🇰', server: '203.0.113.7' }]
  await off.operator(skipped, 'Clash', {})
  assert.strictEqual(skipped[0].name, '杭州电信 🇭🇰')
  assert.strictEqual(countRequests(off.requests, () => true), 0)
})

// ==========================================
console.log('\n=== 8. 重名编号不撞名 ===')
// ==========================================
await testAsync('已有 " 1" 后缀时不产生重复名', async () => {
  const env = makeEnv({ args: { cache: 'false' }, http: ipapiHandler({}) })
  const proxies = [
    { name: '杭州电信 HK 1', server: '203.0.113.7' },
    { name: '香港 HK01', server: '203.0.113.7' },
    { name: '香港 HK02', server: '203.0.113.7' },
  ]
  await env.operator(proxies, 'Clash', {})
  const names = proxies.map(proxy => proxy.name)
  assert.strictEqual(new Set(names).size, names.length, `出现重复名: ${names.join(' | ')}`)
  assert.deepStrictEqual(names, ['杭州电信 HK 1', '杭州电信 HK 2', '杭州电信 HK 3'])
})
await testAsync('纯本地：numberDuplicates 跳过已占位名称', async () => {
  const env = makeEnv({ args: {}, http: ipapiHandler({}) })
  const numberDuplicates = contextFn(env, 'numberDuplicates')
  const list = [{ name: 'A HK 1' }, { name: 'A HK' }, { name: 'A HK' }]
  const parts = new Map([
    [list[1], { base: 'A HK', suffix: '' }],
    [list[2], { base: 'A HK', suffix: '' }],
  ])
  numberDuplicates(list, ' ', parts)
  assert.deepStrictEqual(list.map(proxy => proxy.name), ['A HK 1', 'A HK 2', 'A HK 3'])
})
await testAsync('非大陆重名旗帜仍编号', async () => {
  const env = makeEnv({ args: { cache: 'false' }, http: ipapiHandler({}) })
  const proxies = [
    { name: '美国 A1', server: '198.51.100.60' },
    { name: '美国 A2', server: '198.51.100.61' },
  ]
  await env.operator(proxies, 'Clash', {})
  assert.deepStrictEqual(proxies.map(proxy => proxy.name), ['US 1', 'US 2'])
})
await testAsync('自定义 number_sep 且避开未改名节点占用的名称', async () => {
  const env = makeEnv({ args: { cache: 'false', number_sep: '-' }, http: ipapiHandler({}) })
  const proxies = [
    { name: '杭州电信 HK-1 🏠 2', server: '10.0.0.1' },
    { name: '香港 HK01 家宽 2x', server: '203.0.113.7' },
    { name: '香港 HK02 家宽 2x', server: '203.0.113.7' },
  ]
  await env.operator(proxies, 'Clash', {})
  assert.deepStrictEqual(proxies.map(proxy => proxy.name), [
    '杭州电信 HK-1 🏠 2', '杭州电信 HK-2 🏠 2', '杭州电信 HK-3 🏠 2',
  ])
})

// ==========================================
console.log('\n=== 9. 429 有界退避 ===')
// ==========================================
await testAsync('短 429（X-Ttl=1）退避后重试成功', async () => {
  const state = { force429: 1 }
  const env = makeEnv({ args: { cache: 'false' }, http: ipapiHandler(state) })
  const proxies = [{ name: '香港 HK1', server: '192.0.2.5' }]
  await env.operator(proxies, 'Clash', {})
  assert.strictEqual(state.batchCalls, 2, `应重试一次，实际 ${state.batchCalls} 次`)
  assert.strictEqual(proxies[0].name, 'HK')
  assert.deepStrictEqual(env.waits, [2000])
  assert.ok(env.log.info.some(line => line.includes('429')), '应有 429 日志')
})
await testAsync('过长 TTL 的 429 直接放弃，不截短重试、不挂起', async () => {
  let batch = 0
  const env = makeEnv({
    args: { cache: 'false' },
    http: (method, opts) => {
      if (method === 'post' && /\/batch/.test(String(opts.url))) {
        batch++
        return { statusCode: 429, headers: { 'x-ttl': '3600', 'x-rl': '0' }, body: 'rate limited' }
      }
      return { statusCode: 200, headers: {}, body: '{}' }
    },
  })
  const proxies = [
    { name: '香港 HK1', server: '10.1.1.1' },
    { name: '香港 HK2', server: '10.1.1.2' },
    { name: '香港 HK3', server: '10.1.1.3' },
  ]
  await env.operator(proxies, 'Clash', {})
  assert.deepStrictEqual(proxies.map(proxy => proxy.name), ['香港 HK1', '香港 HK2', '香港 HK3'])
  assert.strictEqual(batch, 1, `配额耗尽后应停止剩余目标，实际请求 ${batch} 次`)
  assert.deepStrictEqual(env.waits, [], 'TTL 过长不应等待')
  assert.ok(env.log.error.some(line => line.includes('3600')), '应记录恢复所需 TTL')
})
await testAsync('多个目标共享 429 等待预算，不会无限重试', async () => {
  let batch = 0
  const env = makeEnv({
    args: { cache: 'false' },
    http: (method, opts) => {
      if (method === 'post' && /\/batch/.test(String(opts.url))) {
        batch++
        return { statusCode: 429, headers: { 'x-ttl': '60' }, body: 'rate limited' }
      }
      return { statusCode: 200, headers: {}, body: '{}' }
    },
  })
  const proxies = [{ name: '香港 HK1', server: '10.1.1.1' }]
  await env.operator(proxies, 'Clash', {})
  assert.strictEqual(proxies[0].name, '香港 HK1')
  assert.ok(batch <= 2, `请求次数应有上限，实际 ${batch}`)
  assert.ok(env.waits.every(ms => ms <= 90000), `单次等待不应超过预算: ${env.waits}`)
})
await testAsync('X-Rl=0 且短 TTL 时按 TTL 暂停后继续下一片', async () => {
  let batch = 0
  const env = makeEnv({
    args: { cache: 'false', batch_size: '1' },
    http: (method, opts) => {
      if (method === 'post' && /\/batch/.test(String(opts.url))) {
        batch++
        const ips = JSON.parse(opts.body)
        if (batch === 1) {
          return {
            statusCode: 200,
            headers: { 'x-rl': '0', 'x-ttl': '2' },
            body: JSON.stringify(ips.map(ip => failBody(ip))),
          }
        }
        // 每次响应的 body 都针对本次请求的 IP（重试 10.9.9.1，下一片 192.0.2.5）
        return {
          statusCode: 200,
          headers: { 'x-rl': '10', 'x-ttl': '60' },
          body: JSON.stringify(ips.map(ip => ({ ...IPAPI['192.0.2.5'], query: ip }))),
        }
      }
      return { statusCode: 200, headers: {}, body: '{}' }
    },
  })
  const proxies = [
    { name: '香港 HK1', server: '10.9.9.1' },
    { name: '香港 HK2', server: '192.0.2.5' },
  ]
  await env.operator(proxies, 'Clash', {})
  // 第一片 200/X-Rl=0 → 暂停后重试一次 → 第二片，共 3 次
  assert.strictEqual(batch, 3, `实际请求 ${batch} 次`)
  assert.deepStrictEqual(env.waits, [3000], `配额用尽应暂停 TTL+1s，实际 ${env.waits}`)
  assert.deepStrictEqual(proxies.map(proxy => proxy.name), ['HK 1', 'HK 2'])
})

// ==========================================
console.log('\n=== 10. 缓存持久化：单次聚合写入 / TTL / 命中 / 隔离 ===')
// ==========================================
function journalEntries(env) {
  const call = env.setCalls.find(item => /:journal$/.test(item.id))
  if (!call) return null
  const stored = env.cacheStore.get(call.id)
  return stored ? stored.data : null
}

await testAsync('100 个节点的缓存只写 1 次 journal（写入次数不随节点数增长）', async () => {
  const env = makeEnv({ args: { cache_ttl: '600' }, http: ipapiHandler({}) })
  const proxies = Array.from({ length: 100 }, (_, i) => ({ name: `香港 HK${i + 1}`, server: `10.0.0.${i + 1}` }))
  await env.operator(proxies, 'Clash', {})
  assert.strictEqual(env.setCalls.length, 1, `实际写入 ${env.setCalls.length} 次`)
  const entries = journalEntries(env)
  assert.ok(entries, '应存在 journal 记录')
  assert.strictEqual(Object.keys(entries).length, 100)
})
await testAsync('1 个节点同样只写 1 次 journal', async () => {
  const env = makeEnv({ args: { cache_ttl: '600' }, http: ipapiHandler({}) })
  await env.operator([{ name: '香港 HK1', server: '192.0.2.5' }], 'Clash', {})
  assert.strictEqual(env.setCalls.length, 1)
  assert.strictEqual(Object.keys(journalEntries(env)).length, 1)
})
await testAsync('cache_ttl 写入到 journal', async () => {
  const env = makeEnv({ args: { cache_ttl: '600' }, http: ipapiHandler({}) })
  await env.operator([{ name: '香港 HK1', server: '192.0.2.5' }], 'Clash', {})
  assert.strictEqual(env.setCalls[0].ttl, 600000, `ttl=${env.setCalls[0].ttl}`)
})
await testAsync('默认 cache_ttl=300 秒', async () => {
  const env = makeEnv({ args: {}, http: ipapiHandler({}) })
  await env.operator([{ name: '香港 HK1', server: '192.0.2.5' }], 'Clash', {})
  assert.strictEqual(env.setCalls[0].ttl, 300000, `ttl=${env.setCalls[0].ttl}`)
})
await testAsync('第二次运行命中缓存，不再发请求', async () => {
  const store = new Map()
  const s1 = {}
  const env1 = makeEnv({ args: {}, http: ipapiHandler(s1), cacheStore: store })
  await env1.operator([{ name: '香港 HK1', server: '192.0.2.5' }], 'Clash', {})
  assert.strictEqual(s1.batchCalls, 1)

  const s2 = {}
  const env2 = makeEnv({ args: {}, http: ipapiHandler(s2), cacheStore: store })
  const proxies = [{ name: '香港 HK1', server: '192.0.2.5' }]
  await env2.operator(proxies, 'Clash', {})
  assert.strictEqual(s2.batchCalls, 0, '第二次不应再请求')
  assert.strictEqual(proxies[0].name, 'HK')
})
await testAsync('换 api 参数后缓存键不复用', async () => {
  const store = new Map()
  const env1 = makeEnv({ args: {}, http: ipapiHandler({}), cacheStore: store })
  await env1.operator([{ name: '香港 HK1', server: '192.0.2.5' }], 'Clash', {})

  const s2 = {}
  const env2 = makeEnv({
    args: { api: 'http://ip-api.com/json/{{server}}?lang=en' },
    http: ipapiHandler(s2),
    cacheStore: store,
  })
  await env2.operator([{ name: '香港 HK1', server: '192.0.2.5' }], 'Clash', {})
  assert.strictEqual(s2.singleCalls, 1, '不同 api 应重新查询')
})

// ==========================================
console.log('\n=== 11. 域名入口 DoH：成功 / 失败不泄漏 / 重试 / 恢复 / dns=false ===')
// ==========================================
function dohHandler(state) {
  const calls = { doh: 0, batch: 0, single: 0 }
  state.calls = calls
  return (method, opts) => {
    const url = String(opts.url)
    if (/\/resolve\?/.test(url)) {
      calls.doh++
      if (state.mode === 'fail') return { statusCode: 500, body: 'upstream error' }
      if (state.mode === 'empty') return { statusCode: 200, body: JSON.stringify({ Status: 0, Answer: [] }) }
      if (state.mode === 'aaaa') {
        return {
          statusCode: 200,
          body: JSON.stringify({ Status: 0, Answer: [{ type: 28, data: '2001:db8::1' }] }),
        }
      }
      return {
        statusCode: 200,
        body: JSON.stringify({
          Status: 0,
          Answer: [
            { type: 1, data: '106.55.180.234' },
            { type: 1, data: '43.136.54.216' },
          ],
        }),
      }
    }
    if (method === 'post' && /\/batch/.test(url)) {
      calls.batch++
      const ips = JSON.parse(opts.body)
      return {
        statusCode: 200,
        headers: { 'x-rl': '10', 'x-ttl': '60' },
        body: JSON.stringify(
          ips.map(ip =>
            ip === '43.136.54.216'
              ? {
                  status: 'success', query: ip, countryCode: 'CN', city: '广州市',
                  isp: 'Shenzhen Tencent Computer Systems Company Limited',
                  org: 'Tencent Cloud', as: 'AS45090 Tencent', asname: 'TENCENT-NET-AP', hosting: true,
                }
              : failBody(ip)
          )
        ),
      }
    }
    calls.single++
    return {
      statusCode: 200,
      headers: {},
      body: JSON.stringify({
        status: 'success', query: 'x', country: '巴西', countryCode: 'BR',
        city: 'Sao Paulo', as: 'AS48266 Catixs Ltd', asname: 'Catixs', hosting: false,
      }),
    }
  }
}

await testAsync('GeoDNS 域名：按 DoH 解析出的最小 IP 判定归属', async () => {
  const state = { mode: 'ok' }
  const env = makeEnv({ args: { cache: 'false' }, http: dohHandler(state) })
  const proxies = [{ name: 'HK HK-01', server: 'geo.example.com' }]
  await env.operator(proxies, 'Clash', {})
  assert.strictEqual(state.calls.doh, 1)
  assert.strictEqual(state.calls.single, 0, '解析成功后不应再按域名走单条端点')
  assert.strictEqual(state.calls.batch, 1)
  assert.strictEqual(proxies[0].name, '广州腾讯云 HK', `多条 A 记录应取最小 IP，实际: ${proxies[0].name}`)
})

await testAsync('DoH 失败：按 retries 重试、保留原名、不发明文域名查询', async () => {
  const state = { mode: 'fail' }
  const env = makeEnv({ args: { cache: 'false' }, http: dohHandler(state) })
  const proxies = [{ name: '香港 HK1', server: 'geo.example.com' }]
  await env.operator(proxies, 'Clash', {})
  assert.strictEqual(proxies[0].name, '香港 HK1', '失败必须保留原名')
  assert.strictEqual(state.calls.doh, 2, `默认 retries=1 应尝试 2 次，实际 ${state.calls.doh}`)
  assert.strictEqual(state.calls.batch, 0)
  assert.strictEqual(state.calls.single, 0, '不得把域名交给明文 ip-api 单条端点')
  const leaked = env.requests.filter(req => !/\/resolve\?/.test(req.url))
  assert.deepStrictEqual(leaked, [], `不应有非 DoH 请求: ${leaked.map(r => r.url).join(', ')}`)
  assert.ok(env.log.error.some(line => line.includes('解析失败')), '应记录解析失败')
})

await testAsync('DoH 只有 AAAA（无 A 记录）同样保留原名且不泄漏域名', async () => {
  const state = { mode: 'aaaa' }
  const env = makeEnv({ args: { cache: 'false', retries: '0' }, http: dohHandler(state) })
  const proxies = [{ name: '香港 HK1', server: 'geo.example.com' }]
  await env.operator(proxies, 'Clash', {})
  assert.strictEqual(proxies[0].name, '香港 HK1')
  assert.strictEqual(state.calls.single, 0)
  assert.strictEqual(state.calls.batch, 0)
})

await testAsync('DoH 失败不写缓存；后续恢复能查到新归属', async () => {
  const store = new Map()
  const state = { mode: 'fail' }
  const env1 = makeEnv({ args: {}, http: dohHandler(state), cacheStore: store })
  const proxies = [{ name: '香港 HK1', server: 'geo.example.com' }]
  await env1.operator(proxies, 'Clash', {})
  assert.strictEqual(proxies[0].name, '香港 HK1')
  assert.strictEqual(env1.setCalls.length, 0, 'DoH 失败不应写入缓存（避免负缓存）')

  state.mode = 'ok'
  const env2 = makeEnv({ args: {}, http: dohHandler(state), cacheStore: store })
  await env2.operator(proxies, 'Clash', {})
  assert.strictEqual(proxies[0].name, '广州腾讯云 HK', '恢复后应重新解析并改名')
})

await testAsync('dns=false 是显式选择：不做 DoH，按域名交给 ip-api 单条端点', async () => {
  const state = { mode: 'ok' }
  const env = makeEnv({ args: { cache: 'false', dns: 'false' }, http: dohHandler(state) })
  const proxies = [{ name: 'HK HK-01', server: 'geo.example.com' }]
  await env.operator(proxies, 'Clash', {})
  assert.strictEqual(state.calls.doh, 0, 'dns=false 不应发起 DoH')
  assert.strictEqual(state.calls.single, 1, '应走单条端点')
  assert.strictEqual(proxies[0].name, 'HK', `实际: ${proxies[0].name}`)
  assert.ok(
    env.requests.some(req => /\/json\//.test(req.url) && req.url.includes('geo.example.com')),
    'dns=false 时域名会以明文发给 ip-api（这是显式选择）'
  )
})

// ==========================================
console.log('\n=== 12. 工具函数 ===')
// ==========================================
{
  const env = makeEnv({ args: {}, http: ipapiHandler({}) })
  const isIPv4 = contextFn(env, 'isIPv4')
  const isIPv6 = contextFn(env, 'isIPv6')
  const ccFlag = contextFn(env, 'ccFlag')
  const compareIPv4 = contextFn(env, 'compareIPv4')
  const cleanServer = contextFn(env, 'cleanServer')
  const chunk = contextFn(env, 'chunk')
  const bool = contextFn(env, 'bool')
  const int = contextFn(env, 'int')

  test('isIPv4', () => {
    assert.ok(isIPv4('1.2.3.4'))
    assert.ok(isIPv4('0.0.0.0'))
    assert.ok(!isIPv4('1.2.3.256'))
    assert.ok(!isIPv4('1.2.3.04'))
    assert.ok(!isIPv4('example.com'))
  })
  test('isIPv6', () => {
    assert.ok(isIPv6('::1'))
    assert.ok(isIPv6('2606:4700::1111'))
    assert.ok(isIPv6('[2606:4700::1111]'))
    assert.ok(!isIPv6('1.2.3.4'))
    assert.ok(!isIPv6('2606::4700::1'))
  })
  test('ccFlag', () => {
    assert.strictEqual(ccFlag('HK'), '🇭🇰')
    assert.strictEqual(ccFlag('US'), '🇺🇸')
    assert.strictEqual(ccFlag('XYZ'), '')
  })
  test('compareIPv4 数值排序（取最小 IP 保证结果稳定）', () => {
    const ips = ['106.13.252.49', '43.136.54.216', '106.55.180.234']
    assert.strictEqual([...ips].sort(compareIPv4)[0], '43.136.54.216')
  })
  test('cleanServer 去协议/端口/路径，保留 IPv6', () => {
    assert.strictEqual(cleanServer('https://Example.com:443/path?x=1'), 'Example.com')
    assert.strictEqual(cleanServer('1.2.3.4:8080'), '1.2.3.4')
    assert.strictEqual(cleanServer('[2001:db8::1]:443'), '2001:db8::1')
    assert.strictEqual(cleanServer('2001:db8::1'), '2001:db8::1')
  })
  test('chunk', () => {
    assert.deepStrictEqual(plain(chunk([1, 2, 3, 4, 5], 2)), [[1, 2], [3, 4], [5]])
  })
  test('bool / int 参数解析', () => {
    assert.strictEqual(bool('false', true), false)
    assert.strictEqual(bool(undefined, true), true)
    assert.strictEqual(int('999', 15, 1, 100), 100)
    assert.strictEqual(int('abc', 15, 1, 100), 15)
  })
}

// ==========================================
console.log(`\n${failed === 0 ? '全部通过' : '有失败项'}：${passed} passed, ${failed} failed\n`)
if (failed) {
  for (const item of failures) {
    console.log(`FAILED: ${item.name}`)
    console.log(String(item.error && item.error.stack ? item.error.stack : item.error).split('\n').slice(0, 4).join('\n'))
    console.log('')
  }
}
process.exit(failed === 0 ? 0 : 1)
