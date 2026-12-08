/** 换机领域测试的内存夹具：模拟旧机打包、新机存储与逐条目导入 */
import type { EntryRow } from '@/data/types'
import type {
  ImportResult,
  TransferPackage,
  TransferReceipt,
} from './types'
import {
  buildTransferPackage,
  itemKeyOf,
  planReceipt,
  sourceKey,
} from './logic'

let fixedNow = 1_700_000_000_000

export function makeRow(id: number, extra: Record<string, string> = {}): EntryRow {
  return {
    id,
    status: '草稿',
    pending: true,
    abnormal: false,
    记录时间: '2026-12-07',
    记录地点: '一号泵房',
    简要描述: `观察 ${id}`,
    待办标记: '',
    登记编号: `NOTE-${String(id).padStart(4, '0')}`,
    负责人: '巡检员甲',
    生效版本: 'v1.0',
    附注: '',
    ...extra,
  }
}

type BuildOptions = {
  deviceId: string
  deviceName?: string
  localDeviceId?: string
  localDeviceName?: string
  localRows?: EntryRow[]
  existing?: TransferReceipt[]
  reusePackage?: TransferPackage
  stopAfter?: number
  firstSeq?: number
  now?: number
}

export function buildPackageAndImport(
  selections: { moduleKey: string; rows: EntryRow[] }[],
  opts: BuildOptions,
): {
  pkg: TransferPackage
  receipts: TransferReceipt[]
  importResult: ImportResult
} {
  const now = opts.now ?? fixedNow
  const localDeviceId = opts.localDeviceId ?? 'newdevice0002'
  const localDeviceName = opts.localDeviceName ?? '新机'
  const pkg =
    opts.reusePackage ??
    buildTransferPackage({
      sourceDeviceId: opts.deviceId,
      sourceDeviceName: opts.deviceName ?? '旧机',
      patrolRound: '夜班',
      selections,
      now,
    })

  const receipts = [...(opts.existing ?? [])]
  const byItemKey = new Map(receipts.map((r) => [r.itemKey, r]))
  const localBySourceKey = new Map<string, EntryRow>()
  for (const row of opts.localRows ?? []) {
    // 与 service 一致：仅当来源设备等于本机设备 id 时才算同出处
    if (pkg.sourceDeviceId === localDeviceId) {
      localBySourceKey.set(sourceKey(pkg.sourceDeviceId, 'note', Number(row.id)), row)
    }
  }

  let seq = opts.firstSeq ?? receipts.length + 1
  let received = 0
  let conflicts = 0
  let duplicates = 0
  const outcomes = []

  for (const item of pkg.items) {
    if (opts.stopAfter !== undefined && received >= opts.stopAfter) break
    const planned = planReceipt(pkg, item, {
      receiptsByItemKey: byItemKey,
      localRowsBySourceKey: localBySourceKey,
      localDeviceId,
      localDeviceName,
      nextReceiptSeq: seq,
    })
    if (planned.duplicate) {
      duplicates += 1
    } else {
      receipts.push(planned.receipt)
      byItemKey.set(planned.receipt.itemKey, planned.receipt)
      seq += 1
      received += 1
      if (planned.receipt.status === '有冲突') conflicts += 1
    }
    outcomes.push(planned.outcome)
  }

  const importResult: ImportResult = {
    ok: true,
    packageId: pkg.packageId,
    sourceDeviceId: pkg.sourceDeviceId,
    sourceDeviceName: pkg.sourceDeviceName,
    total: pkg.items.length,
    received,
    conflicts,
    duplicates,
    outcomes,
    message: '',
  }
  return { pkg, receipts, importResult }
}

export function receiptMap(rows: TransferReceipt[]): Map<string, TransferReceipt> {
  return new Map(rows.map((r) => [r.itemKey, r]))
}

export { itemKeyOf }
