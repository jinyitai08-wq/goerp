# 台灣彩券刮刮樂雲端進銷存系統 — 第四次系統修復報告 (SYSTEM_FIX_REPORT)

- **專案名稱**：台灣彩券刮刮樂雲端進銷存系統 (`scratch-lottery-cloud-wms`)
- **修復版本**：R4 正式上線驗收修補版（2026-12-16）
- **修復前備份**：`/tmp/pre-r4-backup/pre-r4-source.tar.gz`（SHA-256: `0afcae9ff3255c15f01d138032d47345e604040cc5afcb9a123a0a4ee00de75b`）
- **資料庫保護**：全程於隔離暫存空間執行自動化測試，**未修改、未清空、未覆蓋正式雲端資料庫**，亦未私自部署 `firestore.rules` 至正式環境。

---

## 一、R4 第一階段修補整併紀錄 (`sync-r4.patch`)

依 `sync-r4.patch` 邏輯與現行專案版本比對後，完整整併所有同步回執驗證、佇列留存與回歸測試保護，並保留所有既有功能與繁體中文介面：

- `src/services/cloudSync.ts`：完整實作 `hasAtomicReceipt`、非確認回應不得覆寫/推進 `lastSyncTime`、不重產生 `opId`、HTTP 400/404/409 與 HTTP 500/503/網路逾時分類處置、移除 200 筆截斷。
- `src/services/api.ts`：修正 R4 稽核日誌措辭（區分「已確認同步」與「本機已保存，等待同步」）、補齊 `workstationId`/`gameNo`/`reason`/`syncStatus`/`cloudConfirmedAt` 與非同步確認/衝突補記日誌。
- `src/__tests__/sync-receipt-queue.test.ts`：納入並全數通過附件 8 項 R4 回歸測試（8/8 通過）。

---

## 二、P0 與 P1 全項修復明細（12 欄完整查核表）

### P0-01：離線交易資料永久保存（移除 200 筆截斷並升級 IndexedDB 逐筆儲存）

| 欄位 | 內容 |
| :--- | :--- |
| **問題編號** | `P0-01` |
| **風險等級** | P0（重大資料遺失風險） |
| **原始問題** | 待傳與衝突交易佇列存放於 `localStorage` 並存在 `.slice(-200)` 截斷，超過 200 筆後重整或重啟會永久遺失早期未上傳交易；整包覆寫具競態風險，且多分頁可能重複提交。 |
| **發生原因** | 舊版以 `localStorage` 單一 JSON 陣列儲存，容量受限且採 200 筆上限截斷，缺乏逐筆持久化、移轉驗證、容量警示及跨分頁互斥鎖。 |
| **修改檔案** | `src/services/offlineTxQueueDb.ts`（新建）、`src/services/cloudSync.ts`、`src/services/api.ts` |
| **修改函式** | `putPendingTxRecord`、`movePendingToConflictRecord`、`migrateLegacyLocalStorageQueues`、`acquireCrossTabSyncLease`、`checkStorageQuotaHealth`、`hydrateOfflineQueuesFromIndexedDb`、`canAcceptNewOfflineTransaction`、`recordSale` |
| **修正方式** | 1. 建立獨立 IndexedDB（`scratch_wms_offline_tx_db_v1`，含 `pending_tx`、`conflict_tx`、`failed_replicas`、`meta` 四個 Object Store），逐筆以唯一 UUID/`opId` 保存，完全移除 200 筆截斷。<br>2. 保留原始交易時間、店別、操作人員及工作站資訊。<br>3. 建立舊版 `localStorage` 安全移轉機制，完成寫入與筆數核對前不刪除舊鍵。<br>4. 加入 `navigator.storage.estimate()` 空間警示與本機儲存寫入失敗偵測，當本機與雲端皆無法可靠保存時，透過 `STORAGE_UNAVAILABLE` 阻擋新增交易。<br>5. 建立跨分頁互斥租約鎖（`acquireCrossTabSyncLease` / `releaseCrossTabSyncLease`）防止同瀏覽器多分頁重複提交。 |
| **測試案例** | `src/__tests__/sync-receipt-queue.test.ts`（201 筆留存）；`src/__tests__/acceptance-r4-20261216.test.ts`（201 / 500 / 1,000 筆重啟零遺失、舊版 localStorage 安全移轉與失敗保留、跨分頁互斥鎖、本機儲存失敗狀態阻擋） |
| **預期結果** | 201 / 500 / 1,000 筆待傳資料重啟後遺失 0 筆、重複扣庫 0 筆、重複銷售 0 筆；本機不可寫時拒絕新交易。 |
| **實際結果** | 201 / 500 / 1,000 筆重啟後全數 100% 恢復（遺失 0 筆）；移轉與失敗回退皆符合預期；跨分頁鎖與儲存失敗閘道全數驗證通過。 |
| **是否通過** | **通過 (PASS)** |
| **剩餘風險** | 若使用者瀏覽器開啟無痕模式或主動手動清除瀏覽器網站資料，IndexedDB 仍受瀏覽器沙盒生命週期限制；建議現場 POS 機使用固定工作站設定檔並定時確認異常管理面板。 |

---

### P0-02：雲端同步成功判斷修正與 7 種同步狀態精準分類

| 欄位 | 內容 |
| :--- | :--- |
| **問題編號** | `P0-02` |
| **風險等級** | P0（假成功與帳務脫鉤風險） |
| **原始問題** | 僅憑 HTTP 200 / `Response.ok` 判斷同步完成，若反向代理回傳 HTML 錯誤頁、空物件或未提交回執，將誤顯示同步成功並清除佇列。 |
| **發生原因** | 前端未驗證 JSON 結構、`ok === true`、有效 `version`、`committed`、`opId`/`saleId`/`storeId` 一致性，且錯誤狀態未區分衝突與暫時性失敗。 |
| **修改檔案** | `src/services/cloudSync.ts`、`server.ts` |
| **修改函式** | `hasAtomicReceipt`、`executeAtomicCloudMutation`、`reconcilePendingAtomicOps`、`getSyncHealthStatus`、`POST /api/sync/atomic-transaction` |
| **修正方式** | 1. 建立 `hasAtomicReceipt` 嚴格檢查 `ok === true`、有效數字 `version`、`committed !== false`、以及 `opId`/`saleId`/`storeId` 對應一致。<br>2. 定義完整 7 種同步狀態：`confirmed_synced`（已確認同步）、`syncing`（同步處理中）、`local_saved_pending`（本機已保存，等待同步）、`conflict_pending_review`（交易衝突，等待人工核對）、`cloud_committed_push_pending`（雲端成交已確認，推播待補）、`sync_failed`（同步失敗）、`local_storage_failed`（本機儲存失敗）。<br>3. HTTP 400/404/409 移入衝突佇列；HTTP 500/503、網路中斷、逾時與無效 JSON/HTML 回應一律保留於待傳佇列並維持原 `opId`。<br>4. 未確認交易禁止更新 `lastSyncTime` 或觸發成功回呼。 |
| **測試案例** | `src/__tests__/sync-receipt-queue.test.ts`（8 項全測）；`src/__tests__/acceptance-r4-20261216.test.ts`（P0-02 3 項測試） |
| **預期結果** | HTTP 200 HTML/空物件/錯誤 `opId` 均判為未確認且不推進 `lastSyncTime`；400/404/409 進衝突佇列；500/503 留待傳佇列；重送沿用原 `opId`。 |
| **實際結果** | 全部 11 個回執與狀態分類案例 100% 符合預期。 |
| **是否通過** | **通過 (PASS)** |
| **剩餘風險** | 無重大剩餘風險。 |

---

### P0-03：銷售、庫存、金額及防重複沖正原子一致性

| 欄位 | 內容 |
| :--- | :--- |
| **問題編號** | `P0-03` |
| **風險等級** | P0（財務帳務與庫存誤差風險） |
| **原始問題** | 需全面防止前端竄改單價/小計/實收、停售商品銷售、負庫存/小數張數、重複銷售同票號、同單號不同內容重送、及重複沖正/退貨造成重複回補庫存。 |
| **發生原因** | 早期部分檢核偏重前端，後端交易內需統一以權威商品主檔重算並於單一原子交易內完成全數檢核與回滾。 |
| **修改檔案** | `src/utils/saleStockConsistency.ts`、`src/server/sharedCloudStore.ts` |
| **修改函式** | `validateSaleStockConsistency`、`assertAtomicMutationConsistency`、`executeAtomicMutation`、`validateStockDeltaBounds` |
| **修正方式** | 1. 前後端共用 `saleStockConsistency.ts` 規則：以商品主檔 `denomination` / `bookPrice` / `ticketsPerBook` 驗證單價、小計、總額、折扣、兌獎與實收金額，並攔截停售商品、負數/小數張數、不存在商品及跨店扣庫。<br>2. 後端 `executeAtomicMutation` 於單一交易內查核重複已售票號（409 `TICKET_ALREADY_SOLD`）、已沖正/作廢單據禁止重複回補庫存（409 `DOUBLE_VOID_RESTOCK_BLOCKED`）、同單號同內容冪等重放（不重扣庫存）、同單號不同內容拒絕（409 `IDEMPOTENCY_CONFLICT`），多品項任一失敗整筆回滾。 |
| **測試案例** | `src/__tests__/acceptance-r4-20261216.test.ts`（P0-03 與 40 項商業場景期末平衡檢核）；`src/__tests__/stress-r4-20261216.test.ts` |
| **預期結果** | 所有違規銷售/重複票號/重複沖正/內容衝突均被拒絕且庫存零變動；40 項商業場景期末庫存與帳務公式誤差 = 0。 |
| **實際結果** | 全部異常交易均回傳 400/409 並完整回滾；40 項場景與 3,000+ 筆高併發壓測庫存差異均為 0。 |
| **是否通過** | **通過 (PASS)** |
| **剩餘風險** | 無重大剩餘風險。 |

---

### P0-04：帳號權限、即時停用撤銷、分店隔離與 Firestore 安全規則強化

| 欄位 | 內容 |
| :--- | :--- |
| **問題編號** | `P0-04` |
| **風險等級** | P0（權限越權與跨店資料外洩風險） |
| **原始問題** | 需確保後端不信任前端傳入之 `role`/`storeId`、未登入禁止存取、停用帳號立即阻擋 API 與切斷 SSE、分店不得跨店讀寫或讀取敏感集合/密碼雜湊，並封堵 `firestore.rules` 缺口。 |
| **發生原因** | 舊版部分 API 依賴 query/body 參數決定門市範圍，且 `firestore.rules` 對敏感鏡像與缺少 `storeId` 文件存在寬鬆條件。 |
| **修改檔案** | `server.ts`、`src/services/auth.ts`、`src/services/cloudSync.ts`、`firestore.rules`、`firebase-blueprint.json`、`.env.example` |
| **修改函式** | `signSessionToken`、`verifySessionToken`、`authenticateApiRequest`、`checkNonHqWriteScope`、`stripSensitiveFields`、`terminateSseForUser`、`terminateSseForDisabledAccounts`、`POST /api/auth/login|logout|revoke`、`GET /api/auth/session`、`login`、`watchAuth` |
| **修正方式** | 1. 實作後端 HMAC-SHA256 Bearer Session Token（`/api/auth/login`、`session`、`logout`、`revoke`），每次 API 與 SSE 請求即時回查權威帳號表之啟用狀態 (`isActive`)、實際角色與所屬門市。<br>2. 停用帳號立即拒絕登入與 API（403）並即時中斷該帳號所有進行中的 SSE 連線。<br>3. 強制分店資料隔離：忽略偽造之 `role`/`storeId` 參數，禁止跨店讀寫（403）、禁止讀取敏感集合如 `scratch_accounts_v1`/`scratch_bank_statements_v1`（403），回應全面剝除 `password`/`passwordHash`。<br>4. 強化 `firestore.rules`：全面強制 `isSignedIn() && isActiveUser() && !isDisabledAuthUser()`、移除 `!('storeId' in existing())` 繞過條款、新增 `isSensitiveMirrorDocKey` 總部限定存取與 `scratch_sync_events_v1` 規則，通過 `npx eslint firestore.rules`（0 錯誤 0 警告）。 |
| **測試案例** | `src/__tests__/acceptance-r4-20261216.test.ts`（P0-04 RBAC 完整矩陣與規則靜態驗證）；`src/__tests__/firestore.rules.test.ts`（4 項） |
| **預期結果** | 未登入 401、偽造 Token 401、分店跨店讀寫 403、敏感集合 403、停用帳號 403、敏感欄位完整遮罩、規則語法檢查通過。 |
| **實際結果** | 全部 RBAC 與規則測試 100% 通過；`npx eslint firestore.rules` 0 錯誤。 |
| **是否通過** | **通過 (PASS)** |
| **剩餘風險** | 正式環境 Cloud Run 需設定高強度 `SESSION_SECRET` 並確認 `REQUIRE_API_AUTH=true`；強化版 `firestore.rules` 尚待管理者確認後方可部署至正式 Firebase 專案。 |

---

### P0-05：即時同步可信度、跨實例共享事件日誌與內容級提交核驗

| 欄位 | 內容 |
| :--- | :--- |
| **問題編號** | `P0-05` |
| **風險等級** | P0（多實例事件遺失與未驗證推播風險） |
| **原始問題** | 多容器實例下 SSE 僅限單機記憶體推播易漏事件；`firestoreAlreadyCommitted` 需防範偽造內容推播；前端需防止重複/亂序舊版事件覆蓋新資料。 |
| **發生原因** | 事件流未落盤至外部共用儲存，且瀏覽器直寫通知通道需對已落盤內容做實質核驗。 |
| **修改檔案** | `src/server/sharedCloudStore.ts`、`server.ts`、`src/services/cloudSync.ts` |
| **修改函式** | `appendCommittedEvent`、`getCommittedEventsSince`、`verifyFirestoreCommit`、`shouldAcceptSseEvent`、`broadcastCommittedSseEvent` |
| **修正方式** | 1. 建立外部共用持久化事件日誌（Firestore `scratch_sync_events_v1` / 磁碟 `__committedEvents`），每筆已提交異動寫入單調遞增 `eventSeq` 與唯一 `eventId`，跨實例可重播補發，超出保留視窗（500 筆）時自動發送 `resync_required`。<br>2. 升級 `verifyFirestoreCommit` 為內容級唯讀查核（1 RTT 平行讀取、0 伺服器重寫），核對 `storeId`、`totalAmount`、狀態與明細，內容不符回傳 `409 COMMIT_CONTENT_MISMATCH` 並拒絕廣播。<br>3. 前端加入 `shouldAcceptSseEvent` 實作 `eventId` 去重與單調版本防護，攔截重複與舊版本事件覆蓋。 |
| **測試案例** | `src/__tests__/acceptance-r4-20261216.test.ts`（P0-05 3 項測試）；`src/__tests__/revert-speed-and-stability.test.ts`（5 項） |
| **預期結果** | 實例 A 寫入後實例 B 可重播相同 `eventId`/`eventSeq`；竄改金額/店別回報 `contentMismatch=true`；前端阻擋重複與舊版事件；快速通道 < 200ms 且 0 伺服器重寫。 |
| **實際結果** | 全部測試 100% 通過，快速通道維持零伺服器重寫與 < 200ms 延遲。 |
| **是否通過** | **通過 (PASS)** |
| **剩餘風險** | 瀏覽器直寫快速通道（`firestoreAlreadyCommitted: true`）採零伺服器重寫模式，由其他實例透過版本號比對與定期輪詢補齊對齊；正式環境建議維持預設 SSE 心跳與斷線重連對齊機制。 |

---

### P1-01 ~ P1-05：重試隔離、副本批次補寫、POS 防呆效能、稽核追蹤與同步異常管理介面

| 問題編號 | 風險等級 | 原始問題與原因 | 修改檔案 / 核心函式 | 修正方式 | 測試案例與結果 | 通過 / 剩餘風險 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **P1-01** | P1 | 單筆衝突易阻塞整個同步佇列，且重試缺乏指數退避、單飛控制與跨分頁互斥。 | `src/services/cloudSync.ts`、`src/services/auth.ts`、`src/App.tsx`（`reconcilePendingAtomicOps`、`initializeOfflineSyncLifecycle`、`triggerPendingSyncOnLogin`） | 單筆 400/404/409 獨立隔離移至衝突佇列，不阻塞後續待傳交易；實作指數退避（`onlyDue`）、單飛鎖、跨分頁租約鎖，啟動/登入/恢復連線自動補送，超次失敗永久保留供手動重送。 | `acceptance-r4-20261216.test.ts`（P1-01 測試）<br>預期：opA 進衝突、opB 成功確認。<br>實際：完全一致。 | **通過 (PASS)**<br>剩餘風險：低。 |
| **P1-02** | P1 | 查詢副本同步舊有批次上限與失敗吞錯問題，補寫不得重扣庫存。 | `src/services/cloudSync.ts`、`src/services/offlineTxQueueDb.ts`（`syncClientNormalizedDocsInBatches`、`retryFailedReplicaSyncTasks`、`recordFailedReplicaIdsDurable`） | 移除 20/25/200 筆截斷上限，分批寫入並自動持久化 `failedIds` 至 IndexedDB；`retryFailedReplicaSyncTasks` 僅補寫查詢副本索引，不觸發扣庫或重複銷售。 | `acceptance-r4-20261216.test.ts`（P1-02 測試）<br>預期：30 筆模擬失敗 10 筆後完整記錄並補寫歸零。<br>實際：30/20/10 記錄並補寫 10 筆成功歸零。 | **通過 (PASS)**<br>剩餘風險：低。 |
| **P1-03** | P1 | POS 條碼掃描防呆與大商品目錄查詢效能需低於 300ms。 | `src/utils/barcodeParser.ts`、`src/utils/saleStockConsistency.ts`（`parseTaiwanLotteryBarcode`、`buildProductBarcodeCache`、`lookupProductInBarcodeCache`） | 驗證 1,000 種商品快取索引查詢與票號解析防呆，保持即時回應。 | `acceptance-r4-20261216.test.ts`（P1-03 壓測）<br>預期：單次解析+查詢平均 < 300ms。<br>實際：100 次共 45ms（平均 0.45ms/次）。 | **通過 (PASS)**<br>剩餘風險：無。 |
| **P1-04** | P1 | 稽核日誌曾於未確認同步時顯示已同步措辭，且缺少工作站/期別/原因/確認時間與非同步追蹤關聯。 | `src/types/index.ts`、`src/services/api.ts`、`src/services/cloudSync.ts`（`addAuditLog`、`recordSale`、`onAtomicOpOutcome`） | 修正未確認時措辭為「本機已保存，等待同步」，補齊 `workstationId`、`gameNo`、`reason`、`syncStatus`、`cloudConfirmedAt`（確認前為 null），並於背景確認/衝突/失敗時自動追加關聯稽核日誌。 | `sync-receipt-queue.test.ts` + `acceptance-r4-20261216.test.ts`<br>預期：未確認不顯示同步成功且欄位齊全。<br>實際：全數通過。 | **通過 (PASS)**<br>剩餘風險：無。 |
| **P1-05** | P1 | 缺乏管理者專用「同步異常管理」介面檢視 7 狀態、分店異常、單筆/批次補送、副本修復與具名人工核對結案。 | `src/components/SyncExceptionManagerPanel.tsx`（新建）、`src/components/AdminAuditLogsView.tsx` | 於稽核管理介面新增「同步異常管理」分頁，呈現 7 種同步狀態徽章、待傳/衝突/副本失敗計數、各店統計、單筆/批次重送、副本修復按鈕、人工核對表單（必填人員與原因並留存稽核紀錄），且**嚴格不提供任何未確認之清空佇列按鈕**。 | `acceptance-r4-20261216.test.ts`（人工核對空原因拒絕、具名結案成功）+ TypeScript/Vite 建置驗證。<br>實際：全數通過。 | **通過 (PASS)**<br>剩餘風險：無。 |
