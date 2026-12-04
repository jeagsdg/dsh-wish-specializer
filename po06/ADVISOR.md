# 顾问

顾问根据原任务、当前产物和可查证的材料给第二意见。建议可采纳、调整或保留现状。原任务和用户补充决定要求与授权。

| 入口 | 什么时候用 | 顾问应给出的结果 | 兼容 `mode` |
| --- | --- | --- | --- |
| `understand` | 关键方案还未定，取舍会改变结果 | 说清取舍，给一个可用方向和会改变选择的条件 | `develop_approach` |
| `improve` | 已有实际产物，想判断还有没有值得做的改进 | 用产物里的具体观察说明预期收益和对比方式。改动收益不足时说明保留当前的理由 | `improve_result` |
| `rework` | 同一路线重复失败或原因仍分不清 | 依据已试过的变化和观察，给一个能区分原因的检查与停止条件 | `diagnose_failure` |
| `verify` | 核对用户已经声明的验收项 | 逐项给出证据支持、反证或待核实，并列明待补材料 | `review_result` |

## DSH

在工作会话中调用 `consult_task`。新调用传 `entry` 和 `question`。旧调用仍可传上表中的 `mode`。在 PTC 中用 `await tools.consult_task({...})`。

- `understand` 说清要决定的对象、已有方案和限制。`rework` 补上最近一次尝试实际改变了什么、观察到什么。可通过 `hypothesis` 提供当前猜测。
- `improve` 通过 `currentResult`、`files` 或 `images` 提供此版本的实际材料。采纳后按同一场景比较新旧产物。只有观察到值得保留的收益才采用新版。
- `verify` 聚焦一个 `scope` 和 `focus`。源码能说明实现，运行日志和实测能说明运行结果，截图能说明画面可见的情况。缺证保持 `unverified`，有反证写 `failed`。找到证据或修复后，沿用同一范围复核；确需用户决定时交给用户。
- 有阶段依赖时用 `advisor_stage` 声明原任务中的检查项，再传 `taskId` 和 `stageId` 复核。阶段或专项通过仅覆盖已核实的对象和版本。最终交付范围用 `scope: "delivery"` 汇总所需的 `requiredReviews` 与有效证据。仍有缺口时如实报告待核事项。

工具返回结构化报告以及供工作模型参考的简短提醒。提醒优先保留关键判断、证据与下一步。详细检查项和引用可在报告中查看。DSH 使用已配置的顾问模型路由与宿主提供的只读能力。关闭顾问后，插件会撤下顾问工具并停止注入顾问工作流。

## 通用 Agent 与 ZCode

可加载 [`wish-advisor` 技能](skills/wish-advisor/SKILL.md) 的宿主直接调用该技能。ZCode 自动任务模式会在需要取舍、返工或核查时使用顾问，也可使用 `/advisor`，传入想判断的问题、原要求和材料。需要结构化输出时，可用 CLI 的 `advisor-prepare`、`advisor-finalize`，或 MCP 的 `wish_advisor_prepare`、`wish_advisor_finalize`。模型由调用方或宿主提供。

通用入口按本次提供的材料提出建议或逐项判断引文。验收范围、工具权限和最终确认仍由宿主与用户决定。DSH 的阶段、台账、版本记录和工作流注入由 DSH 插件提供。安装方式和可运行示例见[跨 Agent 使用指南](PORTABLE.md)。
