# 變更紀錄 (CHANGELOG)

## [R4-20261216] 第四次系統修復、漏洞改善與正式上線驗收版 — 2026-12-16

### 新增 (Added)
- **`src/services/offlineTxQueueDb.ts`**（P0-01）：建立 IndexedDB 逐筆交易佇列儲存引擎（`scratch_wms_offline_tx_db_v1`），無 200 筆截斷上限，提供唯一交易 UUID、舊版 `localStorage` 驗證後安全移轉、儲存空間配額偵測、本機儲存失敗回報與跨分頁互斥租約鎖。
- **`src/utils/systemBackup.ts`**（系統備份驗證）：新增純 JS SHA-256 系統快照產生與完整性檢驗工具（`createSystemBackupSnapshot`、`verifySystemBackupSnapshot`）。
- **`src/components/SyncExceptionManagerPanel.tsx`**（P1-05）：於管理者稽核視圖內建置「同步異常管理」專區，提供 7 種同步狀態徽章、分店狀態檢視、單筆/批次重送、查詢副本修復、以及具名人工核對結案表單（必填人員與原因並留存稽核日誌，無未確認清空按鈕）。
- **`src/__tests__/sync-receipt-queue.test.ts`**：整合 R4 附件 8 項同步回執與佇列留存回歸測試。
- **`src/__tests__/acceptance-r4-20261216.test.ts`**：新增 18 組涵蓋 P0-01 ~ P0-05、P1-01 ~ P1-05 與 40 項完整商業場景之自動化驗收測試。
- **`src/__tests__/stress-r4-20261216.test.ts`**：新增 5/10/20/50 台 POS 併發結帳、連續 1,000 筆銷售、服務重啟後 1,000 筆離線補送冪等重放、及多店同時 1,000 筆異動壓測套件。
- 新增 8 份正式驗收與維運交付報告：`SYSTEM_FIX_REPORT.md`、`SECURITY_REMEDIATION.md`、`TEST_REPORT.md`、`DATA_INTEGRITY_REPORT.md`、`CHANGELOG.md`、`DEPLOYMENT_GUIDE.md`、`ROLLBACK_GUIDE.md`、`FINAL_ACCEPTANCE_REPORT.md`。

### 變更與強化 (Changed & Fixed)
- **`src/services/cloudSync.ts`**（P0-01 / P0-02 / P0-05 / P1-01 / P1-02）：
  - 實作 `hasAtomicReceipt` 嚴格回執檢核（`ok === true`、有效 `version`、`committed`、`opId`/`saleId`/`storeId` 一致）。
  - 實作完整 7 種同步狀態分類與 HTTP 400/404/409 vs 500/503/網路錯誤分流，保留原 `opId` 且未確認絕不推進 `lastSyncTime`。
  - 新增 `shouldAcceptSseEvent`（`eventId` 去重與單調版本防護）。
  - 實作指數退避（`onlyDue`）、單飛鎖、跨分頁互斥鎖與單筆衝突隔離重試。
  - `syncClientNormalizedDocsInBatches` 移除 20/25/200 筆截斷並自動持久化失敗副本 ID 至 IndexedDB，供後續無副作用修復。
- **`src/utils/saleStockConsistency.ts`**（P0-03）：強化主檔單價/小計/總額/折扣/兌獎/實收一致性、停售商品阻擋、禁止負數與小數張數。
- **`src/server/sharedCloudStore.ts`**（P0-03 / P0-05）：
  - 交易內強化重複已售票號（`409 TICKET_ALREADY_SOLD`）、重複沖正回補（`409 DOUBLE_VOID_RESTOCK_BLOCKED`）與同單號異內容（`409 IDEMPOTENCY_CONFLICT`）防線。
  - 建置外部共用持久化已提交事件流（`appendCommittedEvent`、`getCommittedEventsSince`、`getLatestEventSeq`）支援跨實例重播與超窗 `resyncRequired`。
  - 升級 `verifyFirestoreCommit` 為 1 RTT 內容級唯讀核驗（偵測 `contentMismatch` 並維持零伺服器重寫快速通道 < 200ms）。
- **`server.ts`**（P0-02 / P0-04 / P0-05）：
  - 新增後端 HMAC-SHA256 Bearer Session 驗證端點（`/api/auth/login`、`session`、`logout`、`revoke`），每次請求即時回查帳號啟用狀態、角色與門市，停用帳號立即 403 並切斷 SSE。
  - 嚴格隔離分店讀寫範圍與敏感集合（`scratch_accounts_v1`、`scratch_bank_statements_v1` 等），剝除回應中所有 `password`/`passwordHash`。
  - SSE 串流支援以 `Last-Event-ID` / `sinceSeq` 自共用事件日誌補發與超窗 `resync_required`。
- **`src/services/api.ts`**（P0-01 / P1-04）：新增本機儲存不可用阻擋閘道（`STORAGE_UNAVAILABLE`）；修正稽核日誌未確認同步措辭並補齊工作站、期別、原因、同步狀態、確認時間與非同步後續關聯日誌。
- **`src/services/auth.ts`**（P0-04 / P1-01）：停用帳號阻擋登入與工作階段監聽；登入/登出串接後端 Bearer Token 核發與撤銷，登入後自動觸發待傳佇列補送。
- **`src/App.tsx`**（P1-01）：啟動時初始化離線同步生命週期（IndexedDB 載入、網路恢復與分頁聚焦自動補送）。
- **`src/components/AdminAuditLogsView.tsx`**（P1-05）：整合「同步異常管理」分頁與即時異常計數徽章。
- **`src/types/index.ts`**：擴充帳號 `isActive` 與稽核日誌追蹤欄位。
- **`firestore.rules` / `firebase-blueprint.json` / `.env.example`**（P0-04）：全面強化零信任驗證、停用檢查、移除 `storeId` 缺欄繞過、保護敏感鏡像文件並增補 `scratch_sync_events_v1` 集合與 `.env.example` 環境變數說明。

### 保留與相容性 (Preserved)
- 所有既有介面、操作流程、繁體中文文案、既有資料格式與歷史資料均 100% 向下相容。
- 全系統 30 個測試檔、273 項自動化測試（含原有 244 項與新增 29 項）全數通過。
