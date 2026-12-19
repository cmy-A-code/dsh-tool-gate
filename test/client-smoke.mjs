/**
 * Node smoke test for dsh-tool-gate's client half: slot registrations + first paint of
 * both surfaces, using a tiny React shim (no react/react-dom in the profile).
 */
import { readFileSync } from 'node:fs'
import { createContext, runInContext } from 'node:vm'

const CLIENT = process.argv[2]
if (!CLIENT) {
  console.error('usage: node client-smoke.mjs <lib/client.js>')
  process.exit(2)
}

let instances = new Map()
let cursor = null
let dirty = false
const effects = []

const createElement = (type, props, ...children) => ({ type, props: props || {}, children: children.flat(Infinity) })

function inst(path) {
  let i = instances.get(path)
  if (!i) {
    i = { hooks: [], idx: 0, seen: new Set() }
    instances.set(path, i)
  }
  return i
}

function useState(init) {
  const i = cursor
  const n = i.idx++
  if (!(n in i.hooks)) i.hooks[n] = typeof init === 'function' ? init() : init
  const set = (next) => {
    const v = typeof next === 'function' ? next(i.hooks[n]) : next
    if (Object.is(v, i.hooks[n])) return
    i.hooks[n] = v
    dirty = true
  }
  return [i.hooks[n], set]
}

const React = {
  createElement,
  Fragment: Symbol('Fragment'),
  useState,
  useRef(init) {
    const i = cursor
    const n = i.idx++
    if (!(n in i.hooks)) i.hooks[n] = { current: init }
    return i.hooks[n]
  },
  useMemo(fn) {
    cursor.idx += 1
    return fn()
  },
  useCallback(fn) {
    cursor.idx += 1
    return fn
  },
  useEffect(fn) {
    const i = cursor
    const n = i.idx++
    if (!i.seen.has(n)) {
      i.seen.add(n)
      effects.push(fn)
    }
  },
  useSyncExternalStore(subscribe, get) {
    cursor.idx += 2
    return get()
  },
}

function render(node, path) {
  if (node === null || node === undefined || node === false || node === true) return ''
  if (typeof node === 'string') return node
  if (typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map((c, i) => render(c, `${path}/${i}`)).join('')
  const { type, props } = node
  const kids = node.children && node.children.length ? node.children : props.children !== undefined ? [props.children] : []
  if (typeof type === 'function') {
    const i = inst(path)
    const prev = cursor
    cursor = i
    i.idx = 0
    let out
    try {
      out = type(props)
    } finally {
      cursor = prev
    }
    return render(out, `${path}>${type.name || 'C'}`)
  }
  if (typeof type === 'symbol') {
    // React.Fragment
    return kids.map((c, k) => render(c, `${path}/${k}`)).join('')
  }
  if (typeof type === 'string') {
    return `<${type}>${kids.map((c, k) => render(c, `${path}/${k}`)).join('')}</${type}>`
  }
  return ''
}

async function paint(Component, props) {
  instances = new Map()
  let out = ''
  for (let p = 0; p < 6; p += 1) {
    dirty = false
    effects.length = 0
    out = render(createElement(Component, props), 'root')
    for (const e of effects) e()
    effects.length = 0
    await new Promise((r) => setImmediate(r))
    if (!dirty) break
  }
  return out
}

const STATE = {
  ok: true,
  storePath: 'D:\\DSH\\home\\storages\\dsh-tool-gate.json',
  sessionId: 'session-abc',
  agentLive: true,
  mcpServers: [
    { name: 'amap', tools: ['mcp__amap__x'], count: 15 },
    { name: 'filesystem', tools: ['mcp__filesystem__x'], count: 14 },
    { name: 'qweather-bridge', tools: ['mcp__qweather-bridge__x'], count: 8 },
  ],
  nonMcpCount: 33,
  hasSkillTool: true,
  skills: [
    { name: 'office-docx', description: 'Word 文档', source: 'bundled', provider: 'p', modelInvocable: true, userInvocable: true },
    { name: 'office-xlsx', description: 'Excel', source: 'bundled', provider: 'p', modelInvocable: true, userInvocable: true },
  ],
  defaults: { disabledMcp: [], disabledSkills: [] },
  session: { disabledMcp: ['amap'], disabledSkills: [] },
}

let served = STATE
const posts = []
const sandboxFetch = async (url, opts = {}) => {
  if (opts.method === 'POST') {
    posts.push({ url: String(url), body: JSON.parse(opts.body || '{}') })
    return { ok: true, status: 200, json: async () => ({ ok: true, defaults: STATE.defaults, session: STATE.session }) }
  }
  return { ok: true, status: 200, json: async () => served }
}

const source = readFileSync(CLIENT, 'utf8')
let captured = null
const sandbox = {
  window: { __ModuleLoader__: { load: (spec) => (captured = spec) }, innerHeight: 900, addEventListener() {}, removeEventListener() {}, setTimeout, clearTimeout, setInterval, clearInterval },
  document: {
    createElement: () => ({ dataset: {}, textContent: '', appendChild() {} }),
    head: { appendChild() {} },
    getElementById: () => null,
    addEventListener() {},
    removeEventListener() {},
  },
  fetch: sandboxFetch,
  console,
  setTimeout,
  clearTimeout,
  setInterval,
  clearInterval,
  setImmediate,
}
sandbox.globalThis = sandbox
createContext(sandbox)
runInContext(source, sandbox, { filename: 'client.js' })

const results = []
const check = (name, ok, detail = '') => {
  results.push({ name, ok })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`)
}

check('登记了 module loader', captured !== null)
check('模块 id 正确', captured?.id === 'dsh-tool-gate', String(captured?.id))

let internals = null
sandbox.__dsh_tool_gate_internals = (v) => (internals = v)
runInContext(source, sandbox, { filename: 'client.js#2' })

const fakeSessions = {
  list: {
    getSnapshot: () => ({ byId: { 'session-abc': { id: 'session-abc', retainedBy: { mainView: 1 } } } }),
    subscribe: () => () => {},
  },
}
const registrations = []
const plugin = captured.factory((name) => {
  if (name === 'react') return React
  throw new Error('unexpected require: ' + name)
})
plugin.apply({
  get: (n) => (n === 'sessions' ? fakeSessions : n === 'slots' ? null : null),
  slots: {
    inject: (n, cb) => cb('agent'),
    register: (spec, Component) => {
      registrations.push({ name: spec.name, spec, Component })
      return () => {}
    },
  },
})

check('内部件钩子可用', internals !== null && typeof internals.GateButton === 'function')
check('注册了输入框右侧按钮', registrations.some((r) => r.name === 'conversation.input.right' && r.spec.id === 'tool-gate'))
check('注册了左栏入口', registrations.some((r) => r.name === 'sidebar.panellist' && r.spec.id === 'tool-gate'))
check('注册了中央面板', registrations.some((r) => r.name === 'main' && r.spec.key === 'tool-gate'))
check('入口有标签', registrations.filter((r) => r.name === 'sidebar.panellist').every((r) => typeof r.spec.label === 'string' && r.spec.label.length > 0))

const buttonHtml = await paint(internals.GateButton, {})
check('按钮渲染出文案', buttonHtml.includes('技能/MCP'), buttonHtml.slice(0, 80))

served = STATE
const panelHtml = await paint(internals.GatePanel, {})
check('面板渲染 MCP 服务', ['amap', 'filesystem', 'qweather-bridge'].every((n) => panelHtml.includes(n)))
check('面板渲染技能', panelHtml.includes('office-docx'))
check('面板说明新对话默认', panelHtml.includes('新对话默认'))
check('面板显示服务数量', /共 \d+ 个 MCP 服务/.test(panelHtml), (panelHtml.match(/共 \d+ 个 MCP 服务[^<]*/) || [])[0] || '')
check('面板渲染服务数量与小计', /共 \d+ 个 MCP 服务、\d+ 个技能/.test(panelHtml), (panelHtml.match(/共 \d+ 个 MCP 服务、\d+ 个技能/) || [])[0] || '')

const emptyHtml = await paint(internals.GatePanel, {})
check('空清单不崩', typeof emptyHtml === 'string')

const failed = results.filter((r) => !r.ok)
console.log(`\n${results.length - failed.length}/${results.length} passed`)
if (failed.length > 0) {
  console.log('failed: ' + failed.map((f) => f.name).join('; '))
  process.exit(1)
}
