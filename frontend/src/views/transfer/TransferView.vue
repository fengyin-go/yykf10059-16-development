<template>
  <section class="page transfer-page" data-testid="transfer-page">
    <header class="page-head">
      <div>
        <h2>换机接收</h2>
        <p class="page-desc">
          旧机把选中观察打包带走，新机离线导入后逐条填写接收清单；接收编号首次确定不变，冲突两份原文并排留存，签字依据只追加不覆盖。
        </p>
      </div>
      <div class="device-badge" data-testid="device-badge">
        <span class="device-label">本机设备</span>
        <strong>{{ device.deviceName || '读取中…' }}</strong>
        <code>{{ device.deviceId }}</code>
      </div>
    </header>

    <nav class="tab-bar" role="tablist">
      <button
        v-for="tab in tabs"
        :key="tab.key"
        class="tab-btn"
        :class="{ active: activeTab === tab.key }"
        type="button"
        role="tab"
        :data-testid="`tab-${tab.key}`"
        @click="switchTab(tab.key)"
      >
        {{ tab.label }}
        <em v-if="tab.badge" class="tab-badge">{{ tab.badge }}</em>
      </button>
    </nav>

    <p v-if="message" class="result-banner" :class="messageKind" data-testid="result-banner">{{ message }}</p>

    <!-- ── 旧机打包 ── -->
    <div v-if="activeTab === 'export'" class="tab-panel" data-testid="panel-export">
      <div class="panel-card">
        <h3>第一步：选择要带走的观察</h3>
        <label class="create-field">
          <span>巡次 / 班次</span>
          <input v-model="patrolRound" data-testid="patrol-round" placeholder="例如：夜班 2026-12-08" />
        </label>
        <label class="create-field">
          <span>模块</span>
          <select v-model="exportModule" data-testid="export-module" @change="loadExportRows">
            <option v-for="m in exportableModules" :key="m.key" :value="m.key">{{ m.name }}</option>
          </select>
        </label>
        <div class="table-scroll"><table class="data-table">
          <thead>
            <tr>
              <th style="width: 40px">选择</th>
              <th>本机id（日志编号）</th>
              <th>登记编号</th>
              <th>状态</th>
              <th>摘要</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in exportRows" :key="String(row.id)">
              <td>
                <input
                  type="checkbox"
                  :value="Number(row.id)"
                  v-model="selectedIds"
                  :data-testid="`pick-${row.id}`"
                />
              </td>
              <td>{{ row.id }}</td>
              <td>{{ row['登记编号'] ?? '—' }}</td>
              <td>{{ row.status }}</td>
              <td>{{ summaryText(row) }}</td>
            </tr>
            <tr v-if="!exportRows.length">
              <td colspan="5" class="empty-state">该模块暂无观察</td>
            </tr>
          </tbody>
        </table></div>
        <div class="page-actions" style="margin-top: 12px">
          <button class="btn" type="button" data-testid="pick-all" @click="toggleAll">
            {{ allSelected ? '清空选择' : '全选本页' }}
          </button>
          <button class="btn primary" type="button" data-testid="build-package" :disabled="!selectedIds.length" @click="buildPackage">
            打包选中 {{ selectedIds.length }} 条并下载换机文件
          </button>
        </div>
        <p v-if="lastPackage" class="package-info" data-testid="package-info">
          已生成换机包 <code>{{ lastPackage.packageId }}</code>，共 {{ lastPackage.items.length }} 条观察，
          每条均含原导出时日志编号与快照哈希。
        </p>
      </div>
    </div>

    <!-- ── 新机导入 ── -->
    <div v-if="activeTab === 'import'" class="tab-panel" data-testid="panel-import">
      <div class="panel-card">
        <h3>第二步：离线导入换机文件</h3>
        <p class="page-desc">
          支持锁屏中断后接着收同一原包；重复导入只保留首次接收编号，不会覆盖本机已有记录。
        </p>
        <input
          ref="fileInput"
          type="file"
          accept="application/json,.json"
          data-testid="import-file"
          @change="onFileChange"
        />
        <div class="page-actions" style="margin-top: 12px">
          <button class="btn primary" type="button" data-testid="do-import" :disabled="!pendingFile || importing" @click="doImport">
            {{ importing ? '逐条接收中…' : '开始离线导入' }}
          </button>
        </div>
        <div v-if="lastImport" class="import-result" data-testid="import-result">
          <h4>接收结果（逐条可追溯）</h4>
          <div class="stat-row">
            <article class="stat-card"><span class="stat-label">包内观察</span><strong class="stat-value">{{ lastImport.total }}</strong></article>
            <article class="stat-card"><span class="stat-label">新接收</span><strong class="stat-value">{{ lastImport.received }}</strong></article>
            <article class="stat-card"><span class="stat-label">冲突待核对</span><strong class="stat-value">{{ lastImport.conflicts }}</strong></article>
            <article class="stat-card"><span class="stat-label">重复跳过</span><strong class="stat-value">{{ lastImport.duplicates }}</strong></article>
          </div>
          <div class="table-scroll"><table class="data-table">
            <thead><tr><th>接收编号</th><th>状态</th><th>说明</th></tr></thead>
            <tbody>
              <tr v-for="o in lastImport.outcomes" :key="o.itemKey">
                <td>{{ o.receiptNo }}</td>
                <td>
                  <span class="badge" :class="badgeClass(o.status)">{{ o.status }}</span>
                </td>
                <td>{{ o.message }}</td>
              </tr>
            </tbody>
          </table></div>
          <button class="btn" type="button" @click="switchTab('receipts')">前往接收清单核对冲突</button>
        </div>
      </div>
    </div>

    <!-- ── 接收清单 ── -->
    <div v-if="activeTab === 'receipts'" class="tab-panel" data-testid="panel-receipts">
      <form class="filter-bar" @submit.prevent="reloadReceipts">
        <label class="filter-item">
          <span>状态</span>
          <select v-model="receiptFilter.status" data-testid="receipt-status-filter">
            <option value="">全部</option>
            <option v-for="s in statusOptions" :key="s" :value="s">{{ s }}</option>
          </select>
        </label>
        <label class="filter-item">
          <span>关键词（接收编号/原编号/巡次）</span>
          <input v-model="receiptFilter.keyword" data-testid="receipt-keyword" placeholder="按编号或巡次检索" />
        </label>
        <button class="btn" data-testid="receipt-query" type="submit">查询</button>
        <button class="btn ghost" type="button" @click="resetReceiptFilter">重置</button>
      </form>
      <div class="table-scroll"><table class="data-table">
        <thead>
          <tr>
            <th>接收编号</th>
            <th>巡次</th>
            <th>来源设备</th>
            <th>模块</th>
            <th>原机日志编号</th>
            <th>原登记编号</th>
            <th>状态</th>
            <th>待办</th>
            <th>签字</th>
            <th>操作</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="r in receipts" :key="r.id" :data-testid="`receipt-row-${r.receiptNo}`">
            <td>{{ r.receiptNo }}</td>
            <td>{{ r.patrolRound }}</td>
            <td>{{ r.sourceDeviceName }}</td>
            <td>{{ moduleName(r.moduleKey) }}</td>
            <td>{{ r.sourceRowId }}</td>
            <td>{{ r.sourceRegNo }}</td>
            <td><span class="badge" :class="badgeClass(r.status)">{{ r.status }}</span></td>
            <td>{{ todoLabel(r) }}</td>
            <td>{{ r.signedAt ? `${r.signedBy} 已签` : '未签' }}</td>
            <td>
              <RouterLink class="link" :to="`/transfer/receipt/${r.id}`" :data-testid="`detail-${r.receiptNo}`">
                接收详情
              </RouterLink>
            </td>
          </tr>
          <tr v-if="!receipts.length">
            <td colspan="10" class="empty-state">暂无接收清单，请先在「新机导入」页签导入换机文件</td>
          </tr>
        </tbody>
      </table></div>
    </div>

    <!-- ── 复核待办 ── -->
    <div v-if="activeTab === 'todo'" class="tab-panel" data-testid="panel-todo">
      <p class="page-desc">
        只有已接收或冲突已确认的观察会进入待办；仍有两份原文待核对的冲突项留在接收清单，不会出现在这里。
      </p>
      <div class="table-scroll"><table class="data-table">
        <thead>
          <tr>
            <th>接收编号</th>
            <th>模块</th>
            <th>来源设备 / 原编号</th>
            <th>状态</th>
            <th>可用原文出处</th>
            <th>操作</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="t in todo" :key="t.receiptId">
            <td>{{ t.receiptNo }}</td>
            <td>{{ moduleName(t.moduleKey) }}</td>
            <td>{{ t.sourceDeviceName }} / {{ t.sourceRegNo }}</td>
            <td><span class="badge" :class="badgeClass(t.status)">{{ t.status }}</span></td>
            <td>{{ t.usableOrigin ?? '—' }}</td>
            <td class="row-actions">
              <RouterLink class="link" :to="`/transfer/receipt/${t.receiptId}`">核对并签字</RouterLink>
            </td>
          </tr>
          <tr v-if="!todo.length">
            <td colspan="6" class="empty-state">待办为空：没有可取出签字的已接收观察</td>
          </tr>
        </tbody>
      </table></div>
      <div class="page-actions" style="margin-top: 12px">
        <button class="btn primary" type="button" data-testid="take-next" :disabled="!todo.length" @click="takeNext">
          接班人取下一笔
        </button>
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { MODULES, MODULE_BY_KEY } from '@/data/modules'
import { listRows } from '@/data/local-store'
import type { EntryRow } from '@/data/types'
import {
  currentDevice,
  downloadTransferPackage,
  exportTransferPackage,
  importTransferPackage,
  loadReceipts,
  loadTodo,
  takeNextTodo,
} from '@/domain/transfer/service'
import { RECEIPT_STATUS } from '@/domain/transfer/types'
import type {
  ImportResult,
  TransferPackage,
  TransferReceipt,
  TransferTodoItem,
} from '@/domain/transfer/types'

const TAB_DEFS = [
  { key: 'export', label: '旧机打包' },
  { key: 'import', label: '新机导入' },
  { key: 'receipts', label: '接收清单' },
  { key: 'todo', label: '复核待办' },
] as const

type TabKey = (typeof TAB_DEFS)[number]['key']
const activeTab = ref<TabKey>('export')
const device = ref({ deviceId: '', deviceName: '' })

// ── 打包 ──
const exportableModules = MODULES.filter((m) => ['note', 'defect', 'reading', 'temp', 'vibration', 'photo'].includes(m.key))
const exportModule = ref('note')
const exportRows = ref<EntryRow[]>([])
const selectedIds = ref<number[]>([])
const patrolRound = ref('')
const lastPackage = ref<TransferPackage | null>(null)

// ── 导入 ──
const fileInput = ref<HTMLInputElement | null>(null)
const pendingFile = ref<File | null>(null)
const importing = ref(false)
const lastImport = ref<ImportResult | null>(null)

// ── 清单 ──
const receipts = ref<TransferReceipt[]>([])
const receiptFilter = ref<{ status: string; keyword: string }>({ status: '', keyword: '' })
const statusOptions = [RECEIPT_STATUS.PENDING, RECEIPT_STATUS.RECEIVED, RECEIPT_STATUS.CONFLICT, RECEIPT_STATUS.RESOLVED, RECEIPT_STATUS.DUPLICATE]

// ── 待办 ──
const todo = ref<TransferTodoItem[]>([])

const message = ref('')
const messageKind = ref<'ok' | 'err'>('ok')

const conflictCount = computed(() => receipts.value.filter((r) => r.status === RECEIPT_STATUS.CONFLICT).length)
const todoBadge = computed(() => todo.value.length || undefined)

/** 页签角标：接收清单显示冲突数，待办显示可签字数 */
const tabs = computed(() =>
  TAB_DEFS.map((t) => ({
    ...t,
    badge: t.key === 'receipts' ? conflictCount.value || undefined : t.key === 'todo' ? todoBadge.value : undefined,
  })),
)

function moduleName(key: string): string {
  return MODULE_BY_KEY.get(key)?.name ?? key
}

function summaryText(row: EntryRow): string {
  const meta = MODULE_BY_KEY.get(exportModule.value)
  const field = meta?.fields.find((f) => f.includes('描述') || f.includes('部位') || f.includes('读数'))
  return field ? String(row[field] ?? '—') : '—'
}

const allSelected = computed(() => exportRows.value.length > 0 && selectedIds.value.length === exportRows.value.length)

function toggleAll() {
  selectedIds.value = allSelected.value ? [] : exportRows.value.map((r) => Number(r.id))
}

async function loadExportRows() {
  selectedIds.value = []
  exportRows.value = await listRows(exportModule.value)
}

async function buildPackage() {
  message.value = ''
  try {
    const result = await exportTransferPackage(
      [{ moduleKey: exportModule.value, rowIds: selectedIds.value }],
      patrolRound.value,
    )
    lastPackage.value = result.pkg
    downloadTransferPackage(result.pkg)
    message.value = `换机文件已生成并下载：${result.filename}`
    messageKind.value = 'ok'
  } catch (error) {
    message.value = error instanceof Error ? error.message : '打包失败'
    messageKind.value = 'err'
  }
}

function onFileChange(event: Event) {
  const input = event.target as HTMLInputElement
  pendingFile.value = input.files?.[0] ?? null
}

async function doImport() {
  if (!pendingFile.value) return
  importing.value = true
  message.value = ''
  try {
    const raw = await pendingFile.value.text()
    lastImport.value = await importTransferPackage(raw)
    message.value = lastImport.value.message
    messageKind.value = 'ok'
    await reloadReceipts()
    await reloadTodo()
  } catch (error) {
    message.value = error instanceof Error ? error.message : '导入失败'
    messageKind.value = 'err'
  } finally {
    importing.value = false
    if (fileInput.value) fileInput.value.value = ''
    pendingFile.value = null
  }
}

async function reloadReceipts() {
  receipts.value = await loadReceipts({
    status: receiptFilter.value.status || undefined,
    keyword: receiptFilter.value.keyword || undefined,
  })
}

function resetReceiptFilter() {
  receiptFilter.value = { status: '', keyword: '' }
  void reloadReceipts()
}

async function reloadTodo() {
  todo.value = await loadTodo()
}

async function takeNext() {
  message.value = ''
  try {
    const next = await takeNextTodo('接班人')
    if (!next) {
      message.value = '待办已空'
    } else {
      message.value = `已取出接收编号 ${next.receiptNo}，请在接收详情页核对原文并签字`
      messageKind.value = 'ok'
    }
    await reloadTodo()
    await reloadReceipts()
  } catch (error) {
    message.value = error instanceof Error ? error.message : '取出失败'
    messageKind.value = 'err'
  }
}

function badgeClass(status: string): string {
  if (status === RECEIPT_STATUS.CONFLICT) return 'badge-danger'
  if (status === RECEIPT_STATUS.RESOLVED || status === RECEIPT_STATUS.RECEIVED) return 'badge-ok'
  if (status === RECEIPT_STATUS.DUPLICATE) return 'badge-muted'
  return 'badge-warning'
}

function todoLabel(r: TransferReceipt): string {
  if (r.signedAt) return '已签字'
  if (r.todoTaken) return '已取出'
  if (r.todoQueued) return '待办中'
  return '未进待办（待核对）'
}

async function switchTab(key: TabKey) {
  activeTab.value = key
  if (key === 'receipts') await reloadReceipts()
  if (key === 'todo') await reloadTodo()
}

onMounted(async () => {
  device.value = await currentDevice()
  await loadExportRows()
  await reloadReceipts()
  await reloadTodo()
})
</script>

<style scoped>
.transfer-page { padding: 4px 0 24px; }
.device-badge {
  display: flex;
  flex-direction: column;
  gap: 2px;
  background: #fff;
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 10px 14px;
  min-width: 220px;
}
.device-label { font-size: 12px; color: var(--muted); }
.device-badge code { font-size: 11px; color: var(--muted); word-break: break-all; }
.tab-bar { display: flex; gap: 8px; border-bottom: 2px solid var(--border); margin-bottom: 16px; flex-wrap: wrap; }
.tab-btn {
  border: none;
  background: none;
  padding: 10px 16px;
  font-size: 14px;
  color: var(--muted);
  cursor: pointer;
  border-bottom: 3px solid transparent;
  margin-bottom: -2px;
  display: flex;
  align-items: center;
  gap: 6px;
}
.tab-btn.active { color: #173c32; font-weight: 700; border-bottom-color: #173c32; }
.tab-badge {
  font-style: normal;
  background: #b42318;
  color: #fff;
  border-radius: 999px;
  font-size: 11px;
  padding: 1px 7px;
}
.panel-card { background: #fff; border: 1px solid var(--border); border-radius: 10px; padding: 18px; }
.result-banner { padding: 10px 14px; border-radius: 8px; font-size: 13px; }
.result-banner.ok { background: #ecfdf3; color: #067647; border: 1px solid #abefc6; }
.result-banner.err { background: #fef3f2; color: #b42318; border: 1px solid #fecdca; }
.package-info, .import-result { margin-top: 14px; font-size: 13px; }
.package-info code, .device-badge code { font-family: "IBM Plex Mono", monospace; }
.badge { padding: 2px 10px; border-radius: 999px; font-size: 12px; white-space: nowrap; }
.badge-ok { background: #d1fadf; color: #05603a; }
.badge-warning { background: #fef0c7; color: #b54708; }
.badge-danger { background: #fee4e2; color: #b42318; }
.badge-muted { background: #e5e7eb; color: #475467; }
.import-result h4 { margin: 12px 0 8px; }
select { font: inherit; border: 1px solid #9eafa4; border-radius: 6px; padding: 8px; min-width: 160px; }
</style>
