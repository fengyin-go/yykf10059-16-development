# 巡检随手记

巡检员在厂区离线记录设备检查、隐患拍照和读数抄表，回到办公区后核对本机留存的巡检日志。

界面使用 Vue 3 + Vite + TypeScript。业务数据由
`frontend/src/data/` 下的本地数据层提供：首次打开用示例数据播种，之后的登记、筛选与状态流转
结果都持久化在浏览器 `localStorage` 里，刷新或重开浏览器都还在。dev server 已关掉自动打开页面，
启动后按终端打印的地址手工打开。

## 目录结构

```text
.
├── frontend/                 Vue 3 + Vite + TypeScript 前端（唯一运行单元）
│   ├── src/views/WorkbenchView.vue|tsx  全部模块共享工作台
│   ├── src/domain/           每个模块独立数据计算与状态逻辑
│   ├── src/api/local-service.ts   本地数据服务：列表、筛选、动作流转、导出
│   ├── src/data/             模块元数据 / 示例数据 / localStorage 持久化
│   └── vite.config.ts        dev server 配置（open: false，无 /api 代理）
├── .gitignore
└── docker-compose.yml
```

## 启动

```bash
cd frontend
npm ci
npm run dev
```

前端默认监听 `http://127.0.0.1:5173/`，dev server 不会自动打开浏览器，需要自己访问。

生产构建：

```bash
cd frontend
npm run build
```

## 业务模块

| 模块 | 目录 | 业务对象 | 主要字段 |
| --- | --- | --- | --- |
| 巡检区域 | `area` | 巡检区域 | 区域编号、区域名称、所属厂区 |
| 巡检路线 | `route` | 巡检路线 | 路线名称、起始点位、终点点位 |
| 设备清册 | `equipment` | 设备 | 设备编号、设备名称、型号规格 |
| 签到记录 | `checkin` | 签到记录 | 签到时间、签到位点、巡检人员 |
| 读数抄表 | `reading` | 读数记录 | 抄表时间、仪表编号、当前读数 |
| 缺陷登记 | `defect` | 缺陷记录 | 发现时间、缺陷部位、严重等级 |
| 现场拍照 | `photo` | 照片索引 | 拍摄时间、拍摄对象、所在区域 |
| 温度记录 | `temp` | 温度记录 | 测量时间、测点位置、温度数值 |
| 振动检测 | `vibration` | 振动检测 | 检测时间、测点编号、振动值 |
| 润滑记录 | `lubrication` | 润滑记录 | 润滑时间、润滑点号、油脂型号 |
| 清洁记录 | `clean` | 清洁记录 | 清洁时间、清洁对象、清洁方式 |
| 备件核对 | `spare` | 备件核对 | 核对时间、备件编号、账面数量 |
| 工具借还 | `tool` | 工具借还 | 工具编号、借出时间、借出人员 |
| 随手笔记 | `note` | 随手笔记 | 记录时间、记录地点、简要描述 |
| 离线草稿 | `draft` | 离线草稿 | 草稿标题、创建时间、关联区域 |
| 日志复核 | `review` | 日志复核 | 记录编号、复核人员、复核意见 |
| 巡检日报 | `report` | 巡检日报 | 日报日期、巡检区域、异常项数 |
| 班次交接 | `handover` | 班次交接 | 交出人员、接班人员、未完成项 |
| 告警推送 | `alert` | 告警推送 | 告警级别、告警内容、涉及设备 |
| 巡检汇总 | `bundle` | 巡检汇总 | 汇总日期、覆盖区域、完成率 |

## 约定

- 所有模块共享 `frontend/src/views/WorkbenchView.vue|tsx`，读写统一走
  `frontend/src/api/local-service.ts`。
- 字段、状态、动作与流转目标集中在 `frontend/src/data/modules.ts`；示例数据在
  `frontend/src/data/seed.ts`。
- 状态流转由 `local-service.ts` 统一落盘，模块级字段校验和动作规则在
  `frontend/src/domain/<模块>.ts`，共享页面不写业务判断。
- 想回到初始数据：清掉浏览器里 `patrol-notes:entries` 这一项，或调用 `resetModule(模块)`。

## 工作台使用

移动入口 /desk/index.html。使用 HTTPS 或 localhost 首次在线打开。草稿存于 localStorage，确认的日志存于 IndexedDB。支持定位、离线重开及 JSON 导出，数据按设备及站点保留。

## 换机接收（旧机 → 新机离线交接）

入口：侧边栏「换机接收」或路由 `/transfer`，代码集中在 `frontend/src/domain/transfer/`。

- **旧机打包（旧机打包页签）**：勾选各模块的观察并填巡次，生成 `换机包-*.json`。每条观察都带
  来源设备 id、模块、原机记录 id（原导出时日志编号）、登记编号与导出瞬间的**快照哈希**，包整体可校验、防篡改。
- **新机离线导入（新机导入页签）**：逐条写入接收清单，分配全机唯一的接收编号 `JS-年-序号`。
  - 锁屏中断后可再次导入**同一原包**接着收；重复导入按 `packageId + 来源设备 + 模块 + 原机id`
    幂等，只保留**首次接收编号**，不重复转入本机。
  - 同出处匹配只认「来源设备 + 模块 + 原机 id」；跨设备碰巧相同的登记编号**不构成同出处、不能顶替**。
  - 导入**绝不覆盖**本机已有记录：无同出处时以全新本机 id 追加；同出处内容一致则沿用既有记录；
    两机分别改过（哈希不同）则标记「有冲突」，**两份原文与各自出处并排留在接收详情页**，确认前不进待办、不能签字。
- **复核待办与签字（复核待办页签 + 接收详情页）**：仅已接收或冲突已确认的观察进待办，接班人可逐笔取出；
  冲突未核对项取不到。签字时锁定所依据快照的哈希与出处，写入「日志复核」模块并追加到只增的签字证据表，
  之后任何导入都不能改变原签字依据，可随时按签字找回当时那份原文。

存储：IndexedDB 升级到 v3，新增 `transfer-receipts`（接收清单，itemKey/receiptNo 唯一索引）、
`transfer-signatures`（签字证据，只追加）、`transfer-meta`（设备标识与接收编号序列）；
IndexedDB 不可用时回退 localStorage（键名 `patrol-notes:transfer-*`）。

测试（纯领域规则 + 服务层端到端，共 22 个用例）：

```bash
make test-transfer
```

