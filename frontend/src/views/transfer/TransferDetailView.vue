<template>
  <section class="page detail-page" data-testid="receipt-detail">
    <RouterLink to="/transfer" class="back-link">← 返回接收清单</RouterLink>

    <div v-if="!receipt" class="empty-state panel-card">接收条目不存在或已被清理。</div>

    <template v-else>
      <header class="page-head">
        <div>
          <h2>接收详情 {{ receipt.receiptNo }}</h2>
          <p class="page-desc">
            包 <code>{{ receipt.packageId }}</code> ｜ 巡次「{{ receipt.patrolRound }}」｜
            当前状态
            <span class="badge" :class="badgeClass(receipt.status)">{{ receipt.status }}</span>
          </p>
        </div>
      </header>

      <!-- 出处与追溯信息 -->
      <div class="panel-card provenance">
        <dl class="dag-detail">
          <dt>来源设备</dt><dd>{{ receipt.sourceDeviceName }}（{{ receipt.sourceDeviceId }}）</dd>
          <dt>所属模块</dt><dd>{{ moduleName(receipt.moduleKey) }}</dd>
          <dt>原导出时日志编号</dt><dd>原机记录 id {{ receipt.sourceRowId }} ｜ 登记编号 {{ receipt.sourceRegNo }}</dd>
          <dt>首次接收时间</dt><dd>{{ formatTime(receipt.firstReceivedAt) }}</dd>
          <dt>本机记录去向</dt>
          <dd>
            <template v-if="receipt.adoptedLocalId">
              以新本机 id {{ receipt.adoptedLocalId }} 追加转入，未覆盖本机原记录
            </template>
            <template v-else-if="receipt.existingLocalId">
              同出处内容一致，沿用本机既有记录 id {{ receipt.existingLocalId }}，未重复转入
            </template>
            <template v-else>尚未转入（冲突确认采用旧机原文后转入）</template>
          </dd>
          <dt>冲突确认</dt>
          <dd>
            <template v-if="receipt.status === '有冲突'">待核对，两份原文均留存下方</template>
            <template v-else-if="receipt.resolveChoice">
              {{ receipt.resolveChoice }}（{{ receipt.resolvedBy }} 于 {{ formatTime(receipt.resolvedAt) }} 确认）
            </template>
            <template v-else>无冲突</template>
          </dd>
        </dl>
      </div>

      <!-- 两份原文并排 -->
      <h3 class="compare-title">原文核对（各带出处与快照哈希）</h3>
      <div class="compare-grid">
        <article class="snapshot-card incoming" data-testid="snapshot-incoming">
          <header>
            <strong>旧机送来的原文</strong>
            <span class="origin-tag">{{ originIncoming }}</span>
          </header>
          <p class="hash-line">快照哈希：<code>{{ receipt.incoming.snapshotHash }}</code></p>
          <p class="hash-line">导出时刻：{{ formatTime(receipt.incoming.exportedAt) }}</p>
          <dl class="field-list">
            <template v-for="key in fieldKeys(receipt.incoming.fields)" :key="key">
              <dt>{{ key }}</dt><dd>{{ receipt.incoming.fields[key] || '—' }}</dd>
            </template>
            <dt>导出时状态</dt><dd>{{ receipt.incoming.status }}</dd>
          </dl>
        </article>

        <article class="snapshot-card local" data-testid="snapshot-local">
          <header>
            <strong>新机本机原文（导入瞬间留存）</strong>
            <span class="origin-tag">{{ originLocal }}</span>
          </header>
          <template v-if="receipt.localAtImport">
            <p class="hash-line">快照哈希：<code>{{ receipt.localAtImport.snapshotHash }}</code></p>
            <p class="hash-line">留存时刻：{{ formatTime(receipt.localAtImport.exportedAt) }}</p>
            <dl class="field-list">
              <template v-for="key in fieldKeys(receipt.localAtImport.fields)" :key="key">
                <dt>{{ key }}</dt><dd>{{ receipt.localAtImport.fields[key] || '—' }}</dd>
              </template>
              <dt>当时状态</dt><dd>{{ receipt.localAtImport.status }}</dd>
            </dl>
          </template>
          <p v-else class="empty-state">新机没有同出处记录（跨设备同编号不算同出处，不会顶替）。</p>
        </article>
      </div>

      <!-- 冲突确认操作 -->
      <div v-if="receipt.status === '有冲突'" class="panel-card action-box" data-testid="conflict-actions">
        <h3>冲突处理</h3>
        <p class="page-desc">
          同一条观察在两部手机上分别改过。确认采用哪一份后才进入复核待办；无论怎么选，两份原文都永久留在本清单。
        </p>
        <div class="page-actions">
          <button class="btn primary" type="button" data-testid="resolve-incoming" @click="resolve('采用旧机原文')">
            采用旧机原文（以新本机 id 转入）
          </button>
          <button class="btn" type="button" data-testid="resolve-local" @click="resolve('保留本机原文')">
            保留新机本机原文
          </button>
        </div>
      </div>

      <!-- 签字区 -->
      <div class="panel-card action-box" data-testid="sign-box">
        <h3>复核签字</h3>
        <template v-if="receipt.signedAt">
          <div class="locked-evidence" data-testid="locked-evidence">
            <p>✅ 已于 {{ formatTime(receipt.signedAt) }} 由 <strong>{{ receipt.signedBy }}</strong> 签字，依据锁定不可更改。</p>
            <p>签字出处：{{ receipt.signedOrigin }}</p>
            <p>锁定快照哈希：<code>{{ receipt.signedSnapshotHash }}</code></p>
            <p>对应日志复核记录 id：{{ receipt.signedReviewId }}（可在「日志复核」模块按记录编号 {{ receipt.receiptNo }} 反查）</p>
            <details>
              <summary>按签字找回的原文</summary>
              <pre class="signed-json">{{ signedJson }}</pre>
            </details>
          </div>
        </template>
        <template v-else>
          <p v-if="receipt.status === '有冲突'" class="page-desc">冲突尚未确认，不能签字；请先在上方确认采用哪一份原文。</p>
          <form v-else class="sign-form" @submit.prevent="submitSign">
            <label class="create-field">
              <span>复核人员</span>
              <input v-model="reviewer" data-testid="sign-reviewer" required />
            </label>
            <label class="create-field">
              <span>复核意见</span>
              <input v-model="comment" data-testid="sign-comment" placeholder="可选" />
            </label>
            <label class="create-field">
              <span>签字所依据的原文</span>
              <select v-model="which" data-testid="sign-which">
                <option value="incoming">{{ originIncoming }}</option>
                <option v-if="receipt.localAtImport" value="local">{{ originLocal }}</option>
              </select>
            </label>
            <div class="page-actions">
              <button class="btn primary" type="submit" data-testid="sign-submit">确认签字</button>
            </div>
          </form>
        </template>
      </div>

      <p v-if="message" class="result-banner" :class="messageKind">{{ message }}</p>
    </template>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { MODULE_BY_KEY } from '@/data/modules'
import {
  confirmConflict,
  findSignedOriginal,
  signReceiptEntry,
} from '@/domain/transfer/service'
import { originLabel } from '@/domain/transfer/logic'
import { RECEIPT_STATUS, RESOLVE_CHOICE } from '@/domain/transfer/types'
import type { TransferItem, TransferReceipt } from '@/domain/transfer/types'

const props = defineProps<{ id: string }>()

const receipt = ref<TransferReceipt | null>(null)
const signedSnapshot = ref<TransferItem | null>(null)
const reviewer = ref('')
const comment = ref('')
const which = ref<'incoming' | 'local'>('incoming')
const message = ref('')
const messageKind = ref<'ok' | 'err'>('ok')

const originIncoming = computed(() => (receipt.value ? originLabel(receipt.value, 'incoming') : ''))
const originLocal = computed(() => (receipt.value ? originLabel(receipt.value, 'local') : ''))
const signedJson = computed(() => (signedSnapshot.value ? JSON.stringify(signedSnapshot.value, null, 2) : ''))

function moduleName(key: string): string {
  return MODULE_BY_KEY.get(key)?.name ?? key
}

function fieldKeys(fields: Record<string, string>): string[] {
  return Object.keys(fields)
}

function formatTime(ts?: number): string {
  return ts ? new Date(ts).toLocaleString() : '—'
}

function badgeClass(status: string): string {
  if (status === RECEIPT_STATUS.CONFLICT) return 'badge-danger'
  if (status === RECEIPT_STATUS.RESOLVED || status === RECEIPT_STATUS.RECEIVED) return 'badge-ok'
  if (status === RECEIPT_STATUS.DUPLICATE) return 'badge-muted'
  return 'badge-warning'
}

async function load() {
  const found = await findSignedOriginal(props.id)
  receipt.value = found?.receipt ?? null
  signedSnapshot.value = found?.snapshot ?? null
  if (receipt.value?.localAtImport && receipt.value.resolveChoice === RESOLVE_CHOICE.LOCAL) {
    which.value = 'local'
  }
}

async function resolve(choice: (typeof RESOLVE_CHOICE)[keyof typeof RESOLVE_CHOICE]) {
  if (!receipt.value) return
  message.value = ''
  try {
    receipt.value = await confirmConflict(receipt.value.id, choice, '接收人')
    message.value = `冲突已确认：${choice}，该观察已进入复核待办`
    messageKind.value = 'ok'
    await load()
  } catch (error) {
    message.value = error instanceof Error ? error.message : '确认失败'
    messageKind.value = 'err'
  }
}

async function submitSign() {
  if (!receipt.value) return
  message.value = ''
  try {
    await signReceiptEntry(receipt.value.id, reviewer.value, comment.value, which.value)
    message.value = '签字完成，依据已锁定并写入日志复核模块'
    messageKind.value = 'ok'
    reviewer.value = ''
    comment.value = ''
    await load()
  } catch (error) {
    message.value = error instanceof Error ? error.message : '签字失败'
    messageKind.value = 'err'
  }
}

onMounted(load)
</script>

<style scoped>
.back-link { color: #175849; text-decoration: none; font-size: 13px; }
.panel-card { background: #fff; border: 1px solid var(--border); border-radius: 10px; padding: 16px 18px; margin-bottom: 16px; }
.provenance dl { margin: 0; }
.compare-title { margin: 18px 0 10px; }
.compare-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; }
@media (max-width: 900px) { .compare-grid { grid-template-columns: 1fr; } }
.snapshot-card { border: 1px solid var(--border); border-radius: 10px; padding: 14px; background: #fff; }
.snapshot-card.incoming { border-top: 4px solid #175849; }
.snapshot-card.local { border-top: 4px solid #b45309; }
.snapshot-card header { display: flex; flex-direction: column; gap: 4px; margin-bottom: 8px; }
.origin-tag { font-size: 12px; color: var(--muted); }
.hash-line { font-size: 12px; margin: 4px 0; }
.hash-line code, .page-desc code, .locked-evidence code { font-family: "IBM Plex Mono", monospace; }
.field-list { display: grid; grid-template-columns: 110px 1fr; gap: 4px 10px; margin: 8px 0 0; font-size: 13px; }
.field-list dt { color: var(--muted); }
.field-list dd { margin: 0; word-break: break-all; }
.action-box h3 { margin-top: 0; }
.sign-form { max-width: 520px; }
.badge { padding: 2px 10px; border-radius: 999px; font-size: 12px; white-space: nowrap; }
.badge-ok { background: #d1fadf; color: #05603a; }
.badge-warning { background: #fef0c7; color: #b54708; }
.badge-danger { background: #fee4e2; color: #b42318; }
.badge-muted { background: #e5e7eb; color: #475467; }
.locked-evidence { background: #f6f8f6; border-radius: 8px; padding: 12px; font-size: 13px; }
.locked-evidence p { margin: 6px 0; }
.signed-json { background: #1e293b; color: #e2e8f0; padding: 12px; border-radius: 8px; font-size: 12px; overflow: auto; }
.result-banner { padding: 10px 14px; border-radius: 8px; font-size: 13px; }
.result-banner.ok { background: #ecfdf3; color: #067647; border: 1px solid #abefc6; }
.result-banner.err { background: #fef3f2; color: #b42318; border: 1px solid #fecdca; }
select { font: inherit; border: 1px solid #9eafa4; border-radius: 6px; padding: 8px; }
</style>
