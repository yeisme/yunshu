# 安全说明（Security Policy）

## 安全模型概览（Security Model Overview）

云枢（yunshu）围绕数据主权与最小权限原则构建，核心安全边界如下：

1. **本地优先存储与可验证备份 / 审计链**
   - 主账本保存在本机单文件 SQLite 数据库中，无需联网或注册即可完整使用。
   - 账本内置仅追加 SHA-256 哈希链（`audit_events` 不可变触发器与 `VerifyAuditChain` 校验）及已确认账目禁删保护。
   - 备份与恢复过程执行独立隔离校验、SHA-256 完整性校验和与清单核验（包含 `audit_head_hash` 与核心表行数），拒绝损坏或被篡改的备份包。

2. **可选同步服务端端到端加密（E2EE）**
   - 连接自托管同步服务端 `yunshud` 时，采用客户端零知识加密模型：客户端通过 Argon2id 派生密钥并结合 `AES-256-GCM` 完成数据密钥封装与同步载荷加密。
   - 会话令牌与密钥材料由操作系统钥匙串机制托管（macOS Keychain / Windows DPAPI）。
   - 同步服务端仅存储不透明密文与同步游标，无法读取明文账本内容。

3. **MCP / Agent 三级权限与人工确认隔离**
   - `cmd/yunshu-mcp` 默认仅通过本机 stdio 提供服务，不暴露公网监听端点。
   - 工具实行读（`R`）、草稿（`D`）、确认（`C`）三级权限分离：
     - `R` 级仅允许只读查询，并默认隐藏商户备注、票据图像、账户尾号等敏感字段；
     - `D` 级仅生成待确认草稿，并强制校验幂等键（`idempotency_key`）；
     - `C` 级落地操作必须携带绑定具体动作、对象与版本（`expected_revision`）的一次性人工确认令牌（`confirmation_token`），外部 Agent 无自动确认权限。

## 负责任披露（Responsible Disclosure）

如果您在云枢的代码、加密实现、同步协议或 MCP 权限边界中发现安全漏洞，请**勿**在公开 Issue、Discussion 或 Pull Request 中披露技术细节。

请通过 GitHub Security Advisories 私密提交报告：

- **提交通道**：<https://github.com/yeisme/yunshu/security/advisories/new>

提交报告时建议附带：
- 受影响的模块或文件路径；
- 漏洞成因说明与最小复现步骤；
- 潜在安全影响评估（如未授权写入、密文泄露或权限绕过）；
- 如有可行的修复思路或补丁建议，欢迎一并说明。
