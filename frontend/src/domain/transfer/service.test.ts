/**
 * 换机接收服务集成测试：用 localStorage 桩跑真实 service + local-store 全链路。
 * IndexedDB 在 Node 下不可用，存储层自动回退到 localStorage，覆盖导入、落库、冲突、待办、签字联动。
 */
import assert from 'node:assert/strict'
import { test, beforeEach } from 'node:test'

// ── 浏览器环境桩（须在导入 store 前安装） ──
const memory = new Map<string, string>()
globalThis.localStorage = {
  getItem: (k: string) => (memory.has(k) ? memory.get(k)! : null),
  setItem: (k: string, v: string) => void memory.set(k, String(v)),
  removeItem: (k: string) => void memory.delete(k),
  clear: () => memory.clear(),
  key: (i: number) => [...memory.keys()][i] ?? null,
  get length() {
    return memory.size
  },
} as Storage
// Node 22 自带 crypto.randomUUID，直接复用；无 document 时下载相关函数不会被调用
globalThis.document = undefined as unknown as Document

const { SEED_ROWS } = await import('@/data/seed')
const store = await import('@/data/local-store')
const service = await import('./service')
const { RECEIPT_STATUS, RESOLVE_CHOICE } = await import('./types')
const typeModule = await import('./types')
import type { EntryRow } from '@/data/types'

const NOTE_FIELDS = ['记录时间', '记录地点', '简要描述', '待办标记', '登记编号', '负责人', '生效版本', '附注']

function noteRow(id: number, desc: string, regNo: string, status = '草稿'): EntryRow {
  return {
    id,
    status,
    pending: status !== '已确认',
    abnormal: false,
    记录时间: '2026-12-08',
    记录地点: '一号泵房',
    简要描述: desc,
    待办标记: '',
    登记编号: regNo,
    负责人: '巡检员甲',
    生效版本: 'v1.0',
    附注: '',
  }
}

/** 用指定数据重置 entries 存储（绕过 IndexedDB，直接写 localStorage 回退键） */
async function seedEntries(rows: Record<string, EntryRow[]>): Promise<void> {
  store.__resetEntriesCache()
  // readStorage 读取时还会把 SEED_ROWS 放在前面合并，这里测试数据置后，确保同 key 以测试数据为准
  const merged = { ...SEED_ROWS, ...rows }
  memory.set('patrol-notes:entries', JSON.stringify(merged))
  // 触发一次读取并回写，模拟真实首开播种后的稳定状态
  await store.listRows('note')
}

beforeEach(() => {
  memory.clear()
  store.__resetEntriesCache()
})

test('端到端：旧机打包 → 新机导入 → 本机追加新 id 且不覆盖原记录 → 待办可取 → 签字写入复核模块', async () => {
  // 新机初始有一条本机笔记 id=1
  await seedEntries({ note: [noteRow(1, '新机原有笔记', 'NOTE-0001')] })
  const device = await store.getDeviceIdentitySync()
  assert.ok(device.deviceId)

  // 旧机（另一台设备）打包两条观察
  const oldRows = [noteRow(10, '旧机观察甲', 'NOTE-0010'), noteRow(11, '旧机观察乙', 'NOTE-0011')]
  await seedEntries({ note: oldRows })
  const pkg2 = await service.exportTransferPackage([{ moduleKey: 'note', rowIds: [10, 11] }], '夜班')
  assert.equal(pkg2.pkg.items.length, 2)
  assert.ok(pkg2.pkg.items[0].sourceRegNo === 'NOTE-0010')

  // 切回新机数据后导入
  await seedEntries({ note: [noteRow(1, '新机原有笔记', 'NOTE-0001')] })
  const result = await service.importTransferPackage(JSON.stringify(pkg2.pkg))
  assert.equal(result.received, 2)
  assert.equal(result.duplicates, 0)

  // 本机原有 id=1 原封不动，转入的是新 id（2、3）
  const notesAfter = await store.listRows('note')
  const original = notesAfter.find((r) => Number(r.id) === 1)!
  assert.equal(original['简要描述'], '新机原有笔记')
  const adopted = notesAfter.filter((r) => Number(r.id) >= 2)
  assert.equal(adopted.length, 2)
  assert.ok(adopted.every((r) => String(r['附注']).includes('换机接收 JS-')))

  // 待办有两条且可逐笔取出
  let todo = await service.loadTodo()
  assert.equal(todo.length, 2)
  const taken = await service.takeNextTodo('接班人老李')
  assert.ok(taken)
  todo = await service.loadTodo()
  assert.equal(todo.length, 1)

  // 对取出的条目签字，复核模块新增一条记录且附注含快照哈希与出处
  const { receipt: signed, signature } = await service.signReceiptEntry(taken!.id, '复核员阿珍', '属实', 'incoming')
  assert.equal(signed.signedBy, '复核员阿珍')
  assert.equal(signature.receiptNo, signed.receiptNo)
  const reviews = await store.listRows('review')
  const linked = reviews.find((r) => r['记录编号'] === signed.receiptNo)
  assert.ok(linked, '复核模块应生成与接收编号绑定的复核记录')
  assert.ok(String(linked!['附注']).includes(signature.snapshotHash))

  // 按签字可找回原文，内容就是旧机那份
  const found = await service.findSignedOriginal(signed.id)
  assert.equal(found?.snapshot?.fields['简要描述'], '旧机观察甲')

  // 已签字条目离开待办
  todo = await service.loadTodo()
  assert.equal(todo.length, 1)
})

test('端到端：重复导入同一原包只保留首次接收编号，不重复追加本机记录', async () => {
  await seedEntries({ note: [noteRow(1, '新机笔记', 'NOTE-0001')] })
  const oldRows = [noteRow(20, '旧机观察', 'NOTE-0020')]
  await seedEntries({ note: oldRows })
  const { pkg } = await service.exportTransferPackage([{ moduleKey: 'note', rowIds: [20] }], '夜班')
  const raw = JSON.stringify(pkg)

  await seedEntries({ note: [noteRow(1, '新机笔记', 'NOTE-0001')] })
  const first = await service.importTransferPackage(raw)
  const notesAfterFirst = (await store.listRows('note')).length
  assert.equal(first.received, 1)

  const second = await service.importTransferPackage(raw)
  assert.equal(second.received, 0)
  assert.equal(second.duplicates, 1)
  assert.equal(second.outcomes[0].receiptNo, first.outcomes[0].receiptNo)
  // 本机记录没有重复追加
  assert.equal((await store.listRows('note')).length, notesAfterFirst)
  const receipts = await service.loadReceipts()
  assert.equal(receipts.length, 1)
})

test('端到端：同出处两机分别改过 → 冲突留存两份原文、不进待办、不能签字；确认后才进待办', async () => {
  // 同设备 id：本机已有 id=5 的改过版本
  const localVersion = noteRow(5, '新机改过的版本', 'NOTE-0005')
  await seedEntries({ note: [localVersion] })
  const device = store.getDeviceIdentitySync()

  // 构造同设备来源、同 id=5 但内容不同的旧包
  const incomingVersion = noteRow(5, '旧机改过的版本', 'NOTE-0005')
  const { buildTransferPackage } = await import('./logic')
  const pkg = buildTransferPackage({
    sourceDeviceId: device.deviceId,
    sourceDeviceName: device.deviceName,
    patrolRound: '夜班',
    selections: [{ moduleKey: 'note', rows: [incomingVersion] }],
  })

  const result = await service.importTransferPackage(JSON.stringify(pkg))
  assert.equal(result.conflicts, 1)
  const receipts = await service.loadReceipts()
  const conflict = receipts[0]
  assert.equal(conflict.status, RECEIPT_STATUS.CONFLICT)
  assert.ok(conflict.localAtImport && conflict.incoming)
  assert.equal(conflict.localAtImport.fields['简要描述'], '新机改过的版本')
  // 冲突项不进待办、本机不追加
  assert.deepEqual(await service.loadTodo(), [])
  assert.equal((await store.listRows('note')).length, 1)

  // 未确认前签字被拒
  await assert.rejects(() => service.signReceiptEntry(conflict.id, '复核员', 'x', 'incoming'), /冲突尚未确认/)

  // 接收人确认采用旧机原文
  const resolved = await service.confirmConflict(conflict.id, RESOLVE_CHOICE.INCOMING, '接收人小王')
  assert.equal(resolved.status, RECEIPT_STATUS.RESOLVED)
  // 采用旧机原文后以新 id 追加，本机原 id=5 仍保留
  const notes = await store.listRows('note')
  assert.equal(notes.length, 2)
  assert.equal(notes.find((r) => Number(r.id) === 5)!['简要描述'], '新机改过的版本')
  assert.equal(notes.find((r) => Number(r.id) === resolved.adoptedLocalId)!['简要描述'], '旧机改过的版本')
  // 进入待办
  assert.equal((await service.loadTodo()).length, 1)

  // 签本机原文也允许，且签字依据锁定本机快照
  const { receipt: signedLocal } = await service.signReceiptEntry(resolved.id, '复核员阿珍', '认本机', 'local')
  assert.equal(signedLocal.signedSnapshotHash, resolved.localAtImport?.snapshotHash)
  const found = await service.findSignedOriginal(resolved.id)
  assert.equal(found?.snapshot?.fields['简要描述'], '新机改过的版本')
})

test('端到端：跨设备同登记编号撞号不构成同出处，按新观察接收且不顶替本机记录', async () => {
  // 新机本机 id=1 NOTE-0001；旧机（不同设备）也有 id=1 NOTE-0001 但内容不同
  await seedEntries({ note: [noteRow(1, '新机自己的笔记', 'NOTE-0001')] })
  const { buildTransferPackage } = await import('./logic')
  const pkg = buildTransferPackage({
    sourceDeviceId: 'another-device-9999',
    sourceDeviceName: '另一台旧机',
    patrolRound: '夜班',
    selections: [{ moduleKey: 'note', rows: [noteRow(1, '旧机送来的笔记', 'NOTE-0001')] }],
  })
  const result = await service.importTransferPackage(JSON.stringify(pkg))
  assert.equal(result.received, 1)
  const receipts = await service.loadReceipts()
  assert.equal(receipts[0].status, RECEIPT_STATUS.RECEIVED)
  assert.equal(receipts[0].localAtImport, null)
  const notes = await store.listRows('note')
  // 本机 id=1 没被顶替，旧机观察以新 id 追加
  assert.equal(notes.find((r) => Number(r.id) === 1)!['简要描述'], '新机自己的笔记')
  assert.equal(notes.find((r) => Number(r.id) === 2)!['简要描述'], '旧机送来的笔记')
})

test('端到端：同出处内容一致时沿用本机既有记录，不重复转入、不覆盖', async () => {
  const shared = noteRow(7, '两机一致的版本', 'NOTE-0007')
  await seedEntries({ note: [shared] })
  const device = store.getDeviceIdentitySync()
  const { buildTransferPackage } = await import('./logic')
  const pkg = buildTransferPackage({
    sourceDeviceId: device.deviceId,
    sourceDeviceName: device.deviceName,
    patrolRound: '夜班',
    selections: [{ moduleKey: 'note', rows: [shared] }],
  })
  const before = (await store.listRows('note')).length
  const result = await service.importTransferPackage(JSON.stringify(pkg))
  assert.equal(result.received, 1)
  assert.equal(result.conflicts, 0)
  const after = await store.listRows('note')
  assert.equal(after.length, before, '内容一致不应追加本机记录')
  const receipt = (await service.loadReceipts())[0]
  assert.equal(receipt.existingLocalId, 7)
  assert.equal(receipt.adoptedLocalId, undefined)
  // 仍进入复核待办，接班人可对该原文签字
  assert.equal((await service.loadTodo()).length, 1)
})

test('端到端：篡改包内原文被哈希校验拒绝，且不产生任何接收条目', async () => {
  await seedEntries({ note: [noteRow(1, '新机笔记', 'NOTE-0001')] })
  const { buildTransferPackage } = await import('./logic')
  const pkg = buildTransferPackage({
    sourceDeviceId: 'dev-x',
    sourceDeviceName: '旧机',
    patrolRound: '夜班',
    selections: [{ moduleKey: 'note', rows: [noteRow(30, '原文', 'NOTE-0030')] }],
  })
  const tampered = JSON.parse(JSON.stringify(pkg))
  tampered.items[0].fields['简要描述'] = '被篡改'
  await assert.rejects(() => service.importTransferPackage(JSON.stringify(tampered)), /快照哈希校验失败/)
  assert.deepEqual(await service.loadReceipts(), [])
})

void typeModule
void NOTE_FIELDS
