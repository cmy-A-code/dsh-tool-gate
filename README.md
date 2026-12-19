# dsh-tool-gate

给 DeepSeek Harness 的 MCP 服务与技能加"按对话"的开关。

## 两个入口

**输入框工具行右侧**（与「完全权限」同一片区域）—— 那颗「技能/MCP」按钮。
点开就是**当前这条对话**的勾选面板：取消勾选 = 这条对话里看不到那个 MCP 服务的工具 / 技能调用会被拒。
有开关处于关闭状态时按钮上带一个数字徽章。

**左侧栏「技能与MCP」** —— 打开中央面板，改的是**新对话默认**：勾掉的东西，从下一条新对话起默认不启用；
已经开着的对话保持它自己的设置（面板里也说明了这点）。

弹层底部有个「设为新对话默认」，可以把当前对话的选择一键写成默认。

## 开关是怎么真的生效的

| 对象 | 机制 | 验证 |
| --- | --- | --- |
| MCP 服务 | `agent.ctx.tools.restrict({ deny: [...该服务全部工具名] })` | 本机实测：deny `amap` 后该 agent 的可见工具里 `amap` 消失，`dispose()` 后恢复；其它 agent 不受影响 |
| 技能 | `agent.ctx.tools.guard()`，拦 `skill` 工具里 `name` 命中禁用列表的调用 | guard 走 agent 自己的 ctx 注册，因此只对那条对话生效（`hasSkillTool` 为 false 时自动不注册） |

两者都挂在 agent 自己的 ctx 上，所以天然是"按对话"，不需要改全局注册表。
`agent/created` 时按存下来的配置应用一次，`agent/disposed` 时收干净。

## 状态

`$DSH_HOME/storages/dsh-tool-gate.json`：

```json
{
  "defaults": { "disabledMcp": [], "disabledSkills": [] },
  "sessions": { "<sessionId>": { "disabledMcp": ["amap"], "disabledSkills": [] } }
}
```

存的是**禁用列表**（默认全开），所以没勾过任何东西的对话行为与装插件前完全一致。

## API

| 路由 | 用途 |
| --- | --- |
| `GET  /tool-gate/api/state?sessionId=` | MCP 服务清单（名字 + 工具数）、技能清单、默认值、该会话的禁用列表 |
| `POST /tool-gate/api/session` | 改某条对话的开关，立即重建该 agent 的限制 |
| `POST /tool-gate/api/defaults` | 改新对话默认 |
| `POST /tool-gate/api/apply-all` | 把存下来的配置重放到所有活着的 agent |

## 已知边界

- 只控制 MCP 工具与 `skill` 工具调用；内置工具（读写文件、终端、web 等）不在范围内。
- 技能面板会显示本机技能目录里的全部条目；若 profile 没启用 `tool-skill` / `skill-filesystem`，技能本身调不出来，勾选只能起到"允许/拒绝模型主动调用"的作用（面板里有提示）。
- 会话 id 是开关的键，会话归档后它的设置仍留在文件里，不会自动清理。
