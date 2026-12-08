/**
 * 换机接收领域规则测试（node:test，纯逻辑、无 DOM）。
 * 运行：node --test --import tsx/esm 不可用时，先用 esbuild 打包再跑（见 Makefile 目标）。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  RECEIPT_STATUS,
  RESOLVE_CHOICE,
} from './types'
import type { EntryRow } from '@/data/types'
import type { TransferPackage, TransferReceipt } from './types'
import {
  buildPackageAndImport,
  makeRow,
  receiptMap,
} from './test-helpers'
import {
  buildTodo,
  findSignedSnapshot,
  itemKeyOf,
  originLabel,
  parseTransferPackage,
  planReceipt,
  resolveConflict,
  signReceipt,
  takeTodo,
  usableSnapshot,
} from './logic'

const DEV_OLD = 'olddevice0001'
const DEV_NEW = 'newdevice0002'

test('打包文件携带原导出时日志编号与快照哈希，且可被解析校验', () => {
  const row = makeRow(7, { 登记编号: 'NOTE-0007', 简要描述: '泵体异响' })
  const { pkg } = buildPackageAndImport([{ moduleKey: 'note', rows: [row] }], { deviceId: DEV_OLD })
  assert.equal(pkg.sourceDeviceId, DEV_OLD)
  assert.equal(pkg.items[0].sourceRowId, 7)
  assert.equal(pkg.items[0].sourceRegNo, 'NOTE-0007')
  assert.ok(pkg.items[0].snapshotHash.length === 8)
  const reparsed = parseTransferPackage(JSON.stringify(pkg))
  assert.equal(reparsed.packageId, pkg.packageId)
})

test('篡改包内原文后哈希校验失败', () => {
  const { pkg } = buildPackageAndImport([{ moduleKey: 'note', rows: [makeRow(1)] }], { deviceId: DEV_OLD })
  const tampered = JSON.parse(JSON.stringify(pkg)) as TransferPackage
  tampered.items[0].fields['简要描述'] = '被篡改的内容'
  assert.throws(() => parseTransferPackage(JSON.stringify(tampered)), /快照哈希校验失败/)
})

test('新机无同出处记录：逐条生成唯一接收编号并直接接收、进入待办', () => {
  const { receipts } = buildPackageAndImport(
    [
      { moduleKey: 'note', rows: [makeRow(1, { 简要描述: '甲' }), makeRow(2, { 简要描述: '乙' })] },
      { moduleKey: 'defect', rows: [makeRow(3, { 缺陷部位: '阀门' })] },
    ],
    { deviceId: DEV_OLD, localDeviceId: DEV_NEW, localRows: [] },
  )
  assert.equal(receipts.length, 3)
  const nos = receipts.map((r) => r.receiptNo)
  assert.equal(new Set(nos).size, 3)
  assert.ok(receipts.every((r) => r.status === RECEIPT_STATUS.RECEIVED))
  assert.ok(receipts.every((r) => r.todoQueued && !r.todoTaken))
  assert.equal(receipts[0].sourceDeviceId, DEV_OLD)
})

test('新机碰巧有相同登记编号但来源设备不同：不得顶替，按新观察接收', () => {
  // 新机本地有一条 id=1、登记编号 NOTE-0001 的笔记，但它属于新机自己
  const local = [makeRow(1, { 登记编号: 'NOTE-0001', 简要描述: '新机自己的笔记' })]
  const { pkg, receipts } = buildPackageAndImport(
    [{ moduleKey: 'note', rows: [makeRow(1, { 登记编号: 'NOTE-0001', 简要描述: '旧机送来的笔记' })] }],
    { deviceId: DEV_OLD, localDeviceId: DEV_NEW, localRows: local },
  )
  const key = itemKeyOf(pkg.packageId, DEV_OLD, 'note', 1)
  const receipt = receipts.find((r) => r.itemKey === key)!
  assert.equal(receipt.status, RECEIPT_STATUS.RECEIVED)
  assert.equal(receipt.localAtImport, null)
  assert.equal(receipt.incoming.fields['简要描述'], '旧机送来的笔记')
})

test('同一条观察两机分别改过：两份原文并排留存、标记冲突、不进待办', () => {
  // 同一台设备的旧包回到同一设备（或同设备 id 历史数据），id 相同但内容不同
  const local = [makeRow(5, { 登记编号: 'NOTE-0005', 简要描述: '新机改过的版本' })]
  const incoming = makeRow(5, { 登记编号: 'NOTE-0005', 简要描述: '旧机改过的版本' })
  const { receipts } = buildPackageAndImport(
    [{ moduleKey: 'note', rows: [incoming] }],
    { deviceId: DEV_OLD, localDeviceId: DEV_OLD, localRows: local },
  )
  const receipt = receipts[0]
  assert.equal(receipt.status, RECEIPT_STATUS.CONFLICT)
  assert.ok(receipt.localAtImport)
  assert.equal(receipt.localAtImport.fields['简要描述'], '新机改过的版本')
  assert.equal(receipt.incoming.fields['简要描述'], '旧机改过的版本')
  assert.notEqual(receipt.localAtImport.snapshotHash, receipt.incoming.snapshotHash)
  assert.equal(receipt.todoQueued, false)
  assert.equal(buildTodo(receipts).length, 0)
  assert.throws(() => takeTodo(receipt, '接班人'), /两份原文待核对/)
})

test('同出处两机内容完全一致：标记已接收且不重复转入，记录既有本机 id', () => {
  const shared = makeRow(5, { 登记编号: 'NOTE-0005', 简要描述: '两机一致的版本' })
  const { receipts } = buildPackageAndImport(
    [{ moduleKey: 'note', rows: [shared] }],
    { deviceId: DEV_OLD, localDeviceId: DEV_OLD, localRows: [shared] },
  )
  const receipt = receipts[0]
  assert.equal(receipt.status, RECEIPT_STATUS.RECEIVED)
  assert.equal(receipt.existingLocalId, 5)
  assert.equal(receipt.adoptedLocalId, undefined)
  assert.equal(buildTodo(receipts).length, 1) // 内容一致仍进待办，可签字
})

test('冲突确认采用旧机原文后进入待办，两份原文与出处仍可并排追溯', () => {
  const local = [makeRow(5, { 简要描述: '新机版本' })]
  const { receipts } = buildPackageAndImport(
    [{ moduleKey: 'note', rows: [makeRow(5, { 简要描述: '旧机版本' })] }],
    { deviceId: DEV_OLD, localDeviceId: DEV_OLD, localRows: local },
  )
  const resolved = resolveConflict(receipts[0], RESOLVE_CHOICE.INCOMING, '接收人小王')
  assert.equal(resolved.status, RECEIPT_STATUS.RESOLVED)
  assert.equal(usableSnapshot(resolved)?.fields['简要描述'], '旧机版本')
  assert.equal(buildTodo([resolved]).length, 1)
  // 两份原文都还在
  assert.ok(resolved.localAtImport && resolved.incoming)
  assert.ok(originLabel(resolved, 'local').includes('新机本机原文'))
  assert.ok(originLabel(resolved, 'incoming').includes('旧机原文'))
})

test('保留本机原文：待办指向本机快照，旧机原文仍留存清单', () => {
  const local = [makeRow(5, { 简要描述: '新机版本' })]
  const { receipts } = buildPackageAndImport(
    [{ moduleKey: 'note', rows: [makeRow(5, { 简要描述: '旧机版本' })] }],
    { deviceId: DEV_OLD, localDeviceId: DEV_OLD, localRows: local },
  )
  const resolved = resolveConflict(receipts[0], RESOLVE_CHOICE.LOCAL, '接收人小王')
  assert.equal(usableSnapshot(resolved)?.fields['简要描述'], '新机版本')
  assert.ok(resolved.incoming.fields['简要描述'] === '旧机版本')
})

test('锁屏中断后续收同一原包：已收条目不重复，未收条目继续接收', () => {
  const rows = [makeRow(1), makeRow(2), makeRow(3)]
  const built = buildPackageAndImport([{ moduleKey: 'note', rows }], {
    deviceId: DEV_OLD,
    localDeviceId: DEV_NEW,
    localRows: [],
    stopAfter: 2, // 模拟收到第 2 条后锁屏中断
  })
  assert.equal(built.receipts.length, 2)
  // 用同一个包继续导入
  const second = buildPackageAndImport([], {
    deviceId: DEV_OLD,
    localDeviceId: DEV_NEW,
    localRows: [],
    existing: built.receipts,
    reusePackage: built.pkg,
  })
  assert.equal(second.importResult.received, 1)
  assert.equal(second.importResult.duplicates, 2)
  const all = new Map([...built.receipts, ...second.receipts].map((r) => [r.itemKey, r]))
  assert.equal(all.size, 3)
})

test('整包重复导入：只保留首次接收编号，不产生新条目', () => {
  const built = buildPackageAndImport([{ moduleKey: 'note', rows: [makeRow(1), makeRow(2)] }], {
    deviceId: DEV_OLD,
    localDeviceId: DEV_NEW,
    localRows: [],
  })
  const again = buildPackageAndImport([], {
    deviceId: DEV_OLD,
    localDeviceId: DEV_NEW,
    localRows: [],
    existing: built.receipts,
    reusePackage: built.pkg,
  })
  assert.equal(again.importResult.received, 0)
  assert.equal(again.importResult.duplicates, 2)
  const firstNos = built.receipts.map((r) => r.receiptNo).sort()
  const againNos = again.importResult.outcomes.map((o) => o.receiptNo).sort()
  assert.deepEqual(againNos, firstNos)
})

test('接班人从待办取已接收观察签字，签字依据锁定快照哈希且不可再改', () => {
  const { receipts } = buildPackageAndImport(
    [{ moduleKey: 'note', rows: [makeRow(9, { 简要描述: '夜班泵读数异常' })] }],
    { deviceId: DEV_OLD, localDeviceId: DEV_NEW, localRows: [] },
  )
  const taken = takeTodo(receipts[0], '接班人老李')
  assert.equal(taken.todoTaken, true)
  const { receipt: signed, snapshotHash } = signReceipt(taken, { reviewer: '复核员阿珍', comment: '属实' })
  assert.equal(signed.signedSnapshotHash, snapshotHash)
  assert.ok(signed.signedOrigin?.includes('旧机原文'))
  // 已签字不能再签
  assert.throws(() => signReceipt(signed, { reviewer: '别人', comment: '想改依据' }), /已签字/)
  // 按签字找回的就是当时那份原文
  const snap = findSignedSnapshot(signed)
  assert.equal(snap?.fields['简要描述'], '夜班泵读数异常')
  // 已签字条目离开待办
  assert.equal(buildTodo([signed]).length, 0)
})

test('复核员签本机原笔记与接收人确认冲突互不影响：同出处两份原文独立留存', () => {
  const local = [makeRow(5, { 简要描述: '新机版本' })]
  const { receipts } = buildPackageAndImport(
    [{ moduleKey: 'note', rows: [makeRow(5, { 简要描述: '旧机版本' })] }],
    { deviceId: DEV_OLD, localDeviceId: DEV_OLD, localRows: local },
  )
  const conflict = receipts[0]
  // 路径 A：接收人正在确认冲突
  const resolved = resolveConflict(conflict, RESOLVE_CHOICE.INCOMING, '接收人小王')
  // 路径 B：复核员此前对本机原文的认知仍可凭 localAtImport 找回，未被覆盖
  assert.equal(resolved.localAtImport?.fields['简要描述'], '新机版本')
  assert.equal(resolved.incoming.fields['简要描述'], '旧机版本')
  // 签本机原文也是允许的独立动作（显式 which=local）
  const { receipt: signedLocal } = signReceipt(resolved, { reviewer: '复核员阿珍', comment: '认本机版', which: 'local' })
  assert.equal(signedLocal.signedSnapshotHash, resolved.localAtImport?.snapshotHash)
  assert.ok(signedLocal.signedOrigin?.includes('新机本机原文'))
})

test('同一巡次两份更正（两条观察）分别建条目，来源各自可追溯', () => {
  const { pkg, receipts } = buildPackageAndImport(
    [{ moduleKey: 'note', rows: [makeRow(11, { 简要描述: '更正一' }), makeRow(12, { 简要描述: '更正二' })] }],
    { deviceId: DEV_OLD, localDeviceId: DEV_NEW, localRows: [] },
  )
  assert.equal(pkg.items.length, 2)
  assert.equal(new Set(receipts.map((r) => r.itemKey)).size, 2)
  assert.ok(receipts.every((r) => r.patrolRound === '夜班'))
})

test('接收编号按顺序分配且包内顺序稳定', () => {
  const { receipts } = buildPackageAndImport(
    [{ moduleKey: 'note', rows: [makeRow(1), makeRow(2), makeRow(3)] }],
    { deviceId: DEV_OLD, localDeviceId: DEV_NEW, localRows: [], firstSeq: 10 },
  )
  assert.deepEqual(
    receipts.map((r) => r.receiptNo),
    ['JS-2026-000010', 'JS-2026-000011', 'JS-2026-000012'],
  )
})

test('无本机原文时不允许选择保留本机原文', () => {
  const { receipts } = buildPackageAndImport(
    [{ moduleKey: 'note', rows: [makeRow(1)] }],
    { deviceId: DEV_OLD, localDeviceId: DEV_NEW, localRows: [] },
  )
  assert.throws(
    () => resolveConflict(receipts[0] as TransferReceipt, RESOLVE_CHOICE.LOCAL, '谁'),
    /不在待核对冲突状态/,
  )
})

test('planReceipt 对已存在条目原样返回且不改动状态', () => {
  const built = buildPackageAndImport([{ moduleKey: 'note', rows: [makeRow(1)] }], {
    deviceId: DEV_OLD,
    localDeviceId: DEV_NEW,
    localRows: [],
  })
  const existing = built.receipts[0]
  const planned = planReceipt(built.pkg, built.pkg.items[0], {
    receiptsByItemKey: receiptMap([existing]),
    localRowsBySourceKey: new Map(),
    localDeviceId: DEV_NEW,
    localDeviceName: '新机',
    nextReceiptSeq: 999,
  })
  assert.equal(planned.duplicate, true)
  assert.equal(planned.receipt.receiptNo, existing.receiptNo)
})

// 辅助：避免未使用告警
void ((_r: EntryRow) => _r)
