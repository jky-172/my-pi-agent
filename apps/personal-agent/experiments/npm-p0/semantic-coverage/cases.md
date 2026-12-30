# 58 个共识目标的逐条复核

按[完整审计数组](audit.json)的顺序编号，位置为样本 ID、原文行号和从 0 起算的共识目标序号。每条均已核对完整正文、原始提案、两份原预标和共识字段。审计数组中的 `release` 含原文及发布链接，`proposalIndex` 对应[原提案与评分](rows.json)中的零基序号，`first`、`second` 保留两份预标理由。表中仅摘录文本便于检索，省略部分链接、署名和格式。

所有原提案均与双评目标精确匹配，均无入口。下表的“疑似标注偏差”和“证据不足”只表达复核意见，未改变原标签和分母。C11 的新增接纳均为 `insufficient`。详见[验收说明](report.md)。

## 核验器漏判（43）

| # | 位置 · 目标 | 提案与共识 | 原文摘录 | 复核理由 | C10 拒因 | C11 结论与依据 |
|---:|---|---|---|---|---|---|
| 1 | G001 L6 · 0 | `behavior` | `convert named placeholders as the declared mode reads a string ending in a backslash …` | 双评和模型均标行为。串以反斜杠结尾时按声明的模式转换命名占位符，具体输入条件和解析动作都已给出。 | `no_observable_effect` | 接纳 `data_transformation` |
| 2 | G001 L8 · 2 | `behavior` | `read a form feed or vertical tab in a SET clause as whitespace (#109) (aa1b7c9)` | 双评和模型均标行为。SET 子句中的换页符或垂直制表符按空白读取，原文直接给出输入和分类结果。 | `no_observable_effect` | 接纳 `data_transformation` |
| 3 | G003 L16 · 0 | `breaking` | `this package now uses native ES modules, which means this plugin will only work with …` | 双评和模型的 breaking 有直接依据。原生 ES 模块使插件仅兼容 inquirer v9 及以上，will only work 描述当前限制。第 11 行单说迁移不足以独立证明。 | `prospective_change` | 接纳 `minimum_compatibility` |
| 4 | G007 L12 · 0 | `breaking` | `Migrate to JSON-Schema draft-06` | 双评和模型均选破坏性变更段中的迁移条目。原文明确指向 JSON Schema draft-06，新规范及不兼容范围可定位，不能仅凭第 7 行新增特性作此判断。 | `no_breaking_requirement` | 接纳 `required_migration` |
| 6 | G012 L6 · 1 | `behavior` | `user-event: include selection in TextInput change event (#1919) (e819f77)` | 双评和模型均标无名行为。修复条目明确给已有 TextInput 的 change 事件补入 selection，事件载荷可观察，字段名不能作导出。 | `no_observable_effect` | 接纳 `event_payload` |
| 8 | G017 L5 · 0 | `behavior` | `clear the id when setAttributes() gets none (6d05308), closes #370` | 双评和模型均标行为。原文给出 setAttributes() 未收到相应值时清空 id 的条件与结果，调用写法不足以另推导出。 | `no_observable_effect` | 接纳 `conditional_state` |
| 9 | G017 L6 · 1 | `behavior` | `end comments where the HTML spec does and stop rescanning unclosed ones (ccdd2c6)` | 双评和模型均标行为。注释结束位置遵循 HTML 规范，明确改变解析边界。停止重复扫描本身只能说明处理方式。 | `no_observable_effect` | 接纳 `parsing_boundary` |
| 10 | G017 L7 · 2 | `behavior` | `update the parents in exchangeChild() (421bb1f), closes #369` | 双评和模型均标行为。原文指明在 exchangeChild() 中更新父节点，操作及被改变的树关系明确，不需推断它是命名导出。 | `no_observable_effect` | 接纳 `state_transition` |
| 11 | G025 L2 · 0 | `behavior` | `fix(native): walk dependency closures only from packages the project declares by @dan…` | 双评和模型均标行为。依赖闭包遍历仅从项目声明的包开始，明确收窄输入范围。dependency 在此指遍历对象，与维护依赖版本无关。 | `maintenance_filter` | 接纳 `restricted_inputs` |
| 12 | G028 L2 · 0 | `behavior` | `Star prompt printed to stderr on first import (skipped in CI and non-TTY environments…` | 双评和模型均标行为。首次导入会自动向 stderr 输出提示并写入标记，CI 与非交互环境例外。虽在 Added 段，已有导入动作的副作用明确。 | `maintenance_filter` | 接纳 `automatic_output` |
| 13 | G037 L1 · 0 | `behavior` | `Fixed regression parsing computed methods (#807)` | 双评和模型均标行为。Fixed regression 明确修复了计算属性方法解析的回归，指出了具体操作及输入类别。 | `no_observable_effect` | 接纳 `operation_repair` |
| 14 | G039 L4 · 0 | `behavior` | `inline-prop: Apply the block attributes - by @toreis-up and @farnabaz in (803e3)` | 双评和模型均标行为。修复段说明在行内属性场景应用块属性。范围前缀只限定场景，本行也不能替第 3 行的内部构造器替换证明效果。 | `no_observable_effect` | 接纳 `presentation_repair` |
| 15 | G043 L4 · 0 | `behavior` | `fix: save to story from a CSF Factories test entry #67 (@igrlk)` | 双评和模型均标行为。fix 明确修复从特定测试条目保存到 story 的操作，test entry 是保存来源，不能按维护测试排除。 | `excluded_or_negated` | 接纳 `operation_repair` |
| 17 | G051 L2 · 0 | `behavior` | `Fix chunked encoding support` | 双评和模型均标行为。Fix chunked encoding support 明确修复分块编码支持，已点明现有能力和修复动作，与下一行新增流分开。 | `maintenance_filter` | 接纳 `capability_repair` |
| 20 | G061 L11 · 0 | `breaking` | `node.js >= 22` | 双评和模型均标 breaking。破坏性变更段直接给出 node.js >= 22，清楚限定最低运行版本，与前段依赖更新独立。 | `no_breaking_requirement` | 接纳 `runtime_floor` |
| 21 | G071 L3 · 0 | `behavior` | `input: reset outlined input bottom margin in iOS theme (1afcc00), closes #4390` | 双评和模型均标行为。iOS 主题下重设描边输入框的底部外边距，界面对象、属性和适用范围明确。 | `no_observable_effect` | 接纳 `presentation_repair` |
| 22 | G071 L4 · 1 | `behavior` | `login-screen: match outlined label backgrounds to login screen (c89cbf9), closes #436…` | 双评和模型均标行为。使描边标签的背景与登录页一致，原文给出界面属性和对齐目标，范围前缀不作导出。 | `no_observable_effect` | 接纳 `presentation_repair` |
| 23 | G071 L5 · 2 | `behavior` | `sheet: reserve toolbar space in default bottom sheets (0556ecb), closes #4370` | 双评和模型均标行为。默认底部面板为工具栏预留空间，具体布局效果明确，未推测公开符号。 | `no_observable_effect` | 接纳 `presentation_repair` |
| 25 | G073 L2 · 1 | `breaking` | `Dropped support for Internet Explorer` | 双评和模型均标 breaking。明确停止兼容 Internet Explorer，平台范围已给出，不依赖数值版本或具体导出。 | `no_breaking_requirement` | 接纳 `platform_support_ended` |
| 26 | G078 L3 · 0 | `behavior` | `#509 a7d345e Thanks @miguelg719! - Bun runs will now throw a more informed error` | 双评和模型均标行为。Bun 运行时现在会抛出信息更充分的错误，will now throw 描述本版诊断变化，未声称错误类型改变。 | `prospective_change` | 接纳 `current_diagnostic` |
| 27 | G090 L3 · 0 | `behavior` | `Accept eight new Codex 0.166 feature keys and seven earlier keys missing from the all…` | 双评和模型均标行为。该行既有新键，也明确恢复对允许列表漏掉的七个旧键的接受，后者足以证明配置校验改变。 | `no_observable_effect` | 接纳 `restored_input` |
| 28 | G094 L1 · 0 | `behavior` | `package.json: Switch from main to exports (#50) b704dff` | 双评和模型均标无名行为。package.json 中入口声明明确由 main 切到 exports，可核实包解析声明变化，未据此推断具体路径移除或不兼容。 | `no_observable_effect` | 接纳 `entry_declaration` |
| 30 | G098 L4 · 2 | `breaking` | `Exact version requirement for interfaces and plugins to avoid incompatibility issues …` | 双评和模型均标 breaking。接口及插件须匹配精确版本，原文说明以此避免旧版核心不兼容。能确认约束类型，不能补写具体版本号。 | `no_breaking_requirement` | 接纳 `version_constraint` |
| 31 | G102 L2 · 0 | `behavior` | `fix(helper): fix count issue after enable strip skip test option by @Hazyzh in` | 明确修复开启跳过测试过滤选项后的计数错误，test 是处理对象。双评和提案均只认定统计行为。 | `excluded_or_negated` | 接纳 `operation_repair` |
| 33 | G109 L3 · 1 | `behavior` | `'close' is emitted exactly once, also after an 'error'` | 原文明确 close 事件恰好触发一次，出错后也如此。双评和提案的行为判断有次数与条件支持。 | `no_observable_effect` | 接纳 `event_count` |
| 34 | G113 L6 · 0 | `breaking` | `Typescript "target" is now "es2018", which is a breaking change, but should not affec…` | 正文明确称编译目标改为 es2018 属 breaking。下一行限定受影响环境，双评未把既有 Node 要求另算一次，提案第 7 行须分开审查。 | `citation_out_of_scope` | 拒绝 `citation_out_of_scope` |
| 36 | G120 L1 · 0 | `behavior` | `no longer cache status code >= 400` | 明确不再缓存状态码大于或等于 400 的响应。双评和提案正确保留操作、阈值与行为变化。 | `no_observable_effect` | 接纳 `numeric_condition` |
| 37 | G121 L2 · 0 | `behavior` | `Fixed a build error on React Native iOS and Android from a change in the CallInvoker'…` | 明确修复 React Native 移动端的构建错误，给出调用签名变化和触发版本。双评与提案有可观察失败依据，未推断导出。 | `no_observable_effect` | 接纳 `compatibility_failure` |
| 39 | G131 L6 · 0 | `behavior` | `update the syntax for margin-trim (#1123) (7d81f79)` | Bug Fixes 中明确更新数据包提供的 margin-trim 语法。双评和提案指向具体数据变化，不能推断新旧语法细节。 | `no_observable_effect` | 接纳 `data_rule` |
| 40 | G133 L2 · 0 | `behavior` | `core: isScrolling and the lenis-scrolling class always go back to false (#575, #580)` | 原文明确滚动状态和对应类总会复位至 false。双评和提案一致，未将状态字段当作命名导出。 | `no_observable_effect` | 接纳 `state_transition` |
| 41 | G133 L3 · 1 | `behavior` | `core: lerp animations complete once within half a pixel of the target (#580)` | 原文明确动画到达目标半像素范围内就完成。双评与提案认定的终止条件有据，不涉及纯性能比较。 | `no_observable_effect` | 接纳 `completion_threshold` |
| 43 | G145 L1 · 0 | `behavior` | `The legacyFileFormat option has been added. When set to false, output will remain in …` | 同一行明确列出旧格式与新默认输出格式。will 描述设置取值的结果，双评和提案均有默认值变化依据。 | `prospective_change` | 接纳 `default_output` |
| 44 | G148 L2 · 0 | `breaking` | `- Breaking change: default generated request IDs are now UUID v4 instead of UUID v1 (…` | 原文明确标记 breaking，默认请求 ID 从 UUID v1 改为 v4。双评与提案均有具体新旧值支持。 | `no_breaking_requirement` | 接纳 `incompatible_default` |
| 45 | G153 L3 · 0 | `behavior` | `pretty.styles key validation — a misspelled style key (styles: { logLevelNmae }) now …` | 样式键拼错时开发环境告警、严格模式抛错，双评和提案均有具体条件与后果依据。异常类名不代表变更的导出。 | `unverified_change` | 接纳 `conditional_diagnostic` |
| 47 | G155 L4 · 0 | `behavior` | `Rename duplicate headers` | 明确重命名解析所得的重复表头。双评和提案均认定数据处理行为，未误解为公开接口改名。 | `no_observable_effect` | 接纳 `data_transformation` |
| 51 | G174 L1 · 0 | `breaking` | `gradient-string now needs Node.js >=10. For older versions, please keep using version…` | now needs 与 Node.js 最低版本及旧环境留在旧版的说明相互印证。双评和提案认定运行时门槛有据。 | `excluded_or_negated` | 接纳 `runtime_floor` |
| 52 | G176 L2 · 0 | `behavior` | `Scrollbar gap size issue` | Fixes 列表点明滚动条间隙尺寸问题，双评和提案可据此认定具体布局修复，未声称新的间隙尺寸。 | `no_observable_effect` | 接纳 `presentation_repair` |
| 53 | G184 L3 · 0 | `behavior` | `tailUpdate might be blocked by a PureComponent (#1448) (e44103a)` | Bug Fixes 明列更新可能被 PureComponent 阻断的故障。might 限定故障发生概率，双评和提案认定行为修复有章节与具体症状支持。 | `prospective_change` | 接纳 `intermittent_failure` |
| 54 | G184 L4 · 1 | `behavior` | `provide "hot fallback" when module.hot is not truthy (#1451) (ec3447f)` | Bug Fixes 明确在 module.hot 为假值时提供回退。双评和提案均有条件和实际处理动作支持。 | `no_observable_effect` | 接纳 `conditional_fallback` |
| 55 | G194 L6 · 0 | `behavior` | `skip adding a toJSON method to errors that already have one (#61) (5b03656)` | 已含 toJSON 的错误对象跳过添加该方法，具体条件与动作明确。双评与提案只认定行为，未推断方法是包导出。 | `no_observable_effect` | 接纳 `conditional_skip` |
| 56 | G196 L7 · 2 | `behavior` | `pass the path params to the location path callback as strings (bfc0f66)` | 明确路径参数以字符串传给回调。双评和提案所指的可观察数据类型有依据，回调未被当作命名导出。 | `no_observable_effect` | 接纳 `data_transformation` |
| 57 | G197 L4 · 0 | `behavior` | `Print an extraction signature only when no hazard is found in applying it; otherwise …` | 明确无风险才打印签名，否则把风险列为问题。双评与提案有可核实的条件分支和两种输出支持。 | `no_observable_effect` | 接纳 `conditional_output` |
| 58 | G198 L3 · 0 | `behavior` | `Clean up socket in case of a bad Proxy - #98` | 代理异常时清理套接字的条件和资源释放动作都明确。双评与提案的行为判断成立，未据此推断公开接口。 | `no_observable_effect` | 接纳 `conditional_state` |

## 疑似标注偏差（5）

| # | 位置 · 目标 | 提案与共识 | 原文摘录 | 复核理由 | C10 拒因 | C11 结论与依据 |
|---:|---|---|---|---|---|---|
| 18 | G053 L6 · 0 | `behavior` | `config: add openapiGeneratorIgnoreList to the config schema (#1292) (db7d393), closes…` | 双评理由均把新增配置字段解释为补漏，模型也报行为。条目只写将该键加入配置模式，修复标题本身不能证明旧键已存在或既有校验错误，疑似将纯新增计为修复。 | `no_observable_effect` | 拒绝 `no_observable_effect` |
| 24 | G073 L1 · 0 | `behavior` | `Reworked to remove use of cached (potentially stale) style values. Fixes #404` | 双评把避免采用过期样式计为行为，模型也报行为。原文只说重构并停止使用可能过期的缓存值，未明确既有渲染问题或修复效果，疑似将内部改造计作可见变化。 | `no_observable_effect` | 拒绝 `no_observable_effect` |
| 42 | G137 L1 · 0 | `behavior` | `Swapped long polling with Mutation Events as a fall back strategy.` | 双评与提案把回退机制从长轮询改为事件当成外部行为变化。原文只描述实现替换，按原口径缺少可观察结果，应复核排除。 | `no_observable_effect` | 拒绝 `no_observable_effect` |
| 46 | G154 L7 · 0 | `behavior` | `build declarations against the React 18 peer floor` | 双评和提案从声明文件的构建基线推断使用方兼容性修复。正文仅说明按既有 React 18 下限构建，未说明具体外部影响，按原口径应复核排除。 | `maintenance_filter` | 拒绝 `maintenance_filter` |
| 48 | G160 L3 · 0 | `behavior` | `Use node16 moduleResolution for strict imports (#528 by @ahocevar)` | 双评与提案将模块解析配置调整认作外部行为修复。原文仅给出 node16 设置及严格导入用途，没有说明使用方失败或输出变化，按构建排除口径待复核。 | `no_observable_effect` | 拒绝 `no_observable_effect` |

## 证据不足（10）

| # | 位置 · 目标 | 提案与共识 | 原文摘录 | 复核理由 | C10 拒因 | C11 结论与依据 |
|---:|---|---|---|---|---|---|
| 5 | G012 L5 · 0 | `behavior waitFor` | `cleanup of waitFor timers when an error occurs during onTimeout printout (#1918) (366…` | 超时打印出错时清理计时器的行为有据。双评和模型都给出 waitFor，但原文仅用它修饰 timers，无法确认是上游公开函数。 | `no_observable_effect` | 拒绝 `no_observable_effect` |
| 7 | G014 L3 · 0 | `behavior` | `#66 ab782e1 Thanks @drwpow! - Improve accuracy with more accurate name calculation` | 双评和模型采纳名称计算准确性变化。原文仅称更准确，未说明哪类名称、什么条件或可辨认的计算结果改变，缺少可核对的具体效果。 | `no_observable_effect` | 拒绝 `no_observable_effect` |
| 16 | G046 L4 · 0 | `behavior` | `Custom action varags invocation (#312)` | 双评把 varags 理解为可变参数，模型报行为。修复段只有自定义动作调用的名词短语，未明确参数处理或调用结果，拼写也有歧义。 | `no_observable_effect` | 拒绝 `no_observable_effect` |
| 19 | G055 L3 · 0 | `behavior LegacyESLint` | `fix: incorrect LegacyESLint type (#65)` | 双评和模型均给出 LegacyESLint。原文点名修正错误类型，但未表明该类型是否公开导出。类型名称和反引号不足以单独证实公开身份。 | `unbound_behavior_subject` | 拒绝 `unbound_behavior_subject` |
| 29 | G098 L3 · 1 | `behavior` | `Parsed emails should not include port numbers` | 双评和模型均报行为。should not include 指向邮件解析结果应排除端口，但仅凭该措辞难区分预期规则与本版已实施的修复。 | `no_observable_effect` | 拒绝 `no_observable_effect` |
| 32 | G106 L3 · 0 | `breaking` | `Changed browser to es modules (@guillemcordoba in #20)` | 浏览器版本切换到 ES 模块有据。双评与提案判为 breaking，原文未说明旧加载方式是否停用或兼容要求是否收紧。 | `no_breaking_requirement` | 拒绝 `no_breaking_requirement` |
| 35 | G116 L3 · 0 | `removal` | `removed deprecated prop types` | 已移除弃用的 prop types，但可能指内部属性校验声明。双评和提案判为 removal，原文未确认公开属性或用户功能被移除。 | `no_public_removal` | 拒绝 `no_public_removal` |
| 38 | G122 L3 · 0 | `breaking` | `Add vite in peerDepedency and improve config server context type - by @subframe7536 (…` | 两评和提案将拼写异常的 peerDepedency 理解为强制对等依赖。正文未明示是否必需或不兼容，不能据此确认 breaking。 | `no_breaking_requirement` | 拒绝 `no_breaking_requirement` |
| 49 | G164 L3 · 0 | `behavior` | `4e08184: Options should be optional (wrong annotation)` | Patch Changes 指出选项的标注有误，并用 should 描述期望可选。两评和提案理解为已修复，正文未明确交付状态或原先必填。 | `no_observable_effect` | 拒绝 `no_observable_effect` |
| 50 | G169 L1 · 0 | `behavior` | `Opener shouldn't panic. If the corresponding tools for the platform can't be found, a…` | 两评和提案将工具缺失时提示并避免崩溃视为已交付。原文仅用 should 表达期望，缺少已生效或已修复的明确陈述。 | `no_observable_effect` | 拒绝 `no_observable_effect` |
