# Native 与 Webview 共享契约

本文补充 design/BUILD-PLAN.md §A.3、§A.4、§A.5、§C.5，design/contract/CONTRACT.md §3–§8，以及 spec/BACKEND-V18.md §3、§8。本文规定 native UI、webview、CLI 和 MCP 对同一 Go service 的调用边界。

## 1. 唯一数据路径

native 和 webview 都调用同一 domain service。native 不打开 SQLite 文件，webview 不访问 SQL，CLI/MCP 不绕过 service。调用链固定为：消费者 → binding adapter → domain service → aggregation/repository → Envelope。

| 消费者 | 允许调用 | 禁止行为 |
|---|---|---|
| native | Today、Workspace、ticket 读取、job status | 直接读 DB、按 entries 重算金额 |
| webview | typed IPC query、列表分页、job status | fetch 本地 SQL、重算 total/ratio/net worth |
| CLI | service query/draft/confirm、json Envelope | 任意 SQL、自己实现 dedupe |
| MCP | 注册工具对应 service、structured error | 直接写库、绕过 ConfirmationTicket |

同一 intent 的 request schema、payload schema、formula、coverage 和 error code 必须一致。只有 transport envelope 可以分别适配 MyGo、CLI 和 MCP。

## 2. 同步与异步

小型只读查询、Today、Workspace、ticket 读取和单条 draft 校验同步调用，服务端目标 3 秒内完成。CSV、图片、语音、批量导入、备份、恢复和长查询使用 job_id。创建 job 的同步响应只能确认 queued，不得假装 committed。

job 状态为 queued、running、succeeded、failed、cancelled。succeeded 才能读取结果 refs，failed 必须有 error.code，cancelled 不产生 confirmed 写入。

取消只停止尚未提交的解析或查询。commit 进入数据库事务后必须完整 commit 或 rollback。客户端超时而服务可能已提交时，必须查询 receipt/audit，不能直接重写。

## 3. 超时、重试和并发

| 操作 | 服务端目标 | 重试 |
|---|---:|---|
| Today/Workspace read | 300 ms | 仅 retryable |
| Entries page | 500 ms | 仅 storage busy |
| confirm commit | 1 s | outcome_unknown 先查 receipt |
| CSV/image/voice job | 异步 | 同 content_hash 可复用 |
| backup/restore | 异步 | 不自动重试 restore |

同一 entity 的并发写必须使用 expected_revision。revision 冲突返回 YUNSHU_REVISION_CONFLICT，不做 last-write-wins。

## 4. 格式化同源

Go 返回整数分、ISO 时间、decimal ratio 和 state。native、webview、CLI、MCP 不得重算或改变数值。

| 值 | 传输类型 | 显示规则 |
|---|---|---|
| amount_minor | int64/null | 共享 currency formatter，null 显示未知 |
| as_of/occurred_at | RFC3339 | 显示 Asia/Shanghai 日期，原始 instant 可展开 |
| ratio | decimal/null | 百分比最多两位，比较使用原值 |
| business_date | YYYY-MM-DD | 直接显示，不再做本地时区转换 |
| state | enum | 复用 error/degradation 文案 |

格式化向量由 Go fixture 驱动。native 和 webview 使用同一货币符号、负号和小数规则。新增展示形式只能新增 formatter，不能改变 service 数值。

## 5. 路由与深链

native router 是主窗口 route owner。深链包括 mygo://today、mygo://ledger、mygo://ledger/entry/led_123、mygo://review、mygo://subscriptions、mygo://goals/goal_trip 和 mygo://balance。

OnOpenURL 解析 scheme、path、query，校验后生成 route intent。Today 显示 native view，其他页面显示缓存 webview。webview 内部链接必须发 navigate(intent)，不能直接改主窗口 history。非法 route 返回 YUNSHU_INVALID_ARGUMENT，未知实体返回 YUNSHU_NOT_FOUND。

## 6. 状态保持与刷新

webview surface 创建一次，切页只隐藏，不销毁 DOM、scroll、filter、table columns、chart zoom 或 3D camera。返回同一 surface 时保留交互状态，但必须用新的 request_id 和 as_of 重新请求业务数据。未提交 draft 不被 read model 刷新覆盖。formula 变化时丢弃旧聚合缓存。coverage 从 complete 变 partial 时立即移除完整标记。

## 7. Binding 接口形状

RouteIntent 含 Path、Query、Source、RequestID、Focus。QueryOptions 含 AsOf、Currency、Timeout、RequestID。AsyncJobRef 含 JobID、State、PollAfter。MyGo、CLI 和 MCP 使用相同字段名，transport 只增加协议元数据。binding 必须保留 code、retryable、request_id。

## 8. 测试用例

| # | 输入 | 期望 |
|---:|---|---|
| 1 | native Today query | 调同一 service，返回四态 Envelope |
| 2 | webview Ledger query | typed IPC 返回同样 formula/coverage，不访问 SQL |
| 3 | ledger/entry/led_123 深链 | route owner 传 focus=led_123 |
| 4 | from>to | YUNSHU_INVALID_RANGE，UI 不切换错误页面 |
| 5 | 切到 Today 再返回 | DOM/filter/scroll 保留，重新 query 新 as_of |
| 6 | confirm 超时 | outcome_unknown，先查 receipt，不重复写 |
| 7 | partial 图表 | 缺口断线，旧 complete cache 不显示 |
| 8 | formula 改变 | 丢旧聚合缓存，重新请求 |

## 9. 现 spec 冲突

| 现 spec 说什么 | 本文说什么 | 建议 |
|---|---|---|
| BUILD-PLAN.md 说 webview 隐藏时保留 DOM | 本文补充返回时必须重新请求新 as_of | Host Switch 后接 refresh intent |
| BUILD-PLAN.md 允许 surface 缓存 | 本文禁止缓存旧 complete envelope 跨 as_of 使用 | 缓存 UI 状态，不缓存业务快照 |
| app/pages/host.go 使用占位 LoadHTML | 本文要求生产绑定加载 web frontend | shell 验收区分 placeholder 与生产 |
| design/contract 规定顶层 Envelope | web/src/mygo.ts 仍返回旧 Meta | adapter 统一转换，不让页面双读 |
| ui-contract.md 只写页面字段 | 本文补充 route、取消、超时和刷新 | 下一轮 UI 迁移复用本规则 |

## 10. 测试命令

~~~sh
go test ./app -run 'Test.*Route|Test.*Shell|Test.*WebView' -count=1
go test ./web -run 'Test.*Envelope|Test.*Service' -count=1
~~~


## 11. 共享调用验收

- native Today 和 webview Ledger 使用同一 fixture 时，formula、as_of、coverage、refs 逐字段相同。
- CLI json 和 MCP structuredContent 除协议包装外 data/error 字节等价。
- surface 只隐藏不销毁时 DOM、scroll、filter、camera 保留，但返回页面必须请求新 as_of。
- 所有消费者保留同一 error.code、retryable 和 request_id。
- route intent 不能由 webview 推导主 history。

## 12. 取消和 outcome_unknown

| 情况 | 必须行为 |
|---|---|
| 查询取消且未提交 | cancelled，不创建写审计 |
| 解析取消 | job=cancelled，已有 draft 留 pending |
| commit 尚未进入事务 | 不写 confirmed |
| commit 已进入事务 | 完整 commit 或 rollback |
| 客户端超时 | 查 receipt/audit，进入 outcome_unknown |
| 找到 receipt | 返回原 receipt，不重写 |
| 无 receipt | 人工核对，不自动重复写 |

## 13. 额外路由和状态测试

| # | 输入 | 期望 |
|---:|---|---|
| 9 | mygo://today | native Today |
| 10 | mygo://ledger/entry/led_123 | webview + focus |
| 11 | from>to | INVALID_RANGE，不切页 |
| 12 | webview 返回 | 保留 filter/scroll，刷新 as_of |
| 13 | formula 变化 | 丢聚合缓存 |
| 14 | complete→partial | 移除 complete 标记 |
| 15 | webview error | error boundary + retry |
| 16 | native error | retryable 映射重试按钮 |

## 14. 现实现差异

当前 app/pages/host.go 使用缓存 WebView 和占位 LoadHTML，当前 app/main.go 绑定 TodayService 而非 web/ SQLite-backed service。该差异说明 native shell 已有宿主能力，但生产数据接线尚未完成。

## 15. 共享不变量

- 一个 request_id 只能对应一个 intent、一个 as_of 和一个 formula。
- 页面缓存只能保存交互状态，不能跨 as_of 复用 complete 业务快照。
- native 与 webview 对同一金额的显示必须能追溯到同一 refs 集合。
- 任何 binding 版本不兼容都必须停止渲染并返回 compatibility error。



## 15. Binding 版本兼容

- binding 必须公布 contract_version，例如 backend-v18-envelope-v1。
- native 和 webview 收到不支持的 contract_version 时按 error 处理，不按旧字段猜测。
- 迁移期 adapter 可以读取旧 Meta，但只输出新 Envelope 给新消费者。
- 同一窗口不能同时让两个 surface 以不同 contract_version 更新同一资源。
- 生成的 mygo.ts 版本必须和 Go binding manifest 匹配，启动时不匹配则记录 compatibility error。

## 16. 消费者不变量

- 一个 request_id 只对应一个 intent 和一个 as_of。
- 一个 confirm request 只对应一个 idempotency_key。
- 每次刷新都获得新的 as_of，旧业务快照只作为带 stale 标记的 UI 缓存。
- webview 只能通过 navigate intent 请求 native 路由变化。
- native Today 和 webview 页面不能各自计算相同的金额。
