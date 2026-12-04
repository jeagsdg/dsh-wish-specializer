# 许愿特化器 · 跨 Agent 使用指南

原话决定任务和授权。特化器为工作 Agent 补充影响结果的建议，并把需要用户决定的分歧留下来。下文的路径相对于本文件所在目录。在完整仓库中先进入 `po06`。

| 你的环境 | 入口 | 需要什么 |
| --- | --- | --- |
| 只支持对话或自定义指令 | 把 [SKILL.md](skills/wish-specializer/SKILL.md) 的正文交给 Agent，然后发送愿望 | 可读文本的模型 |
| 支持加载 Agent Skills | 将整个 `skills/wish-specializer` 目录放入宿主支持的 skills 目录，调用 `wish-specializer` | 宿主启用技能 |
| 能启动子进程，包括 Python、Go 等语言的 Agent | `node lib/portable-cli.js`，通过标准输入输出交换 UTF-8 JSON | Node.js 20+ |
| 使用 Node ESM | 从 `./lib/portable.js` 导入两个函数 | Node.js 20+ |
| 支持本地 stdio MCP | 启动 [mcp/server.js](mcp/server.js) | Node.js 20+ 和 MCP 依赖 |
| 使用 DSH 面板、拦截发送或顾问 | 完整项目内的 DSH 插件 | DSH Web profile |

通用接口使用调用方已有的推理能力。它们不会自动接管聊天输入。桌面端是否允许安装技能、启动本地进程，由该客户端决定。

## ZCode

在本指南所在目录执行 `node scripts/install-zcode.mjs`。安装器写入两个技能、两个命令，并向用户级 `~/.zcode/cli/config.json` 注册一个本地 `SessionStart` 钩子。新会话启动时直接载入两份完整技能正文和分工说明，顾问规则在涉及取舍、故障或证据复核时使用。该进程只读取本机插件文件。若宿主已全局停用钩子或其输出额度容不下正文，则使用 `~/.zcode/AGENTS.md` 中的托管段作为回退。原有个人规则和其他钩子保留。

**新会话里直接说需求即可。** 两套规则已随任务启动进入上下文。愿望规则全程生效；遇到重要取舍、反复失败或需要核对成品证据时应用顾问规则。无需再单独读取技能来证明已启用。简单任务可以直接结束。想显式指定入口时仍可输入：

```text
/wish 做个工具，帮我比较供应商的含税和未税报价。
/wish 只给任务书：做个工具，帮我比较供应商的含税和未税报价。
/advisor 草稿承诺下周退款，合同只写下周答复。请帮我找出差异并给出一句替换文案。
```

`node scripts/install-zcode.mjs --check` 只读检查安装与自动规则。`--auto off` 移除插件注册的启动钩子和托管指令段，保留其余用户规则、技能和手动命令；恢复时用 `--auto on`。安装命令默认开启自动使用；升级后希望继续手动使用时，仍传 `--auto off`。其他支持持久化任务指令的 Agent 可运行 `node lib/portable-cli.js task-rules`，把输出合并进宿主在新任务启动时读取的项目指令或系统提示。该命令输出两份技能的完整规则，无需宿主支持技能工具。保留已有项目指令与优先顺序。只导入 CLI 或 MCP 时，自动调用时机由宿主决定。ZCode 在新会话读取钩子与任务指令。已打开的会话可继续按原设置使用。[ZCode 启动钩子](https://zcode.z.ai/en/docs/hooks) · [全局与工作区规则](https://zcode.z.ai/cn/docs/agents)

第一条直接推进任务，第二条只交付可转发的需求。第三条直接咨询顾问。新会话通过命令加载同一份技能。也可以在输入框输入 `$wish-specializer` 选择技能。原生入口复用 ZCode 当前会话的模型。可选的 MCP 适配器适合需要 JSON 结果的自动化。

## 先试一个愿望

在纯聊天中，加载技能后发送「对比两份 CSV，告诉我改了什么」。如果目标列已经确定，一条有用的建议是按稳定标识匹配记录，分别列出新增、删除和改值的行。如果必须在两个匹配键之间选择，Agent 可以先问哪一个代表同一条记录。

程序接入分为两步。第一步生成优化用的消息。将下行保存为 UTF-8 文件 `wish.json`。

```json
{"wish":"对比两份 CSV，告诉我改了什么。","level":"standard","language":"zh"}
```

```sh
node lib/portable-cli.js prepare --input wish.json
```

在终端快速尝试时，可以直接输入 `node lib/portable-cli.js prepare --wish "比较两份报价单" --level light`。多行输入或敏感内容适合用标准输入或文件传递。

把输出的 `messages` 交给自己的模型。遇到 `messages: []` 可直接使用原话。第二步把模型返回的 JSON 放进同一请求的 `response` 字段，将整个对象保存为 `reply.json`。下面这份是可复跑的示例响应。

```json
{
  "wish": "对比两份 CSV，告诉我改了什么。",
  "level": "standard",
  "language": "zh",
  "response": {
    "intent": {"text":"对比两份表格并解释记录的变化","relation":"new"},
    "add": ["按稳定标识匹配记录，分别呈现新增、移除和改值的行。"],
    "scaffold": [],
    "ask": []
  }
}
```

```sh
node lib/portable-cli.js finalize --input reply.json --text
```

去掉 `--text` 可读取 `status`、`reason`、`warnings` 以及规范化后的三类建议。省略 `--input` 时，命令读取标准输入。输入格式或参数错误时退出码为 2，错误 JSON 写入 stderr。成功取得可用提示词时退出码为 0，包括原文透传。CLI 的单份 JSON 输入上限为 2 MiB。

## Node 与其他语言

用 `specializeWish` 将原话和模型回调放在一次调用内。传入的 `generate(messages, {signal})` 应返回模型正文或解析后的 JSON 对象。

```js
import { specializeWish } from './lib/portable.js'

export async function workingPrompt(wish, generate, signal) {
  const result = await specializeWish({ wish, level: 'standard' }, generate, { signal })
  return result.prompt
}
```

关闭档位会跳过模型调用。模型回调报错时，返回原文和 `reason: "generation-failed"`。主动取消会抛出取消原因。回调应把 signal 转交给模型请求，以便及时停止网络调用。需要跨进程编排时，仍可使用独立的 `prepareWish` 和 `finalizeWish`。

安装完整项目的本地 npm 包后可从 `@dsh-external/dsh-wish-specializer/portable` 导入，并可在 npm 脚本中调用 `wish-specializer`。

Python 等语言可以启动同一 CLI。以下示例校验透传，并避免经过 shell 转义用户原文。

```python
import json
import subprocess

wish = "  两份报告有何不同？\n"
result = subprocess.run(
    ["node", "lib/portable-cli.js", "finalize"],
    input=json.dumps({"wish": wish, "level": "off"}, ensure_ascii=False),
    encoding="utf-8", capture_output=True, check=True,
)
assert json.loads(result.stdout)["prompt"] == wish
```

## 每周重复核对的任务

`focus` 默认为 `general`。处理工单交班、每周合同修订核对等需要反复执行、复查结果的任务时，可以显式传入 `"focus":"recurring"`。该提示更关注比较依据、代表性样本，以及下次怎样复查。模型、问题配额和输出 JSON 格式沿用当前设置。第二阶段传入相同的 focus。

```sh
node lib/portable-cli.js prepare --wish "每周帮我核对合同金额和生效日期的改动" --focus recurring
```

DSH 用户可以在源码或完整插件包的 `presets/recurring` 下找到中英文文本，通过原有的自定义提示词入口试用。ZCode 的 `/wish` 直接用当前会话的技能，按任务判断有价值的补充。

## 跨 Agent 顾问

普通聊天可加载[顾问技能](skills/wish-advisor/SKILL.md)。ZCode 的 `/advisor` 从当前会话读目标和材料；要另一模型独立复核，可以给下面的编程接口传入独立的模型回调。DSH 仍提供宿主内的顾问工具、阶段追踪和台账。[DSH 顾问说明](https://github.com/jeagsdg/dsh-wish-specializer/blob/main/po06/ADVISOR.md)

| entry | 适用时机 | 得到什么 |
| --- | --- | --- |
| `understand` | 有两条可行路线，需要决定先做哪条 | 可行路线、适用条件与代价 |
| `improve` | 已有草稿，希望找出值得改的一处 | 具体改法及保留原样的条件，或附理由和引文的 `keep` |
| `rework` | 同一问题反复出现，下一次尝试还会重复上一次 | 可能原因、能区分原因的最小检查，以及各结果意味着什么 |
| `verify` | 想知道已声明的几项要求是否有材料支持 | 按原顺序列出 `supported`、`contradicted` 或 `unknown` 和可追溯引文 |

```js
import { consultAdvisor } from './lib/portable-advisor.js'

export async function reviewExports(reviewModel, signal) {
  return consultAdvisor({
    entry: 'verify',
    wish: '核对桌面和手机是否已完成导出验证',
    checks: [
      { id: 'desktop', text: '桌面导出文件已成功打开' },
      { id: 'mobile', text: '手机导出文件已成功打开' },
    ],
    evidence: [{ id: 'test-log', text: '桌面端导出 CSV 后在 Excel 打开成功。' }],
  }, reviewModel, { signal })
}
```

`reviewModel(messages, {signal})` 返回模型正文或解析后的对象。调用者负责按需选择模型与推理服务。返回的 `text` 可直接显示，`checks` 用于逐项读取结论。上例只有桌面记录，手机项应为 `unknown`。程序验证引文确实逐字出现在对应材料中，结论与引文是否构成充分证明仍需要判断。不要把 `status: "advised"` 当作整体通过。

从本地 npm 包导入时，可用子路径 `@dsh-external/dsh-wish-specializer/advisor`。命令行和 MCP 也支持两阶段调用：

```sh
node lib/portable-cli.js advisor-prepare --input review.json
node lib/portable-cli.js advisor-finalize --input review-with-response.json --text
```

准备阶段将原始愿望、可选草稿（`currentResult`）、证据（`evidence`）和检查项（`checks`）放入同一请求。每条证据和检查使用唯一 ID。非空草稿自动取得保留证据 ID `current-result`。核对草稿中写了什么时可引用它，核对外部事实时另附来源。把准备阶段的 `messages` 交给模型，随后在同一请求中加上 `response` 完成整理。没有必要材料时 `messages` 为空，可省去模型调用；无法取得可用报告时查看 `reason`。主动取消会抛出取消原因。请求与模型响应的绑定由两阶段调用方负责。

## MCP

在本指南所在目录执行一次 `npm ci --prefix mcp --omit=dev --ignore-scripts`。把以下命令和参数加入宿主的本地 MCP 配置。将示例路径换成本机解压后的绝对路径；Windows 的 JSON 路径也可用正斜杠。若桌面应用找不到 `node`，为 `command` 填写 Node 可执行文件的绝对路径。

```json
{
  "mcpServers": {
    "wish-specializer": {
      "command": "node",
      "args": ["/absolute/path/to/mcp/server.js"]
    }
  }
}
```

部分宿主用表单或 TOML 保存同样的 command 和 args。连接后应能看到愿望工具 `wish_prepare`、`wish_finalize` 与顾问工具 `wish_advisor_prepare`、`wish_advisor_finalize`。顾问工具返回的可读报告在 `structuredContent.text`。让 Agent 调用前者，把愿望转成优化消息，自行推理，再把相同的原话、档位、语言和模型结果交给后者。最终提示词在 `structuredContent.prompt`，只读文本的客户端也可从首个 text 内容块读取结果 JSON。请求中只需给本轮愿望。

使用 Claude Code 或 Codex CLI 时，也可以在希望使用它的环境中任选对应命令注册。先将路径替换为实际的绝对路径。

```sh
claude mcp add --scope local --transport stdio wish-specializer -- node "/absolute/path/to/mcp/server.js"
codex mcp add wish-specializer -- node "/absolute/path/to/mcp/server.js"
```

## 输入、预算与回退

- 默认档位为 `standard`，语言为 `zh`。可选 `zh`、`en`，只影响提示与补充建议的语言，原始愿望按输入保留。
- `off / light / standard / heavy` 分别最多保留 0 / 1 / 2 / 3 个问题。关闭时可省去模型调用。建议由模型生成，质量和延迟依赖调用方的模型。
- 愿望最长 20,000 个 UTF-16 代码单元。模型 JSON 文本最长 32,000，已解析对象按识别字段计数，建议输入最多 256 个数组项。模型收到的总预算提示为 3,000 token；本地另设建议正文总计 12,000 个 UTF-16 代码单元的上限，不依赖供应商的 tokenizer。
- `specialized` 表示原话后附有建议。`passthrough` 表示 `prompt` 等于原话。可通过 `reason` 分辨关闭、缺少响应、响应无效、超限、没有可用建议。对部分可用的输出，检查 `warnings` 了解忽略的条目。
- `prepareWish` 和 `finalizeWish` 对无效的调用参数抛出带 `code` 的异常。两步之间由调用方绑定同一请求；并行处理多条愿望时，随各自的模型调用保存原始参数，避免串线。
