/**
 * dsh-tool-gate — Host half.
 *
 * Per-conversation switches for MCP servers and skills, plus the defaults new
 * conversations start from.
 *
 * How a switch actually bites:
 *   · MCP — `agent.ctx.tools.restrict({ deny })` with the concrete tool names of the
 *     denied servers (`mcp__<server>__<tool>`). Verified on this host: denying a name in
 *     one agent's scope removes it from `tools.schemas(agent)` and lifting the disposer
 *     restores it, while other agents never see the change.
 *   · skills — `agent.ctx.tools.guard()` rejecting `skill` calls whose `name` argument is
 *     switched off. A guard registered through the agent's own ctx applies to that agent
 *     only.
 *
 * State lives in one JSON file under DSH_HOME so it survives restarts:
 *   { defaults: { disabledMcp: [], disabledSkills: [] },
 *     sessions: { "<sessionId>": { disabledMcp: [], disabledSkills: [] } } }
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

export const name = 'dsh-tool-gate'

export const inject = ['webServer']

const API = '/tool-gate/api'
const BODY_LIMIT = 1024 * 1024
const MCP_PREFIX = 'mcp__'

let storePath = ''
let store = { defaults: { disabledMcp: [], disabledSkills: [] }, sessions: {} }
const applied = new Map()

function homeDir() {
  const fromEnv = process.env.DSH_HOME
  if (typeof fromEnv === 'string' && fromEnv.length > 0) return fromEnv
  return join(homedir(), '.dsh')
}

function loadStore() {
  storePath = join(homeDir(), 'storages', 'dsh-tool-gate.json')
  try {
    const raw = readFileSync(storePath, 'utf8')
    const parsed = JSON.parse(raw)
    store = {
      defaults: {
        disabledMcp: Array.isArray(parsed?.defaults?.disabledMcp) ? parsed.defaults.disabledMcp.map(String) : [],
        disabledSkills: Array.isArray(parsed?.defaults?.disabledSkills) ? parsed.defaults.disabledSkills.map(String) : [],
      },
      sessions: {},
    }
    const sessions = parsed?.sessions
    if (sessions !== null && typeof sessions === 'object') {
      for (const [sid, value] of Object.entries(sessions)) {
        if (value === null || typeof value !== 'object') continue
        store.sessions[sid] = {
          disabledMcp: Array.isArray(value.disabledMcp) ? value.disabledMcp.map(String) : [],
          disabledSkills: Array.isArray(value.disabledSkills) ? value.disabledSkills.map(String) : [],
        }
      }
    }
  } catch {
    store = { defaults: { disabledMcp: [], disabledSkills: [] }, sessions: {} }
  }
}

function saveStore() {
  try {
    mkdirSync(dirname(storePath), { recursive: true })
    writeFileSync(storePath, JSON.stringify(store, null, 2), 'utf8')
  } catch {
    /* best effort; the switch still applies in memory */
  }
}

function sessionCfg(sessionId) {
  const hit = store.sessions[sessionId]
  if (hit !== undefined) return hit
  return { disabledMcp: [...store.defaults.disabledMcp], disabledSkills: [...store.defaults.disabledSkills] }
}

/** `mcp__<server>__<tool>` → server (server names may contain dashes). */
function serverOf(name) {
  if (!name.startsWith(MCP_PREFIX)) return null
  const rest = name.slice(MCP_PREFIX.length)
  const cut = rest.indexOf('__')
  return cut > 0 ? rest.slice(0, cut) : null
}

function schemasOf(ctx, agent) {
  const tools = ctx.get?.('tools')
  if (tools === null || tools === undefined || typeof tools.schemas !== 'function') return []
  // 必须先取**全局视图**：某个 MCP 服务在本会话被 restrict 掉后，它的工具会从
  // agent 视图里消失。如果清单只读 agent 视图，用户在面板里把服务关掉，这个服务
  // 就从清单里蒸发，再也勾不回来（2026-11-06 用户报「点掉它就没了，找不回来」）。
  const merged = new Map()
  try {
    for (const schema of tools.schemas() ?? []) merged.set(schema.name, schema)
  } catch {
    /* 全局视图不可用时退回 agent 视图 */
  }
  if (agent !== undefined && agent !== null) {
    try {
      // agent 视图覆盖同名的（它带着 scoped 工具，比如 skill）
      for (const schema of tools.schemas(agent) ?? []) merged.set(schema.name, schema)
    } catch {
      /* ignore */
    }
  }
  return [...merged.values()]
}

function inventoryOf(ctx, agent) {
  const schemas = schemasOf(ctx, agent)
  const servers = new Map()
  const others = []
  for (const schema of schemas) {
    const server = serverOf(schema.name)
    if (server === null) {
      others.push(schema.name)
      continue
    }
    if (!servers.has(server)) servers.set(server, [])
    servers.get(server).push(schema.name)
  }
  return {
    total: schemas.length,
    skills: [],
    mcpServers: [...servers.entries()].map(([name, tools]) => ({ name, tools, count: tools.length })).sort((a, b) => a.name.localeCompare(b.name)),
    nonMcp: others.sort(),
    hasSkillTool: schemas.some((s) => s.name === 'skill'),
  }
}

async function skillsOf(ctx) {
  const skills = ctx.get?.('skills')
  if (skills === null || skills === undefined || typeof skills.list !== 'function') return []
  try {
    const list = await skills.list({})
    return list.map((s) => ({
      name: String(s.name),
      description: String(s.description ?? ''),
      source: String(s.source ?? ''),
      provider: String(s.provider ?? ''),
      modelInvocable: Boolean(s.invocation?.modelInvocable),
      userInvocable: Boolean(s.invocation?.userInvocable),
    }))
  } catch {
    return []
  }
}

/** Rebuild this agent's restriction + guards from the stored config. */
function applyTo(ctx, agent, log) {
  const sessionId = String(agent.id)
  const cfg = sessionCfg(sessionId)
  const previous = applied.get(sessionId)
  if (previous !== undefined) {
    for (const dispose of previous.disposers) {
      try {
        dispose()
      } catch {
        /* already gone */
      }
    }
    applied.delete(sessionId)
  }
  if (cfg.disabledMcp.length === 0 && cfg.disabledSkills.length === 0) return { ok: true, denied: 0, guarded: false }

  const inventory = inventoryOf(ctx, agent)
  const deniedTools = []
  for (const server of cfg.disabledMcp) {
    const hit = inventory.mcpServers.find((s) => s.name === server)
    if (hit !== undefined) deniedTools.push(...hit.tools)
  }

  const disposers = []
  if (deniedTools.length > 0) {
    try {
      disposers.push(agent.ctx.tools.restrict({ deny: deniedTools }))
    } catch (error) {
      log?.warn?.(`dsh-tool-gate: restrict 失败 ${sessionId}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  if (cfg.disabledSkills.length > 0 && inventory.hasSkillTool) {
    try {
      disposers.push(
        agent.ctx.tools.guard((exec) => {
          if (exec.name !== 'skill') return undefined
          const args = exec.arguments
          const name = args !== null && typeof args === 'object' ? String(args.name ?? '') : ''
          if (name.length > 0 && cfg.disabledSkills.includes(name)) return `技能「${name}」在本会话被关闭（侧边栏/输入框的「技能与 MCP」里可重新勾选）`
          return undefined
        }),
      )
    } catch (error) {
      log?.warn?.(`dsh-tool-gate: guard 注册失败 ${sessionId}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  applied.set(sessionId, { disposers })
  return { ok: true, denied: deniedTools.length, guarded: cfg.disabledSkills.length > 0 && inventory.hasSkillTool }
}

function applyAll(ctx, log) {
  const agents = ctx.get?.('agents')
  const live = agents !== null && agents !== undefined && typeof agents.list === 'function' ? agents.list() ?? [] : []
  let count = 0
  for (const agent of live) {
    if (agent === null || agent === undefined || agent.ctx === undefined) continue
    try {
      applyTo(ctx, agent, log)
      count += 1
    } catch (error) {
      log?.warn?.(`dsh-tool-gate: 应用失败: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  return count
}

function findAgent(ctx, sessionId) {
  const agents = ctx.get?.('agents')
  if (agents === null || agents === undefined) return null
  if (typeof agents.get === 'function') {
    try {
      const hit = agents.get(sessionId)
      if (hit !== undefined && hit !== null) return hit
    } catch {
      /* fall through to the list scan */
    }
  }
  if (typeof agents.list === 'function') {
    try {
      return (agents.list() ?? []).find((a) => String(a.id) === sessionId) ?? null
    } catch {
      return null
    }
  }
  return null
}

function writeJson(res, status, body) {
  try {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
    res.end(JSON.stringify(body))
  } catch {
    /* peer already gone */
  }
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', (chunk) => {
      const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk
      size += buf.length
      if (size > BODY_LIMIT) {
        reject(new Error('请求体过大'))
        return
      }
      chunks.push(buf)
    })
    req.on('end', () => {
      if (chunks.length === 0) return resolve({})
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))
      } catch (error) {
        reject(error instanceof Error ? error : new Error(String(error)))
      }
    })
    req.on('error', (error) => reject(error instanceof Error ? error : new Error(String(error))))
  })
}

function queryOf(req) {
  try {
    return new URL(req.url ?? '/', 'http://localhost').searchParams
  } catch {
    return new URLSearchParams()
  }
}

function headerOf(headers, key) {
  if (headers === undefined || headers === null) return undefined
  if (typeof headers.get === 'function') {
    const value = headers.get(key)
    if (typeof value === 'string') return value
  }
  const value = headers[key]
  return typeof value === 'string' ? value : undefined
}

function isLoopback(hostname) {
  if (hostname === 'localhost' || hostname === '[::1]' || hostname === '::1') return true
  const parts = hostname.split('.')
  return parts.length === 4 && parts[0] === '127' && parts.every((p) => /^\d{1,3}$/.test(p) && Number(p) <= 255)
}

function makeGate(ctx) {
  return (handler) => (req, res) => {
    let connection = null
    try {
      connection = ctx.get?.('connection') ?? null
    } catch {
      connection = null
    }
    const reject = connection?.requestRejection
    if (typeof reject === 'function') {
      try {
        const rejection = reject.call(connection, req)
        if (rejection !== undefined && rejection !== null) {
          res.writeHead(rejection, { 'content-type': 'text/plain; charset=utf-8' })
          res.end(rejection === 401 ? 'unauthorized' : 'forbidden')
          return
        }
      } catch {
        res.writeHead(503, { 'content-type': 'text/plain; charset=utf-8' })
        res.end('connection service failed')
        return
      }
      handler(req, res)
      return
    }
    const hostHeader = headerOf(req?.headers, 'host')
    const hostname = typeof hostHeader === 'string' ? (hostHeader.startsWith('[') ? hostHeader.slice(0, hostHeader.indexOf(']') + 1) : hostHeader.split(':')[0]) : ''
    if (hostname.length === 0 || !isLoopback(hostname)) {
      res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' })
      res.end('forbidden')
      return
    }
    if (headerOf(req?.headers, 'sec-fetch-site') === 'cross-site') {
      res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' })
      res.end('forbidden')
      return
    }
    handler(req, res)
  }
}

function mountRoutes(ctx, ws, disposers) {
  const gate = makeGate(ctx)
  const register = (path, handler) => {
    try {
      disposers.push(ctx.effect(() => ws.register({ kind: 'exact', path, handler: gate(handler) })))
    } catch (error) {
      ctx.logger?.warn?.(`dsh-tool-gate: 路由 ${path} 注册失败: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  register(`${API}/state`, (req, res) => {
    void (async () => {
      try {
        const params = queryOf(req)
        const sessionId = String(params.get('sessionId') ?? '')
        const agent = sessionId.length > 0 ? findAgent(ctx, sessionId) : null
        const inventory = inventoryOf(ctx, agent)
        const skills = await skillsOf(ctx)
        const cfg = sessionId.length > 0 ? sessionCfg(sessionId) : { disabledMcp: [], disabledSkills: [] }
        writeJson(res, 200, {
          ok: true,
          storePath,
          sessionId: sessionId.length > 0 ? sessionId : null,
          agentLive: agent !== null,
          mcpServers: inventory.mcpServers,
          nonMcpCount: inventory.nonMcp.length,
          hasSkillTool: inventory.hasSkillTool,
          skills,
          defaults: store.defaults,
          session: cfg,
        })
      } catch (error) {
        writeJson(res, 500, { ok: false, error: error instanceof Error ? error.message : String(error) })
      }
    })()
  })

  register(`${API}/session`, (req, res) => {
    void (async () => {
      try {
        const body = await readJsonBody(req)
        const sessionId = String(body.sessionId ?? '')
        if (sessionId.length === 0) return writeJson(res, 400, { ok: false, error: '缺少 sessionId' })
        const next = {
          disabledMcp: Array.isArray(body.disabledMcp) ? body.disabledMcp.map(String) : [],
          disabledSkills: Array.isArray(body.disabledSkills) ? body.disabledSkills.map(String) : [],
        }
        store.sessions[sessionId] = next
        saveStore()
        const agent = findAgent(ctx, sessionId)
        const result = agent !== null ? applyTo(ctx, agent, ctx.logger) : { ok: true, denied: 0, guarded: false, offline: true }
        writeJson(res, 200, { ok: true, session: next, applied: result })
      } catch (error) {
        writeJson(res, 500, { ok: false, error: error instanceof Error ? error.message : String(error) })
      }
    })()
  })

  register(`${API}/defaults`, (req, res) => {
    void (async () => {
      try {
        const body = await readJsonBody(req)
        store.defaults = {
          disabledMcp: Array.isArray(body.disabledMcp) ? body.disabledMcp.map(String) : [],
          disabledSkills: Array.isArray(body.disabledSkills) ? body.disabledSkills.map(String) : [],
        }
        saveStore()
        writeJson(res, 200, { ok: true, defaults: store.defaults })
      } catch (error) {
        writeJson(res, 500, { ok: false, error: error instanceof Error ? error.message : String(error) })
      }
    })()
  })

  register(`${API}/apply-all`, (req, res) => {
    void (async () => {
      try {
        const count = applyAll(ctx, ctx.logger)
        writeJson(res, 200, { ok: true, applied: count })
      } catch (error) {
        writeJson(res, 500, { ok: false, error: error instanceof Error ? error.message : String(error) })
      }
    })()
  })

  ctx.logger?.info?.('dsh-tool-gate: /tool-gate/api 路由已注册')
}

export function apply(ctx, config) {
  loadStore()
  const disposers = []
  let timer = 0

  // A new (or resumed) agent picks its switches up here, before its first turn.
  ctx.on('agent/created', (payload) => {
    const agent = payload?.agent
    if (agent === null || agent === undefined || agent.ctx === undefined) return
    try {
      applyTo(ctx, agent, ctx.logger)
    } catch (error) {
      ctx.logger?.warn?.(`dsh-tool-gate: agent/created 应用失败: ${error instanceof Error ? error.message : String(error)}`)
    }
  })

  ctx.on('agent/disposed', (payload) => {
    const agent = payload?.agent
    if (agent === null || agent === undefined) return
    const sessionId = String(agent.id)
    const previous = applied.get(sessionId)
    if (previous === undefined) return
    for (const dispose of previous.disposers) {
      try {
        dispose()
      } catch {
        /* gone with the agent */
      }
    }
    applied.delete(sessionId)
  })

  const tryMount = (attempt) => {
    let ws = null
    try {
      ws = ctx.get?.('webServer') ?? null
    } catch {
      ws = null
    }
    if (ws !== null && typeof ws.register === 'function') {
      mountRoutes(ctx, ws, disposers)
      // Existing agents (this conversation included) get the stored switches now.
      applyAll(ctx, ctx.logger)
      if (config?.selfTest === true) void selfTest(ctx)
      return
    }
    if (attempt < 20) timer = setTimeout(() => tryMount(attempt + 1), 1_000)
    else ctx.logger?.warn?.('dsh-tool-gate: webServer 20s 内未就绪，API 未注册')
  }
  tryMount(0)

  ctx.on('dispose', () => {
    if (timer !== 0) clearTimeout(timer)
    for (const dispose of disposers) {
      try {
        dispose()
      } catch {
        /* already gone */
      }
    }
    for (const entry of applied.values()) {
      for (const dispose of entry.disposers) {
        try {
          dispose()
        } catch {
          /* already gone */
        }
      }
    }
    applied.clear()
  })
}

/** Development aid: dump the resolved inventory + a reversible restriction experiment. */
async function selfTest(ctx) {
  try {
    const { writeFileSync } = await import('node:fs')
    const { tmpdir } = await import('node:os')
    const agents = ctx.get?.('agents')
    const tools = ctx.get?.('tools')
    const live = agents && typeof agents.list === 'function' ? agents.list() ?? [] : []
    const out = { at: new Date().toISOString(), storePath, agents: [], skills: (await skillsOf(ctx)).map((s) => s.name) }
    for (const agent of live.slice(0, 6)) {
      const inventory = agent && agent.ctx !== undefined ? inventoryOf(ctx, agent) : { mcpServers: [], total: 0 }
      out.agents.push({
        id: String(agent && agent.id),
        total: inventory.total,
        mcpServers: inventory.mcpServers.map((s) => `${s.name}:${s.count}`),
        hasSkillTool: inventory.hasSkillTool,
      })
    }

    // Reversible proof on a live agent: deny one MCP server's tools, re-read that
    // agent's visible set, then lift it. Nothing persists past the dispose.
    const probe = live.find((a) => a && a.ctx !== undefined)
    if (probe !== undefined && tools !== undefined) {
      const before = inventoryOf(ctx, probe)
      const target = before.mcpServers[0]
      if (target !== undefined) {
        const seen = (list) => list.mcpServers.some((s) => s.name === target.name)
        let dispose = null
        let err = null
        try {
          dispose = probe.ctx.tools.restrict({ deny: target.tools })
        } catch (error) {
          err = error instanceof Error ? error.message : String(error)
        }
        const after = inventoryOf(ctx, probe)
        if (typeof dispose === 'function') dispose()
        const restored = inventoryOf(ctx, probe)
        out.experiment = {
          agent: String(probe.id),
          server: target.name,
          visibleBefore: seen(before),
          visibleAfterDeny: seen(after),
          visibleAfterRestore: seen(restored),
          errored: err,
        }
      }
    }

    writeFileSync(join(tmpdir(), 'dsh-tool-gate-selftest.json'), JSON.stringify(out, null, 2), 'utf8')
  } catch {
    /* best effort */
  }
}
