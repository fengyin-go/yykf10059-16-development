import { createRouter, createWebHistory } from 'vue-router'

import Overview from '@/views/Overview.vue'
import WorkbenchView from '@/views/WorkbenchView.vue'
import PatrolDashboard from '@/views/PatrolDashboard.vue'
import OfflineSyncView from '@/views/OfflineSyncView.vue'
import TransferView from '@/views/transfer/TransferView.vue'
import TransferDetailView from '@/views/transfer/TransferDetailView.vue'

const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: '/', name: 'overview', component: Overview },
    { path: '/dashboard', name: 'dashboard', component: PatrolDashboard },
    { path: '/sync', name: 'sync', component: OfflineSyncView },
    // 换机接收：旧机打包 / 新机离线导入 / 接收清单 / 复核待办
    { path: '/transfer', name: 'transfer', component: TransferView },
    { path: '/transfer/receipt/:id', name: 'transfer-receipt', component: TransferDetailView, props: true },
    { path: '/:moduleKey', name: 'module', component: WorkbenchView, props: true },
  ],
})

export default router
