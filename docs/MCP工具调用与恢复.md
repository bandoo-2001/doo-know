# MCP 工具调用与恢复

内置 MCP 服务提供 OAuth 和 API Key 两种连接方式。客户端从初始化说明和 `tools/list` 读取当前契约。已有连接默认继续使用完整目录，已有的 `search`、`fetch`、业务工具和回执接口保持可用。

## 给 AI 选择合适的工具目录

到「设置 → MCP 连接 → 权限设置 → AI 工具目录」选择模式，保存 MCP 配置，然后让客户端重新连接或刷新工具列表。设置对这台实例的两种连接方式一起生效，无须更换地址。若一个客户端做日常查询，另一个客户端需要发布或导入，建议选「按授权范围展示」。

| 模式 | 适用场景 | 客户端会发现什么 |
| --- | --- | --- |
| 日常精简 `core` | 问笔记、快速记录、任务跟进和查询博客 | 通过当前动作权限筛选后，最多 22 项常用工具，保留参数契约和操作提示，省略可选的输出结构说明 |
| 按授权范围展示 `granted` | 不同客户端权限不同，需要专业工具 | 按工具声明的必需权限和附加权限筛选，保留完整输入及输出说明 |
| 完整目录 `full` | 已有集成、开发调试、兼容旧客户端 | 所有工具，保留原有顺序和分页方式 |

目录只决定客户端能发现哪些工具。即使隐藏了工具，持有旧目录的客户端仍可按原授权请求它。要限制访问，请修改实际权限或撤销凭据。目录、笔记、成员、传输会话等对象范围在每次业务调用时核对。切换模式或权限后从第一页重新发现工具，不能混用不同目录的游标。

所有模式都在服务端验证结果，`structuredContent` 与文本内容保持一致。依赖客户端侧输出校验的集成应选择 `granted` 或 `full`。参见 [MCP 工具规范](https://modelcontextprotocol.io/specification/2025-11-25/server/tools)。

## 找资料与读取

| 需求 | 调用方式 |
| --- | --- |
| 按问题定位原文 | `search_notes` 用简报模式 → `read_note` 读命中行附近，长文才先看目录 |
| 浏览目录 | `list_notes` 用简报模式获取文件位置和 ID。需要编辑模式与哈希时用完整结果或 `get_note_info` |
| 研究／引用对象 | `search` → 将其签名 `id` 原样交给 `fetch` |

### 用小页和摘要减少上下文

如果已知可读范围，普通只读检索可以直接开始。范围不清、权限变更或准备写入时调用 `get_mcp_context`。先向 `search_notes` 传以下参数。

```json
{"query":"项目会议记录","detail":"brief","limit":5}
```

每个结果只保留 `noteId`、标题、相对路径、可用的引用链接、返回的片段数及首段摘要和行号。片段数指这一篇在当前结果中带回的片段数，不等于原文全部命中次数。降级原因、索引状态和续页游标仍保留。若某个命中位于第 42 行，使用实际返回的笔记 ID 调用 `read_note` 即可核对上下文。

```json
{"noteId":"<本次命中的 noteId>","range":{"startLine":37,"endLine":47},"maxBytes":2048}
```

`list_notes` 也接受 `detail:"brief"`，返回 `items[].id`、标题、路径、大小及可用的文档类型和发布状态。两个工具的简报结果均带 `data.detail="brief"`。省略 `detail` 或使用 `full` 返回原有完整结构。编辑前重新核对所需版本，不能从简报推断缺失字段。需要更新证据时选 `freshness:"strict"`，不要把索引摘要当成最新原文。

`fetch.id` 不是笔记 `noteId`，不能互换；签名对象绑定版本、授权及 15 分钟有效期。失效后重新搜索，不猜 URL。检索要检查 `degraded`／`reasons`；向量未配置的文本降级不能当成语义检索完成或严格最新结果。

`read_note({noteId})` 默认读取 8 KiB／100 行，返回 `ready` 或 `accepted`。`accepted` 时按操作标识查询 `operation_status`，建议间隔至少 1 秒；接受任务不等于完成。读取成功后，正文页位于 `data.data`，附带 snapshotId、版本、哈希与范围。

需要下一页时显式使用 nextCursor。列表／搜索保持原目录、查询、过滤和 limit；游标过期后从第一页重开。读取 cursor 不与 snapshotId／range 混用，不自动翻完所有页。行号从 1 开始且包含终点；字节偏移从 0 开始、终点排他，按原始 UTF-8 字节而非 JavaScript 字符位置。

## 写入与结果确认

1. 读取并保留当前正文和版本；每次新操作生成一次 requestId，它不同于 JSON-RPC 消息 id。
2. 普通小笔记用 `create_note`／`update_note`，整篇最多 32 KiB UTF-8。局部修改用 `patch_note`，绑定读取得到的 snapshotId、expectedModifiedAt、expectedContentHash，最多 20 项、旧文本与插入合计 32 KiB。
3. `replace_text` 需要唯一旧文本；重复匹配时读取更准确的上下文，或使用正确字节范围与 expectedRangeHash，不自动替换全部匹配。
4. 接受后台任务后查询终态。未知写入结果保留原 requestId 与原参数，用 `operation_status` 或原请求重试；不能换 ID 再写一次。
5. 明确 VERSION_CONFLICT 时先读取最新正文、合并草稿，再用新 requestId 发起新操作。`currentModifiedAt` 是核对提示，不能直接换上新版本覆盖他人修改。

`operation_status` 的 operationId 与 requestId 必须且只能提供一个。`cancel_operation` 仅请求提交前取消；committing 后不能宣称回滚，需查询终态。`archive_note` 使用可恢复流程，不永久删除。

## agent 可读错误

MCP 结构化错误位于 `error`，同时提供相同内容的文本结果；SDK 在发现工具后也能正常接收错误。成功结果的严格验证保持不变。参数和默认值以当前连接发现的输入契约为准。

安全错误字段包括 code、message、retryable、requestId，以及可选 requiredScope、currentModifiedAt、最多 8 条字段 issues 和 recovery。不会回传正文、未知参数值或任意后端 details。

| 情况 | agent 的下一步 |
| --- | --- |
| RESPONSE_TOO_LARGE | 笔记搜索或列表改用 `detail:"brief"`、更小的 limit，并去掉旧游标重新查询 |
| INVALID_INPUT | 根据 issues 的字段路径与安全提示修正输入 |
| INSUFFICIENT_SCOPE／FORBIDDEN | 核对 requiredScope、授权目录与插件只读配置，交主人确认，不自动扩权 |
| OPERATION_OUTCOME_UNKNOWN | 按 recovery 查询原 requestId，保留草稿和原请求 |
| 笔记 VERSION_CONFLICT | 读取新正文、合并后以新 ID 发起新操作 |
| 博客 VERSION_CONFLICT | `get_blog_status` 核对最新发布／原稿状态及操作意图，发布前检查新正文，再用新 ID 发起操作 |
| 游标／快照失效 | 使用原 noteId／查询显式重开，丢弃失效游标 |
| 读取频率／并发超限 | 停止新增并发，根据恢复提示等待，不密集重试 |

公开博客仍需用户明确要求、插件允许、独立 blog:publish 及读写授权。`get_blog_status` 核对源与发布版本后才能 `publish_blog_post`；`unpublish_blog_post` 显式撤下。状态／发布收据省略的元数据在 omittedMetadata 中声明，不能把省略字段当成空值覆盖。

## 如何复核开销

「调用记录」新增成功结果的结构化 JSON 字节数。旧记录和失败调用可能没有此项。记录中不增加参数、正文或返回值。这里的大小不包括兼容文本副本、JSON-RPC 外壳或客户端生成的提示。

在项目根目录运行 `node_modules/.bin/vitest run tests/mcp-efficiency.test.ts --reporter=verbose` 可复核以下样本。目录按所有页的 JSON 字节相加，业务响应同时计算文本与结构化内容。两种口径不等于计费 Token 或实际账单。

| 只读笔记连接 | 工具数 | 页数 | 目录字节 |
| --- | ---: | ---: | ---: |
| 优化前完整目录 | 142 | 7 | 414,644 |
| 新版完整目录 | 142 | 7 | 416,841 |
| 按授权范围展示 | 33 | 2 | 96,732 |
| 日常精简 | 12 | 1 | 8,534 |

使用 10 篇模拟笔记，每篇 3 个命中片段。含分页游标的 `search_notes` 结果由 37,742 字节缩至 8,160 字节。含签名游标的 `list_notes` 结果约由 6,888 字节缩至 3,086 字节。真实效果取决于授权、标题、路径、摘要、客户端是否缓存工具和如何传入模型。新版完整目录增加了简报参数与对应的输出定义，沿用完整目录不会自动获得精简目录的降幅。

## 历史接入记录（2026-10-26，仅作当时的排查依据）

2026-10-26 实际连接的只读尝试在 SSE 探测层返回 429，未到达业务工具。SSH 核对的 Mini 正式宿主 rc.49 为 API1.0.0，官方 MCP1.0.3 当前 disabled；不能把需要 API1.1 的新插件直接装入该宿主。外部入口的429与本机插件停用是两项独立观察，不能仅凭工具列表认定远端身份或因果。

本轮不自动启用正式插件、调整授权、更新宿主或改真实资料。后续需先发布／更新兼容宿主，再更新插件并刷新客户端工具发现；外部连接可用性必须单独实测。旧独立 doo-know-bridge 项目未修改，后台 QA timer 维持停用。
