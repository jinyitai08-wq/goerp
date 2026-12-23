# 台灣彩券刮刮樂雲端進銷存系統 — R7 用戶端效能與營運安全修正測試報告 (R7_TEST_REPORT)

- **基準版本 (R6)**：`ACC-20261218-R6-3104cdd4-c0d2f21b`（33 個測試檔／308 項既有測試）
- **本次交付版本 (R7)**：`ACC-20261221-R7-e8913129`（34 個測試檔／**323 項測試全數通過**，保留全部 308 項既有測試 + 新增 15 項 R7 回歸與效能測試）
- **核心原始碼彙總 SHA-256**：`e8913129e143ae1ea848740eb6e64248c9bb8587c3e3fa58833fc27073710a06`
- **測試執行時間**：`2026-12-21T09:15:00Z` ～ `2026-12-21T10:17:38Z` (`UTC+8 17:15:00 ～ 18:17:38`)
- **測試環境規格**：Linux x86_64 隔離容器｜Node.js `v22.24.0`｜Bun `v1.4.5`｜Vite `v6.4.3`｜Vitest `v5.0.1`｜TypeScript `~5.8.2`｜`@google/genai` `^3.10.0`
- **正式帳務隔離聲明**：全程於記憶體／隔離暫存目錄／模擬與隔離 `SharedCloudStore` 執行，**0 次連線或寫入正式營運 Firestore (`ai-studio-f8b2c31b-ecf6-4b06-b55a-466b2e495dee`)**，`package.json` 與 `bun.lock` **0 修改**。

---

## 一、強制驗證指令實際執行結果

| 順序 | 執行指令 | 退出碼 | 實際輸出摘要 | 判定 |
|---|---|---|---|---|
| 1 | `bun install --frozen-lockfile` | `0` | `bun install v1.4.5 (a7733435c)` / `Checked 471 installs across 560 packages (no changes) [27.00ms]` | **PASS** |
| 2 | `npm run lint` (`tsc --noEmit`) | `0` | `0 errors, 0 warnings`（包含 `server.ts` 正式 `ThinkingLevel.HIGH` 列舉型別，移除 `as any`） | **PASS** |
| 3 | `npm run build` (`vite build && esbuild server.ts ...`) | `0` | `✓ 2215 modules transformed` / `✓ built in 21.11s` / `dist/server.cjs 277.9kb` | **PASS** |
| 4 | `npm test` (`vitest run`) | `0` | `Test Files 34 passed (34)` / `Tests 323 passed (323)`（既有 308 項 + 新增 R7 15 項全數通過） | **PASS** |

---

## 二、先補測試再修正（Red → Green）與 P0 營運安全驗證

依據附件 R6 審查報告，於修改正式程式碼前先新增 `src/__tests__/R7-p0-ops-and-perf-20261221.test.ts`（見獨立批次 `patches/R7/00-p0-regression-tests.patch`），重現 R6 的 3 項 P0 問題後再於 `patches/R7/01-p0-ops-fixes.patch` 完成修正：

### 1. P0-1：指定差額單 (`sale-rec-chaofu-20261202-8100`) 讀取零寫入與一次性核准更正
- **修正前 (Red)**：`api.getSales()` 內直接呼叫自動沖正並執行 `setLocalItem(STORAGE_KEYS.SALES, ...)` 與 `saveCloudDataImmediate('sales', ...)`，純讀取即靜默改寫本機與雲端帳務。
- **修正後 (Green)**：
  - `api.getSales()` 改為純唯讀查詢；在 **完整明細、部分明細、離線、重複開頁 5 次、已沖正** 等 5 種情境下實測：**本機寫入 `0` 次、雲端寫入 `0` 次、指定差額單與其餘銷售單原值不變、日結營收與交班預覽總額零漂移**。
  - 新增純唯讀預覽 `api.previewChaofuHistoricalGapReconciliation()` 與主管一次性核准更正 `api.applyApprovedChaofuGapAdjustment({ approvedBy, approvalReason })`，強制檢查核准人與原因、記錄版本號 (`version`) 與更正前後完整快照 (`scratch_chaofu_gap_adjustment_ledger_v1` + 稽核日誌)，並拒絕第二次重複自動改帳 (`ALREADY_APPLIED_ONCE`)。

### 2. P0-2：拉取失敗不全量上傳、確認後才計數、庫存「待核對」保護
- **修正前 (Red)**：`runSafeManualCloudSync()` 在 `syncAllFromCloud()` 回傳 `0`（離線或全部失敗）時進入 `else` 分支呼叫 `pushAllToCloud()`，且在網路離線時仍累加 `pushedCount`、顯示「雙向同步與資料完整性校驗完成」。
- **修正後 (Green)**：
  - **拉取失敗／部分模組失敗／版本過舊／斷網重連**：嚴禁觸發 `pushAllToCloud()`（實測 `pushAllSpy` 呼叫次數 = `0`），誠實回報 `ok: false, pullFailed: true, pushedCount: 0`。
  - **僅重送具明確 `opId` 之待同步交易**：`reconcilePendingAtomicOps()` 僅補送佇列中具明確 `opId` 之原子變更；伺服器回傳 `committed/verifiedCommit` 確認後才計入 `confirmedCount`/`pushedCount`，重複重送同一 `opId` 冪等不重複扣庫。
  - **庫存不可核實標記「待核對」**：當 `products` 模組雲端拉取失敗無法核實最新庫存時，`api.getInventoryVerificationState()` 標記 `statusLabel: '待核對'` (`inventoryVerified: false`)，依門市離線規則阻擋整本與未核實在席票號結帳 (`INVENTORY_PENDING_VERIFICATION`)，僅放行本機已驗收在席 (`OPENED_SELLING` / `SEALED`) 之實體單張條碼；待同步恢復核實後自動解除。

### 3. P0-3：同步失敗不更新成功時間 (`lastAttemptTime` 與 `lastSuccessTime` 分離)
- **修正前 (Red)**：`saveCloudDataImmediate()` 與手動同步在遠端失敗時仍呼叫 `notifyStatus({ status: 'synced', lastSyncTime: ... })`。
- **修正後 (Green)**：
  - `CloudSyncStatus` 明確分離 `lastAttemptTime`（最後嘗試時間）與 `lastSuccessTime` / `lastSyncTime`（最後成功同步時間）。
  - 實測先成功同步記錄 `T_success`，隨後斷網執行 `saveCloudDataImmediate`、`executeAtomicCloudMutation` 與 `runSafeManualCloudSync`：`lastAttemptTime` 更新為最新嘗試時間，`status` 為 `'error'` / `'offline'`，而 **`lastSuccessTime` 與 `lastSyncTime` 嚴格保持 `T_success` 絕不被覆蓋**。

### 4. P1-4：`server.ts` Gemini SDK 正式型別收斂
- 改用 `@google/genai` 正式匯出之 `ThinkingLevel.HIGH` 列舉值，移除 `thinkingLevel: 'HIGH' as any`，通過 `tsc --noEmit` 嚴格檢查。

---

## 三、同機前後建置大小比較（Batch 1：畫面分包與 POS 預載）

於同一台隔離容器、相同依賴 (`bun.lock` 零變更) 與相同 Vite `v6.4.3` 正式建置條件下實測：

### 1. 主入口 Bundle 前後對照表

| 指標 | 修正前 (R6 基準) | 修正後 (R7 交付) | 變化量 / 降幅 | 驗收門檻 (`gzip ≤ 600 kB`) |
|---|---|---|---|---|
| `dist/index.html` | `8.02 kB` (`gzip: 2.46 kB`) | `8.02 kB` (`gzip: 2.46 kB`) | `0%` | - |
| 主樣式 `dist/assets/index-*.css` | `147.88 kB` (`gzip: 19.52 kB`) | `148.49 kB` (`gzip: 19.57 kB`) | `+0.61 kB` | - |
| **主入口 JS `dist/assets/index-*.js`** | **`4,655.79 kB` (`gzip: 1,088.14 kB`)** | **`2,011.35 kB` (`gzip: 543.57 kB`)** | **`-2,644.44 kB` (`-56.8%`) / gzip `-544.57 kB` (`-50.0%`)** | **PASS (`543.57 kB ≤ 600 kB`)** |
| 後端 `dist/server.cjs` | `278.0 kB` | `277.9 kB` | `-0.1 kB` | **PASS** |

### 2. 登入至進入 POS 實際載入 JS vs 延後按需載入 Chunks 明細

- **登入至進入 POS 收銀作業（含 `canPOSSale` 登入後背景預載）**：
  - 主入口 `index-BViC3p-Y.js`：`2,011.35 kB` (`gzip: 543.57 kB`)
  - POS 主畫面 `SalesOrdersView-U6C-UyoR.js`：`192.27 kB` (`gzip: 36.05 kB`)
  - 熱感應發票列印 `InvoicePrintModal--LWbHsRY.js`：`10.14 kB` (`gzip: 2.16 kB`)
  - 副螢幕同步 `customerDisplaySync-BGGUe9Sl.js`：`4.08 kB` (`gzip: 1.79 kB`)
  - **登入至 POS 就緒總計**：`2,217.84 kB`（**`gzip: 583.57 kB`**，較 R6 單一巨型入口 `gzip: 1,088.14 kB` 減少 **`46.4%`** 傳輸與解析量）

- **已完全移出首屏與 POS 啟動路徑之按需 Chunks（點擊對應功能才下載）**：
  - 相機條碼掃描核心 `@zxing/library` (`index-UESWY8V5.js` + `CameraScannerModal-ChJ9WhnH.js`)：`494.51 kB` (`gzip: 125.98 kB`) — **開啟相機掃碼時才載入**
  - PDF 匯出核心 `jspdf` (`390.79 kB` / `gzip: 128.84 kB`) + `html2canvas` (`202.38 kB` / `gzip: 48.04 kB`) + 附屬轉換模組 (`188.69 kB` / `gzip: 64.70 kB`) — **點擊匯出 PDF 時才載入**
  - 進貨驗收管理 `PurchaseOrdersView-DD2OFB5v.js`：`281.14 kB` (`gzip: 46.36 kB`)
  - 營運總覽儀表板 `DashboardView-BuvqXUuA.js`：`210.77 kB` (`gzip: 32.75 kB`)
  - 財務日結與損益報表 `ReportsView-ZSWMnDZU.js`：`190.27 kB` (`gzip: 31.35 kB`)
  - 稽核日誌 `AdminAuditLogsView-Bj-8L0g-.js`：`137.87 kB` (`gzip: 21.81 kB`)
  - 硬體周邊抽屜 `HardwareDrawer-TccZZY0n.js`：`134.61 kB` (`gzip: 23.21 kB`)
  - 系統後台設定 `BackendSettingsView-BFUwOK8v.js`：`121.67 kB` (`gzip: 21.15 kB`)
  - 其他次要彈窗與畫面（`AccountLinkModal`、`StocktakeAuditToolPanel`、`TransfersView`、`CustomerDisplayView`、`UserManualModal`、`MasterDataView`、`LabelDesignerModal`、`AiAdvisorView`）：合計 `314.55 kB` (`gzip: 56.32 kB`)

- **懶載入容錯與 POS 狀態保留驗證**：
  - 模擬網路抖動導致 chunk 首次載入失敗：`<LazyViewBoundary>` 與 `loadWithRetry` 自動重試並提供局部「重試載入」按鈕，外層殼層與收銀資料零白屏。
  - POS 畫面於首次開啟後採常駐保活掛載 (`posMountedOnce` + CSS 顯示切換)，切換至後台分頁再切回 POS 時，**未結帳購物車品項與條碼輸入框焦點 100% 保留**。

---

## 四、同機量化效能基準實測（P50 / P95 — 隔離 Vitest 實測數據）

以下數據取自 `src/__tests__/R7-p0-ops-and-perf-20261221.test.ts` 實際執行輸出之 `[R7_BENCHMARK_METRICS]`：

### 1. 1,000 / 10,000 / 30,000 筆歷史銷售規模下之結帳後首次掃碼與查詢耗時

> **關鍵架構差異**：R6 於每次成交修改 `STORAGE_KEYS.SALES` 後，下一筆掃碼會觸發全量 `JSON.parse` + 全表重建（在 30,000 筆銷售時約耗時 **`489.73 ms`**）；R7 改為按版本 `O(k)` 增量更新票號與本號索引，成交 21 筆期間**全量重建次數恆為 `1`（僅冷啟動首次建立）**。

| 銷售單規模 | 冷啟動首次全量建索引 (等同 R6 每次成交後重掃成本) | **R7 結帳後首次掃碼 P50** | **R7 結帳後首次掃碼 P95** | 熱快取一般掃碼 P50 / P95 | 熱快取 `api.getSales()` P50 / P95 | 連續 21 筆成交期間全量重建次數 |
|---|---|---|---|---|---|---|
| **1,000 筆** | `12.05 ms` | **`0.0672 ms`** | **`0.1920 ms`** | `0.2092 ms` / `0.3596 ms` | `0.4595 ms` / `0.6421 ms` | **`1` 次** (增量 21 次) |
| **10,000 筆** | `270.51 ms` | **`0.1015 ms`** | **`0.1695 ms`** | `1.1971 ms` / `2.3475 ms` | `3.4079 ms` / `5.0914 ms` | **`1` 次** (增量 21 次) |
| **30,000 筆** | `489.73 ms` | **`0.0813 ms`** | **`0.1131 ms`** | `1.9453 ms` / `2.3586 ms` | `7.0267 ms` / `8.7785 ms` | **`1` 次** (增量 21 次) |

### 2. 連續掃碼 500 次與登入請求合併 30 次 P50 / P95

| 實測項目 | 樣本數 | P50 | P95 | Min / Max | 正確性與一致性結果 |
|---|---|---|---|---|---|
| **核心條碼防重引擎連續掃碼** | `500` 張有效票 + `500` 次重刷 | **`0.0312 ms`** | **`0.1134 ms`** | `0.0141 ms` / `5.3652 ms` | **500/500 成功辨識、0 漏掃、500/500 已售重刷 100% 阻擋 (`0` 誤放行)** |
| **登入協調器 (`SessionLoadCoordinator`) 冷啟動兩階段載入** | `30` 次冷啟動 | **`0.0181 ms`** | **`0.1390 ms`** | `0.0165 ms` / `3.1187 ms` | Stage 1 優先開放 POS (`critical_pos`)，Stage 2 背景補齊後台模組 |
| **同帳號同分店同版本併發請求合併** | `30` 組 × 雙併發請求 | **`0.0216 ms`** | **`0.0841 ms`** | `0.0192 ms` / `0.1023 ms` | **30/30 組重複登入／初始化請求 100% 合併為單一 Promise**；切店／登出自動遞增 `epoch` 丟棄過期回應 |

### 3. 索引未就緒安全阻擋與歷史銷售分批移轉 IndexedDB 驗證
- **索引未就緒安全阻擋 (Fail-Closed)**：當索引處於 `rebuilding`、`uninitialized` 或 `corrupted` 時，`checkBarcodeSoldStatusRealtime()` 與 `createSale()` 均強制回傳 `SCAN_INDEX_NOT_READY` (`isBlocked: true`)，**未知票號絕不會被誤判為可售**。
- **歷史銷售分批移轉 IndexedDB**：實測將歷史銷售按批次移轉至持久化 IndexedDB（含 `by_store`、`by_business_date`、`by_store_date`、`by_ticket_serial` 索引），移轉前後總筆數與總金額 100% 一致，可按 `storeId`、`businessDate`、`ticketSerial` 精準查詢，並驗證 `api.rollbackHistoricalSalesIdb()` 可完整無損回復至移轉前資料。
- **45 秒視窗聚焦輕量版本檢查**：`checkCloudVersionDiffAndSync()` 先查詢 `/api/sync/version`，雲端版號未變時 `skippedNoChange: true`，**拉取模組數 = `0`**，不再每 45 秒全量拉取 11 份雲端集合。
- **異動流水讀取零補寫**：`api.getInventoryTransactions()` 純讀取不再隱式執行 `recoverMissingInboundRecords()` 補寫流水，已移至獨立版本化維護程序 `api.runVersionedInboundLedgerMaintenance()`。

---

## 五、雙收銀搶最後一張、離線補送與日結對帳驗證

於隔離 `SharedCloudStore` + 持久化本機帳本執行多門市／雙 POS 終端壓力與日結核帳測試：

1. **兩台 POS 同時銷售最後一張在席刮刮樂 (`5162-990888-001`)**：
   - 2 台 POS 併發提交原子交易：**僅 `1` 台成交 (`HTTP 200`, `committed: true`)，另 `1` 台精準攔截衝突 (`HTTP 409`, `TICKET_ALREADY_SOLD` / `INSUFFICIENT_STOCK`)**，期末在席庫存為 `0`（無負庫存、無雙重售出）。
2. **離線佇列重連冪等補送**：
   - 斷網期間產生具明確 `opId` 之銷售單進入待同步佇列（`confirmedCount = 0`），恢復連線後以原 `opId` 補送成功確認，重送第 2 次自動冪等略過，不重複扣減庫存或重複入帳。
3. **門市日結與交班對帳 (`createShiftHandoverReport`)**：
   - 測試門市 (`BRANCH_A`) 期初零用金：`NT$ 5,000`
   - 當班有效銷售單筆數與票號清冊：與已售票號表 (`SOLD_TICKETS`)、庫存異動流水 (`SALE_OUT`) 逐筆吻合
   - 系統應有櫃面現金 (`expectedCashInDrawer`) = 期初零用金 + 現金銷售淨額
   - 實盤點交現金 (`actualCashCounted`) = 系統應有現金 → **現金短溢差額 (`cashVariance`) = `NT$ 0`（完全平帳）**

---

## 六、瀏覽器 Performance 紀錄與實體門市未測項目誠實標示 (`NOT RUN`)

依驗收規範，本隔離無頭 Linux 容器 (`headless container`) 未連接實體門市 POS 主機、無實體 USB/無線條碼槍 HID 硬體、且無桌面 Chrome GUI DevTools 面板，下列項目**誠實標示為 `NOT RUN`（絕不以容器內 Vitest 模擬數據冒充實體門市實測結果）**：

| 測試類別 | 測試項目 | 狀態 | 未執行原因與上線前門市補測步驟 |
|---|---|---|---|
| **瀏覽器 DevTools Performance 火焰圖** | 登入至 POS 就緒期間 Long Tasks (`> 50ms` 次數與 `> 200ms` 零發生) 之 Chrome Performance `.json` 錄製檔 | **`NOT RUN`** | 執行環境為無 GUI 之無頭 Linux 容器，無法開啟實體 Chrome DevTools Performance 面板錄製轉譯火焰圖。請於門市 POS 機開啟 Chrome `Performance` 面板錄製登入至首次刷碼流程確認無 `> 200ms` 主執行緒阻塞。 |
| **實體門市 POS 冷／熱啟動 30 次** | 門市現場 POS 硬體與固定門市網路下，冷啟動 30 次（清除快取）與熱啟動 30 次之登入至可刷第一張條碼端到端耗時 | **`NOT RUN`** | 需於實體門市 POS 終端與門市實際寬頻／4G 備援網路下量測（本報告第四節僅提供容器內 `SessionLoadCoordinator` 30 次冷／熱協調耗時，不代替實體網路與瀏覽器渲染數據）。 |
| **實體條碼槍連續掃碼 500 次** | 門市實體 USB／無線條碼槍 HID 鍵盤事件連續刷入 500 張實體刮刮樂條碼（聚焦穩定度、IME 輸入法干擾、提示音體感） | **`NOT RUN`** | 容器無實體 HID 條碼槍硬體（本報告第四節為核心條碼解析與防重索引引擎 500 次連續呼叫基準，實體掃碼槍需於灰度門市現場實刷驗收）。 |
| **門市連續營業 8 小時浸泡測試** | 單一門市 POS 連續營業 8 小時之瀏覽器 Heap 記憶體曲線、分頁切換與跨日交班實機觀察 | **`NOT RUN`** | 需於灰度門市（1 家門市試運行 3 個營業日）透過 Chrome `Memory` 面板與門市營業日結實地驗證。 |

---

## 七、交付檔案清單

1. **新版完整專案原始碼與補丁壓縮包**：`/台灣彩券刮刮樂雲端進銷存系統_R7_20261221.zip`（同目錄附 SHA-256 校驗檔 `/台灣彩券刮刮樂雲端進銷存系統_R7_20261221.zip.sha256`，已排除 `node_modules`、`dist`、`.git`、`.aistudio` 等建置暫存目錄，解壓後可直接執行 `bun install --frozen-lockfile && npm run lint && npm run build && npm test`）。
2. **分批獨立補丁檔（共 5 批）**：`patches/R7/00-p0-regression-tests.patch` ～ `patches/R7/04-incremental-scan-index-and-idb.patch`。
3. **本測試報告**：`/R7_TEST_REPORT.md`。
4. **分批獨立回復與緊急回滾說明**：`/R7_ROLLBACK_GUIDE.md`。
