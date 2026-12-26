# 云枢 v18 语义 Token 与 Icon Registry

版本：v18.0
任务：T-yunshu-v18-01-tokens
状态：可施工基线

## 1. 使用范围

本文件是 native Today 与 webview React 视图共用的视觉语义基线。
业务数据、SQLite 记录和 Go 领域模型只保存稳定语义键。
渲染端可以选择本地手绘 SVG、Lucide、simple-icons 或 native 矢量路径，但不能把渲染库名称写入业务数据。
视觉 token 的名字、值、状态文案和降级顺序以本文件为准。
任何新图标先登记语义键，再登记端侧映射。

## 2. 灰阶与表面

| Token | Light | Dark | 用途 |
| --- | --- | --- | --- |
| surface.canvas | #FFFFFF | #252525 | 页面主表面 |
| surface.raised | #FFFFFF | #333333 | popover、对话框 |
| surface.subtle | #F7F8FA | #1C1D20 | Today 副栏与弱层级 |
| surface.muted | #F6F6F6 | #444444 | hover、空态底 |
| ink.strong | #252525 | #FAFAFA | 标题、金额、主文字 |
| ink.default | #3F3F46 | #E4E4E7 | 正文 |
| ink.muted | #71717A | #A1A1AA | 辅助说明、未选中 |
| ink.subtle | #A1A1AA | #71717A | 占位、禁用 |
| line.default | #EBEBEB | rgba(255,255,255,.10) | 组件边框 |
| line.hairline | #E5E5E5 | rgba(255,255,255,.14) | 分栏、列表分隔 |
| line.focus | #0A84FF | #0A84FF | 键盘焦点与当前选择 |

灰阶色度为零。大面积区域不使用语义色，不使用渐变。系统级 popover、通知 HUD 和 Quick Look 浮层允许可选毛玻璃，开启 reduced-transparency 时必须回退为 surface.raised。正文、Today 主指标、表格和图表容器保持不透明。
边框优先于阴影，阴影只允许用于 dialog 与 popover。

## 3. 发丝线与系统蓝

color.system-blue 固定为 #0A84FF，只用于焦点环、选中指示、主操作和图表单项强调。
Webview 的分隔线是 1px CSS border，native 的分隔线是一个设备像素。
在 2x 屏幕上 native 仍以一个物理像素绘制，不能把发丝线放大成 2px。
默认图标描边为 1.5px，线帽与线连接均为 round，填充为 none。
选中图标可以使用系统蓝，未选中图标使用 ink.muted。
一个视图同时出现的语义色不超过三种，颜色必须伴随文字或形状。

## 4. 语义色

| Token | Light | Dark | 意义 |
| --- | --- | --- | --- |
| state.positive | #16A34A | #4ADE80 | 已确认、下降、节省 |
| state.negative | #DC2626 | #F87171 | 错误、异常、超支 |
| state.warning | #D97706 | #FBBF24 | 待确认、过期、缺口 |
| state.info | ink.muted | ink.muted | 非交互说明、未来、进行中；交互焦点统一使用 color.system-blue |
| state.neutral | #71717A | #A1A1AA | 无记录、未评估 |
| state.positive-bg | #F0FDF4 | #052E16 | 仅用于小徽章底 |
| state.negative-bg | #FEF2F2 | #450A0A | 仅用于小徽章底 |
| state.warning-bg | #FFFBEB | #451A03 | 仅用于小徽章底 |

语义色单块面积不超过 120×32pt。颜色不能独立承载结论。
支出与收入可以用数字和方向图标表达，不能用整行背景表达。

## 5. 图表序列

WebView 账页的主题映射如下。数据层不读取颜色，纸面斜纹、数值和文字共同表达含义。原生视图的基础序列保留在下表。

| WebView | 浅色 | 深色 |
| --- | --- | --- |
| `--series-1` / `--series-2` / `--series-3` | #26483c / #546b69 / #73867e | #b8ddcd / #a2c2b8 / #7d9994 |
| `--series-4` / `--series-5` | #24654f / #91571f | #acedd0 / #f0c28a |
| `--chart-1` 至 `--chart-5` | #24654f / #355c77 / #91571f / #63557e / #9d4653 | #8bd6b3 / #a0c6e2 / #f0c28a / #c5b6ec / #f5a8ae |

原生基础图表默认使用灰阶序列，只有当前项或警示项使用强调色。

| 序列 | 值 | 用途 |
| --- | --- | --- |
| chart.1 | #3F3F46 | 主系列 |
| chart.2 | #71717A | 次系列 |
| chart.3 | #A1A1AA | 第三系列 |
| chart.4 | #0A84FF | 当前项、选中项 |
| chart.5 | #16A34A | 正向差值 |
| chart.6 | #DC2626 | 负向差值 |
| chart.7 | #D97706 | 警示差值 |
| chart.8 | #0EA5E9 | 预算或同期参考线 |

缺失日期使用断线或短虚线，未来日期使用虚框，不补零点。
Sparkline 无坐标轴，线宽 1.5px，末点直径 3px。

## 6. 排版、间距与圆角

| 用途 | 规格 |
| --- | --- |
| 页面标题 | 24px / 600 / line-height 1.25 |
| 区块标题 | 16px / 500 / line-height 1.5 |
| 正文 | 14px / 400 / line-height 1.5 |
| 辅助文字 | 12px / 400 / line-height 1.5 |
| 主金额 | 30px / 600 / tabular-nums |
| Today 主指标 | 30px / 600 / tabular-nums |
| 表格金额 | 14px / 400 / tabular-nums / right |

字重只用 400、500、600。金额和日期必须启用 tabular-nums。
基础间距为 4px，常用间距为 8/12/16/24/32/48px。
列表行高为 38px，标准表格行高为 44px，工具栏高为 44px。
圆角 token 为 radius.sm=6px、radius.md=8px、radius.lg=10px、radius.xl=14px。
超过 14px 的圆角只允许用于全圆角徽章或系统控件。

## 7. 动效时长

| Token | 时长 | 使用 |
| --- | --- | --- |
| motion.instant | 100ms | reduced-motion 下的淡切 |
| motion.press | 80ms | 按钮按下反馈 |
| motion.standard | 140ms | 数字交叉淡入、焦点变化 |
| motion.expand | 180ms | 行内展开和队列收起 |
| motion.progress | 260ms | 环形进度真实变化 |
| motion.reveal | 300ms | partial 补全为 complete |
| motion.undo | 4000ms | 可撤销提示停留 |

动效只表达真实状态变化。prefers-reduced-motion 或 native 减弱动态设置开启时，使用 motion.instant，取消位移、弹跳和自动旋转。

## 8. Native 与 Webview 映射

| 语义 | Webview | Native |
| --- | --- | --- |
| surface.* | CSS custom properties in style.css | ui.Theme 表面色 |
| line.hairline | border: 1px solid | 单物理像素 StrokePath |
| color.system-blue | #0A84FF / ring token | theme.Accent，固定校准为 #0A84FF |
| 16px 图标 | 本地手绘字形、Lucide 或商标 SVG | 本地单色矢量路径 |
| 20px 图标 | 同一语义键，光学尺寸放大 | 同一语义键，光学尺寸放大 |
| font.tabular | font-variant-numeric: tabular-nums | native 数字字体等宽选项 |
| motion.* | CSS transition duration | painter 状态过渡时长 |

Webview 使用 web/src/lib/icon-semantics.ts，native 使用 app/icon_semantics.go。
两端只交换 brand.baidu、status.partial、cat.food 这类语义键，不交换 React 组件名或 SF Symbol 私有名称。
两端的颜色、描边、尺寸和状态文案必须从本文件对照实现。

## 9. 四态颜色与文案

| 状态 | 形状 | 颜色 | 默认短文案 | 文案约束 |
| --- | --- | --- | --- | --- |
| complete | 细勾圆 | state.positive 或系统蓝 | 数据完整 | 说明统计范围已覆盖，不能写“保证正确” |
| empty | 虚线空圆 | state.neutral | 暂无记录 | 说明下一步可做什么，不制造错误警报 |
| partial | 半实半虚圆 | state.warning | 部分数据 | 必须指出缺口或未同步来源，不能显示伪精确结论 |
| error | 细线三角感叹号 | state.negative | 导入失败 或 读取失败 | 保留可重试动作与可读错误原因 |

状态图标必须同时显示短文案或可访问名称。
complete 在正常页面可以静默，empty/partial/error 需要显式出现。
状态变化的辅助播报使用 aria-live=polite，不能抢占用户当前朗读。

## 10. Icon Semantic Registry

### 10.1 稳定 key

品牌 key 使用 brand.<brand-key>，未知品牌使用 brand.unknown。
状态 key 使用 status.complete、status.empty、status.partial、status.error。
分类 key 使用 cat.housing、cat.food、cat.transport、cat.subscription、cat.cloud、cat.software、cat.shopping、cat.health、cat.family、cat.other、cat.uncategorized。目标分类使用独立的 goal_cat.housing、goal_cat.vehicle、goal_cat.travel、goal_cat.education、goal_cat.other 命名空间。
来源 key 使用 source.csv、source.bank、source.wallet、source.manual、source.import、source.unknown。
动作 key 使用 action.search、action.refresh、action.csv_import、action.csv_export、action.classify、action.confirm、action.retry、action.close、action.more、action.add、action.undo。

### 10.2 三类图标降级链

详情与编辑器的品牌图标按 本地 simple-icons SVG → 确定性首字母 → 分类 Lucide → 未分类 Lucide 降级。
首字母只取已识别品牌登记的 initial，未知商户不从用户输入中拼接任意图形。
列表场景按商户关键词、日常分类、一级分类、默认票据匹配。手绘组件沿用 Lucide 的属性与注册表接口，装饰图不参与读屏和交互。
状态图标按 语义 Lucide → neutral 状态 Lucide + 文案降级，不以 emoji 代替。

### 10.3 无障碍与安全规则

与商户名相邻的品牌图标设为装饰性 aria-hidden，外层整行负责朗读商户、分类、金额和日期。
独立品牌按钮必须提供完整 aria-label 和 title，例如“百度”。
状态图标必须提供完整描述，例如“状态：部分数据，百度网盘尚未同步”。
分类选择器必须提供中文名称和选中状态。
禁止 emoji 作为品牌、状态或分类图标。
禁止外链 SVG、外部图标字体、CDN 图标 URL 和运行时联网取图。
所有图标必须来自构建产物内的本地组件或本地矢量路径。

## 11. 施工验收

百度应解析到 brand.baidu 的 simple-icons 层。
腾讯云应解析到 brand.tencent-cloud 的首字母层，因为现有 simple-icons 库没有该品牌登记。
未知商户应根据 categoryId 解析到分类 Lucide，缺少分类时解析到 uncategorized。
status.complete、status.partial 和 status.error 必须各自返回不同的语义图标与状态文案。
任何失败都不能返回外链 URL 或 emoji 字符。
旧版 BrandIcon 的 merchant、categoryId、size、match 和 className 参数保持兼容。

## 12. 变更规则

新增语义键先更新本文件，再更新 web registry 与 native 映射。
删除语义键前必须保留一个版本周期的兼容别名。
改变颜色、文案、降级层级或无障碍标签属于视觉契约变更，需要同步更新两端和静态检查。
业务代码不得直接从 simple-icons 或 lucide-react 推导业务状态。
本文件不定义 Go 服务字段，不替代 data envelope 或四态业务契约。

## 13. 示例与维护检查

示例一：商户名为百度网盘，识别结果是 brand.baidu，输出本地 simple-icons 图形、百度名称和装饰性图标标记。
示例二：商户名为腾讯云，识别结果是 brand.tencent-cloud，输出登记首字“腾”，并保留腾讯云的无障碍名称。
示例三：商户名为未登记商户且分类为 cat.food，输出 food 分类 Lucide 与“未知商户，餐饮分类”的标签。
示例四：未知商户没有分类，输出 uncategorized Lucide 与“未知商户”的标签。
示例五：状态为 partial，输出 warning 颜色、半实半虚语义图形和“部分数据”文案。
示例六：状态为 error，输出 negative 颜色、错误语义图形和可重试提示。

提交前检查 token 文档行数至少为 140 行。
提交前检查 registry 中没有 emoji 字符，没有外链图标 URL，没有运行时网络请求。
提交前检查 native 与 webview 的状态 key 集合一致。
提交前检查 BrandIcon 的旧调用点仍能只传 merchant 和 categoryId。
提交前检查 aria-label、title 和装饰性 aria-hidden 的职责没有混用。
提交前检查降级输出仍为确定性结果，同一输入在明暗主题下不会改变层级。
提交前检查状态文案与四态契约一致，partial 不得伪装 complete。
提交前检查所有尺寸都落在 16px 或 20px 光学规格附近。
提交前检查动作语义不携带业务数据，也不携带供应商实现名称。
提交前检查文档更新与 web registry、native 映射在同一提交内完成。
