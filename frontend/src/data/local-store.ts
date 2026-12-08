import { SEED_ROWS } from './seed'
import type { EntryRow, OfflineQueueItem, CrossModuleLink } from './types'
import type { TransferReceipt, TransferSignature } from '@/domain/transfer/types'

// ── IndexedDB 离线持久化层 ──
const DB_NAME = 'patrol-notes-db'
const DB_VERSION = 3
const ENTRIES_STORE = 'entries'
const QUEUE_STORE = 'offline-queue'
const LINKS_STORE = 'cross-links'
const SYNC_STORE = 'sync-meta'
const TRANSFER_RECEIPTS_STORE = 'transfer-receipts'
const TRANSFER_SIGS_STORE = 'transfer-signatures'
const TRANSFER_META_STORE = 'transfer-meta'

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

// ── IndexedDB 连接 ──
let dbPromise: Promise<IDBDatabase> | null = null

function openDB(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise
  if (typeof window === 'undefined' || !window.indexedDB) {
    return Promise.reject(new Error('IndexedDB 不可用'))
  }
  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    const request = window.indexedDB.open(DB_NAME, DB_VERSION)
    request.onupgradeneeded = (event) => {
      const db = (event.target as IDBOpenDBRequest).result
      if (!db.objectStoreNames.contains(ENTRIES_STORE)) {
        db.createObjectStore(ENTRIES_STORE, { keyPath: 'key' })
      }
      if (!db.objectStoreNames.contains(QUEUE_STORE)) {
        const queueStore = db.createObjectStore(QUEUE_STORE, { keyPath: 'id' })
        queueStore.createIndex('createdAt', 'createdAt')
      }
      if (!db.objectStoreNames.contains(LINKS_STORE)) {
        const linksStore = db.createObjectStore(LINKS_STORE, { keyPath: 'id' })
        linksStore.createIndex('sourceModule', 'sourceModule')
        linksStore.createIndex('targetModule', 'targetModule')
      }
      if (!db.objectStoreNames.contains(SYNC_STORE)) {
        db.createObjectStore(SYNC_STORE, { keyPath: 'key' })
      }
      // v3：换机接收清单、签字证据与设备标识
      if (!db.objectStoreNames.contains(TRANSFER_RECEIPTS_STORE)) {
        const receiptStore = db.createObjectStore(TRANSFER_RECEIPTS_STORE, { keyPath: 'id' })
        receiptStore.createIndex('packageId', 'packageId')
        receiptStore.createIndex('itemKey', 'itemKey', { unique: true })
        receiptStore.createIndex('receiptNo', 'receiptNo', { unique: true })
        receiptStore.createIndex('status', 'status')
      }
      if (!db.objectStoreNames.contains(TRANSFER_SIGS_STORE)) {
        const sigStore = db.createObjectStore(TRANSFER_SIGS_STORE, { keyPath: 'id' })
        sigStore.createIndex('receiptId', 'receiptId')
        sigStore.createIndex('snapshotHash', 'snapshotHash')
      }
      if (!db.objectStoreNames.contains(TRANSFER_META_STORE)) {
        db.createObjectStore(TRANSFER_META_STORE, { keyPath: 'key' })
      }
    }
    request.onsuccess = (event) => {
      resolve((event.target as IDBOpenDBRequest).result)
    }
    request.onerror = () => void reject(request.error || new Error('IndexedDB 打开失败'))
    request.onblocked = () => {
      console.warn('IndexedDB 被阻塞，关闭旧连接后重试')
      setTimeout(() => { dbPromise = null; void openDB() }, 1000)
    }
  })
  return dbPromise
}

async function idbGet(storeName: string, key: string): Promise<unknown> {
  const db = await openDB()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly')
    const store = tx.objectStore(storeName)
    const request = store.get(key)
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

async function idbPut(storeName: string, value: unknown): Promise<void> {
  const db = await openDB()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite')
    const store = tx.objectStore(storeName)
    const request = store.put(value)
    request.onsuccess = () => resolve()
    request.onerror = () => reject(request.error)
  })
}

async function idbDelete(storeName: string, key: string): Promise<void> {
  const db = await openDB()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite')
    const store = tx.objectStore(storeName)
    const request = store.delete(key)
    request.onsuccess = () => resolve()
    request.onerror = () => reject(request.error)
  })
}

async function idbGetAll(storeName: string): Promise<unknown[]> {
  const db = await openDB()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly')
    const store = tx.objectStore(storeName)
    const request = store.getAll()
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

// ── localStorage 回退 ──
const STORAGE_KEY = 'patrol-notes:entries'

/** 兼容浏览器 window 与无 window 的全局 localStorage（含离线测试环境） */
function storage(): Storage | null {
  if (typeof window !== 'undefined' && window.localStorage) return window.localStorage
  const g = globalThis as unknown as { localStorage?: Storage }
  return g.localStorage ?? null
}

function readStorage(): Record<string, EntryRow[]> {
  const fallback = clone(SEED_ROWS)
  const ls = storage()
  if (!ls) return fallback
  const raw = ls.getItem(STORAGE_KEY)
  if (!raw) {
    ls.setItem(STORAGE_KEY, JSON.stringify(fallback))
    return fallback
  }
  try {
    const parsed = JSON.parse(raw) as Record<string, EntryRow[]>
    return { ...fallback, ...parsed }
  } catch {
    ls.setItem(STORAGE_KEY, JSON.stringify(fallback))
    return fallback
  }
}

// ── 内存缓存 ──
let cache: Record<string, EntryRow[]> | null = null

async function ensureCache(): Promise<Record<string, EntryRow[]>> {
  if (cache) return cache
  try {
    const stored = await idbGet(ENTRIES_STORE, 'entries') as Record<string, EntryRow[]> | undefined
    if (stored && Object.keys(stored).length > 0) {
      cache = { ...clone(SEED_ROWS), ...stored }
    } else {
      cache = readStorage()
      await persistCache()
    }
  } catch {
    cache = readStorage()
  }
  return cache
}

async function persistCache(): Promise<void> {
  if (!cache) return
  const ls = storage()
  try {
    await idbPut(ENTRIES_STORE, { key: 'entries', value: cache })
    ls?.setItem(STORAGE_KEY, JSON.stringify(cache))
  } catch {
    ls?.setItem(STORAGE_KEY, JSON.stringify(cache))
  }
}

export async function allRows(): Promise<Record<string, EntryRow[]>> {
  return ensureCache()
}

export function allRowsSync(): Record<string, EntryRow[]> {
  if (cache) return cache
  return readStorage()
}

export async function listRows(key: string): Promise<EntryRow[]> {
  const all = await ensureCache()
  return all[key] ?? []
}

export async function saveRows(key: string, rows: EntryRow[]): Promise<void> {
  const all = await ensureCache()
  const next = { ...all, [key]: rows }
  cache = next
  await persistCache()
}

export async function resetRows(key: string): Promise<EntryRow[]> {
  const rows = clone(SEED_ROWS[key] ?? [])
  await saveRows(key, rows)
  return rows
}

export function storageKey(): string {
  return STORAGE_KEY
}

/** 复位内存缓存：仅供测试切换种子数据使用，业务流程不应调用 */
export function __resetEntriesCache(): void {
  cache = null
}

// ── 离线队列管理 ──
export async function enqueueOffline(item: Omit<OfflineQueueItem, 'id' | 'createdAt' | 'retryCount'>): Promise<string> {
  const id = `offline-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`
  const queueItem: OfflineQueueItem = { ...item, id, createdAt: Date.now(), retryCount: 0 }
  try {
    await idbPut(QUEUE_STORE, queueItem)
  } catch {
    // localStorage fallback
  }
  return id
}

export async function getPendingQueue(): Promise<OfflineQueueItem[]> {
  try {
    const items = await idbGetAll(QUEUE_STORE) as OfflineQueueItem[]
    return items.sort((a, b) => a.createdAt - b.createdAt)
  } catch {
    return []
  }
}

export async function updateQueueItem(id: string, updates: Partial<OfflineQueueItem>): Promise<void> {
  try {
    const existing = await idbGet(QUEUE_STORE, id) as OfflineQueueItem | undefined
    if (existing) {
      await idbPut(QUEUE_STORE, { ...existing, ...updates })
    }
  } catch {
    // ignore
  }
}

export async function removeQueueItem(id: string): Promise<void> {
  try {
    await idbDelete(QUEUE_STORE, id)
  } catch {
    // ignore
  }
}

export async function clearQueue(): Promise<void> {
  // clearing not needed currently
}

// ── 跨模块关联 ──
export async function createLink(link: Omit<CrossModuleLink, 'id' | 'createdAt'>): Promise<string> {
  const id = `link-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`
  const fullLink: CrossModuleLink = { ...link, id, createdAt: Date.now() }
  try {
    await idbPut(LINKS_STORE, fullLink)
  } catch {
    // ignore
  }
  return id
}

export async function getLinksBySource(sourceModule: string, sourceId: number): Promise<CrossModuleLink[]> {
  try {
    const all = await idbGetAll(LINKS_STORE) as CrossModuleLink[]
    return all.filter(l => l.sourceModule === sourceModule && l.sourceId === sourceId)
  } catch {
    return []
  }
}

export async function getLinksByTarget(targetModule: string, targetId: number): Promise<CrossModuleLink[]> {
  try {
    const all = await idbGetAll(LINKS_STORE) as CrossModuleLink[]
    return all.filter(l => l.targetModule === targetModule && l.targetId === targetId)
  } catch {
    return []
  }
}

// ── 同步元数据 ──
export async function getSyncMeta(key: string): Promise<number> {
  try {
    const meta = await idbGet(SYNC_STORE, key) as { key: string; lastSynced: number } | undefined
    return meta?.lastSynced ?? 0
  } catch {
    return 0
  }
}

export async function setSyncMeta(key: string, lastSynced: number): Promise<void> {
  try {
    await idbPut(SYNC_STORE, { key, lastSynced })
  } catch {
    // ignore
  }
}

// ── 换机接收：设备标识 ──
const DEVICE_META_KEY = 'patrol-notes:device'
const RECEIPTS_LS_KEY = 'patrol-notes:transfer-receipts'
const SIGS_LS_KEY = 'patrol-notes:transfer-signatures'
const RECEIPT_SEQ_KEY = 'receipt-seq'

export type DeviceIdentity = { deviceId: string; deviceName: string; createdAt: number }

function randomDeviceId(): string {
  const rand = typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID().replace(/-/g, '')
    : `dev-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
  return rand
}

/** 每台手机首次使用换机功能时生成固定设备标识，之后不变 */
export async function getDeviceIdentity(): Promise<DeviceIdentity> {
  try {
    const stored = await idbGet(TRANSFER_META_STORE, DEVICE_META_KEY) as DeviceIdentity | undefined
    if (stored?.deviceId) return stored
    const identity = { deviceId: randomDeviceId(), deviceName: `巡检设备-${randomDeviceId().slice(0, 6)}`, createdAt: Date.now() }
    await idbPut(TRANSFER_META_STORE, { key: DEVICE_META_KEY, ...identity })
    return identity
  } catch {
    return getDeviceIdentitySync()
  }
}

export function getDeviceIdentitySync(): DeviceIdentity {
  const ls = storage()
  if (ls) {
    const raw = ls.getItem(DEVICE_META_KEY)
    if (raw) {
      try {
        return JSON.parse(raw) as DeviceIdentity
      } catch {
        // fallthrough
      }
    }
    const identity = { deviceId: randomDeviceId(), deviceName: `巡检设备-${randomDeviceId().slice(0, 6)}`, createdAt: Date.now() }
    ls.setItem(DEVICE_META_KEY, JSON.stringify(identity))
    return identity
  }
  return { deviceId: randomDeviceId(), deviceName: '无设备环境', createdAt: Date.now() }
}

function readReceiptsFallback(): TransferReceipt[] {
  const ls = storage()
  if (!ls) return []
  try {
    return JSON.parse(ls.getItem(RECEIPTS_LS_KEY) ?? '[]') as TransferReceipt[]
  } catch {
    return []
  }
}

function writeReceiptsFallback(rows: TransferReceipt[]): void {
  storage()?.setItem(RECEIPTS_LS_KEY, JSON.stringify(rows))
}

function readSigsFallback(): TransferSignature[] {
  const ls = storage()
  if (!ls) return []
  try {
    return JSON.parse(ls.getItem(SIGS_LS_KEY) ?? '[]') as TransferSignature[]
  } catch {
    return []
  }
}

function writeSigsFallback(rows: TransferSignature[]): void {
  storage()?.setItem(SIGS_LS_KEY, JSON.stringify(rows))
}

// ── 换机接收：接收清单 ──

export async function listTransferReceipts(): Promise<TransferReceipt[]> {
  try {
    const rows = (await idbGetAll(TRANSFER_RECEIPTS_STORE)) as TransferReceipt[]
    return rows.sort((a, b) => a.firstReceivedAt - b.firstReceivedAt)
  } catch {
    return readReceiptsFallback()
  }
}

export async function getTransferReceipt(itemKey: string): Promise<TransferReceipt | undefined> {
  const rows = await listTransferReceipts()
  return rows.find((r) => r.itemKey === itemKey)
}

export async function saveTransferReceipt(receipt: TransferReceipt): Promise<void> {
  try {
    await idbPut(TRANSFER_RECEIPTS_STORE, receipt)
  } catch {
    const rows = readReceiptsFallback().filter((r) => r.id !== receipt.id)
    rows.push(receipt)
    writeReceiptsFallback(rows)
  }
}

export async function saveTransferReceipts(receipts: TransferReceipt[]): Promise<void> {
  try {
    const db = await openDB()
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(TRANSFER_RECEIPTS_STORE, 'readwrite')
      const store = tx.objectStore(TRANSFER_RECEIPTS_STORE)
      for (const receipt of receipts) store.put(receipt)
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error)
    })
  } catch {
    writeReceiptsFallback(receipts)
  }
}

/** 接收编号序列：只增不减，重复导入不消耗新号 */
export async function nextReceiptSeq(): Promise<number> {
  try {
    const meta = (await idbGet(TRANSFER_META_STORE, RECEIPT_SEQ_KEY)) as { key: string; seq: number } | undefined
    const seq = (meta?.seq ?? 0) + 1
    await idbPut(TRANSFER_META_STORE, { key: RECEIPT_SEQ_KEY, seq })
    return seq
  } catch {
    const ls = storage()
    if (!ls) return Date.now()
    const seq = Number(ls.getItem(RECEIPT_SEQ_KEY) ?? '0') + 1
    ls.setItem(RECEIPT_SEQ_KEY, String(seq))
    return seq
  }
}

// ── 换机接收：签字证据（只追加） ──

export async function listTransferSignatures(): Promise<TransferSignature[]> {
  try {
    const rows = (await idbGetAll(TRANSFER_SIGS_STORE)) as TransferSignature[]
    return rows.sort((a, b) => a.signedAt - b.signedAt)
  } catch {
    return readSigsFallback()
  }
}

export async function appendTransferSignature(signature: TransferSignature): Promise<void> {
  try {
    await idbPut(TRANSFER_SIGS_STORE, signature)
  } catch {
    const rows = readSigsFallback()
    rows.push(signature)
    writeSigsFallback(rows)
  }
}