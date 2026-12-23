# 台灣彩券刮刮樂雲端進銷存系統｜R8 系統複驗修正與效能優化驗收報告

- **報告日期**：2026-12-22（時區：`Asia/Taipei`）
- **依據文件**：`刮刮樂系統測試與效能優化建議_20261222.md`（`/public/assets/aistudio/_______________20261222_5c82f9fc.md`）
- **基準版本（R7）**：`台灣彩券刮刮樂雲端進銷存系統_R7_20261221.zip`
  - **R7 SHA-256（實機核對一致）**：`dbb2837f90f5f112993490b1a3e06a099fd44327e8893c9b80f383ce75ab3817`
- **交付版本（R8）**：`台灣彩券刮刮樂雲端進銷存系統_R8_20261222.zip`（SHA-256 詳見第八節發版資訊）
- **雲端與環境原則**：**100% 沿用既有正式雲端架構與資料庫設定**（Project ID: `gen-lang-client-0932776254`、Firestore DB: `ai-studio-f8b2c31b-ecf6-4b06-b55a-466b2e495dee`），**未另建測試雲端專案、未自動部署、未連線或寫入任何正式營運帳務**。

---

## 一、修正摘要與變更清單（Diff Manifest）

| 項目 | 修正檔案 | 對應問題 / 優先級 | 核心修正說明 |
| :--- | :--- | :--- | :--- |
| 1 | `src/services/cloudSync.ts` | P0-01、P0-02、多機前景同步與 SSE 序號確認 | 1. `fetchCloudSyncVersionMeta` 加入單飛合併（Single-Flight Coalescing），短時間並發版本檢查共用同一次輕量查詢，版本未變時 `0` 資料表下載。<br>2. `fetchCloudDataWithMeta` 支援 `deferLocalCommitConfirmation: true` 並補齊後端備援路徑 `isRecordList` 判定，避免第一階段下載時提前寫入本機時間戳導致 `QuotaExceededError` 後重試誤判為無異動。<br>3. SSE 事件改為 `await` 所有增量同步監聽器落盤並更新索引成功後，才呼叫 `confirmSseEventApplied` 推進 `lastReceivedSseSeq`；本機落盤失敗時保留原序號以便補拉。<br>4. 新增輕量跨分頁異動通知（`broadcastDataDeltaAcrossTabs` / `subscribeCrossTabDataDelta`），僅廣播變更模組鍵與版號。 |
| 2 | `src/services/api.ts` | P0-01、P0-02、P1-01、優先級一（結帳增量帳本與 `opId` 防重恢復）、優先級二（交班預覽增量彙總） | 1. **P0-01**：嚴格分離「已接收遠端版號（`lastReceivedRemoteGlobalVersion`）」與「已成功寫入本機版號（`lastAppliedCloudGlobalVersion`）」。任一關鍵模組寫入本機拋出 `QuotaExceededError` 時回傳 `ok=false`、`inventoryVerified=false`、同步狀態設為 `error`、保留舊版基準（如 `10`）與原 `lastSuccessTime`、暫停未驗證庫存異動且**零反向覆寫雲端**；待空間恢復後，即使雲端仍停在版號 `11`，亦會補拉追平至 `11`。<br>2. **P0-02**：當全域版號遞增（`10 -> 11`）但 `meta` 為空或缺漏時，改以**唯讀拉取（`pullOnly: true`）**依角色權限補齊必要營運模組（含 `transfers`、`purchase_orders`、`sales`、`sold_tickets`、`products`、`shift_handovers` 等），嚴禁在未知變更範圍時反向推送本機舊快照。<br>3. **P1-01**：將 `shift_handovers` 納入 `changedAppModules` 映射（`'shiftHandovers'`），觸發跨裝置交班畫面即時對齊。<br>4. **優先級一（結帳增量持久化）**：啟用 IndexedDB 增量帳本（`ensureIncrementalLedgerReady`）後，單筆結帳不再將整包歷史 `SALES` / `SOLD_TICKETS` 重複 `JSON.stringify` 寫入 `localStorage`，改以單一 IndexedDB 原子交易寫入本筆銷售、本筆票號、票號索引與 `opId` 交易日誌；加入進行中交易鎖（防止重複點擊送出）與 `reconcileCloudCommittedLocalSales`（雲端已寫入而本機失敗時依原 `opId` 補寫本機帳本，絕不二次扣庫存）。<br>5. **優先級二（交班預覽增量彙總）**：以 `(storeId, taipeiBusinessDate)` 維護記憶體增量彙總快取，將 `calculateDailyShiftPreview` 在 30,000 筆歷史銷售下的 P95 由 `239.53 ms` 降至 `0.0832 ms`，跨日、作廢沖正、純兌獎對帳維持 `0` 元差額。 |
| 3 | `src/services/historicalSalesIdb.ts` | 優先級一（IndexedDB 原子增量交易與可逆遷移） | 升級 IndexedDB Schema 至 v2，新增 `sold_tickets_ledger`、`checkout_tx_journal`、`reversible_backups` Object Stores；實作分批雙寫校驗（核對筆數、總金額、票號集合一致後才縮減 `localStorage` 舊整包快取）、可逆備份回退（`rollbackHistoricalSalesMigration`），並修正唯讀交易 `waitTxComplete` 註冊時序。 |
| 4 | `src/services/incrementalScanIndex.ts` | 優先級一（掃碼索引 O(1) 增量更新） | 於 `SoldStatusIndexSnapshot` 維護常駐 `soldTicketsByKey: Map` 與 `inventoryTxIds: Set`，消除每次結帳重建 `Set` 的 `O(N)` 掃描；並針對增量帳本共用陣列參考加入 `O(1)` 前端切片防重保護，確保連續結帳絕不重複推入銷售單或票號，且維持 `fullSoldRebuildCount === 1`。 |
| 5 | `src/App.tsx` | P1-01、多裝置前景同步補強 | 1. 保留 Firestore `onSnapshot` 與後端 SSE 雙通道，新增「已登入且前景可見（`visibilityState === 'visible'`）」時每 `20–30 秒` 隨機抖動（Jitter）輕量版本檢查，背景分頁自動暫停輪詢。<br>2. 網路恢復（`online`）、視窗喚醒（`focus` / `visibilitychange`）立即執行單飛輕量版本檢查。<br>3. 串接 `shiftHandoverSyncTick` 至 `SalesOrdersView`，收到遠端 `shift_handovers` 異動時即時通知交班頁。 |
| 6 | `src/components/SalesOrdersView.tsx` | P1-01、優先級二（交班預覽序號防舊覆新與送出前對齊） | 1. 新增 `createShiftPreviewSequenceGuard()` 非同步請求序號防護，丟棄較晚回傳的過期預覽結果。<br>2. 收銀員已手動輸入實點現金（`actualCashManuallyEditedRef.current === true`）時，背景同步或預覽重算**絕不覆蓋**已輸入金額。<br>3. 交班送出前先執行輕量雲端版本核對（`checkCloudVersionDiffAndSync`），若同店另一台 POS 已完成交班則即時更新畫面與班別資訊。 |
| 7 | `src/components/ReportsView.tsx` | 優先級三（報表單次掃描索引） | 新增 `aggregateProductStockMovementsSinglePass`，對 `inventoryTransactions` 僅做單次線性掃描並同時建立 `byProductId` 與 `byGameNo` 索引；同一筆交易同時符合 `productId` 與 `gameNo` 時以交易 `id` / 物件參考去重，絕不雙重計入。 |
| 8 | `vite.config.ts` | 優先級三（建置產物整理） | 新增 `pruneUnreferencedAistudioBuildAssetsPlugin`，於 `npm run build` 產出階段自動剔除 `dist/assets/aistudio/` 中未被引用的大型測試錄影、實拍除錯照片與歷史報告，僅保留系統手冊與掃描器設定實際引用的 6 項資產（原始 `public/assets/aistudio/` 檔案全數保留不動），使 `dist/` 總大小由 **38 MB 降至 8.4 MB（縮減 77.9%）**。 |
| 9 | `src/__tests__/acceptance-r4-20261216.test.ts` | 測試環境 Socket 錯誤監聽強化 | 於 `startTestServer` 補上 `server.once('error', reject)`，確保受限環境若阻擋 Socket 綁定時能明確回報而不懸掛。 |
| 10 | `src/__tests__/R8-sync-and-perf-20261222.test.ts` | R8 新增完整回歸與效能基準測試 | 新增 **9 大項自動化回歸與量化基準測試**（涵蓋 P0-01、P0-02 `transfers` / `purchase_orders`、P1-01、`opId` 防重與恢復、SSE 序號保留與 6 併發單飛合併、交班預覽 0 元差額與序號防舊覆新、報表單次掃描去重、可逆遷移回退，以及 `1,000 / 10,000 / 30,000` 筆同機前後量化測試）。 |

---

## 二、同機量化效能對照表（修正前 R7 vs 修正後 R8）

- **量測環境**：同一台 Linux 容器執行環境（Vitest v5.0.1 / Node.js / `fake-indexeddb` + 完整 `localStorage` 與 `IDBObjectStore.put/add/delete` UTF-16 字元攔截統計）。
- **量測方法**：每組資料量（`1,000`、`10,000`、`30,000` 筆既有歷史銷售）連續執行 **21 次正式 POS 結帳**、**21 次當日交班預覽（`calculateDailyShiftPreview`）**、**21 次結帳後首筆查票**，以及 **500 次連續條碼掃描查票**，取精確 **P50（中位數）** 與 **P95**。

### 2.1 三種銷售規模核心指標前後對照

| 資料規模 | 量測指標 | 修正前（R7 基準） | 修正後（R8 實測） | 改善幅度 / 驗收判定 |
| :--- | :--- | ---: | ---: | :--- |
| **1,000 筆** | 冷啟動首次建立索引耗時 | `22.94 ms` | **`6.38 ms`** | **縮短 72.2%** |
| **1,000 筆** | 單筆結帳完成耗時（P50 / P95） | `15.59 ms` / `25.51 ms` | **`2.45 ms` / `8.14 ms`** | **P50 快 84.3% / P95 快 68.1%** |
| **1,000 筆** | 當日交班預覽計算（P50 / P95） | `5.39 ms` / `13.58 ms` | **`0.028 ms` / `0.157 ms`** | **P95 快 98.8%（0 元差額）** |
| **1,000 筆** | 結帳後首筆查票耗時（P50 / P95） | `0.075 ms` / `0.224 ms` | **`0.046 ms` / `0.152 ms`** | `fullSoldRebuildCount = 1` |
| **1,000 筆** | 單次結帳總寫入字元數中位數（LS + IDB） | `974,616 chars`（LS: `974,616` / IDB: `0`） | **`26,263 chars`**（LS: `21,488` / IDB: `4,775`） | **寫入量下降 97.31%** |
| **10,000 筆** | 冷啟動首次建立索引耗時 | `214.43 ms` | **`61.14 ms`** | **縮短 71.5%** |
| **10,000 筆** | 單筆結帳完成耗時（P50 / P95） | `124.32 ms` / `150.68 ms` | **`2.90 ms` / `5.26 ms`** | **P50 快 97.7% / P95 快 96.5%** |
| **10,000 筆** | 當日交班預覽計算（P50 / P95） | `71.67 ms` / `79.88 ms` | **`0.032 ms` / `0.083 ms`** | **P95 快 99.90%（0 元差額）** |
| **10,000 筆** | 結帳後首筆查票耗時（P50 / P95） | `0.095 ms` / `0.208 ms` | **`0.052 ms` / `0.084 ms`** | `fullSoldRebuildCount = 1` |
| **10,000 筆** | 單次結帳總寫入字元數中位數（LS + IDB） | `9,168,661 chars`（LS: `9,168,661` / IDB: `0`） | **`26,266 chars`**（LS: `21,491` / IDB: `4,775`） | **寫入量下降 99.71%** |
| **30,000 筆** | 冷啟動首次建立索引耗時 | `763.18 ms` | **`139.29 ms`** | **縮短 81.7%** |
| **30,000 筆** | **單筆結帳完成耗時（P50 / P95）** | `429.37 ms` / `469.70 ms` | **`2.79 ms` / `3.26 ms`** | **P50 快 99.35%（153.8 倍）/ P95 快 99.31%** |
| **30,000 筆** | **當日交班預覽計算（P50 / P95）** | `196.31 ms` / `239.53 ms` | **`0.031 ms` / `0.083 ms`** | **P95 < 0.1 ms（遠優於 < 20 ms 門檻，0 元差額）** |
| **30,000 筆** | 結帳後首筆查票耗時（P50 / P95） | `0.089 ms` / `0.126 ms` | **`0.048 ms` / `0.070 ms`** | `fullSoldRebuildCount = 1`（零全量重建） |
| **30,000 筆** | **單次結帳總寫入字元數中位數（LS + IDB）** | `27,448,661 chars`（LS: `27,448,661` / IDB: `0`） | **`26,266 chars`**（LS: `21,491` / IDB: `4,775`） | **總寫入量下降 99.904%（優於 > 90% 門檻）** |
| **30,000 筆** | 連續掃碼 500 次查票（P50 / P95） | `0.063 ms` / `0.131 ms` | **`0.045 ms` / `0.163 ms`** | 全程維持 `< 0.2 ms` 亞毫秒反應 |

### 2.2 30,000 筆銷售第 11 次結帳（Run 11 中位數代表樣本）全儲存介面寫入明細

| 儲存介面 | Key / Object Store | 修正前（R7）UTF-16 字元數 | 修正後（R8）UTF-16 字元數 | 說明 |
| :--- | :--- | ---: | ---: | :--- |
| `localStorage` | `scratch_wms_sales` | `16,606,911` | **`0`** | R8 已改由 IndexedDB 增量持久化，不再整包重寫 |
| `localStorage` | `scratch_wms_sold_tickets` | `10,781,675` | **`0`** | R8 已改由 IndexedDB 增量持久化，不再整包重寫 |
| `localStorage` | `scratch_wms_sale_cloud_outbox_v1` | `43,243` | **`0`** | R8 雲端待傳佇列直接進入 `pending_ops_v2` (IDB) |
| `localStorage` | `scratch_wms_incremental_ledger_meta_v1` | `0` | **`119`** | 輕量帳本序號與計數摘要 |
| `localStorage` | `scratch_wms_products` | `936` | **`1,011`** | 在席庫存扣減快照 |
| `localStorage` | `scratch_wms_inventory_tx` | `5,776` | **`5,776`** | 近期異動流水快取 |
| `localStorage` | `scratch_wms_audit_logs` | `8,823` | **`8,823`** | 稽核軌跡紀錄 |
| `localStorage` | `scratch_doc_write_ts_v1` | `1,295` | **`5,760`** | 文件本機寫入時間戳表 |
| `localStorage` | `scratch_wms_seq_fallback_v1_C1` | `2` | **`2`** | 單號序號備援值 |
| `IndexedDB` | `historical_sales` | `0` | **`913`** | 單筆新增銷售單主檔 |
| `IndexedDB` | `sold_tickets_ledger` | `0` | **`408`** | 單筆新增已售票號鎖定紀錄 |
| `IndexedDB` | `ticket_serial_lookup` | `0` | **`341`** | 單筆票號反查銷售單索引 |
| `IndexedDB` | `checkout_tx_journal` | `0` | **`294`** | `opId` 交易狀態日誌（防重與崩潰恢復） |
| `IndexedDB` | `pending_ops_v2` | `0` | **`2,819`** | 單筆雲端待同步佇列紀錄 |
| **合計** | **`localStorage` + `IndexedDB` 總寫入** | **`27,448,661` chars（12 ops）** | **`26,266` chars（16 ops）** | **單次結帳總寫入縮減 99.904%，且與歷史總筆數脫鉤（O(1)）** |

### 2.3 建置產物大小前後對照（`npm run build`）

| 項目 | 修正前（R7） | 修正後（R8） | 差異說明 |
| :--- | ---: | ---: | :--- |
| `dist/` 總輸出大小 | `38.0 MB` | **`8.4 MB`** | **減少 29.6 MB（-77.9%）** |
| `dist/assets/aistudio/` 靜態資產 | `33.0 MB`（47 個檔案） | **`2.8 MB`（6 個引用檔案）** | 剔除未引用之測試錄影（`.mp4`）、除錯照片（`.HEIC`/`.jpeg`）與歷史報告（`.md`）；保留 `FT-6800` 與 `B208BJ` PDF 手冊、操作手冊圖示與相機樣本圖 |
| `dist/server.cjs` 後端 Bundle | `277.9 kB` | **`277.9 kB`** | 維持一致 |
| `dist/assets/SalesOrdersView-*.js` | `191.5 kB`（gzip `36.0 kB`） | **`192.82 kB`（gzip `36.29 kB`）** | 含交班預覽序號防護與即時交班 tick 連動 |
| `dist/assets/ReportsView-*.js` | `191.2 kB`（gzip `31.8 kB`） | **`191.62 kB`（gzip `31.88 kB`）** | 含單次掃描庫存異動彙總索引 |

---

## 三、三項獨立同步修正驗證明細（基準版號 `10` -> 確認無異動 -> 升版為 `11`）

全部三項案例均以**完全獨立之測試案例與獨立初始狀態**於 `src/__tests__/R8-sync-and-perf-20261222.test.ts` 實測通過：

1. **P0-01 本機商品寫入觸發 `QuotaExceededError`**：
   - 先建立遠端與本機一致之基準版號 `10`，執行版本檢查確認 `noop_up_to_date`。
   - 遠端升版為 `11`（更新商品庫存），攔截本機 `localStorage.setItem('scratch_wms_products', ...)` 拋出 `QuotaExceededError`。
   - **實測結果**：`checkCloudVersionDiffAndSync` 回傳 `ok: false`、`inventoryVerified: false`；`getSyncStatus().status === 'error'`；`lastAppliedGlobalVersion` 維持 `10`、`lastSuccessTime` 未被覆寫；未驗證期間阻擋庫存異動（`INVENTORY_PENDING_VERIFICATION`），且 `0` 次反向推送舊快照至雲端。
   - 解除 `QuotaExceededError` 後，**雲端版號維持 `11` 不再升版**，再次執行同步即成功拉取並落盤追平至 `11`，`ok: true`、`inventoryVerified: true`、`lastAppliedGlobalVersion === 11`。
2. **P0-02 全域版號升為 `11` 但 `meta` 為空物件 `{}`**：
   - 分別於兩個獨立子情境驗證「**僅 `transfers` 變更**」與「**僅 `purchase_orders` 變更**」：均先對齊版號 `10` 並確認無異動，再將遠端全域版號升至 `11` 且 `meta = {}`。
   - **實測結果**：系統偵測到版號遞增且 `meta` 缺漏時，自動以 `pullOnly: true` 唯讀補拉授權營運模組，成功接收遠端新增之調撥單與進貨單，本機已套用版號推進至 `11`，且全程**零反向推送（`reversePushCalls === 0`）**。
3. **P1-01 交班紀錄 `shift_handovers` 跨端即時更新**：
   - 終端 B 先對齊版號 `10` 並確認無異動，且收銀員已在交班畫面輸入實點現金（`actualCountedCash`）。
   - 終端 A 送出交班紀錄使遠端升版至 `11`（`meta` 標示 `shift_handovers` 變更）。
   - **實測結果**：終端 B 不切換頁面即收到 `changedModules: ['shiftHandovers']` 並遞增 `shiftHandoverSyncTick`，立即讀取到終端 A 之交班單號（`SH-...`），且收銀員手動輸入之實點現金保護不被背景同步覆蓋。

---

## 四、標準建置與自動化測試執行證據

| 執行指令 | 退出碼 | 實測結果摘要 |
| :--- | :---: | :--- |
| `bun install --frozen-lockfile` | `0` | `Checked 471 installs across 560 packages (no changes) [31.00ms]`（未修改 `bun.lock`） |
| `npm run lint` | `0` | `tsc --noEmit` 零型別錯誤 |
| `npm run build` | `0` | Vite 前端與 esbuild `dist/server.cjs` 建置成功（`dist/` 總大小 `8.4 MB`） |
| `npm test` | `0` | **35 個測試檔全數通過（35 passed / 35），共 332 項測試全數通過（332 passed / 332，0 failed，0 skipped）**；包含既有 R7 全部 323 項測試（含 12 項本機 HTTP / SSE / Socket 整合測試）與本次新增 9 項 R8 測試 |
| `npm run test:load` | `0` | 本機隔離 HTTP 並發壓測通過：Concurrency 1 (`109 req/s`, P95 `14 ms`, `0` 失敗)、Concurrency 8 (`458 req/s`, P95 `25 ms`, `0` 失敗)、Concurrency 24 (`596 req/s`, P95 `66 ms`, `0` 失敗) |

---

## 五、驗證狀態誠實分級表（PASS / FAIL / NOT RUN）

依據驗收規範，嚴格區分自動化實測通過項目與需實體門市硬體／多機環境執行之項目，**絕不以單機模擬結果宣稱實體門市多機通過**：

| 類別 | 檢查項目 | 狀態 | 證據與說明 |
| :--- | :--- | :---: | :--- |
| 同步正確性 | P0-01 `QuotaExceededError` 失敗保護、阻擋反向覆寫與空間恢復後同版號（`11`）補齊 | **通過 (PASS)** | `R8-sync-and-perf-20261222.test.ts` 實測通過 |
| 同步正確性 | P0-02 `meta` 為空時唯讀補拉（`transfers` 單獨變更、`purchase_orders` 單獨變更，零反向寫回） | **通過 (PASS)** | `R8-sync-and-perf-20261222.test.ts` 實測通過 |
| 同步正確性 | P1-01 `shift_handovers` 跨端事件映射、交班單號更新與手動實點現金防覆蓋 | **通過 (PASS)** | `R8-sync-and-perf-20261222.test.ts` 實測通過 |
| 多機同步機制 | SSE 落盤後才確認序號、6 併發版本檢查單飛合併（版本未變 `0` 資料表下載） | **通過 (PASS)** | `R8-sync-and-perf-20261222.test.ts` 實測通過 |
| 結帳與帳務 | IndexedDB 單筆原子增量持久化、30,000 筆下寫入量縮減 `99.904%`（`> 90%`） | **通過 (PASS)** | 同機前後 21 次結帳實測：`27,448,661` -> `26,266` chars |
| 結帳防重恢復 | 進行中結帳防重鎖、雲端已成功但本機失敗時依原 `opId` 補寫且不二次扣庫存 | **通過 (PASS)** | `R8-sync-and-perf-20261222.test.ts` 實測通過 |
| 交班與報表 | 當日交班預覽增量彙總（30,000 筆 P95 `0.083 ms < 20 ms`、跨日/作廢/純兌獎 `0` 元差額、序號防舊覆新） | **通過 (PASS)** | `R8-sync-and-perf-20261222.test.ts` 實測通過 |
| 交班與報表 | `ReportsView` 庫存異動單次掃描雙鍵索引去重、未引用測試影音排除於 `dist/` | **通過 (PASS)** | `R8-sync-and-perf-20261222.test.ts` 與 `npm run build` 實測通過 |
| 既有回歸測試 | R1～R7 全部 323 項既有測試（含 RBAC、條碼防重、離線佇列、庫存原子交易、HTTP/SSE 測試） | **通過 (PASS)** | `npm test` 35 檔 / 332 項測試全數通過（`0` 失敗） |
| 門市實機多機 | **實體門市雙 POS 主機（終端 A、終端 B、同機分頁 A2）跨實體網路同步延遲（P95 <= 5s）** | **待實機驗證 (NOT RUN)** | 容器環境無兩台實體門市 POS 主機與門市實體路由器網路，須依第六節驗收表於門市離峰實測 |
| 門市實機硬體 | **合創 FT-6800 / B208BJ 實體 USB 桌上型二維掃描器連續刷讀 30 筆體感延遲** | **待實機驗證 (NOT RUN)** | 容器環境無實體 USB HID / WebSerial 光學掃描槍硬體，須於門市櫃台實機刷讀驗收 |
| 雲端多實例 | **正式 Cloud Run 多執行個體（`min-instances >= 2`）跨 `instanceId` 實體連線驗證** | **待實機驗證 (NOT RUN)** | 本次依規範不自動部署或寫入正式雲端環境，須於發版窗口核對 `/api/health` 之 `instanceId` |

---

## 六、實體門市雙機與分頁驗收執行表（上線前離峰實測清單）

> **測試鐵律**：請於**離峰時段**使用**測試門市代號或明確標記之測試品項／測試單據**執行，測試後核對日結帳務並依標準沖正流程清理，嚴禁混入當日正式營業現金帳。若正式 Cloud Run 設定可能擴展至 2 台以上實例，請先確認兩台終端連線之 `/api/health` `instanceId`（跨實例場景必須命中不同 `instanceId`）。

### 6.1 雙機與分頁同步驗收表（終端 A / 終端 B / 同機分頁 A2）

| 編號 | 驗收情境 | 操作步驟（終端 A / 終端 B / 分頁 A2） | 放行門檻 | 實測 P50 / P95 | 結果（PASS / FAIL / NOT RUN） |
| :--- | :--- | :--- | :--- | :--- | :--- |
| UAT-01 | 跨機結帳票號防重與庫存扣減 | 1. A、B 同時登入同一分店並停留收銀頁。<br>2. A 掃描票號 `X` 完成結帳。<br>3. B 不重新整理，直接掃描同一張票號 `X`。 | B 於 **P95 <= 5 秒**（前景目標 2~3 秒）內顯示庫存扣減，且掃描 `X` 立即阻擋提示「已售出」，絕不重複結帳。 | 待填寫 | NOT RUN |
| UAT-02 | 跨機銷售作廢／退貨解鎖 | 1. A 對剛售出之銷售單執行作廢（或退貨入庫）。<br>2. B 不切換頁面觀察單據狀態並重掃票號 `X`。 | B 於 **P95 <= 5 秒**內更新單據為已作廢／已退貨，票號狀態與在席庫存同方向回補一致。 | 待填寫 | NOT RUN |
| UAT-03 | 總店調撥 -> 分店收貨入庫 | 1. A（總店）建立調撥出庫單至分店。<br>2. B（分店）停留調撥／進貨頁不重整，確認收到在途單並執行點收入庫。 | B 於 **P95 <= 5 秒**內看到新調撥單；點收後 A、B 在途數歸零、分店在席數增加且零差額。 | 待填寫 | NOT RUN |
| UAT-04 | 跨機交班預覽與防覆蓋 | 1. B 開啟當日交班頁並手動輸入「實點現金」但不送出。<br>2. A 完成一筆新銷售，隨後 A 送出當日交班單。 | B 應收金額與已交班單號於 **P95 <= 5 秒**內自動更新，且 B **已手動輸入之實點現金不被清空或覆蓋**；B 若再按送出會先對齊雲端避免重複交班。 | 待填寫 | NOT RUN |
| UAT-05 | 同機雙分頁（A 與 A2）即時同步 | 1. 同一台 POS 瀏覽器開啟分頁 A（收銀）與分頁 A2（銷售單據／庫存）。<br>2. 於 A 完成結帳。 | A2 於 **<= 1 秒**內透過 `BroadcastChannel` / `storage` 輕量通知更新單據與庫存，無整頁閃爍重載。 | 待填寫 | NOT RUN |
| UAT-06 | 斷網離線佇列與復網冪等補傳 | 1. 拔除 A 網路線（或切換離線），於 A 完成 2 筆離線結帳。<br>2. 恢復網路連線，觀察 A 待傳佇列與 B 畫面。 | A 復網後**立即觸發**補傳與版本檢查，佇列歸零、原 `opId` 不重複扣庫存，B 於復網後 **<= 5 秒**內完整看到該 2 筆銷售單。 | 待填寫 | NOT RUN |
| UAT-07 | 休眠／背景分頁喚醒補拉 | 1. 將 B 縮小至背景或螢幕鎖定 3 分鐘。<br>2. 期間 A 完成進貨與結帳。<br>3. 喚醒 B 回到前景。 | B 喚醒瞬間立即觸發單飛版本檢查並補齊資料，**<= 3 秒**內與 A 完全一致。 | 待填寫 | NOT RUN |

### 6.2 門市櫃台連續 30 筆結帳效能抽樣紀錄表

| 抽樣項目 | 放行門檻（含本機寫入、畫面更新與索引更新） | 門市實機 30 筆 P50 | 門市實機 30 筆 P95 | 帳務核對（應收 vs 實收差額） | 判定 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| 單筆結帳按鈕點擊至完成回饋 | **P50 < 150 ms、P95 < 300 ms** | 待填寫 | 待填寫 | 必須為 `0` 元 | NOT RUN |
| 結帳後立即掃下一張條碼反應 | **P95 < 80 ms** | 待填寫 | 待填寫 | 無漏字、無誤放行已售票 | NOT RUN |
| 開啟當日交班預覽顯示應收金額 | **P95 < 100 ms** | 待填寫 | 待填寫 | 與銷售單明細加總 `0` 元差額 | NOT RUN |

---

## 七、可逆回復（Rollback）與帳務安全說明

### 7.1 回退前強制帳務檢查（必做）
1. 回退任何程式版本或本機儲存結構前，**必須先在「系統狀態／雲端同步」確認所有門市終端之離線待傳佇列（Pending Queue）筆數為 `0`**，且最後成功同步時間為最新。
2. 若有任一終端曾於斷網期間結帳，請先讓該終端連網完成 `pending_ops_v2` 補傳（或匯出 JSON 完整備份檔留存），並依交易 `opId` 與單號核對當日銷售總額、庫存異動與交班金額無誤後，再執行回退，嚴禁直接清除瀏覽器網站資料以免遺失未上傳離線單據。

### 7.2 系統版本回退步驟（R8 -> R7）
1. **程式碼與建置回退**：
   - 取回基準壓縮檔 `台灣彩券刮刮樂雲端進銷存系統_R7_20261221.zip`，核對 SHA-256 必須為 `dbb2837f90f5f112993490b1a3e06a099fd44327e8893c9b80f383ce75ab3817`。
   - 解壓縮後執行 `bun install --frozen-lockfile && npm run build`，重新部署 R7 映像檔或切換 Cloud Run 流量回上一版 Revision（Firestore 資料結構 100% 相容，無須修改雲端資料庫）。
2. **本機 IndexedDB 增量帳本可逆回退（單機無損還原至 `localStorage`）**：
   - R8 於首次啟用 IndexedDB 增量帳本時，已在分批核對筆數、總金額與票號 100% 一致後，將遷移前完整快照保存於 IndexedDB `reversible_backups` Store（Key: `pre_incremental_ledger_v2`），且所有新增銷售亦完整保存在 IndexedDB `historical_sales` / `sold_tickets_ledger` 與雲端 Firestore。
   - 若單機需退回舊版純 `localStorage` 模式：
     - **方式 A（程式內建可逆回退 API）**：呼叫 `historicalSalesIdb.ts` 提供之 `await rollbackHistoricalSalesMigration()`，即可自 IndexedDB 完整讀回所有歷史與新增銷售／票號並寫回 `localStorage['scratch_wms_sales']` 與 `localStorage['scratch_wms_sold_tickets']`，同時移除 `scratch_wms_incremental_ledger_meta_v1` 標記。
     - **方式 B（雲端重新對齊）**：確認待傳佇列為 `0` 後，於 R7 介面執行一次「從雲端完整同步」，即可由雲端權威資料重新寫回 R7 `localStorage` 快取。

---

## 八、R8 發版壓縮檔識別資訊

- **基準套件（R7）**：`台灣彩券刮刮樂雲端進銷存系統_R7_20261221.zip`
  - SHA-256：`dbb2837f90f5f112993490b1a3e06a099fd44327e8893c9b80f383ce75ab3817`
- **本次交付套件（R8）**：`台灣彩券刮刮樂雲端進銷存系統_R8_20261222.zip`
  - 校驗檔：`台灣彩券刮刮樂雲端進銷存系統_R8_20261222.zip.sha256`（執行 `sha256sum -c 台灣彩券刮刮樂雲端進銷存系統_R8_20261222.zip.sha256` 驗證）
