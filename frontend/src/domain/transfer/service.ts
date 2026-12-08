/**
 * 换机接收服务：把 domain/transfer 的纯规则与本地存储、模块数据、复核待办串起来。
 * 所有写入都遵守：导入不覆盖本机记录、接收编号首次确定不变、签字依据只追加。
 */
import { moduleMeta } from '@/data/modules'
import {
  allRowsSync,
  appendTransferSignature,
  getDeviceIdentity,
  listRows,
  listTransferReceipts,
  listTransferSignatures,
  saveRows,
  saveTransferReceipt,
} from '@/data/local-store'
import type { EntryRow } from '@/data/types'
import {
  buildTransferPackage,
  buildTodo,
  findSignedSnapshot,
  itemKeyOf,
  parseTransferPackage,
  planReceipt,
  resolveConflict,
  signReceipt,
  sourceKey,
  takeTodo,
  usableSnapshot,
} from './logic'
import { RECEIPT_STATUS, RESOLVE_CHOICE } from './types'
import type {
  ImportResult,
  TransferPackage,
  TransferReceipt,
  TransferSignature,
  TransferTodoItem,
} from './types'

// ── 设备标识 ──

export async function currentDevice(): Promise<{ deviceId: string; deviceName: string }> {
  return getDeviceIdentity()
}

// ── 旧机：打包选中观察 ──

export type ExportSelection = { moduleKey: string; rowIds: number[] }

export async function exportTransferPackage(
  selections: ExportSelection[],
  patrolRound: string,
): Promise<{ pkg: TransferPackage; filename: string; content: string }> {
  const device = await getDeviceIdentity()
  const groups: { moduleKey: string; rows: EntryRow[] }[] = []
  for (const sel of selections) {
    moduleMeta(sel.moduleKey) // 校验模块存在
    const rows = await listRows(sel.moduleKey)
    const picked = rows.filter((r) => sel.rowIds.includes(Number(r.id)))
    if (picked.length !== sel.rowIds.length) {
      throw new Error(`模块 ${sel.moduleKey} 中有观察在本机已不存在，无法打包`)
    }
    groups.push({ moduleKey: sel.moduleKey, rows: picked })
  }
  if (groups.every((g) => g.rows.length === 0)) throw new Error('请至少选择一条观察再打包')
  const pkg = buildTransferPackage({
    sourceDeviceId: device.deviceId,
    sourceDeviceName: device.deviceName,
    patrolRound: patrolRound || '未注明巡次',
    selections: groups,
  })
  const content = JSON.stringify(pkg, null, 2)
  const filename = `换机包-${pkg.packageId}.json`
  return { pkg, filename, content }
}

export function downloadTransferPackage(pkg: TransferPackage): void {
  const content = JSON.stringify(pkg, null, 2)
  const blob = new Blob([content], { type: 'application/json;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = `换机包-${pkg.packageId}.json`
  document.body.appendChild(anchor)
  anchor.click()
  document.body.removeChild(anchor)
  URL.revokeObjectURL(url)
}

// ── 新机：离线导入（可中断续收、重复导入幂等） ──

export async function importTransferPackage(raw: string): Promise<ImportResult> {
  const pkg = parseTransferPackage(raw)
  const device = await getDeviceIdentity()
  const existing = await listTransferReceipts()
  const byItemKey = new Map(existing.map((r) => [r.itemKey, r]))

  // 新机同出处记录索引：跨设备的同编号不会命中，杜绝拿撞号记录顶替
  const all = allRowsSync()
  const localBySourceKey = new Map<string, EntryRow>()
  for (const item of pkg.items) {
    const key = sourceKey(pkg.sourceDeviceId, item.moduleKey, item.sourceRowId)
    if (localBySourceKey.has(key)) continue
    const rows = all[item.moduleKey] ?? []
    const hit = rows.find((r) => Number(r.id) === item.sourceRowId && pkg.sourceDeviceId === device.deviceId)
    if (hit) localBySourceKey.set(key, hit)
  }

  let seq = await maxReceiptSeq()
  const outcomes = []
  let received = 0
  let conflicts = 0
  let duplicates = 0

  for (const item of pkg.items) {
    const planned = planReceipt(pkg, item, {
      receiptsByItemKey: byItemKey,
      localRowsBySourceKey: localBySourceKey,
      localDeviceId: device.deviceId,
      localDeviceName: device.deviceName,
      nextReceiptSeq: seq + 1,
    })
    if (planned.duplicate) {
      duplicates += 1
      if (existing.some((r) => r.itemKey === planned.outcome.itemKey && r.status === RECEIPT_STATUS.CONFLICT)) conflicts += 1
    } else {
      seq += 1 // 只有新接收才消耗接收编号；重复导入不占新号
      const receipt = planned.receipt
      byItemKey.set(receipt.itemKey, receipt)
      // 先逐条落接收清单：锁屏中断后清单已在，续收按 itemKey 幂等跳过，不会重复转入本机
      // eslint-disable-next-line no-await-in-loop
      await saveTransferReceipt(receipt)
      received += 1
      if (receipt.status === RECEIPT_STATUS.CONFLICT) conflicts += 1
      // 新机无同出处记录时才把旧机原文以全新本机 id 追加；
      // 同出处且内容一致则沿用既有本机记录，绝不覆盖、也不重复转入
      if (receipt.status === RECEIPT_STATUS.RECEIVED && !planned.identical) {
        // eslint-disable-next-line no-await-in-loop
        await adoptIncomingRow(receipt)
        // eslint-disable-next-line no-await-in-loop
        await saveTransferReceipt(receipt)
      }
    }
    outcomes.push(planned.outcome)
  }

  return {
    ok: true,
    packageId: pkg.packageId,
    sourceDeviceId: pkg.sourceDeviceId,
    sourceDeviceName: pkg.sourceDeviceName,
    total: pkg.items.length,
    received,
    conflicts,
    duplicates,
    outcomes,
    message:
      `接收完成：新收 ${received} 条，冲突待核对 ${conflicts} 条，重复跳过 ${duplicates} 条。` +
      '重复导入沿用首次接收编号，本机原记录未被覆盖。',
  }
}

async function maxReceiptSeq(): Promise<number> {
  const rows = await listTransferReceipts()
  return rows.reduce((max, r) => Math.max(max, Number(r.receiptNo.slice(-6)) || 0), 0)
}

/** 把旧机原文追加为本机新记录（新 id），并在附注里标明出处与接收编号 */
async function adoptIncomingRow(receipt: TransferReceipt): Promise<void> {
  const meta = moduleMeta(receipt.moduleKey)
  const rows = await listRows(receipt.moduleKey)
  const newId = Math.max(0, ...rows.map((r) => Number(r.id) || 0)) + 1
  const fields: Record<string, string> = {}
  for (const f of meta.fields) fields[f] = receipt.incoming.fields[f] ?? ''
  fields['附注'] = `${fields['附注'] ? `${fields['附注']}｜` : ''}换机接收 ${receipt.receiptNo}，来源设备 ${receipt.sourceDeviceName}，原编号 ${receipt.sourceRegNo}（原机id ${receipt.sourceRowId}）`
  const row: EntryRow = {
    id: newId,
    ...fields,
    status: receipt.incoming.status,
    pending: receipt.incoming.status !== '已确认',
    abnormal: false,
  }
  await saveRows(receipt.moduleKey, [...rows, row])
  receipt.adoptedLocalId = newId
  receipt.adoptedAt = Date.now()
}

// ── 接收清单查询 ──

export async function loadReceipts(filter?: { status?: string; keyword?: string }): Promise<TransferReceipt[]> {
  let rows = await listTransferReceipts()
  if (filter?.status) rows = rows.filter((r) => r.status === filter.status)
  if (filter?.keyword) {
    const kw = filter.keyword.trim()
    if (kw) {
      rows = rows.filter((r) =>
        [r.receiptNo, r.sourceRegNo, r.moduleKey, r.patrolRound, r.sourceDeviceName].join(' ').includes(kw),
      )
    }
  }
  return rows
}

export async function loadReceiptDetail(receiptId: string): Promise<TransferReceipt | undefined> {
  const rows = await listTransferReceipts()
  return rows.find((r) => r.id === receiptId)
}

// ── 冲突确认 ──

export async function confirmConflict(
  receiptId: string,
  choice: (typeof RESOLVE_CHOICE)[keyof typeof RESOLVE_CHOICE],
  operator: string,
): Promise<TransferReceipt> {
  const rows = await listTransferReceipts()
  const idx = rows.findIndex((r) => r.id === receiptId)
  if (idx < 0) throw new Error('接收条目不存在')
  const updated = resolveConflict(rows[idx], choice, operator)
  rows[idx] = updated
  await saveTransferReceipt(updated)
  if (choice === RESOLVE_CHOICE.INCOMING && updated.adoptedLocalId === undefined) {
    // 冲突后采用旧机原文：同样以新本机 id 追加，不动本机原有那条
    await adoptIncomingRow(updated)
    await saveTransferReceipt(updated)
  }
  return updated
}

// ── 复核待办 ──

export async function loadTodo(): Promise<TransferTodoItem[]> {
  return buildTodo(await listTransferReceipts())
}

export async function takeNextTodo(operator: string): Promise<TransferReceipt | null> {
  const rows = await listTransferReceipts()
  const todo = buildTodo(rows)
  if (!todo.length) return null
  const target = rows.find((r) => r.id === todo[0].receiptId)
  if (!target) return null
  const updated = takeTodo(target, operator)
  await saveTransferReceipt(updated)
  return updated
}

// ── 签字：依据锁定并同步一条 review 记录 ──

export async function signReceiptEntry(
  receiptId: string,
  reviewer: string,
  comment: string,
  which: 'incoming' | 'local' = 'incoming',
): Promise<{ receipt: TransferReceipt; signature: TransferSignature }> {
  if (!reviewer.trim()) throw new Error('请填写复核人员')
  const rows = await listTransferReceipts()
  const idx = rows.findIndex((r) => r.id === receiptId)
  if (idx < 0) throw new Error('接收条目不存在')
  if (rows[idx].signedAt) throw new Error('该接收条目已签字，签字依据不可更改')

  const signed = signReceipt(rows[idx], { reviewer: reviewer.trim(), comment: comment.trim(), which })
  const receipt = signed.receipt

  // 同步落库到日志复核模块：记录编号绑定接收编号 + 出处快照哈希，
  // 复核员随时可凭复核记录找回当时所签的那份原文
  const reviewRows = await listRows('review')
  const reviewId = Math.max(0, ...reviewRows.map((r) => Number(r.id) || 0)) + 1
  const reviewEntry: EntryRow = {
    id: reviewId,
    ['记录编号']: receipt.receiptNo,
    ['复核人员']: reviewer.trim(),
    ['复核意见']: comment.trim() || '换机接收复核签字',
    ['修订标志']: receipt.status === RECEIPT_STATUS.RESOLVED ? '换机冲突确认' : '换机接收',
    ['登记编号']: `REVI-XJ-${receipt.receiptNo.slice(-6)}`,
    ['负责人']: reviewer.trim(),
    ['生效版本']: 'v1.0',
    ['附注']: `出处：${signed.origin}｜快照哈希：${signed.snapshotHash}｜原模块 ${receipt.moduleKey}｜原登记编号 ${receipt.sourceRegNo}`,
    status: '已确认',
    pending: false,
    abnormal: false,
  }
  await saveRows('review', [...reviewRows, reviewEntry])

  receipt.signedReviewId = reviewId
  rows[idx] = receipt
  await saveTransferReceipt(receipt)

  const signature: TransferSignature = {
    id: `sig-${receipt.id}-${receipt.signedAt}`,
    receiptId: receipt.id,
    receiptNo: receipt.receiptNo,
    moduleKey: receipt.moduleKey,
    sourceDeviceId: receipt.sourceDeviceId,
    sourceDeviceName: receipt.sourceDeviceName,
    sourceRowId: receipt.sourceRowId,
    sourceRegNo: receipt.sourceRegNo,
    snapshotHash: signed.snapshotHash,
    origin: signed.origin,
    reviewer: reviewer.trim(),
    comment: comment.trim(),
    signedAt: receipt.signedAt!,
    reviewId,
  }
  await appendTransferSignature(signature)
  return { receipt, signature }
}

/** 按签字反查原文（接收详情页用） */
export async function findSignedOriginal(receiptId: string) {
  const rows = await listTransferReceipts()
  const receipt = rows.find((r) => r.id === receiptId)
  if (!receipt) return null
  const snapshot = findSignedSnapshot(receipt)
  const sigs = await listTransferSignatures()
  const signature = sigs.find((s) => s.receiptId === receiptId) ?? null
  return { receipt, snapshot, signature }
}

export async function loadSignatures(): Promise<TransferSignature[]> {
  return listTransferSignatures()
}

export { usableSnapshot, itemKeyOf, RECEIPT_STATUS, RESOLVE_CHOICE }
