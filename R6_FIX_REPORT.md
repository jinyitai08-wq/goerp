# 台灣彩券刮刮樂雲端進銷存系統 — R6 問題修正報告 (R6_FIX_REPORT)

- **版本識別碼**：`ACC-20261218-R6-3104cdd4-c0d2f21b`
- **對應複驗報告**：`ACC-20261218-R5-6369588e-6ea3b980`（2026-12-18 第三方獨立複驗報告）
- **修正完成時間**：`2026-12-18T10:28:16.674Z` (`2026-12-18 18:28:16 UTC+8`)
- **正式營運資料影響**：`0`（全程於隔離環境修改原始碼與測試，未連線或異動正式雲端主帳 `ai-studio-f8b2c31b-ecf6-4b06-b55a-466b2e495dee`）

---

## 一、修正總覽

針對 R5 第三方獨立複驗重現之 3 項 P0 資料一致性問題，以及跨環境 TypeScript 型別相容性項目，已完成業務原始碼修正：

| 編號 | 問題摘要 | 修正檔案 | 修正狀態 |
|---|---|---|---|
| **P0-01** | 不完整備份快照還原造成現有銷售資料消失 | `src/services/api.ts` | 已修正並通過回歸與邊界驗證 |
| **P0-02** | 持續寫入失敗時誤報完整回滾，造成商品與銷售跨版本不一致 | `src/services/api.ts`、`src/services/offlineTxQueueDb.ts` | 已修正並通過回歸與邊界驗證 |
| **P0-03** | 跨分店同號副本修復任務互相覆蓋 | `src/services/cloudSync.ts`、`src/services/offlineTxQueueDb.ts`、`src/server/sharedCloudStore.ts` | 已修正並通過回歸與邊界驗證 |
| **ENV-TS** | `@google/genai` 不同次版本 `ThinkingLevel.XHIGH` 型別差異與靜態附件排除 | `server.ts`、`tsconfig.json` | 已修正並通過 `tsc --noEmit` |

---

## 二、逐項根因分析與實際程式碼變更

### 1. P0-01：不完整快照能刪除現有銷售資料

- **根因分析**：
  1. `createAutomatedDrSnapshot` 原先在 `JSON.parse` 拋錯時靜默略過該模組，`checksum` 僅計算成功讀入的 `payload` 子集，導致來源模組損壞時仍產生看似校驗合法但缺漏核心銷售資料的快照。
  2. `restoreFromDrSnapshot` 原先在寫入快照內容後，迴圈刪除所有「未出現在該快照 `payload` 中」的 `ALLOWED_RESTORE_KEYS`（`storage.removeItem(allowedKey)`），造成不完整快照一還原就把現況 `STORAGE_KEYS.SALES` 直接抹除。

- **實際修正內容（`src/services/api.ts`）**：
  1. **獨立定義核心必備模組與模組狀態清單**：新增 `DR_REQUIRED_CORE_MODULES` 與 `DrModuleManifestEntry`，於備份時逐一記錄每個模組的真實狀態，明確區分 `'ok'`（非空有效資料）、`'empty_array'`（合法空陣列 `[]`）、`'not_loaded'`（初始未載入 `null`）與 `'corrupted'`（JSON 解析失敗或結構損壞），同時記錄 `orgId`、`storeScope`、`moduleManifest` 與 `recordCounts`。
  2. **損壞來源阻擋與既有有效快照保護**：
     - 支援 `options?.strictRejectOnCorrupted: true` 於建立階段直接拋出明確錯誤 `DR_SNAPSHOT_SOURCE_CORRUPTED`，完全不寫入 `DR_BACKUPS`。
     - 預設自動快照模式遇到損壞來源時標記 `integrityStatus: 'CORRUPTED_SOURCE'` 及 `corruptedModules` 予以隔離，**絕不擠掉或覆蓋既有前 10 份有效完整快照**，亦不上傳雲端備份清單；未指定 `snapshotId` 還原時自動略過隔離快照並選用前一份有效快照。
  3. **還原前零寫入多道閘門（Phase 1）**：
     - **Gate A**：凡 `integrityStatus === 'CORRUPTED_SOURCE'`、`corruptedModules` 非空或清單內任一模組為 `'corrupted'`，一律於零寫入階段拒絕並回傳 `INCOMPLETE_CORRUPTED_SNAPSHOT`。
     - **Gate B**：比對快照 `orgId` 與 `storeScope`，不符時分別回傳 `SNAPSHOT_ORG_MISMATCH`、`SNAPSHOT_STORE_SCOPE_MISMATCH`。
     - **Gate C**：逐項核對 `moduleManifest` 與 `recordCounts` 實際筆數，不符時回傳 `SNAPSHOT_RECORD_COUNT_MISMATCH`。
     - **Gate D**：完整還原（`mode: 'full'`）獨立核對 `DR_REQUIRED_CORE_MODULES`；舊版無 `moduleManifest` 之歷史快照若缺漏核心模組且現況該模組含有非空營運紀錄（例如現有銷售），拒絕完整還原（`MISSING_REQUIRED_CORE_MODULE`）。
  4. **支援局部還原並廢除自動刪鍵**：新增 `mode: 'partial'` + `targetModules` 局部還原模式（僅更新指定模組），並**徹底移除「未列入快照即 `removeItem` 刪除其他模組」之危險邏輯**。

---

### 2. P0-02：持續寫入失敗時誤報完整回滾

- **根因分析**：
  1. `restoreFromDrSnapshot` 原先直接覆寫正式營運儲存鍵（第 1 筆就改寫 `STORAGE_KEYS.PRODUCTS`），當第 2 筆起持續拋出 `QuotaExceededError` 時，`PRODUCTS` 已被改成快照舊版，而 `SALES` 仍留在現況新版。
  2. `catch` 區塊回滾時雖呼叫 `storage.setItem(prevKey, prevVal)`，但因空間持續不足同樣拋錯並被空白 `catch {}` 吞掉，未做任何回讀核對就直接回傳 `RESTORE_WRITE_FAILED_ROLLED_BACK`，導致系統誤報回滾成功且資料處於跨時間點分裂狀態。

- **實際修正內容（`src/services/api.ts`、`src/services/offlineTxQueueDb.ts`）**：
  1. **Phase 2A 雙階段影子暫存與持久化保護副本**：
     - 正式營運鍵切換前，先將待切換新資料寫入影子鍵（`scratch_dr_shadow_v2::*`）、將還原前完整舊資料寫入保護副本鍵（`scratch_dr_protect_v2::*`）與保護日誌（`scratch_dr_journal_v2` 及 IndexedDB `queue_meta/dr_active_restore_journal_v2`），且每筆均立即 `getItem` 回讀核對。
     - 若於 Phase 2A 期間發生單次或持續容量不足（如第 2 筆寫入起持續失敗），**正式營運鍵（`PRODUCTS`、`SALES` 等）完全未曾被觸碰**；系統僅清除暫存影子鍵並逐項回讀確認所有正式鍵與還原前 100% 一致後，才回報 `RESTORE_WRITE_FAILED_ROLLED_BACK`（`rollbackVerified: true`）。
  2. **Phase 2B 正式切換失敗之逐項回讀核對與「回復未完成」鎖定**：
     - 若 Phase 2A 完成後，於 Phase 2B 正式鍵切換中途遭遇持續寫入失敗，回滾後會對所有 `ALLOWED_RESTORE_KEYS` **逐項回讀比對 `preRestoreRawMap`**。
     - 只要任一模組回讀不一致（`unrecoveredModules.length > 0`），**嚴禁回報 `RESTORE_WRITE_FAILED_ROLLED_BACK`**；系統保留持久化保護副本與 IndexedDB 復原日誌，寫入 `drRecoveryLockState.blocked = true`，回傳 `errorCode: 'RESTORE_ROLLBACK_INCOMPLETE'`、`rollbackVerified: false`、`recoveryIncomplete: true`、`unrecoveredModules` 清單與明確訊息「`【回復未完成】...`」。
  3. **暫停依賴資料之交易與重啟自動收斂**：
     - 於 `api.createSale`（POS 結帳）與 `api.createShiftHandoverReport`（交班日結）入口加入 `executeDrStartupRecoveryInternal()` 守門檢查；未完成復原前一律暫停交易並回傳 `DR_RECOVERY_INCOMPLETE_TX_PAUSED`。
     - 新增 `api.getDrRecoveryStatus()` 與 `api.recoverPendingDrRestoreOnStartup()`：當磁碟空間釋放或瀏覽器重新啟動時，優先自 IndexedDB / 保護副本將所有模組原子收斂回同一版本並逐項回讀確認無誤後，才解除鎖定重新開放結帳。

---

### 3. P0-03：跨店同號的副本修復任務互相覆蓋

- **根因分析**：
  1. `failedReplicaTasks` 記憶體 `Map`、IndexedDB v2 `replica_failures` 表（`keyPath: 'id'`）及 `localStorage` 備援快照原先皆以 `${collectionKey}/${docId}`（如 `scratch_sales_v1/S-101`）作為唯一鍵，未納入 `orgId` 與 `storeId`。當 `BRANCH_A` 與 `BRANCH_B` 皆有單號 `S-101` 的待修復副本時，後寫入的 `BRANCH_B` 直接覆蓋 `BRANCH_A`。
  2. 後端與前端直寫正規化查詢副本集合（如 `scratch_sales_v1`）若僅以裸 `docId` 命名文件路徑，跨店同號時亦會互相覆寫同一份查詢副本文件。

- **實際修正內容（`src/services/offlineTxQueueDb.ts`、`src/services/cloudSync.ts`、`src/server/sharedCloudStore.ts`）**：
  1. **IndexedDB 升級至 v3 複合主鍵表 `replica_failures_v2`**：
     - `OFFLINE_TX_DB_VERSION` 由 `2` 升級為 `3`，保留舊版 `replica_failures` 表不刪除，新增 `replica_failures_v2`（`keyPath: ['orgId', 'storeId', 'collectionKey', 'docId']`，唯一索引 `by_replicaKey`）。
     - 統一由 `buildReplicaFailureKey(orgId, storeId, collectionKey, docId)` 產生 `${orgId}::${storeId}::${collectionKey}::${docId}` 複合唯一鍵，全面套用至記憶體 `failedReplicaTasks`、IndexedDB 讀寫刪除、重啟 `hydrateOfflineQueuesFromIndexedDb`、局部重試與狀態回報。
  2. **單店局部修復、同店去重與跨組織隔離**：
     - `getFailedReplicaSyncTasks(filter?)` 與 `retryFailedReplicaSyncTasks(options?)` 支援依 `orgId`、`storeId` 過濾與局部修復；只修復 `BRANCH_A` 時僅刪除通過回讀核對的 `BRANCH_A` 複合鍵，**`BRANCH_B` 同號任務於記憶體與 IndexedDB 均完整保留**。
     - 同組織、同分店、同集合、同單號重複入列時命中同一複合鍵，自動去重並累加 `attempts`。
  3. **舊版無店別模糊紀錄安全移轉（禁止盲目合併）**：
     - `migrateLegacyReplicaFailuresToV3` 移轉舊版無 `storeId` 紀錄時，若主帳查無該單號或主帳同時存在多家分店同號（無法唯一確認歸屬），強制標記 `requiresManualReview: true`、`lastError: 'AMBIGUOUS_STORE_REQUIRES_SUPERVISOR_REVIEW'` 並獨立保留於佇列交由主管核對，自動重試器絕不將其直接合併或覆寫他店資料。
  4. **前後端正規化副本文件路徑分店隔離**：
     - 前端 `buildStoreScopedReplicaFirestoreDocId` 與後端 `SharedCloudStore` 之 `buildServerScopedReplicaDocId` 針對分店維度集合統一採用分店隔離文件 ID（預設組織為 `${storeId}__${docId}`，跨組織為 `${orgId}__${storeId}__${docId}`），且後端偵測主帳存在跨店同號（`detectCrossStoreSameIdSet`）時不寫入裸 `id` 鏡像，徹底杜絕跨店同號副本互相覆蓋。

---

### 4. 跨環境 TypeScript 型別相容性修正

- **`server.ts` 第 1691 行**：將 `thinkingLevel: ThinkingLevel.XHIGH` 改為 `(ThinkingLevel as any)?.XHIGH ?? ThinkingLevel.HIGH`，確保在 `@google/genai` 2.x 與 3.x 環境下執行 `npm run lint` (`tsc --noEmit`) 均不會觸發 `TS2551`。
- **`tsconfig.json`**：補上 `"exclude": ["node_modules", "dist", "public"]`，避免靜態附件目錄 `public/assets/aistudio/` 內之附件副本干擾專案 `tsc --noEmit` 型別檢查，同時完整保留 `server.ts` 與 `src/__tests__/*.ts`（含 `src/__tests__/R5-regression.test.ts` 與 `src/__tests__/R6-acceptance-20261218.test.ts`）之嚴格檢查。
