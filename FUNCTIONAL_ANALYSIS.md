# 自动填简历 Chrome 扩展 — 原子级功能分析报告

> 版本: v1.0.0 | 分析日期: 2025-01 | 分析深度: 原子级（逐函数/逐模块）

---

## 一、系统总览

### 1.1 产品定位

"自动填简历"是一款基于 Chrome Manifest V3 的浏览器扩展，核心能力是通过 AI 大模型自动识别企业招聘官网的简历表单字段，并从用户上传的简历中提取信息一键填充，将传统 30 分钟的手动投递缩短至 3 分钟。

### 1.2 技术架构

| 层级 | 文件 | 职责 |
|------|------|------|
| 后台服务层 | `background.js` | Service Worker，消息路由、AI 请求代理（规避 CORS）、全局状态管理 |
| 内容脚本层 | `content.js` + `content.css` | 注入目标网页，表单检测、悬浮 UI 渲染、AI 驱动填写引擎 |
| 弹窗设置层 | `popup.html` + `popup.js` + `popup.css` | 扩展图标弹窗，设置管理（API Key/Base URL/模型/悬浮按钮模式） |
| 共享 API 层 | `api.js` | AI API 封装（**实际未被使用，属于死代码**） |
| 配置层 | `manifest.json` | 扩展声明、权限、资源注册 |

### 1.3 数据流

```
用户上传简历 → chrome.storage.local → content.js 读取
           ↓
打开招聘页面 → content.js 检测表单字段 → 构建字段描述
           ↓
点击"一键填写" → content.js 构建 AI Prompt（简历+字段描述+历史记忆）
           ↓
chrome.runtime.sendMessage → background.js 代理 AI 请求 → resonance.fun API
           ↓
AI 返回填写指令 JSON → content.js 解析 → 模糊匹配字段 → 逐个填写
           ↓
填写结果 → 更新 smartMemory → 用户人工复核
```

---

## 二、模块原子级功能分析

### 2.1 manifest.json — 扩展声明

| 原子功能 | 详情 |
|----------|------|
| 权限声明 | `storage`（本地存储）、`activeTab`（当前标签页）、`scripting`（脚本注入）、`tabs`（标签查询） |
| 主机权限 | `<all_urls>` — 允许在所有网站运行内容脚本 |
| 内容脚本注入 | 匹配 `<all_urls>`，注入 `content.js` + `content.css`，时机为 `document_idle` |
| 后台服务 | `background.js` 作为 Service Worker |
| 弹窗页面 | `popup.html` 绑定扩展图标点击 |
| 图标资源 | 16/48/128 三尺寸 PNG |
| Web 可访问资源 | `icons/*` 对所有 URL 可访问 |

---

### 2.2 background.js — 后台服务层（117行）

#### 2.2.1 默认配置（L7-L12）

```javascript
DEFAULT_SETTINGS = { floatMode: 'smart', apiKey: '', apiBase: '', model: '' }
```

- 三种悬浮按钮模式：`smart`（智能识别）、`always`（常驻）、`hidden`（隐藏）
- API 配置项均为空字符串，运行时 fallback 到硬编码值

#### 2.2.2 安装/更新钩子（L15-L26）

| 原子行为 | 说明 |
|----------|------|
| 首次安装写入默认设置 | `chrome.storage.local.set({ settings: DEFAULT_SETTINGS })` |
| 默认登录状态 | `loggedIn: true` — 本地模式默认已登录，无实际鉴权逻辑 |

#### 2.2.3 消息处理器（L29-L82）

| 消息类型 | 处理逻辑 | 异步 |
|----------|----------|------|
| `GET_RESUME_DATA` | 从 storage 读取 resumes/currentResumeId/settings/smartMemory，返回当前简历 | ✅ |
| `SAVE_SMART_MEMORY` | 读取现有 smartMemory → `Object.assign` 合并新数据 → 写回 | ✅ |
| `AI_REQUEST` | 调用 `handleAIRequest` 代理 AI 请求 | ✅ |
| `UPDATE_SETTINGS` | 读取现有 settings → `Object.assign` 合并 → 写回 | ✅ |

#### 2.2.4 AI 请求代理（L85-L117）

| 原子步骤 | 详情 |
|----------|------|
| 读取用户配置 | 从 storage 读取 settings |
| Fallback 配置 | apiKey → 硬编码 `sk-HZNs...`，apiBase → `https://resonance.fun/v1`，model → `MiniMax-M2.7` |
| 发起请求 | POST `{apiBase}/chat/completions`，Bearer Token 认证 |
| 请求体 | `{ model, messages, temperature (default 0.7), max_tokens (default 4096) }` |
| 响应解析 | 提取 `data.choices[0].message.content` |
| 错误处理 | 网络错误 → "网络请求失败"，HTTP 错误 → "API {status}: {body}" |

---

### 2.3 popup.js — 弹窗逻辑层（91行）

#### 2.3.1 DOM 绑定（L7-L15）

绑定 7 个 DOM 元素：floatMode 下拉、apiKey/apiBase/model 输入框、保存/清除按钮、状态文本、简历状态。

#### 2.3.2 loadData()（L24-L54）

| 原子步骤 | 详情 |
|----------|------|
| 读取 storage | `['settings', 'resumes', 'currentResumeId']` |
| 回填设置 | floatMode/apiKey/apiBase/model 回显到表单 |
| 简历状态显示 | 无简历 → 灰色提示；有简历 → 绿色显示数量+当前简历名 |
| 底部状态 | "就绪" / "加载失败: {error}" |

#### 2.3.3 保存设置（L57-L68）

| 原子步骤 | 详情 |
|----------|------|
| 收集表单数据 | `{ floatMode, apiKey, apiBase, model }` |
| 写入 storage | `chrome.storage.local.set({ settings })` |
| 通知内容脚本 | 调用 `notifyAllContentScripts()` |

#### 2.3.4 清除数据（L71-L76）

- 二次确认 → `chrome.storage.local.clear()` → 重新加载界面

#### 2.3.5 通知所有内容脚本（L79-L88）

- `chrome.tabs.query({})` 遍历所有标签页
- 过滤 `tab.url?.startsWith('http')` 的标签
- 发送 `{ type: 'SETTINGS_UPDATED' }` 消息

---

### 2.4 content.js — 核心引擎层（1747行）

这是系统最核心、最复杂的模块，包含 40+ 个函数。

#### 2.4.1 全局配置与状态（L1-L25）

| 状态字段 | 类型 | 说明 |
|----------|------|------|
| `resume` | Object/null | 当前选中的简历对象 |
| `settings` | Object | 用户设置 |
| `smartMemory` | Object | 智能记忆数据（字段名→值映射） |
| `floatMode` | string | 悬浮按钮显示模式 |
| `isPanelOpen` | boolean | 面板是否展开 |
| `isDragging` | boolean | 是否正在拖拽 |
| `isFilling` | boolean | 是否正在执行填写 |
| `dragOffset` | {x,y} | 拖拽偏移量 |

#### 2.4.2 工具函数（L27-L49）

| 函数 | 功能 |
|------|------|
| `$(sel, ctx)` | querySelector 简写 |
| `$$(sel, ctx)` | querySelectorAll 简写，返回数组 |
| `toast(msg, type)` | 页面右上角 Toast 通知，3.5s 自动消失 |
| `debounce(fn, ms)` | 防抖函数，默认 300ms |
| `sleep(ms)` | Promise 包装的延时 |

#### 2.4.3 存储交互（L52-L64）

`getStorageData()` — 从 chrome.storage.local 读取 resumes/currentResumeId/settings/smartMemory，返回 `{ resume, settings, smartMemory }`。

#### 2.4.4 AI 调用（L67-L81）

`callAI(messages, opts)` — 通过 `chrome.runtime.sendMessage` 发送 `AI_REQUEST` 到 background.js 代理，避免 Content Script 的 CORS 限制。

#### 2.4.5 表单字段检测子系统（L83-L219）

##### FIELD_PATTERNS 字段模式表（L85-L109）

定义 19 种字段类型的关键词匹配模式：

| 字段类型 | 关键词示例 |
|----------|-----------|
| `name` | 姓名, name, full name |
| `phone` | 手机, phone, mobile, tel |
| `email` | 邮箱, email, e-mail |
| `gender` | 性别, gender, sex |
| `birthDate` | 出生, birth, birthday |
| `idCard` | 身份证, 证件号 |
| `education` | 学历, education, degree |
| `school` | 学校, university, college |
| `major` | 专业, major |
| `gradYear` | 毕业, graduation |
| `workYears` | 工作年限, work experience |
| `company` | 公司, company, employer |
| `position` | 职位, position, job title |
| `salary` | 薪资, salary |
| `city` | 城市, city, location |
| `政治面貌` | 政治面貌, 党员 |
| `婚姻状况` | 婚姻, married, marital |
| `民族` | 民族, ethnicity |
| `籍贯` | 籍贯, native, hometown |
| `身高` / `体重` / `健康状况` / `紧急联系人` | 对应中英文关键词 |

##### detectFieldType(input)（L112-L139）

检测优先级链：
1. 祖先 `data-form-field-i18n-name` 属性（字节跳动等自定义组件）
2. `data-form-field-id` 属性
3. 标准属性组合：label + placeholder + name + id + aria-label

##### matchFieldPattern(text)（L141-L149）

遍历 FIELD_PATTERNS，对 text 做 includes 匹配，返回第一个命中的字段类型。

##### findLabelFor(input)（L152-L170）

查找 label 文本的三级策略：
1. `label[for="inputId"]` 关联
2. 向上遍历父元素找 `<label>` 标签
3. `aria-labelledby` 引用

##### findFormInputs()（L173-L219）

两阶段收集：
- A. 从 `[data-form-field-i18n-name]` 包装器提取内部 input
- B. 标准表单元素（排除 hidden/submit/button/reset/file/checkbox/搜索框/下拉搜索内部 input）

过滤条件：非 disabled、非 readOnly、非 display:none/visibility:hidden、非 search 类型、`detectFieldType` 返回非 null。

#### 2.4.6 UI 交互子系统

##### 悬浮按钮拖拽 makeDraggable(el)（L222-L244）

mousedown → 记录偏移 → mousemove 实时更新位置 → mouseup 结束。

##### 面板拖拽 makePanelDraggable(panel)（L247-L280）

通过 header 区域拖拽，排除关闭按钮点击，**展开状态禁止拖拽**。

##### 面板调整大小 makePanelResizable(panel)（L283-L322）

右下角 resize handle，最小尺寸 280×200，**展开状态禁止调整**。

##### 渲染悬浮按钮 renderFloatButton()（L325-L337）

创建固定定位的 💼 按钮，绑定拖拽+点击切换面板。

##### 渲染主面板 renderPanel()（L340-L438）

面板 HTML 结构：
- Header（标题+关闭按钮）
- Progress 进度条（spinner + 文本）
- Body：简历下拉选择 / 文件上传 / 简历预览编辑区 / 保存+AI解析按钮 / 专岗美化选项（公司名+职位名+复选框）
- Footer：一键填写按钮
- Resize handle

事件绑定：关闭、开始填写、保存简历、AI解析、文件上传、简历编辑脏标记、简历切换。

#### 2.4.7 简历管理子系统

##### panelUploadFile(e)（L441-L465）

| 原子步骤 | 详情 |
|----------|------|
| 读取文件 | `file.text()` 读取文本内容 |
| 生成 ID | `'resume_' + Date.now()` |
| 存储 | 写入 `resumes[id]`，设置 `currentResumeId` |
| UI 更新 | 选中当前简历、填充预览区、启用按钮 |

##### panelSaveResume()（L468-L490）

- 无选中 ID → 创建新简历（名称为"手动编辑简历_日期"）
- 有选中 ID → 更新内容
- 写入 storage，启用按钮

##### panelParseResume()（L493-L549）

| 原子步骤 | 详情 |
|----------|------|
| AI 调用 | system prompt 定义结构化 JSON 输出格式（含 name/phone/email/gender/birthDate/education/workExperience/projectExperience/skills/awards/languages/selfEvaluation） |
| 响应清洗 | 去除 ```json 代码块标记 |
| JSON 解析 | `JSON.parse(cleaned)` |
| 存储 | 将 parsed 对象存入 `resumes[id].parsed` |

##### refreshPanelResumes()（L552-L582）

重新加载简历列表到下拉框，优先选中 currentResumeId，否则选最后一个。

#### 2.4.8 AI 填写引擎子系统

##### preprocessBeforeFill()（L776-L801）

三阶段预处理：
1. `expandAllCollapsedSections()` — 展开所有折叠区域
2. `clickAllAddButtons()` — 点击所有"添加"类按钮
3. `collectCustomDropdowns()` — 打开所有自定义下拉框

##### expandAllCollapsedSections()（L661-L694）

- 查找含"添加/新增/展开/显示更多/collapse/expand/toggle/add more/show more"文本的可点击元素
- 查找 `[data-form-field-i18n-name]` 中位于折叠容器内的字段
- 批量点击所有找到的切换按钮

##### clickAllAddButtons()（L697-L732）

- 查找含"添加/新增/增加/展开/plus/add/clone"文本或类名的按钮
- 优先点击文字含"添加"的，再点击其他

##### collectCustomDropdowns()（L736-L773）

收集两类自定义下拉：
- 字节/飞书风格：`.ud__select__selector` 内的 input
- 通用自定义下拉：`[class*="select"][class*="trigger"]` 等

##### collectFormDescription()（L804-L907）

收集页面所有表单字段的元数据（name/i18nName/fieldId/selector/tag/type/placeholder/element），为 AI 提供完整的字段描述。

含 Radio 去重（同 name 只记一组）和 Checkbox 去重逻辑。

##### buildSelector(el, wrapper)（L910-L940）

构建元素的唯一 CSS 选择器路径：
1. 优先 `data-form-field-id`
2. 元素 id
3. 向上遍历构建 `tag.class:nth-child(n)` 路径（最多5层）

##### preprocessResume(text)（L943-L969）

将简历纯文本按标题行分段：
- 识别标题：工作经历/项目经历/教育背景等中文标题、公司名（含"有限公司/集团/科技/企业"）、日期行
- 输出：`--- 第N段：标题 ---\n内容` 格式

##### startAutoFill()（L1091-L1223）

**核心填写流程（7步）：**

| 步骤 | 详情 |
|------|------|
| 0. 专岗美化（可选） | 若勾选美化且填写了公司+职位 → 调用 `beautifyResume()` |
| 1. 预处理 | 展开折叠+点击添加+打开下拉 |
| 2. 收集字段 | `collectFormDescription()` |
| 3. 构建 Prompt | 简历内容（结构化分段）+ 历史记忆 + 字段描述列表 + 填写规则 |
| 4. AI 调用 | temperature=0.3, max_tokens=8192 |
| 5. 解析响应 | `parseAIFillResponse()` 提取 JSON |
| 6. 执行填写 | `fillFromAI()` 模糊匹配+逐字段填写 |
| 7. 更新记忆 | 非空填写值存入 smartMemory |

##### fillFromAI(fieldMap)（L994-L1061）

对 AI 返回的每个字段名：
- 在 `collectFormDescription()` 结果中做模糊匹配
- 评分机制：完全匹配 100、标准化后相等 80、i18nName 包含 75、包含关系 60、关键词交叉 ≤50
- 阈值 ≥30 分则执行填写

##### normalizeFieldName(name)（L1064-L1088）

去除所有已知字段关键词（姓名/手机/邮箱/性别/出生/学历/学校/专业/公司/职位/城市/薪资/政治面貌/婚姻/民族/籍贯/身高/体重/健康/紧急联系人）后的标准化文本。

##### fillInput(el, value)（L1226-L1323）

逐类型填写策略：
1. 自定义下拉框 → `fillCustomDropdown()`
2. `<select>` → 匹配 option 文本/值 → 设置 selectedIndex
3. date/datetime-local → `fillDatePicker()`
4. 日期类文本字段 → 格式化后直接设值
5. Radio → 遍历同组 radio，匹配 label/value
6. Checkbox → 布尔值判断
7. 普通 input/textarea → focus → 清空 → 设值 → 派发 input/change/blur 事件

##### fillCustomDropdown(inputEl, value)（L1326-L1444）

| 原子步骤 | 详情 |
|----------|------|
| 1. 打开下拉 | focus + click + 等待 600ms |
| 2. 查找下拉容器 | 多选择器策略（ud__select__options / [class*="options"] / [role="listbox"] / ul） |
| 3. 如找不到 | 扩大到 body 级搜索 |
| 4. 查找选项 | [class*="option"] / [role="option"] / [class*="item"] / li |
| 5. 模糊匹配 | 完全匹配 100 / 包含 70 / 关键词+Levenshtein 距离 ≤2 → ≤60 |
| 6. 选中 | scrollIntoView → click → Enter → closeDropdown |

##### fillDatePicker(inputEl, value)（L1504-L1549）

| 原子步骤 | 详情 |
|----------|------|
| 标准化日期 | 年→-，月→去除，.→- |
| 点击打开 | focus + click + 600ms |
| 查找面板 | `findDatePickerPanel()` |
| 调整年份 | `ensureYear()` — 先尝试年份下拉，再尝试左右箭头 |
| 选择月份 | `selectMonth()` — 匹配"XX月"文本 |
| 确认 | `clickConfirmButton()` — 查找确定/确认/OK/Confirm 按钮 |

##### levenshtein(a, b)（L1489-L1501）

标准编辑距离算法，用于下拉选项模糊匹配。

#### 2.4.9 页面监控子系统

##### formObserver（L1721-L1730）

MutationObserver 监听 document.body 的 childList+subtree 变化，500ms 防抖后：
- smart 模式下重新检测表单字段
- 有字段 → 显示悬浮按钮，无字段 → 隐藏

##### 消息监听（L1733-L1737）

接收 popup 发来的 `RESUME_UPDATED` 或 `SETTINGS_UPDATED` → 重新加载面板数据。

##### init()（L1740-L1747）

加载简历到面板 → 启动 DOM 变化观察器。

---

### 2.5 api.js — 共享 API 封装（39行）

独立的 `callAI(messages, opts)` 函数，直接 fetch 调用 resonance.fun API。

**关键发现：此文件在 manifest.json 中未被引用，任何地方均未 import/require，属于完全的死代码。**

---

### 2.6 popup.html + popup.css — 弹窗界面

#### 界面元素清单

| 元素 | 类型 | 功能 |
|------|------|------|
| Header | 展示 | Logo + 标题 "自动填简历" + 版本号 v1.0 |
| 悬浮按钮模式 | select | 智能识别/常驻显示/隐藏 |
| API Key | password input | 可选，覆盖默认 API Key |
| API Base URL | text input | 覆盖默认 Base URL |
| 模型名称 | text input | 覆盖默认模型 |
| 保存设置 | button | 写入 storage + 通知内容脚本 |
| 清除全部数据 | button | 二次确认后清空 storage |
| 简历状态 | 展示区 | 简历数量 + 当前简历名 |
| About | 展示 | 版本信息 + 官网链接 |
| Footer | 展示 | 状态文本（就绪/保存成功/错误） |

---

### 2.7 content.css — 注入样式（232行）

| 组件 | 样式特征 |
|------|----------|
| 悬浮按钮 | 56px 圆形、紫色渐变、阴影、hover 放大、拖拽态 |
| 面板 | 380px 宽、14px 圆角、slideUp 动画、可拖拽/可调整大小 |
| 面板 Header | 紫色渐变、cursor:move、排除关闭按钮 |
| 进度条 | 蓝色背景、旋转 spinner、显示/隐藏动画 |
| 字段高亮 | 紫色轮廓（识别中）、绿色轮廓（已填写） |
| Toast | 固定右上角、颜色区分 success/error/info、slideIn 动画 |
| 表单元素 | 统一样式、focus 紫色边框+阴影 |

**z-index 分层：** Toast 1000000 > 悬浮按钮 999999 > 面板 999998

---

## 三、功能 Bug 清单

### BUG-01: API Key 硬编码泄露（严重）

- **位置**: `background.js:88`, `content.js:11`, `api.js:7`
- **描述**: API Key `sk-HZNsBMfmhaVLQCqkV7beAcZXfrk9167c33rcz3KZdcUCETA6` 硬编码在源码中，三处重复
- **影响**: 源码公开后 API Key 泄露，可被恶意调用产生费用
- **严重级别**: 🔴 Critical

### BUG-02: PDF/DOCX 文件上传无法正确读取（严重）

- **位置**: `content.js:445` — `file.text()`
- **描述**: `file.text()` 仅能读取纯文本文件（.txt/.md），对 PDF 和 DOCX 等二进制格式返回乱码
- **影响**: README 承诺支持 PDF/Word/TXT，但实际仅 TXT/MD 可用，核心功能缺失
- **严重级别**: 🔴 Critical

### BUG-03: api.js 为死代码

- **位置**: `api.js` 整个文件
- **描述**: manifest.json 未引用，无任何文件 import/require 此模块
- **影响**: 代码冗余，且 API_CONFIG 与 content.js/background.js 中的配置可能不同步
- **严重级别**: 🟡 Medium

### BUG-04: normalizeFieldName 函数逻辑错误

- **位置**: `content.js:1064-1088`
- **描述**: 该函数设计为"标准化字段名以便比较"，但实际上它把所有已知字段关键词全部 replace 为空字符串。这意味着：
  - "姓名" → 标准化后变成 "" 空字符串
  - "手机号码" → 标准化后变成 "号码"
  - 两个完全不同的字段可能标准化后都变成空字符串，导致错误匹配
- **影响**: 字段匹配可能出现严重的误匹配，填错字段
- **严重级别**: 🔴 Critical

### BUG-05: FIELD_PATTERNS 使用中文键名不一致

- **位置**: `content.js:101-108`
- **描述**: `政治面貌`、`婚姻状况`、`民族`、`籍贯`、`身高`、`体重`、`健康状况`、`紧急联系人` 使用中文作为对象键，而前面的字段（name/phone/email 等）使用英文键名
- **影响**: detectFieldType 返回中文字段类型时，后续 fillInput 中的 fieldType 比较可能不匹配（L1266-L1268 只检查英文键名 birthDate/gradYear/workYears）
- **严重级别**: 🟡 Medium

### BUG-06: 简历切换 getStorageData 返回结构不匹配

- **位置**: `content.js:427-437`
- **描述**: 简历 select change 事件中调用 `getStorageData()`，该函数返回 `{ resume, settings, smartMemory }`，但代码尝试访问 `data.resumes`（不存在的属性）
- **影响**: 简历切换功能完全失效
- **严重级别**: 🔴 Critical

### BUG-07: 面板拖拽在展开状态被禁止

- **位置**: `content.js:257` — `if (panel.classList.contains('visible')) return;`
- **描述**: 面板只有在 `visible` 状态（展开）时才可见，但拖拽逻辑在 visible 时直接 return，导致用户永远无法拖拽面板
- **影响**: 面板拖拽功能完全失效
- **严重级别**: 🟠 High

### BUG-08: 面板调整大小在展开状态被禁止

- **位置**: `content.js:292` — 同上逻辑
- **描述**: 与 BUG-07 相同的问题，resize 也在 visible 状态被禁止
- **影响**: 面板 resize 功能完全失效
- **严重级别**: 🟠 High

### BUG-09: 悬浮按钮拖拽后仍触发 click

- **位置**: `content.js:333-336`
- **描述**: `isDragging` 在 mouseup 时立即设为 false，但 click 事件在 mouseup 之后触发，此时 `isDragging` 已经是 false，`if (gState.isDragging) return;` 判断无效
- **影响**: 拖拽悬浮按钮后会意外打开/关闭面板
- **严重级别**: 🟡 Medium

### BUG-10: expandAllCollapsedSections 盲目点击按钮

- **位置**: `content.js:661-694`
- **描述**: 该函数匹配所有含"展开/添加/显示更多"文本的按钮并批量点击，可能误触发：
  - 表单提交按钮
  - 页面导航按钮
  - 删除/取消按钮
  - 第三方组件按钮
- **影响**: 可能导致页面状态异常、数据丢失、意外提交
- **严重级别**: 🟠 High

### BUG-11: clickAllAddButtons 同样危险

- **位置**: `content.js:697-732`
- **描述**: 与 BUG-10 类似，盲目点击所有匹配"添加/plus/add"的按钮
- **影响**: 可能创建大量空白条目，干扰页面状态
- **严重级别**: 🟠 High

### BUG-12: smartMemory 无限增长

- **位置**: `background.js:52-59`, `content.js:1204-1212`
- **描述**: smartMemory 只有 `Object.assign` 合并操作，没有清理/过期/容量限制机制
- **影响**: 长期使用后 storage 数据膨胀，可能触及 chrome.storage.local 的 10MB 限制
- **严重级别**: 🟡 Medium

### BUG-13: safeClick 函数定义但未使用

- **位置**: `content.js:1467-1486`
- **描述**: 定义了 `safeClick` 函数但无任何调用
- **影响**: 死代码
- **严重级别**: 🟢 Low

### BUG-14: 多重 document-level mousemove/mouseup 监听器冲突

- **位置**: `content.js:231-243`, `content.js:265-279`, `content.js:305-321`
- **描述**: 悬浮按钮拖拽、面板拖拽、面板 resize 三套逻辑都在 document 级别注册 mousemove 和 mouseup 事件，共用 `gState.isDragging`，可能互相干扰
- **影响**: 同时触发多个拖拽逻辑
- **严重级别**: 🟡 Medium

### BUG-15: closeDropdown 逻辑错误

- **位置**: `content.js:1447-1464`
- **描述**: 检查 `style.display !== 'none'` 来判断下拉是否仍然打开，但 wrapper（如 .ud__select）本身不会 display:none，它是通过内部元素控制展开状态
- **影响**: 可能错误点击页面空白处，影响填写流程
- **严重级别**: 🟡 Medium

### BUG-16: AI 请求无重试机制

- **位置**: `content.js:1186-1189`
- **描述**: AI 请求失败直接 throw，无自动重试
- **影响**: 网络波动时用户需手动重新触发
- **严重级别**: 🟢 Low

### BUG-17: loggedIn 状态无实际作用

- **位置**: `background.js:21-25`
- **描述**: 安装时设置 `loggedIn: true`，但无任何代码检查此状态
- **影响**: 冗余逻辑，暗示曾计划但未实现的登录功能
- **严重级别**: 🟢 Low

### BUG-18: fillInput 强制修改元素 style

- **位置**: `content.js:1232-1233`
- **描述**: `el.style.display = ''` 和 `el.style.visibility = ''` 直接修改目标页面元素样式，可能破坏页面布局
- **影响**: 某些本应隐藏的元素被强制显示
- **严重级别**: 🟡 Medium

---

## 四、业务逻辑问题

### LOGIC-01: 简历解析结果未被填写流程使用

- **描述**: `panelParseResume()` 将 AI 解析的结构化 JSON 存入 `resumes[id].parsed`，但 `startAutoFill()` 完全不读取 parsed 数据，而是重新将简历原文发给 AI 分析
- **影响**: 用户点了"AI 解析"后期望更准确的填写，但实际上解析结果被浪费，填写仍基于原文，解析功能名存实亡
- **建议**: 填写流程应优先使用 parsed 结构化数据

### LOGIC-02: 专岗美化后简历未持久化

- **描述**: 美化后的简历只写入 textarea 预览区（L1110），未存回 storage，刷新页面或切换标签后丢失
- **影响**: 用户投递多个岗位时，每次都需要重新美化

### LOGIC-03: 悬浮按钮 smart 模式的判断标准过于严格

- **描述**: `findFormInputs()` 的过滤条件要求 `detectFieldType` 返回非 null，即字段必须命中 FIELD_PATTERNS 中的某个模式
- **影响**: 许多非标准命名的表单字段（如"期望行业"、"到岗时间"、"证书"等）不会被识别，smart 模式可能不显示按钮
- **建议**: smart 模式应检测页面是否存在足够数量的表单元素（不限于已知模式）

### LOGIC-04: 填写匹配阈值 30 分过低

- **描述**: `fillFromAI()` 中匹配分数 ≥30 即执行填写
- **影响**: 关键词交叉匹配最低可到 10 分左右（1个词命中/5个词），30 分阈值下仍可能匹配到完全无关的字段
- **建议**: 提高阈值到 50 以上，或增加二次确认

### LOGIC-05: 预处理阶段盲目展开和点击的副作用

- **描述**: `preprocessBeforeFill()` 先展开折叠区域再点击添加按钮，每次填写都会执行
- **影响**:
  - 重复填写时会重复添加条目（工作经历越来越多）
  - 展开可能导致用户已经填好的区域被干扰
  - 某些"添加"按钮触发弹窗/对话框
- **建议**: 应先检测当前状态，仅在必要时展开/添加

### LOGIC-06: AI Prompt 未区分填写阶段

- **描述**: 每次填写都发送完整的简历+所有字段描述给 AI，即使部分字段已经填好
- **影响**: Token 浪费、增加延迟、可能覆盖用户已手动填写的内容
- **建议**: 应过滤已有值的字段，只对空字段请求 AI

### LOGIC-07: 文件上传不校验文件大小

- **描述**: 无文件大小限制检查
- **影响**: 用户上传超大文件时可能导致 storage 超限或内存溢出

### LOGIC-08: 多份简历管理缺乏删除功能

- **描述**: 只能上传和切换简历，无法删除单份简历
- **影响**: 简历越积越多，用户无法清理旧简历（只能"清除全部数据"）

---

## 五、功能设计不合理处

### DESIGN-01: Popup 与 Content Panel 功能割裂

- **描述**: 设置在 Popup 管理，简历在 Content Panel 管理，用户需要在两个界面之间切换
- **建议**: 统一到一个界面，或在 Content Panel 增加快捷设置入口

### DESIGN-02: 缺乏填写前预览/确认

- **描述**: 点击"一键填写"后直接开始，用户无法预览 AI 计划填写的内容
- **建议**: 增加预览步骤，显示"字段→值"映射表，用户确认/修改后再执行

### DESIGN-03: 无填写历史/撤销机制

- **描述**: 填写后无法一键撤销回到原始状态
- **建议**: 填写前保存页面表单快照，提供"撤销填写"功能

### DESIGN-04: 无填写进度明细

- **描述**: 进度显示仅有文字描述（"正在分析页面…"），无详细的字段填写进度
- **建议**: 显示逐字段填写状态（✅已填/⚠未匹配/❌失败）

### DESIGN-05: AI 调用无流式响应

- **描述**: 等待 AI 完整响应后才开始填写，长时间白屏等待
- **建议**: 使用 SSE/streaming 实时显示 AI 分析进度

### DESIGN-06: 缺乏网站适配层

- **描述**: 对字节跳动等特定网站的适配散落在通用代码中（.ud__select 等），无结构化的网站适配机制
- **建议**: 设计网站适配插件机制，每个网站一个适配器

### DESIGN-07: 简历编辑体验差

- **描述**: 简历编辑只有一个 textarea，无富文本编辑、无格式预览
- **建议**: 提供 Markdown 预览或简历分段编辑器

### DESIGN-08: 无数据导出/备份

- **描述**: 简历和设置数据仅存于 chrome.storage.local，无法导出
- **建议**: 提供 JSON 导出/导入功能

### DESIGN-09: 错误提示不够友好

- **描述**: 错误信息直接显示技术细节（如"API 429: rate limit exceeded"）
- **建议**: 转换为用户友好的提示（如"AI 请求过于频繁，请稍后再试"）

### DESIGN-10: 无使用统计/反馈

- **描述**: 无法统计填写成功率、匹配准确率等数据
- **建议**: 增加本地统计面板，帮助用户了解工具效果

---

## 六、优化方向

### 6.1 核心功能优化

1. **接入 PDF/DOCX 解析库**: 使用 pdf.js / mammoth.js 支持真正的文件解析
2. **利用 parsed 结构化数据**: 填写时优先使用 AI 解析后的结构化 JSON
3. **智能字段匹配重构**: 替换 normalizeFieldName 为基于语义相似度的匹配
4. **增量填写**: 只对空白字段请求 AI 填写
5. **网站适配器架构**: 为主流招聘网站（BOSS直聘/拉勾/猎聘/字节跳动等）提供专属适配器

### 6.2 安全性优化

1. **API Key 加密存储**: 不在源码中硬编码，使用加密方式存储用户配置的 Key
2. **输入验证**: 对所有用户输入进行 XSS 防护
3. **权限最小化**: `<all_urls>` 改为仅匹配已知招聘网站域名

### 6.3 用户体验优化

1. **填写预览确认**: 执行前展示字段映射，用户可修改
2. **一键撤销**: 保存填写前快照
3. **流式 AI 响应**: 减少等待感
4. **简历模板**: 提供常见格式模板
5. **多语言支持**: 英文简历/海外招聘网站

### 6.4 架构优化

1. **清理死代码**: 删除 api.js、safeClick、loggedIn 等
2. **模块化拆分**: content.js 1747 行过长，应拆分为 form-detector / ui-manager / fill-engine / ai-service 等模块
3. **TypeScript 重构**: 增加类型安全
4. **单元测试**: 为核心匹配逻辑添加测试
5. **错误监控**: 接入 Sentry 等错误收集服务
