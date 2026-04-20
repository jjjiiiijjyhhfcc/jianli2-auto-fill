# 自动填简历 Chrome 扩展 — 原子级产品需求文档 (PRD)

> 版本: v1.0.0 | 文档日期: 2025-01 | 文档类型: 原子级 PRD（基于现有代码逆向工程）

---

## 1. 产品概述

### 1.1 产品名称
自动填简历 — 智能简历填写助手

### 1.2 产品形态
Chrome 浏览器扩展（Manifest V3）

### 1.3 一句话描述
AI 自动识别企业招聘官网的简历表单，一键填充，将 30 分钟投递时间缩短至 3 分钟。

### 1.4 目标用户
- 正在求职的应届生和社招候选人
- 需要在多个企业官网重复填写简历的求职者
- 希望针对不同岗位定制简历的求职者

### 1.5 核心价值主张
| 维度 | 传统方式 | 使用本产品 |
|------|----------|-----------|
| 单次投递耗时 | 20-30 分钟 | 2-3 分钟 |
| 重复劳动 | 每个网站重新填写 | 一份简历多次复用 |
| 简历定制化 | 需手动修改 | AI 专岗美化 |
| 历史数据 | 每次从头开始 | 智能记忆越用越准 |

### 1.6 竞品定位
自研产品，官网 https://www.qiuzhifangzhou.com/ （求职方舟）

---

## 2. 功能架构

### 2.1 功能模块全景图

```
自动填简历
├── M1: 扩展管理模块
│   ├── F1.1: 扩展安装/更新初始化
│   ├── F1.2: 全局设置管理
│   └── F1.3: 数据清除
│
├── M2: 简历管理模块
│   ├── F2.1: 简历文件上传
│   ├── F2.2: 简历内容编辑
│   ├── F2.3: 简历 AI 解析
│   ├── F2.4: 多简历版本管理
│   └── F2.5: 简历专岗美化
│
├── M3: 表单检测模块
│   ├── F3.1: 字段类型识别
│   ├── F3.2: 标签文本提取
│   ├── F3.3: 自定义组件识别
│   ├── F3.4: 表单字段收集
│   └── F3.5: 页面变化监听
│
├── M4: AI 填写引擎模块
│   ├── F4.1: 页面预处理（展开/添加）
│   ├── F4.2: 字段描述构建
│   ├── F4.3: 简历文本预处理
│   ├── F4.4: AI Prompt 构建与调用
│   ├── F4.5: AI 响应解析
│   ├── F4.6: 字段模糊匹配
│   └── F4.7: 逐字段填写执行
│
├── M5: 智能记忆模块
│   ├── F5.1: 填写数据记忆
│   └── F5.2: 历史数据复用
│
├── M6: UI 交互模块
│   ├── F6.1: 悬浮按钮渲染
│   ├── F6.2: 悬浮按钮拖拽
│   ├── F6.3: 主面板渲染
│   ├── F6.4: 面板显示/隐藏
│   ├── F6.5: 面板拖拽
│   ├── F6.6: 面板调整大小
│   ├── F6.7: 进度提示
│   └── F6.8: Toast 通知
│
└── M7: 通信模块
    ├── F7.1: Content ↔ Background 消息通信
    ├── F7.2: Popup → Content 设置同步
    └── F7.3: AI 请求代理（CORS 规避）
```

---

## 3. 原子级功能需求规格

### M1: 扩展管理模块

#### F1.1 扩展安装/更新初始化

| 属性 | 描述 |
|------|------|
| **触发条件** | 扩展首次安装或更新时 |
| **前置条件** | 无 |
| **原子行为** | |
| A1 | 检查 `chrome.storage.local` 中是否存在 `settings` 键 |
| A2 | 若不存在，写入默认设置 `{ floatMode: 'smart', apiKey: '', apiBase: '', model: '' }` |
| A3 | 检查 `loggedIn` 键，若不存在写入 `loggedIn: true` |
| **后置条件** | storage 中存在有效的 settings 和 loggedIn |
| **异常处理** | storage 写入失败时静默（无错误处理） |
| **当前问题** | A3 的 loggedIn 状态无任何消费方，属于冗余逻辑 |

#### F1.2 全局设置管理

| 属性 | 描述 |
|------|------|
| **触发条件** | 用户在 Popup 中修改设置并点击"保存设置" |
| **输入参数** | |
| P1 | `floatMode`: 'smart' / 'always' / 'hidden' — 悬浮按钮显示方式 |
| P2 | `apiKey`: string — 自定义 API Key（可选） |
| P3 | `apiBase`: string — 自定义 API Base URL（可选） |
| P4 | `model`: string — 自定义模型名称（可选） |
| **原子行为** | |
| A1 | 收集表单中的 4 个设置值，对字符串值执行 trim() |
| A2 | 写入 `chrome.storage.local.set({ settings })` |
| A3 | 查询所有标签页 `chrome.tabs.query({})` |
| A4 | 过滤 URL 以 'http' 开头的标签页 |
| A5 | 向每个标签发送 `{ type: 'SETTINGS_UPDATED' }` 消息 |
| A6 | 底部状态栏显示"设置已保存" |
| **后置条件** | 所有内容脚本重新加载设置 |
| **异常处理** | 单个标签通知失败静默忽略（.catch(() => {})） |

#### F1.3 数据清除

| 属性 | 描述 |
|------|------|
| **触发条件** | 用户点击"清除全部数据" |
| **原子行为** | |
| A1 | 弹出 `confirm` 对话框："确定要清除所有简历和设置数据吗？此操作不可恢复。" |
| A2 | 用户确认 → `chrome.storage.local.clear()` 清空所有数据 |
| A3 | 重新执行 `loadData()` 刷新界面 |
| A4 | 状态栏显示"已清除全部数据" |
| **当前问题** | 清除后不会通知内容脚本，已打开页面的悬浮面板数据可能过时 |

---

### M2: 简历管理模块

#### F2.1 简历文件上传

| 属性 | 描述 |
|------|------|
| **触发条件** | 用户在悬浮面板选择文件上传 |
| **接受格式** | `.pdf, .docx, .doc, .txt, .md`（HTML accept 属性声明） |
| **原子行为** | |
| A1 | 监听 `<input type="file">` 的 change 事件 |
| A2 | 获取 `file.text()` 读取文件内容为纯文本 |
| A3 | 生成唯一 ID: `'resume_' + Date.now()` |
| A4 | 读取现有 resumes 对象 |
| A5 | 创建简历记录: `{ name: file.name, content: text, createdAt: ISO日期 }` |
| A6 | 写入 storage: `{ resumes, currentResumeId: id }` |
| A7 | 更新全局状态 `gState.resume` |
| A8 | 更新下拉选择器选中值 |
| A9 | 填充简历预览 textarea |
| A10 | 启用"一键填写"和"AI 解析"按钮 |
| A11 | Toast 提示"简历上传成功" |
| **异常处理** | 任何错误 → Toast "上传失败: {error}" |
| **严重缺陷** | `file.text()` 无法正确读取 PDF/DOCX 二进制格式文件，实际仅支持 TXT/MD |
| **缺失校验** | 无文件大小限制、无文件内容有效性验证、无重复上传检测 |

#### F2.2 简历内容编辑

| 属性 | 描述 |
|------|------|
| **触发条件** | 用户在 textarea 中直接编辑简历内容 |
| **原子行为** | |
| A1 | textarea 的 input 事件触发 |
| A2 | 将 `gState.resume._dirty` 标记为 true |
| **保存触发** | 需用户手动点击"保存"按钮（F2.2-save） |
| **保存原子行为** | |
| A3 | 读取当前选中简历 ID |
| A4 | 获取 textarea 内容并 trim |
| A5 | 若内容为空 → Toast "简历内容为空" 并终止 |
| A6 | 若无选中 ID → 创建新简历 `{ name: '手动编辑简历_日期' }` |
| A7 | 更新 `resumes[id].content` |
| A8 | 写入 storage |
| A9 | 启用按钮 + Toast "简历已保存" |
| **当前问题** | _dirty 标记仅设置但未使用（无自动保存、无"离开前保存"提示） |

#### F2.3 简历 AI 解析

| 属性 | 描述 |
|------|------|
| **触发条件** | 用户点击"AI 解析"按钮 |
| **前置条件** | 已有简历内容 (`gState.resume.content` 非空) |
| **原子行为** | |
| A1 | 禁用解析按钮，文本改为"解析中…" |
| A2 | 构建 system prompt，定义输出 JSON 格式 |
| A3 | 调用 `callAI()` 发送简历内容 |
| A4 | 去除 AI 响应中的 ```json 代码块标记 |
| A5 | `JSON.parse()` 解析为对象 |
| A6 | 写入 `resumes[id].parsed = parsedObj` |
| A7 | Toast "简历解析完成！" |
| **输出 JSON 格式** | |

```json
{
  "name": "string",
  "phone": "string",
  "email": "string",
  "gender": "string",
  "birthDate": "string",
  "education": [{ "school": "", "major": "", "degree": "", "startDate": "", "endDate": "" }],
  "workExperience": [{ "company": "", "position": "", "startDate": "", "endDate": "", "description": "" }],
  "projectExperience": [{ "name": "", "role": "", "startDate": "", "endDate": "", "description": "" }],
  "skills": ["string"],
  "awards": ["string"],
  "languages": ["string"],
  "selfEvaluation": "string"
}
```

| **异常处理** | AI 返回格式错误 → "AI 返回格式错误，请重试"；其他错误 → "解析失败: {error}" |
| **当前问题** | 解析结果存储后未在填写流程中使用（LOGIC-01） |

#### F2.4 多简历版本管理

| 属性 | 描述 |
|------|------|
| **数据模型** | `resumes: { [id: string]: { name, content, createdAt, parsed?, _dirty? } }` |
| **当前简历** | `currentResumeId: string` 指向活跃简历 |
| **切换行为** | |
| A1 | 用户在下拉框选择不同简历 |
| A2 | 从 storage 读取 resumes 数据 |
| A3 | 更新 `gState.resume` |
| A4 | 更新预览 textarea |
| A5 | 写入 `currentResumeId` |
| **列表刷新** | |
| A6 | 读取所有 resumes 键 |
| A7 | 填充 select options |
| A8 | 优先选中 currentResumeId，否则选最后一个 |
| **当前问题** | 切换时调用 getStorageData() 返回 { resume, settings, smartMemory } 但代码访问 data.resumes，导致切换失效（BUG-06）；缺少单份简历删除功能（LOGIC-08） |

#### F2.5 简历专岗美化

| 属性 | 描述 |
|------|------|
| **触发条件** | 勾选"生成专岗美化简历" + 填写公司名和职位名 + 点击"一键填写" |
| **前置条件** | 公司名和职位名均非空 |
| **原子行为** | |
| A1 | 构建 system prompt（保留真实信息、突出相关经历、使用有力动词和量化数据） |
| A2 | 构建 user prompt: `目标公司:{company}\n目标职位:{jobTitle}\n\n我的简历:\n{resumeText}` |
| A3 | 调用 `callAI()` temperature=0.75 |
| A4 | 将美化后内容写入预览 textarea |
| **后置条件** | 后续填写使用美化后的简历内容 |
| **当前问题** | 美化结果未持久化到 storage（LOGIC-02） |

---

### M3: 表单检测模块

#### F3.1 字段类型识别

| 属性 | 描述 |
|------|------|
| **输入** | 一个 DOM input/textarea/select 元素 |
| **输出** | 字段类型字符串（如 'name'/'phone'/'email'）或 null |
| **检测优先级** | |
| P1 | 祖先元素的 `data-form-field-i18n-name` 属性 |
| P2 | `data-form-field-id` 属性 |
| P3 | 关联 label 文本 + placeholder + name + id + aria-label 的组合文本 |
| **匹配算法** | 遍历 19 种字段模式的关键词列表，text.includes(keyword) 即命中 |
| **支持的字段类型** | name/phone/email/gender/birthDate/idCard/education/school/major/gradYear/workYears/company/position/salary/city/政治面貌/婚姻状况/民族/籍贯/身高/体重/健康状况/紧急联系人 |
| **当前问题** | 中英文键名混用（BUG-05）；对未知字段返回 null 导致被过滤（LOGIC-03） |

#### F3.2 标签文本提取

| 属性 | 描述 |
|------|------|
| **策略一** | `label[for="elementId"]` 查找关联 label |
| **策略二** | 向上遍历父元素查找 `<label>` 标签 |
| **策略三** | `aria-labelledby` 引用的元素 textContent |
| **降级** | 所有策略均失败返回空字符串 |

#### F3.3 自定义组件识别

| 属性 | 描述 |
|------|------|
| **字节/飞书风格** | `.ud__select__selector` 内的 input 被识别为自定义下拉 |
| **通用自定义下拉** | `[class*="select"][class*="trigger"]`, `[class*="dropdown"][class*="trigger"]`, `[data-toggle="dropdown"]` |
| **排除逻辑** | 已在 `.ud__select__selector` 内的元素不重复处理 |

#### F3.4 表单字段收集

| 属性 | 描述 |
|------|------|
| **功能** | 收集页面所有可填写表单字段的完整元数据 |
| **两阶段收集** | |
| Phase A | 从 `[data-form-field-i18n-name]` 包装器中提取 input/textarea/select |
| Phase B | 标准表单元素（排除已在 Phase A 中的、下拉搜索内部的、disabled/readOnly/hidden 的） |
| **去重逻辑** | Radio 同 name 只记一组；Checkbox 同 name 只记一个 |
| **输出字段** | `{ name, i18nName, fieldId, selector, tag, type, placeholder, element, radioGroup? }` |

#### F3.5 页面变化监听

| 属性 | 描述 |
|------|------|
| **监听方式** | MutationObserver 监听 document.body 的 childList + subtree |
| **防抖** | 500ms debounce |
| **smart 模式行为** | 重新执行 findFormInputs()，有字段显示悬浮按钮，无字段隐藏 |
| **其他模式** | always 模式不受影响（始终显示）；hidden 模式始终隐藏 |

---

### M4: AI 填写引擎模块

#### F4.1 页面预处理

| 属性 | 描述 |
|------|------|
| **执行时机** | "一键填写"点击后的第一步 |
| **原子步骤** | |
| A1 | 展开折叠区域：匹配含"展开/添加/显示更多/collapse/expand/toggle"文本的可点击元素，批量 click |
| A2 | 等待 300ms |
| A3 | 点击添加按钮：匹配含"添加/新增/增加/plus/add/clone"文本或类名的按钮，优先点击含"添加"文本的 |
| A4 | 等待 300ms |
| A5 | 打开自定义下拉：收集所有自定义下拉组件，逐个 click 打开 |
| A6 | 等待 300ms |
| **当前问题** | 盲目点击可能触发意外操作（BUG-10/BUG-11）；重复填写时重复添加条目（LOGIC-05） |

#### F4.2 字段描述构建

| 属性 | 描述 |
|------|------|
| **输入** | collectFormDescription() 返回的字段数组 |
| **输出格式** | `字段N: 名称="xxx" i18n="xxx" id="xxx" 选择器="xxx" 类型=TAG[type] 占位符="xxx"` |
| **用途** | 作为 AI Prompt 的一部分，告知 AI 页面上有哪些字段 |

#### F4.3 简历文本预处理

| 属性 | 描述 |
|------|------|
| **输入** | 简历纯文本 |
| **输出** | 分段格式化文本 |
| **标题识别规则** | |
| R1 | 中文章节标题：以"工作经历/项目经历/教育背景/校园经历/实习经历/个人技能"开头 |
| R2 | 公司名称：含"有限公司/集团/科技/企业"的中文文本 |
| R3 | 日期行：以 `YYYY.MM-YYYY.MM` 格式开头 |
| **输出格式** | `--- 第N段：标题 ---\n内容` |

#### F4.4 AI Prompt 构建与调用

| 属性 | 描述 |
|------|------|
| **Prompt 结构** | |
| Section 1 | 角色设定："你是一个专业的招聘网站表单填写助手" |
| Section 2 | 简历内容（结构化分段后） |
| Section 3 | 历史记忆（smartMemory，若有） |
| Section 4 | 页面表单字段列表 |
| Section 5 | 页面结构说明（折叠/多条目/自定义下拉/日期选择器） |
| Section 6 | 填写规则（9条） |
| **填写规则清单** | |
| Rule 1 | 只填简历或记忆中有的信息，不编造 |
| Rule 2 | 找不到的字段不出现在 JSON 中 |
| Rule 3 | 日期格式 YYYY-MM-DD |
| Rule 4 | 手机号只保留数字 |
| Rule 5 | 性别：男/女/其他 |
| Rule 6 | 多段经历按简历顺序 |
| Rule 7 | 多项内容用中文顿号分隔 |
| Rule 8 | 下拉框输出显示文本 |
| Rule 9 | 城市输出名称 |
| **AI 参数** | temperature=0.3, max_tokens=8192 |
| **输出要求** | 严格 JSON: `{ "字段名称1": "填写值1", ... }` |

#### F4.5 AI 响应解析

| 属性 | 描述 |
|------|------|
| **解析策略** | |
| S1 | 尝试提取 ```json...``` 代码块 |
| S2 | 去除 ``` 标记后 JSON.parse |
| S3 | 若失败，正则匹配 `{...}` 后 JSON.parse |
| S4 | 所有策略失败返回 null |
| **错误处理** | 返回 null 或空对象 → 抛出"AI 返回格式错误" |

#### F4.6 字段模糊匹配

| 属性 | 描述 |
|------|------|
| **输入** | AI 返回的 `{ 字段名: 值 }` 和页面字段列表 |
| **匹配算法** | |
| Level 1 | 完全匹配（toLowerCase）→ 100 分 |
| Level 2 | 标准化后相等 → 80 分 |
| Level 3 | i18nName 包含关系 → 75 分 |
| Level 4 | 原始字符串包含关系 → 60 分 |
| Level 5 | 关键词交叉匹配 → ≤50 分 |
| **匹配阈值** | ≥30 分执行填写 |
| **冲突处理** | usedElements Set 防止同一元素被多次填写 |
| **当前问题** | normalizeFieldName 逻辑错误（BUG-04）；阈值过低（LOGIC-04） |

#### F4.7 逐字段填写执行

| 属性 | 描述 |
|------|------|
| **填写策略矩阵** | |

| 元素类型 | 填写方式 |
|----------|----------|
| 自定义下拉（.ud__select 等） | click 打开 → 查找选项列表 → 模糊匹配最佳选项 → click 选中 → Enter 确认 → ESC/click 关闭 |
| `<select>` | 遍历 option，text/value 包含匹配 → 设置 selectedIndex → 派发 change |
| `input[type=date]` / `datetime-local` | 标准化日期 → click 打开 → 查找日期面板 → 调整年份 → 选择月份 → 点击确认 |
| 日期类文本字段 | 年→-，月→去除 → 补齐为 YYYY-MM-DD → 直接设值 |
| `input[type=radio]` | 遍历同 name 组，匹配 label/value → checked=true → 派发 change + click |
| `input[type=checkbox]` | true/'true'/'是'/'yes'/'1' → checked=true |
| 普通 input / textarea | focus → select → 清空 → 设值 → 派发 input + change + blur |

| **事件模拟** | 每次填写均派发原生 DOM 事件（input/change/blur），确保框架（React/Vue 等）能捕获变化 |
| **视觉反馈** | 填写成功的元素添加 `qzfz-field-filled` 类（绿色轮廓） |

---

### M5: 智能记忆模块

#### F5.1 填写数据记忆

| 属性 | 描述 |
|------|------|
| **触发时机** | 每次成功填写完成后 |
| **记忆内容** | AI 返回的所有非空填写值 `{ 字段名: 值 }` |
| **存储方式** | `chrome.runtime.sendMessage({ type: 'SAVE_SMART_MEMORY', data })` → background.js 合并写入 storage |
| **合并策略** | `Object.assign(existing, new)` — 新值覆盖旧值 |

#### F5.2 历史数据复用

| 属性 | 描述 |
|------|------|
| **使用时机** | 构建 AI Prompt 时 |
| **嵌入方式** | 作为"历史记忆"章节注入 Prompt，格式: `字段名: 值\n` |
| **条件** | `smartMemory` 有内容时才注入 |
| **当前问题** | 无容量限制、无过期清理、无按网站/岗位隔离（BUG-12） |

---

### M6: UI 交互模块

#### F6.1 悬浮按钮渲染

| 属性 | 描述 |
|------|------|
| **触发时机** | init() → loadResumeToPanel() |
| **防重复** | `$('#qzfz-float-btn')` 存在则跳过 |
| **位置** | 固定定位，右下角 (right: 20px, bottom: 20px) |
| **样式** | 56px 圆形、紫色渐变、💼 图标、z-index: 999999 |
| **可见性规则** | smart: 有表单字段时显示 / always: 始终显示 / hidden: 隐藏 |

#### F6.2 悬浮按钮拖拽

| 属性 | 描述 |
|------|------|
| **交互** | mousedown 开始 → mousemove 移动 → mouseup 结束 |
| **约束** | 左键触发 (e.button === 0) |
| **视觉** | 拖拽中添加 'dragging' 类 (cursor: grabbing) |
| **定位** | 拖拽后切换为 left/top 绝对定位（right/bottom 设为 auto） |
| **当前问题** | 拖拽后 click 事件仍触发（BUG-09） |

#### F6.3 主面板渲染

| 属性 | 描述 |
|------|------|
| **HTML 结构** | Header + Progress + Body (简历管理区) + Footer (一键填写) + Resize Handle |
| **防重复** | `$('#qzfz-panel')` 存在则跳过 |
| **初始状态** | display: none (隐藏) |
| **事件绑定** | 关闭/开始填写/保存/AI解析/文件上传/内容编辑/简历切换 |

#### F6.4 面板显示/隐藏

| 属性 | 描述 |
|------|------|
| **触发** | 点击悬浮按钮或关闭按钮 |
| **动画** | slideUp 0.25s ease-out |
| **状态同步** | `gState.isPanelOpen` toggle |

#### F6.5 面板拖拽

| 属性 | 描述 |
|------|------|
| **拖拽区域** | 面板 Header 区域 |
| **排除** | Header 内的按钮点击不触发拖拽 |
| **当前问题** | 展开状态禁止拖拽，但面板只在展开时可见，导致永远无法拖拽（BUG-07） |

#### F6.6 面板调整大小

| 属性 | 描述 |
|------|------|
| **触发** | 右下角 resize handle |
| **约束** | 最小宽度 280px，最小高度 200px |
| **当前问题** | 同 BUG-08，展开状态禁止调整 |

#### F6.7 进度提示

| 属性 | 描述 |
|------|------|
| **位置** | 面板 Header 下方 |
| **内容** | spinner 动画 + 文本描述 |
| **状态文本序列** | "正在展开折叠区域…" → "正在展开多条目表单…" → "正在打开下拉选项…" → "正在分析页面结构…" → "AI 正在分析页面和简历…" → "正在填写表单…" → "更新智能记忆…" |

#### F6.8 Toast 通知

| 属性 | 描述 |
|------|------|
| **位置** | 页面右上角固定定位 |
| **类型** | success (绿) / error (红) / info (蓝) |
| **持续时间** | 3.5 秒自动消失 |
| **防重叠** | 新 Toast 出现前移除旧 Toast |
| **当前问题** | 无法手动关闭；3.5s 可能不够长 |

---

### M7: 通信模块

#### F7.1 Content ↔ Background 消息通信

| 消息类型 | 方向 | 数据 | 响应 |
|----------|------|------|------|
| `GET_RESUME_DATA` | Content → BG | 无 | `{ resume, settings, smartMemory }` |
| `SAVE_SMART_MEMORY` | Content → BG | `{ data: {...} }` | `{ ok: true }` |
| `AI_REQUEST` | Content → BG | `{ payload: { messages, temperature, max_tokens, model } }` | `{ content: string }` 或 `{ error: string }` |
| `UPDATE_SETTINGS` | Content → BG | `{ data: { ...settings } }` | `{ ok: true }` |

#### F7.2 Popup → Content 设置同步

| 消息类型 | 方向 | 触发 |
|----------|------|------|
| `SETTINGS_UPDATED` | Popup → All Tabs → Content | 保存设置后 |
| `RESUME_UPDATED` | (预留) | 代码中监听但无发送方 |

#### F7.3 AI 请求代理

| 属性 | 描述 |
|------|------|
| **目的** | Content Script 无法直接跨域请求 API，通过 Background Service Worker 代理 |
| **API 端点** | `{apiBase}/chat/completions` (OpenAI 兼容格式) |
| **认证方式** | Bearer Token |
| **默认配置** | Base: `https://resonance.fun/v1`, Key: `sk-HZNs...`, Model: `MiniMax-M2.7` |
| **配置优先级** | 用户设置 > payload 参数 > 硬编码默认值 |

---

## 4. 数据模型

### 4.1 chrome.storage.local 数据结构

```
chrome.storage.local
├── settings: {
│   floatMode: 'smart' | 'always' | 'hidden',
│   apiKey: string,
│   apiBase: string,
│   model: string,
│ }
├── resumes: {
│   [id: string]: {
│     name: string,          // 文件名或"手动编辑简历_日期"
│     content: string,       // 简历纯文本内容
│     createdAt: string,     // ISO 8601 日期
│     parsed?: {             // AI 解析的结构化数据（可选）
│       name, phone, email, gender, birthDate,
│       education[], workExperience[], projectExperience[],
│       skills[], awards[], languages[], selfEvaluation
│     },
│     _dirty?: boolean,      // 内容是否被编辑（仅运行时）
│   }
│ }
├── currentResumeId: string   // 当前选中的简历 ID
├── smartMemory: {            // 智能记忆
│   [fieldName: string]: string  // 字段名 → 最后一次填写值
│ }
└── loggedIn: boolean          // 未使用的登录状态
```

### 4.2 AI 交互数据流

```
输入:
  messages: [{ role: 'system'|'user', content: string }]
  temperature: number
  max_tokens: number
  model: string

请求体:
  POST /chat/completions
  { model, messages, temperature, max_tokens }

响应体:
  { choices: [{ message: { content: string } }] }
```

---

## 5. 权限模型

| 权限 | 用途 | 必要性 |
|------|------|--------|
| `storage` | 存储简历/设置/智能记忆 | ✅ 必需 |
| `activeTab` | 获取当前标签页信息 | ⚠️ 实际使用的是 tabs |
| `scripting` | 注入内容脚本 | ⚠️ 已通过 manifest content_scripts 声明注入，此权限冗余 |
| `tabs` | 查询所有标签页以通知设置变更 | ✅ 必需 |
| `<all_urls>` (host) | 在所有网站注入内容脚本 | ⚠️ 过度授权，应限制为招聘网站 |

---

## 6. 非功能性需求现状

### 6.1 性能

| 指标 | 现状 |
|------|------|
| 内容脚本加载 | document_idle 时注入，不阻塞页面渲染 |
| DOM 监听 | MutationObserver + 500ms debounce，开销可控 |
| AI 请求延迟 | 单次 3-15 秒（取决于模型和 Token 数量），无流式响应 |
| 内存占用 | 全局状态 + DOM 引用，中等 |

### 6.2 安全

| 项目 | 现状 | 风险 |
|------|------|------|
| API Key | 硬编码在源码中 | 🔴 高 |
| 输入验证 | 无 XSS 防护 | 🟡 中 |
| 权限范围 | `<all_urls>` | 🟡 中 |
| 数据加密 | 明文存储 | 🟡 中 |

### 6.3 可靠性

| 项目 | 现状 |
|------|------|
| 错误恢复 | try/catch + Toast 提示，无自动重试 |
| 数据备份 | 无导出/导入机制 |
| 离线能力 | AI 依赖网络，离线不可用 |

### 6.4 可维护性

| 项目 | 现状 |
|------|------|
| 代码模块化 | content.js 1747 行单文件，可维护性差 |
| 类型安全 | 纯 JavaScript，无 TypeScript |
| 测试覆盖 | 无任何测试 |
| 文档 | README 基本完善 |

---

## 7. 已知问题优先级矩阵

| ID | 问题 | 类型 | 优先级 | 影响范围 |
|----|------|------|--------|----------|
| BUG-01 | API Key 硬编码泄露 | 安全 | P0 | 全局 |
| BUG-02 | PDF/DOCX 上传不可用 | 功能缺失 | P0 | 简历上传 |
| BUG-04 | normalizeFieldName 逻辑错误 | 功能缺陷 | P0 | 字段匹配 |
| BUG-06 | 简历切换数据结构不匹配 | 功能失效 | P0 | 简历管理 |
| BUG-07 | 面板拖拽永远不生效 | 功能失效 | P1 | UI 交互 |
| BUG-08 | 面板 resize 永远不生效 | 功能失效 | P1 | UI 交互 |
| BUG-10 | 盲目点击展开按钮 | 功能风险 | P1 | 填写预处理 |
| BUG-11 | 盲目点击添加按钮 | 功能风险 | P1 | 填写预处理 |
| LOGIC-01 | AI 解析结果未使用 | 逻辑缺陷 | P1 | 填写流程 |
| LOGIC-05 | 重复填写重复添加条目 | 逻辑缺陷 | P1 | 填写预处理 |
| LOGIC-06 | 未过滤已填字段 | 效率问题 | P2 | 填写流程 |
| BUG-05 | 字段模式中英文键名混用 | 一致性 | P2 | 字段检测 |
| BUG-09 | 拖拽后误触发 click | UX | P2 | 悬浮按钮 |
| BUG-12 | smartMemory 无限增长 | 稳定性 | P2 | 智能记忆 |
| BUG-03 | api.js 死代码 | 代码质量 | P3 | 无 |
| BUG-13 | safeClick 死代码 | 代码质量 | P3 | 无 |
| BUG-17 | loggedIn 冗余逻辑 | 代码质量 | P3 | 无 |
| LOGIC-02 | 美化结果未持久化 | UX | P2 | 专岗美化 |
| LOGIC-03 | smart 模式判断过严 | UX | P2 | 悬浮按钮 |
| LOGIC-04 | 匹配阈值过低 | 准确性 | P2 | 字段匹配 |
| LOGIC-07 | 无文件大小限制 | 稳定性 | P3 | 上传 |
| LOGIC-08 | 无单份简历删除 | UX | P3 | 简历管理 |

---

## 8. 版本演进建议

### v1.1 — 修复核心缺陷

- 修复 BUG-01~BUG-09 所有 P0/P1 Bug
- 接入 pdf.js / mammoth.js 支持真正的 PDF/DOCX 解析
- 修复 normalizeFieldName 匹配逻辑
- 修复面板拖拽/resize 在展开状态的禁用判断
- 修复简历切换的数据结构问题

### v1.2 — 提升填写准确率

- LOGIC-01: 填写流程使用 parsed 结构化数据
- LOGIC-04: 提高匹配阈值，增加置信度标记
- LOGIC-05: 预处理前检测当前状态，避免重复操作
- LOGIC-06: 过滤已有值的字段
- 增加填写前预览/确认机制（DESIGN-02）

### v1.3 — 用户体验提升

- 一键撤销填写（DESIGN-03）
- 逐字段填写进度展示（DESIGN-04）
- smartMemory 分网站/岗位隔离 + 容量管理
- 单份简历删除（LOGIC-08）
- 简历导出/导入（DESIGN-08）

### v2.0 — 架构升级

- content.js 模块化拆分
- TypeScript 重构
- 网站适配器插件架构（DESIGN-06）
- 流式 AI 响应（DESIGN-05）
- Chrome 商店正式上架

---

## 9. 附录

### 9.1 文件清单

| 文件 | 行数 | 职责 |
|------|------|------|
| `manifest.json` | 45 | 扩展声明 |
| `background.js` | 117 | 后台服务 |
| `content.js` | 1747 | 核心引擎 |
| `content.css` | 232 | 注入样式 |
| `popup.html` | 75 | 弹窗页面 |
| `popup.js` | 91 | 弹窗逻辑 |
| `popup.css` | 120 | 弹窗样式 |
| `api.js` | 39 | 死代码 |
| `test_resume.txt` | 26 | 测试简历 |
| `README.md` | 77 | 文档 |
| **合计** | **2569** | |

### 9.2 外部依赖

| 依赖 | 类型 | 说明 |
|------|------|------|
| Chrome Extensions API (MV3) | 运行时 | storage / tabs / scripting / runtime |
| resonance.fun/v1 | 网络服务 | OpenAI 兼容 LLM API |
| MiniMax-M2.7 | AI 模型 | 默认使用的大语言模型 |

### 9.3 测试简历字段覆盖

test_resume.txt 覆盖的字段：
- ✅ 姓名、手机、邮箱、性别、出生日期
- ✅ 学校、学历、专业、入学/毕业时间
- ✅ 公司、职位、起止时间、工作描述
- ✅ 项目名称、角色、项目描述
- ✅ 技能列表
- ❌ 身份证、薪资、城市、政治面貌、婚姻、民族、籍贯等
