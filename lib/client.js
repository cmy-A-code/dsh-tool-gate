// dsh-tool-gate — Client half.
//
// 两个座位：
//   · conversation.input.right —— 输入框工具行右侧（权限控件那一片）的「技能与 MCP」按钮，
//     点开弹层即当场改本会话的开关；
//   · sidebar.panellist + main —— 左栏入口，打开的中央面板改的是「新对话默认」。
//
// 数据全部来自 Host 半 /tool-gate/api/*（会话级用 sessions 服务的当前会话 id）。
window.__ModuleLoader__.load({
  id: 'dsh-tool-gate',
  factory(require) {
    const React = require('react');
    const { useState, useEffect, useCallback, useRef } = React;

    function h(sel, props, ...kids) {
      if (typeof sel !== 'string') return React.createElement(sel, props, ...kids);
      const parts = String(sel).split('.');
      const tag = parts[0] || 'div';
      const classes = parts.slice(1);
      if (!classes.length) return React.createElement(tag, props, ...kids);
      const merged = Object.assign({}, props);
      merged.className = [classes.join(' '), props && props.className].filter(Boolean).join(' ');
      return React.createElement(tag, merged, ...kids);
    }

    const API = '/tool-gate/api';
    const PANEL_ID = 'tool-gate';
    let hostCtx = null;

    const CSS = `
.dtg-btn{display:inline-flex;align-items:center;gap:5px;height:28px;padding:0 8px;border-radius:8px;border:1px solid var(--dsw-alias-border-l1);background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer;font-size:12px;font-family:inherit}
.dtg-btn:hover{color:var(--dsw-alias-label-primary);border-color:var(--dsw-alias-border-l2)}
.dtg-btn.dtg-on{color:var(--dsw-alias-label-primary);border-color:var(--dsw-alias-border-l2)}
.dtg-badge{min-width:15px;height:15px;padding:0 4px;border-radius:8px;background:var(--dsw-alias-state-warn-primary);color:#1b1b1b;font-size:10px;font-weight:700;line-height:15px;text-align:center}
.dtg-pop{position:fixed;z-index:60;width:340px;max-height:64vh;display:flex;flex-direction:column;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-overlay);color:var(--dsw-alias-label-primary);box-shadow:0 4px 16px rgba(0,0,0,.18);overflow:hidden;font-size:inherit}
.dtg-pop-head{padding:8px 12px;border-bottom:1px solid var(--dsw-alias-border-l1);display:flex;align-items:center;gap:8px}
.dtg-pop-title{font-weight:600}
.dtg-pop-sub{color:var(--dsw-alias-label-secondary);font-size:.92em}
.dtg-pop-body{overflow-y:auto;padding:4px 8px 8px}
.dtg-group{margin-top:6px}
.dtg-group-title{color:var(--dsw-alias-label-secondary);font-size:.92em;font-weight:500;margin:6px 4px 4px}
.dtg-row{display:flex;align-items:center;gap:8px;padding:6px;border-radius:4px;cursor:pointer;font-size:inherit}
.dtg-row:hover{background:var(--dsw-alias-bg-layer-2)}
.dtg-row input{cursor:pointer;accent-color:var(--dsw-alias-brand-primary);width:14px;height:14px}
.dtg-row-main{flex:1 1 auto;min-width:0}
.dtg-row-name{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dtg-row-sub{color:var(--dsw-alias-label-secondary);font-size:.92em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dtg-count{color:var(--dsw-alias-label-secondary);font-size:.92em;font-variant-numeric:tabular-nums}
.dtg-foot{padding:6px 12px;border-top:1px solid var(--dsw-alias-border-l1);display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.dtg-link{color:var(--dsw-alias-brand-primary);cursor:pointer;font-size:inherit;text-decoration:none}
.dtg-err{color:var(--dsw-alias-state-error-primary);font-size:.92em;padding:2px 0;white-space:pre-wrap}
.dtg-note{color:var(--dsw-alias-label-secondary);font-size:.92em;line-height:1.5}
.dtg-settings{display:flex;flex-direction:column;gap:12px;padding:2px 0 8px;font-size:inherit}
.dtg-settings-head{display:flex;align-items:baseline;gap:8px;flex-wrap:wrap}
.dtg-settings-title{font-weight:600;font-size:1.08em}
.dtg-list{border:1px solid var(--dsw-alias-border-l1);border-radius:6px;overflow:hidden}
.dtg-list .dtg-row{border-radius:0;padding:8px 10px}
.dtg-list .dtg-row + .dtg-row{border-top:1px solid var(--dsw-alias-border-l1)}
.dtg-page{display:flex;flex-direction:column;height:100%;min-height:320px;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);overflow:hidden;font-size:inherit}
.dtg-page-head{padding:12px 16px 10px;border-bottom:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);display:flex;flex-direction:column;gap:6px}
.dtg-page-title{font-weight:600;font-size:1.05em}
.dtg-page-body{flex:1 1 auto;overflow-y:auto;padding:16px 20px 48px}
.dtg-card{border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);border-radius:6px;padding:2px 0;margin-bottom:10px}
.dtg-empty{color:var(--dsw-alias-label-secondary);font-size:.92em;padding:6px 10px}
`;

    let stylesInjected = false;
    function injectStyles() {
      if (stylesInjected) return;
      stylesInjected = true;
      try {
        const style = document.createElement('style');
        style.textContent = CSS;
        document.head.appendChild(style);
      } catch {
        /* head unavailable in tests */
      }
    }

    /* ── 数据 ─────────────────────────────────────────────────────────────── */

    function currentSessionId(sessions) {
      const list = sessions?.list?.getSnapshot?.();
      if (list === undefined || list === null) return undefined;
      if (typeof list.current === 'string') return list.current;
      const byId = list.byId;
      if (byId === undefined || byId === null) return undefined;
      for (const row of Object.values(byId)) if ((row?.retainedBy?.mainView ?? 0) > 0) return row.id;
      return undefined;
    }

    function useSessionId(sessions) {
      const subscribe = useCallback(
        (cb) => {
          const list = sessions?.list;
          if (list && typeof list.subscribe === 'function') return list.subscribe(cb);
          return () => {};
        },
        [sessions],
      );
      const get = useCallback(() => currentSessionId(sessions), [sessions]);
      if (typeof React.useSyncExternalStore === 'function') {
        return React.useSyncExternalStore(subscribe, get, get);
      }
      const [value, setValue] = useState(get);
      useEffect(() => {
        const off = subscribe(() => setValue(get()));
        const t = setInterval(() => setValue(get()), 1000);
        return () => {
          off();
          clearInterval(t);
        };
      }, [subscribe, get]);
      return value;
    }

    async function fetchState(sessionId) {
      const q = sessionId ? `?sessionId=${encodeURIComponent(sessionId)}` : '';
      const res = await fetch(`${API}/state${q}`, { cache: 'no-store', credentials: 'same-origin' });
      const body = await res.json().catch(() => null);
      if (!body) throw new Error(`服务端没有返回 JSON（HTTP ${res.status}）`);
      if (!res.ok || body.ok === false) throw new Error(body.error || `HTTP ${res.status}`);
      return body;
    }

    async function postJson(path, payload) {
      const res = await fetch(`${API}/${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        credentials: 'same-origin',
        cache: 'no-store',
        body: JSON.stringify(payload),
      });
      const body = await res.json().catch(() => null);
      if (!body) throw new Error(`服务端没有返回 JSON（HTTP ${res.status}）`);
      if (!res.ok || body.ok === false) throw new Error(body.error || `HTTP ${res.status}`);
      return body;
    }

    /* ── 勾选列表（弹层与页面共用） ────────────────────────────────────────── */

    function GateList({ data, disabledMcp, disabledSkills, onToggleMcp, onToggleSkill, busy }) {
      if (!data) return h('div.dtg-empty', null, '读取中…');
      const servers = data.mcpServers ?? [];
      const skills = data.skills ?? [];
      return h(
        'div',
        null,
        h(
          'div.dtg-group',
          null,
          h('div.dtg-group-title', null, 'MCP 服务'),
          servers.length === 0
            ? h('div.dtg-empty', null, servers.length === 0 ? '本 profile 没有已启用的 MCP 服务' : '')
            : servers.map((server) =>
                h(
                  'label.dtg-row',
                  { key: server.name },
                  h('input', {
                    type: 'checkbox',
                    checked: !disabledMcp.includes(server.name),
                    disabled: busy,
                    onChange: (e) => onToggleMcp(server.name, !e.target.checked),
                  }),
                  h(
                    'span.dtg-row-main',
                    null,
                    h('div.dtg-row-name', null, server.name),
                    h('div.dtg-row-sub', null, `${server.count} 个工具`),
                  ),
                ),
              ),
        ),
        h(
          'div.dtg-group',
          null,
          h('div.dtg-group-title', null, '技能（skills）'),
          skills.length === 0
            ? h('div.dtg-empty', null, '没有可用的技能')
            : skills.map((skill) =>
                h(
                  'label.dtg-row',
                  { key: skill.name, title: skill.description },
                  h('input', {
                    type: 'checkbox',
                    checked: !disabledSkills.includes(skill.name),
                    disabled: busy,
                    onChange: (e) => onToggleSkill(skill.name, !e.target.checked),
                  }),
                  h(
                    'span.dtg-row-main',
                    null,
                    h('div.dtg-row-name', null, skill.name),
                    h('div.dtg-row-sub', null, skill.source + (skill.modelInvocable ? '' : ' · 非模型可调用')),
                  ),
                ),
              ),
          data.hasSkillTool === false && skills.length > 0
            ? h(
                'div.dtg-note',
                null,
                '提示：本机没启用 skill 工具（tool-skill / skill-filesystem 插件是关的），所以这里的技能勾选暂时只能拦住「模型主动调用」，技能本身还调不出来。',
              )
            : null,
        ),
      );
    }

    /* ── 输入框右侧按钮 ───────────────────────────────────────────────────── */

    function GateButton() {
      const [open, setOpen] = useState(false);
      const [data, setData] = useState(null);
      const [error, setError] = useState('');
      const [busy, setBusy] = useState(false);
      const [pos, setPos] = useState(null);
      const btnRef = useRef(null);
      const sessions = hostCtx && typeof hostCtx.get === 'function' ? hostCtx.get('sessions') : null;
      const sessionId = useSessionId(sessions);

      const load = useCallback(async () => {
        if (!sessionId) return;
        setBusy(true);
        try {
          const next = await fetchState(sessionId);
          setData(next);
          setError('');
        } catch (e) {
          setError(e instanceof Error ? e.message : String(e));
        } finally {
          setBusy(false);
        }
      }, [sessionId]);

      useEffect(() => {
        if (open) void load();
      }, [open, load]);

      const place = useCallback(() => {
        const el = btnRef.current;
        if (!el) return;
        const rect = el.getBoundingClientRect();
        setPos({ left: Math.max(8, rect.left - 300), bottom: Math.max(8, window.innerHeight - rect.top + 8) });
      }, []);

      useEffect(() => {
        if (!open) return;
        place();
        const onScroll = () => place();
        const onDown = (event) => {
          const pop = document.getElementById('dtg-popover');
          if (pop && pop.contains(event.target)) return;
          if (btnRef.current && btnRef.current.contains(event.target)) return;
          setOpen(false);
        };
        window.addEventListener('resize', onScroll);
        window.addEventListener('scroll', onScroll, true);
        document.addEventListener('mousedown', onDown, true);
        return () => {
          window.removeEventListener('resize', onScroll);
          window.removeEventListener('scroll', onScroll, true);
          document.removeEventListener('mousedown', onDown, true);
        };
      }, [open, place]);

      const save = useCallback(
        async (nextMcp, nextSkills) => {
          if (!sessionId) return;
          setBusy(true);
          try {
            await postJson('session', { sessionId, disabledMcp: nextMcp, disabledSkills: nextSkills });
            const next = await fetchState(sessionId);
            setData(next);
            setError('');
          } catch (e) {
            setError(e instanceof Error ? e.message : String(e));
          } finally {
            setBusy(false);
          }
        },
        [sessionId],
      );

      const disabledMcp = data?.session?.disabledMcp ?? [];
      const disabledSkills = data?.session?.disabledSkills ?? [];
      const offCount = disabledMcp.length + disabledSkills.length;

      return h(
        React.Fragment,
        null,
        h(
          'button.dtg-btn' + (offCount > 0 ? '.dtg-on' : ''),
          {
            ref: btnRef,
            type: 'button',
            title: '本对话启用的技能与 MCP',
            onClick: () => setOpen((v) => !v),
          },
          h(
            'svg',
            { width: 15, height: 15, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': true },
            h('path', { d: 'M2.6 4.6h10.8M2.6 8h10.8M2.6 11.4h7.2', stroke: 'currentColor', strokeWidth: 1.3, strokeLinecap: 'round' }),
            h('circle', { cx: 12.6, cy: 11.4, r: 1.7, stroke: 'currentColor', strokeWidth: 1.2 }),
          ),
          h('span', null, '技能/MCP'),
          offCount > 0 ? h('span.dtg-badge', null, String(offCount)) : null,
        ),
        open
          ? h(
              'div.dtg-pop',
              { id: 'dtg-popover', style: pos ? { left: pos.left, bottom: pos.bottom } : { visibility: 'hidden', left: 8, bottom: 8 } },
              h(
                'div.dtg-pop-head',
                null,
                h('span.dtg-pop-title', null, '本对话'),
                h('span.dtg-pop-sub', null, sessionId ? sessionId.slice(0, 18) : '无活动会话'),
                h('span', { style: { flex: '1 1 auto' } }),
                h('span.dtg-pop-sub', null, busy ? '应用中…' : `${data?.mcpServers?.length ?? 0} 个服务`),
              ),
              h(
                'div.dtg-pop-body',
                null,
                error ? h('div.dtg-err', null, error) : null,
                !sessionId
                  ? h('div.dtg-empty', null, '这个位置不在具体对话里，去左栏「技能与MCP」改新对话默认。')
                  : h(GateList, {
                      data,
                      disabledMcp,
                      disabledSkills,
                      busy,
                      onToggleMcp: (name, off) => {
                        const next = off ? [...disabledMcp, name] : disabledMcp.filter((n) => n !== name);
                        void save(next, disabledSkills);
                      },
                      onToggleSkill: (name, off) => {
                        const next = off ? [...disabledSkills, name] : disabledSkills.filter((n) => n !== name);
                        void save(disabledMcp, next);
                      },
                    }),
              ),
              h(
                'div.dtg-foot',
                null,
                h('span.dtg-note', null, '取消勾选 = 本对话看不到这些工具'),
                h('span', { style: { flex: '1 1 auto' } }),
                sessionId
                  ? h(
                      'a.dtg-link',
                      {
                        onClick: async () => {
                          setBusy(true);
                          try {
                            await postJson('defaults', { disabledMcp, disabledSkills });
                            setError('');
                          } catch (e) {
                            setError(e instanceof Error ? e.message : String(e));
                          } finally {
                            setBusy(false);
                          }
                        },
                      },
                      '设为新对话默认',
                    )
                  : null,
              ),
            )
          : null,
      );
    }

    /* ── 左栏中央面板：新对话默认 ─────────────────────────────────────────── */

    function GatePanel() {
      const [data, setData] = useState(null);
      const [error, setError] = useState('');
      const [busy, setBusy] = useState(false);
      const [saved, setSaved] = useState('');

      const load = useCallback(async () => {
        setBusy(true);
        try {
          const next = await fetchState('');
          setData(next);
          setError('');
        } catch (e) {
          setError(e instanceof Error ? e.message : String(e));
        } finally {
          setBusy(false);
        }
      }, []);

      useEffect(() => {
        void load();
      }, [load]);

      const save = useCallback(async (nextMcp, nextSkills) => {
        setBusy(true);
        setSaved('');
        try {
          const body = await postJson('defaults', { disabledMcp: nextMcp, disabledSkills: nextSkills });
          setData((prev) => (prev ? { ...prev, defaults: body.defaults } : prev));
          setError('');
          setSaved('已保存，下一个新对话生效');
        } catch (e) {
          setError(e instanceof Error ? e.message : String(e));
        } finally {
          setBusy(false);
        }
      }, []);

      const disabledMcp = data?.defaults?.disabledMcp ?? [];
      const disabledSkills = data?.defaults?.disabledSkills ?? [];

      return h(
        'div.dtg-page',
        null,
        // 与设置页区块共用同一套行式布局：不带大标题头，视觉上就是「全局设置」的一部分
        h('div.dtg-page-body', { style: { padding: '16px 20px', maxWidth: '820px' } }, h(GateSettings)),
      );
    }

    /* ── 设置页区块（原生风格） ───────────────────────────────────────────── */

    function GateSettings() {
      const [data, setData] = useState(null);
      const [error, setError] = useState('');
      const [busy, setBusy] = useState(false);
      const [saved, setSaved] = useState('');

      const load = useCallback(async () => {
        setBusy(true);
        try {
          const next = await fetchState('');
          setData(next);
          setError('');
        } catch (e) {
          setError(e instanceof Error ? e.message : String(e));
        } finally {
          setBusy(false);
        }
      }, []);

      useEffect(() => {
        void load();
      }, [load]);

      const save = useCallback(async (nextMcp, nextSkills) => {
        setBusy(true);
        setSaved('');
        try {
          const body = await postJson('defaults', { disabledMcp: nextMcp, disabledSkills: nextSkills });
          setData((prev) => (prev ? { ...prev, defaults: body.defaults } : prev));
          setError('');
          setSaved('已保存，下一个新对话生效');
        } catch (e) {
          setError(e instanceof Error ? e.message : String(e));
        } finally {
          setBusy(false);
        }
      }, []);

      const disabledMcp = data?.defaults?.disabledMcp ?? [];
      const disabledSkills = data?.defaults?.disabledSkills ?? [];

      return h(
        'div.dtg-settings',
        null,
        h(
          'div.dtg-settings-head',
          null,
          h('span.dtg-settings-title', null, '技能与 MCP'),
          h('span.dtg-note', null, `共 ${data?.mcpServers?.length ?? 0} 个 MCP 服务、${data?.skills?.length ?? 0} 个技能`),
          h('span', { style: { flex: '1 1 auto' } }),
          h('a.dtg-link', { onClick: () => void load() }, busy ? '刷新中…' : '刷新'),
        ),
        error ? h('div.dtg-err', null, error) : null,
        saved ? h('div.dtg-note', { style: { color: 'var(--dsw-alias-state-success-primary)' } }, saved) : null,
        h(
          'div.dtg-list',
          null,
          h(GateList, {
            data,
            disabledMcp,
            disabledSkills,
            busy,
            onToggleMcp: (name, off) => {
              const next = off ? [...disabledMcp, name] : disabledMcp.filter((n) => n !== name);
              void save(next, disabledSkills);
            },
            onToggleSkill: (name, off) => {
              const next = off ? [...disabledSkills, name] : disabledSkills.filter((n) => n !== name);
              void save(disabledMcp, next);
            },
          }),
        ),
        h('div.dtg-note', null, '这里改的是**新对话默认**；已开着的对话用输入框右侧「技能/MCP」按钮单独调。'),
      );
    }

    function GateIcon({ size }) {
      const s = size || 18;
      return h(
        'svg',
        { width: s, height: s, viewBox: '0 0 18 18', fill: 'none', 'aria-hidden': true },
        h('path', { d: 'M3 5.4h12M3 9h12M3 12.6h8.4', stroke: 'currentColor', strokeWidth: 1.3, strokeLinecap: 'round' }),
        h('circle', { cx: 13.8, cy: 12.6, r: 2.1, stroke: 'currentColor', strokeWidth: 1.3 }),
        h('path', { d: 'M13.8 11.3v2.6', stroke: 'currentColor', strokeWidth: 1.1, strokeLinecap: 'round' }),
      );
    }

    /* ── 内部件钩子（仅测试） ─────────────────────────────────────────────── */

    try {
      const hook = typeof globalThis !== 'undefined' ? globalThis.__dsh_tool_gate_internals : undefined;
      if (typeof hook === 'function') hook({ GateButton, GatePanel, GateList, GateIcon, h });
    } catch {
      /* 测试钩子绝不拖累插件 */
    }

    /* ── 注册 ─────────────────────────────────────────────────────────────── */

    function apply(ctx) {
      hostCtx = ctx;
      injectStyles();
      const slots = ctx.slots || (typeof ctx.get === 'function' ? ctx.get('slots') : null);
      if (!slots || typeof slots.inject !== 'function') {
        console.warn('[dsh-tool-gate] slots 服务不可用，控件未注册');
        return;
      }
      // 输入框工具行右侧：与「完全权限」同一片区域
      slots.inject('conversation.input.right', () =>
        slots.register({ name: 'conversation.input.right', id: 'tool-gate', order: 60, label: '技能与 MCP' }, GateButton),
      );
      // 左栏入口 + 中央面板（改新对话默认）
      slots.inject('main', () => slots.register({ name: 'main', key: PANEL_ID }, GatePanel));
      // 设置页区块（原生样式，和「喵记忆」同级）
      slots.inject('settings.section', () =>
        slots.register({ name: 'settings.section', id: 'tool-gate', order: 36, label: '技能与MCP' }, GateSettings),
      );
      slots.inject('sidebar.panellist', () =>
        slots.register({ name: 'sidebar.panellist', id: PANEL_ID, order: 32, label: '技能与MCP' }, GateIcon),
      );
    }

    return { inject: ['slots'], apply };
  },
});
