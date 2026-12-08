/**
 * 换机接收领域的类型定义。
 *
 * 设计要点：
 * - 接收清单（TransferReceipt）逐条对应包内观察，接收编号在新机上唯一且首次确定后不再改变。
 * - 来源身份由「来源设备 + 模块 + 原机记录 id」组成，任何匹配都按出处进行，
 *   不能拿新机上碰巧相同的登记编号顶替另一条观察。
 * - 已签字依据（signedSnapshotHash / signedOrigin / signedAt）只追加、不可变，
 *   后续导入或冲突处理都不能改动原签字所指的原文。
 */

/** 接收条目状态机 */
export const RECEIPT_STATUS = {
  /** 已写入接收清单，等待接收人核对 */
  PENDING: '待核对',
  /** 新机无同出处记录，原文已直接可用 */
  RECEIVED: '已接收',
  /** 新机存在同出处记录且两份原文不一致，两份原文都留在清单里等待确认 */
  CONFLICT: '有冲突',
  /** 冲突已经由接收人确认采用哪一份，原文仍可并排追溯 */
  RESOLVED: '已确认采用',
  /** 重复导入时命中既有接收条目，不重复编号、不重复入待办 */
  DUPLICATE: '重复跳过',
} as const

export type ReceiptStatus = (typeof RECEIPT_STATUS)[keyof typeof RECEIPT_STATUS]

/** 冲突确认时采用哪一份原文 */
export const RESOLVE_CHOICE = {
  /** 采用旧机送来的原文 */
  INCOMING: '采用旧机原文',
  /** 保留新机本机原文 */
  LOCAL: '保留本机原文',
} as const

export type ResolveChoice = (typeof RESOLVE_CHOICE)[keyof typeof RESOLVE_CHOICE]

/** 包内单条观察：导出瞬间的不可变快照 */
export type TransferItem = {
  /** 包内条目序号（同一包内唯一） */
  itemSeq: number
  /** 来源模块 key，例如 note / defect */
  moduleKey: string
  /** 导出时旧机上的本机记录 id（日志编号的数字部分） */
  sourceRowId: number
  /** 导出时记录上的登记编号（业务编号，可能与新机编号撞号） */
  sourceRegNo: string
  /** 导出时的完整字段 */
  fields: Record<string, string>
  /** 导出时状态 */
  status: string
  /** 对 fields+status 计算的快照哈希，接收后用于签字依据校验 */
  snapshotHash: string
  /** 导出时刻 */
  exportedAt: number
}

/** 旧机打包出来的换机文件 */
export type TransferPackage = {
  /** 包格式标识 */
  format: 'patrol-notes/transfer-package'
  /** 格式版本 */
  schemaVersion: 1
  /** 包 id：同一原包反复导入 / 锁屏后续收都用它识别 */
  packageId: string
  /** 来源设备 id（每台设备首次安装时生成） */
  sourceDeviceId: string
  /** 来源设备展示名 */
  sourceDeviceName: string
  /** 打包时间 */
  packedAt: number
  /** 巡次/班次说明，便于夜班交接识别 */
  patrolRound: string
  items: TransferItem[]
}

/**
 * 新机上的接收清单条目（一条观察一条）。
 * 持久化在 IndexedDB transfer-receipts store。
 */
export type TransferReceipt = {
  /** 接收条目主键（同 packageId+itemKey 首次生成后固定） */
  id: string
  /** 新机分配的接收编号，例如 JS-2026-000007，全机唯一、重复导入不变 */
  receiptNo: string
  packageId: string
  sourceDeviceId: string
  sourceDeviceName: string
  patrolRound: string
  moduleKey: string
  /** 来源身份：来源设备 + 模块 + 原机 id，冲突匹配只认这个 */
  sourceRowId: number
  sourceRegNo: string
  /** 幂等键，重复导入同一原包同一条目时命中 */
  itemKey: string
  /** 旧机送来的原文快照（含哈希），任何情况下不被覆盖 */
  incoming: TransferItem
  /**
   * 导入瞬间新机上同出处记录的原文快照。
   * 无同出处记录时为 null；有则固定保存，之后本机记录再改也不影响核对依据。
   */
  localAtImport: TransferItem | null
  status: ReceiptStatus
  /** 冲突确认结果 */
  resolveChoice?: ResolveChoice
  resolvedAt?: number
  resolvedBy?: string
  /** 导入瞬间新机上同出处记录的本机 id（内容一致或冲突都记录，便于追溯原签字依据） */
  existingLocalId?: number
  /** 采用旧机原文并转入本机后，新分配的本机记录 id；绝不复用原 id，仅在真正追加时出现 */
  adoptedLocalId?: number
  adoptedAt?: number
  /** 是否已进入复核待办 */
  todoQueued: boolean
  /** 是否已被接班人从待办取出 */
  todoTaken: boolean
  takenAt?: number
  takenBy?: string
  /** 签字依据：所签的是哪一份快照 */
  signedSnapshotHash?: string
  /** 签字依据出处描述（旧机/新机 + 设备名 + 原编号） */
  signedOrigin?: string
  signedBy?: string
  signedAt?: number
  /** 同步落库到 review 模块的复核记录 id，便于从复核页反查 */
  signedReviewId?: number
  firstReceivedAt: number
  lastUpdatedAt: number
}

/** 复核签字证据（独立 store，只追加，防止清单状态变化影响已签原文） */
export type TransferSignature = {
  id: string
  receiptId: string
  receiptNo: string
  moduleKey: string
  sourceDeviceId: string
  sourceDeviceName: string
  sourceRowId: number
  sourceRegNo: string
  /** 签字时锁定的快照哈希 */
  snapshotHash: string
  /** 出处标签：旧机原文 / 新机本机原文 */
  origin: string
  reviewer: string
  comment: string
  signedAt: number
  /** 对应 review 模块记录 id */
  reviewId: number
}

/** 导入过程的逐行结果，用于驱动接收清单与待办更新 */
export type ImportItemOutcome = {
  itemKey: string
  receiptNo: string
  status: ReceiptStatus
  /** true 表示本次为重复导入，沿用了既有接收编号 */
  duplicate: boolean
  message: string
}

export type ImportResult = {
  ok: boolean
  packageId: string
  sourceDeviceId: string
  sourceDeviceName: string
  total: number
  /** 本次新写入清单的条目数 */
  received: number
  /** 命中冲突的条目数（含历史已存在的） */
  conflicts: number
  /** 重复导入跳过的条目数 */
  duplicates: number
  outcomes: ImportItemOutcome[]
  message: string
}

/** 待办条目：复核待办随接收结果更新后的投影 */
export type TransferTodoItem = {
  receiptId: string
  receiptNo: string
  moduleKey: string
  sourceRegNo: string
  sourceDeviceName: string
  status: ReceiptStatus
  /** 接班人可取用的原文出处；冲突未确认时为空（两份原文必须留在清单先核对） */
  usableOrigin: string | null
  updatedAt: number
}
