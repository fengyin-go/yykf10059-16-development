/**
 * 换机接收的纯领域逻辑：不触碰 IndexedDB / localStorage / DOM，
 * 所有状态流转规则集中在这里，方便离线单测逐条复核。
 */
import type { EntryRow } from '@/data/types'
import {
  RECEIPT_STATUS,
  RESOLVE_CHOICE,
} from './types'
import type {
  ImportItemOutcome,
  ReceiptStatus,
  ResolveChoice,
  TransferItem,
  TransferPackage,
  TransferReceipt,
  TransferTodoItem,
} from './types'

// ── 来源身份与幂等键 ──

/** 同出处判定键：只认来源设备 + 模块 + 原机记录 id，与业务编号是否撞号无关 */
export function sourceKey(sourceDeviceId: string, moduleKey: string, sourceRowId: number): string {
  return `${sourceDeviceId}::${moduleKey}::${sourceRowId}`
}

/** 接收清单幂等键：同一原包的同一条观察，重复导入 / 中断续收都命中同一条接收记录 */
export function itemKeyOf(packageId: string, sourceDeviceId: string, moduleKey: string, sourceRowId: number): string {
  return `${packageId}::${sourceKey(sourceDeviceId, moduleKey, sourceRowId)}`
}

// ── 快照哈希（FNV-1a 32 位，纯字符串、离线可用） ──

export function snapshotHash(text: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

/** 稳定序列化：对象按 key 排序，保证同内容永远得到同一哈希 */
export function canonicalize(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value ?? null)
  if (Array.isArray(value)) return `[${value.map(canonicalize).join(',')}]`
  const obj = value as Record<string, unknown>
  return `{${Object.keys(obj)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canonicalize(obj[k])}`)
    .join(',')}}`
}

export function hashEntry(moduleKey: string, row: EntryRow): string {
  return snapshotHash(`${moduleKey}|${canonicalize({ status: row.status, fields: pickFields(row) })}`)
}

function pickFields(row: EntryRow): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(row)) {
    if (k === 'id' || k === 'status' || k === 'pending' || k === 'abnormal') continue
    out[k] = String(v ?? '')
  }
  return out
}

// ── 旧机打包 ──

export type BuildPackageInput = {
  sourceDeviceId: string
  sourceDeviceName: string
  patrolRound: string
  selections: { moduleKey: string; rows: EntryRow[] }[]
  now?: number
}

export function buildTransferPackage(input: BuildPackageInput): TransferPackage {
  const now = input.now ?? Date.now()
  const items: TransferItem[] = []
  let seq = 0
  for (const group of input.selections) {
    for (const row of group.rows) {
      seq += 1
      const fields = pickFields(row)
      items.push({
        itemSeq: seq,
        moduleKey: group.moduleKey,
        sourceRowId: Number(row.id),
        sourceRegNo: String(fields['登记编号'] ?? ''),
        fields,
        status: String(row.status ?? ''),
        snapshotHash: hashEntry(group.moduleKey, row),
        exportedAt: now,
      })
    }
  }
  const packageId = `PKG-${input.sourceDeviceId.slice(0, 8)}-${snapshotHash(
    canonicalize({ device: input.sourceDeviceId, at: now, count: items.length, seq: items.map((i) => `${i.moduleKey}:${i.sourceRowId}`) }),
  )}`
  return {
    format: 'patrol-notes/transfer-package',
    schemaVersion: 1,
    packageId,
    sourceDeviceId: input.sourceDeviceId,
    sourceDeviceName: input.sourceDeviceName,
    packedAt: now,
    patrolRound: input.patrolRound,
    items,
  }
}

// ── 接收编号 ──

export function formatReceiptNo(seq: number): string {
  return `JS-${new Date().getFullYear()}-${String(seq).padStart(6, '0')}`
}

// ── 新机本地记录 → 导入瞬间快照 ──

export function localSnapshotOf(moduleKey: string, row: EntryRow, now: number): TransferItem {
  return {
    itemSeq: 0,
    moduleKey,
    sourceRowId: Number(row.id),
    sourceRegNo: String(row['登记编号'] ?? ''),
    fields: pickFields(row),
    status: String(row.status ?? ''),
    snapshotHash: hashEntry(moduleKey, row),
    exportedAt: now,
  }
}

// ── 导入规划（纯函数） ──

export type ExistingContext = {
  /** 已有接收条目，按 itemKey 索引 */
  receiptsByItemKey: Map<string, TransferReceipt>
  /**
   * 新机同出处记录：按 sourceKey(来源设备=本机设备 id) 索引。
   * 只有来源设备与本机设备相同（即这台机自己改过、又收到自己旧包）才会撞出处；
   * 跨设备同编号不构成同出处，禁止顶替。
   */
  localRowsBySourceKey: Map<string, EntryRow>
  localDeviceId: string
  localDeviceName: string
  nextReceiptSeq: number
  now?: number
}

export type PlannedReceipt = {
  receipt: TransferReceipt
  duplicate: boolean
  /** 新机已有同出处且内容完全一致：无需重复转入本机 */
  identical: boolean
  outcome: ImportItemOutcome
}

/** 计算一条包内观察的接收结果；不写存储，由 service 层落盘 */
export function planReceipt(pkg: TransferPackage, item: TransferItem, ctx: ExistingContext): PlannedReceipt {
  const now = ctx.now ?? Date.now()
  const key = itemKeyOf(pkg.packageId, pkg.sourceDeviceId, item.moduleKey, item.sourceRowId)
  const existing = ctx.receiptsByItemKey.get(key)
  if (existing) {
    // 重复导入 / 锁屏续收：沿用首次接收编号，状态与待办一律不动
    return {
      receipt: existing,
      duplicate: true,
      identical: false,
      outcome: {
        itemKey: key,
        receiptNo: existing.receiptNo,
        status: existing.status,
        duplicate: true,
        message: `重复导入，沿用首次接收编号 ${existing.receiptNo}`,
      },
    }
  }

  const sameOrigin = ctx.localRowsBySourceKey.get(
    sourceKey(pkg.sourceDeviceId, item.moduleKey, item.sourceRowId),
  )
  let status: ReceiptStatus
  let localSnap: TransferItem | null = null
  let identical = false
  let message: string
  if (sameOrigin) {
    localSnap = localSnapshotOf(item.moduleKey, sameOrigin, now)
    identical = localSnap.snapshotHash === item.snapshotHash
    status = identical ? RECEIPT_STATUS.RECEIVED : RECEIPT_STATUS.CONFLICT
    message = identical
      ? '同出处观察两机内容一致，沿用本机既有记录，不重复转入'
      : '同出处观察两机内容不一致，两份原文已留存在接收清单待核对'
  } else {
    status = RECEIPT_STATUS.RECEIVED
    message = '新机无同出处记录，已接收'
  }

  const seq = ctx.nextReceiptSeq
  const receipt: TransferReceipt = {
    id: `rcpt-${key}`,
    receiptNo: formatReceiptNo(seq),
    packageId: pkg.packageId,
    sourceDeviceId: pkg.sourceDeviceId,
    sourceDeviceName: pkg.sourceDeviceName,
    patrolRound: pkg.patrolRound,
    moduleKey: item.moduleKey,
    sourceRowId: item.sourceRowId,
    sourceRegNo: item.sourceRegNo,
    itemKey: key,
    incoming: item,
    localAtImport: localSnap,
    existingLocalId: sameOrigin ? Number(sameOrigin.id) : undefined,
    status,
    // 已接收才进复核待办；冲突项的两份原文留在清单，核对前不得取用
    todoQueued: status === RECEIPT_STATUS.RECEIVED,
    todoTaken: false,
    firstReceivedAt: now,
    lastUpdatedAt: now,
  }
  return {
    receipt,
    duplicate: false,
    identical,
    outcome: { itemKey: key, receiptNo: receipt.receiptNo, status, duplicate: false, message },
  }
}

// ── 冲突确认（纯函数，返回新对象，不改入参） ──

export function resolveConflict(
  receipt: TransferReceipt,
  choice: ResolveChoice,
  operator: string,
  now = Date.now(),
): TransferReceipt {
  if (receipt.status !== RECEIPT_STATUS.CONFLICT) {
    throw new Error(`接收条目 ${receipt.receiptNo} 当前为「${receipt.status}」，不在待核对冲突状态`)
  }
  if (!receipt.localAtImport && choice === RESOLVE_CHOICE.LOCAL) {
    throw new Error(`接收条目 ${receipt.receiptNo} 没有本机原文可保留`)
  }
  const next: TransferReceipt = {
    ...receipt,
    status: RECEIPT_STATUS.RESOLVED,
    resolveChoice: choice,
    resolvedAt: now,
    resolvedBy: operator,
    lastUpdatedAt: now,
    // 确认后进入待办，接班人凭清单知道采用哪一份
    todoQueued: true,
  }
  return next
}

/** 冲突条目当前可用的原文快照（未确认时为 null，两份原文都留在清单里） */
export function usableSnapshot(receipt: TransferReceipt): TransferItem | null {
  if (receipt.status === RECEIPT_STATUS.RECEIVED) return receipt.incoming
  if (receipt.status === RECEIPT_STATUS.RESOLVED) {
    return receipt.resolveChoice === RESOLVE_CHOICE.LOCAL ? receipt.localAtImport : receipt.incoming
  }
  return null
}

export function originLabel(receipt: TransferReceipt, which: 'incoming' | 'local'): string {
  if (which === 'incoming') {
    return `旧机原文（设备 ${receipt.sourceDeviceName} / 原编号 ${receipt.sourceRegNo} / 原机id ${receipt.sourceRowId}）`
  }
  return `新机本机原文（原编号 ${receipt.localAtImport?.sourceRegNo ?? receipt.sourceRegNo} / 原机id ${receipt.sourceRowId}）`
}

// ── 复核待办投影 ──

export function buildTodo(receipts: TransferReceipt[]): TransferTodoItem[] {
  return receipts
    .filter((r) => r.todoQueued && !r.todoTaken && !r.signedAt)
    .map((r) => {
      const snap = usableSnapshot(r)
      let usableOrigin: string | null = null
      if (snap) {
        usableOrigin =
          r.status === RECEIPT_STATUS.RESOLVED && r.resolveChoice === RESOLVE_CHOICE.LOCAL
            ? originLabel(r, 'local')
            : originLabel(r, 'incoming')
      }
      return {
        receiptId: r.id,
        receiptNo: r.receiptNo,
        moduleKey: r.moduleKey,
        sourceRegNo: r.sourceRegNo,
        sourceDeviceName: r.sourceDeviceName,
        status: r.status,
        usableOrigin,
        updatedAt: r.lastUpdatedAt,
      }
    })
    .sort((a, b) => a.updatedAt - b.updatedAt)
}

/** 接班人从待办取下一笔：仅已接收/已确认采用的条目可取出，冲突未核对项取不到 */
export function takeTodo(receipt: TransferReceipt, operator: string, now = Date.now()): TransferReceipt {
  if (receipt.status === RECEIPT_STATUS.CONFLICT) {
    throw new Error(`接收编号 ${receipt.receiptNo} 仍有两份原文待核对，不能取出签字`)
  }
  if (!receipt.todoQueued || receipt.todoTaken || receipt.signedAt) {
    throw new Error(`接收编号 ${receipt.receiptNo} 不在可取出的复核待办中`)
  }
  return { ...receipt, todoTaken: true, takenAt: now, takenBy: operator, lastUpdatedAt: now }
}

// ── 签字（依据不可变） ──

export type SignInput = {
  reviewer: string
  comment: string
  /** 签哪一份：旧机原文 / 新机本机原文；缺省按当前可用快照 */
  which?: 'incoming' | 'local'
  now?: number
}

export function signReceipt(receipt: TransferReceipt, input: SignInput): { receipt: TransferReceipt; snapshotHash: string; origin: string } {
  if (receipt.signedAt) {
    throw new Error(`接收编号 ${receipt.receiptNo} 已签字，签字依据不可更改`)
  }
  const which = input.which ?? (receipt.status === RECEIPT_STATUS.RESOLVED && receipt.resolveChoice === RESOLVE_CHOICE.LOCAL ? 'local' : 'incoming')
  const snap = which === 'local' ? receipt.localAtImport : receipt.incoming
  if (!snap) {
    throw new Error(`接收编号 ${receipt.receiptNo} 缺少${which === 'local' ? '本机' : '旧机'}原文，无法签字`)
  }
  if (receipt.status === RECEIPT_STATUS.CONFLICT) {
    throw new Error(`接收编号 ${receipt.receiptNo} 冲突尚未确认，不能签字`)
  }
  const now = input.now ?? Date.now()
  const origin = originLabel(receipt, which)
  const next: TransferReceipt = {
    ...receipt,
    todoTaken: true,
    takenAt: receipt.takenAt ?? now,
    takenBy: receipt.takenBy ?? input.reviewer,
    signedSnapshotHash: snap.snapshotHash,
    signedOrigin: origin,
    signedBy: input.reviewer,
    signedAt: now,
    lastUpdatedAt: now,
  }
  return { receipt: next, snapshotHash: snap.snapshotHash, origin }
}

/** 按签字反查原文：返回签字所锁定的那一份快照（之后本机记录变化也不受影响） */
export function findSignedSnapshot(receipt: TransferReceipt): TransferItem | null {
  if (!receipt.signedSnapshotHash) return null
  if (receipt.incoming.snapshotHash === receipt.signedSnapshotHash) return receipt.incoming
  if (receipt.localAtImport?.snapshotHash === receipt.signedSnapshotHash) return receipt.localAtImport
  return null
}

// ── 包文件校验 ──

export function parseTransferPackage(raw: string): TransferPackage {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new Error('换机文件不是合法 JSON')
  }
  const pkg = parsed as Partial<TransferPackage>
  if (pkg.format !== 'patrol-notes/transfer-package') throw new Error('换机文件格式标识不正确')
  if (pkg.schemaVersion !== 1) throw new Error(`不支持的换机文件版本：${String(pkg.schemaVersion)}`)
  if (!pkg.packageId || !pkg.sourceDeviceId) throw new Error('换机文件缺少包 id 或来源设备')
  if (!Array.isArray(pkg.items) || pkg.items.length === 0) throw new Error('换机文件内没有观察条目')
  const seen = new Set<string>()
  for (const item of pkg.items) {
    const key = itemKeyOf(pkg.packageId!, pkg.sourceDeviceId!, item.moduleKey, item.sourceRowId)
    if (seen.has(key)) throw new Error(`换机文件内存在重复观察：${item.moduleKey}#${item.sourceRowId}`)
    seen.add(key)
    if (item.snapshotHash !== snapshotHash(`${item.moduleKey}|${canonicalize({ status: item.status, fields: item.fields })}`)) {
      throw new Error(`换机文件内 ${item.moduleKey}#${item.sourceRowId} 的快照哈希校验失败，原文可能被改动`)
    }
  }
  return pkg as TransferPackage
}
