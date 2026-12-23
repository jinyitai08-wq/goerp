# 台灣彩券刮刮樂雲端進銷存系統 — R6 測試執行報告 (R6_TEST_REPORT)

- **版本識別碼**：`ACC-20261218-R6-3104cdd4-c0d2f21b`
- **測試執行日期與時間**：`2026-12-18T10:06:04Z` ～ `2026-12-18T10:28:16Z` (`UTC+8 18:06:04 ～ 18:28:16`)
- **執行環境**：Linux 隔離容器｜Node.js `v22.24.0`｜Vitest `v5.0.1`｜TypeScript `~5.8.2`｜`@google/genai` `^3.10.0`
- **正式營運資料保護**：全部測試均使用獨立暫存目錄、記憶體/磁碟隔離儲存區與隔離 `FirestoreAdapter`，**0 次連線或修改正式 Firestore (`ai-studio-f8b2c31b-ecf6-4b06-b55a-466b2e495dee`)**。

---

## 一、R5 三項 P0 問題「修正前重現」與「修正後驗證」實測對照

將第三方複驗交付之 `R5-regression.test.ts` 原封不動置入 `src/__tests__/R5-regression.test.ts`（SHA-256：`92b055e30ef8881f00a834373fc9ce3781340eee45c974401cf7ddbbb809e196`，未改動任何一字），於修改業務原始碼前後分別執行：

### 1. 修正前實測輸出（3 項全數失敗，100% 重現 R5 報告現象）

執行指令：`npx vitest run src/__tests__/R5-regression.test.ts --silent=false --reporter=verbose`

```text
stdout | R5 補充回歸測試 > 跨店同號應保留兩筆副本任務
RESULT tasks [ 'BRANCH_B' ]
× R5 補充回歸測試 > 跨店同號應保留兩筆副本任務
  → expected [ 'BRANCH_B' ] to have a length of 2 but got 1

stdout | R5 補充回歸測試 > 銷售資料損壞時不可清除現有銷售
RESULT missing true false
× R5 補充回歸測試 > 銷售資料損壞時不可清除現有銷售
  → expected false to be true // storageMap.has(STORAGE_KEYS.SALES) 為 false，現有 9,500 元銷售消失

stdout | R5 補充回歸測試 > 持續寫入失敗後應保留還原前商品
RESULT rollback RESTORE_WRITE_FAILED_ROLLED_BACK 黃金滿屋 9500
× R5 補充回歸測試 > 持續寫入失敗後應保留還原前商品
  → expected '黃金滿屋' to be '現有營運中商品（不可被損壞備份覆蓋）'

Test Files  1 failed (1)
     Tests  3 failed (3)
```

### 2. 修正後實測輸出（3 項全數通過，原有營運資料 100% 保留）

執行指令：`npx vitest run src/__tests__/R5-regression.test.ts --silent=false --reporter=verbose`（完成時間：`2026-12-18T02:06:12-08:00`）

```text
 RUN  v5.0.1 /app/applet
stdout | src/__tests__/R5-regression.test.ts > R5 補充回歸測試 > 跨店同號應保留兩筆副本任務
RESULT tasks [ 'BRANCH_A', 'BRANCH_B' ]
 ✓ src/__tests__/R5-regression.test.ts > R5 補充回歸測試 > 跨店同號應保留兩筆副本任務 853ms

stdout | src/__tests__/R5-regression.test.ts > R5 補充回歸測試 > 銷售資料損壞時不可清除現有銷售
RESULT missing false true
 ✓ src/__tests__/R5-regression.test.ts > R5 補充回歸測試 > 銷售資料損壞時不可清除現有銷售 1346ms

stdout | src/__tests__/R5-regression.test.ts > R5 補充回歸測試 > 持續寫入失敗後應保留還原前商品
RESULT rollback RESTORE_WRITE_FAILED_ROLLED_BACK 現有營運中商品（不可被損壞備份覆蓋） 9500
 ✓ src/__tests__/R5-regression.test.ts > R5 補充回歸測試 > 持續寫入失敗後應保留還原前商品 166ms

 Test Files  1 passed (1)
      Tests  3 passed (3)
   Duration  2.82s
```

---

## 二、R6 新增邊界與磁碟持久化 IndexedDB 雙工作階段驗收測試 (`src/__tests__/R6-acceptance-20261218.test.ts`)

為徹底解決既有測試以 `vi.stubGlobal('indexedDB', undefined)` 停用 IndexedDB 之盲點，並維持 `package.json` 與 lockfile 零變更（確保第三方複驗 `bun install --frozen-lockfile` 相容），於 `src/__tests__/R6-acceptance-20261218.test.ts` 實作符合 W3C 規範之**磁碟落盤持久化 IndexedDB 引擎**（支援 `onupgradeneeded` v1→v2→v3 升級、複合陣列 `keyPath`、唯一索引約束、多表原子 `readwrite` 交易與 `abort` 回滾、`structuredClone` 隔離，以及關閉所有連線後自磁碟 JSON 檔重啟新瀏覽器工作階段）。

執行指令：`npx vitest run src/__tests__/R6-acceptance-20261218.test.ts --silent=false --reporter=verbose`（完成時間：`2026-12-18T02:21:37-08:00`，**12/12 通過**）：

| 測試編號 | 測試項目 | 實測結果 |
|---|---|---|
| `P0-01-A1` | `strictRejectOnCorrupted: true` 於建立階段拒絕損壞來源，拋出 `DR_SNAPSHOT_SOURCE_CORRUPTED`，原資料與前一份有效快照不變 | **PASS** (1314ms) |
| `P0-01-A2` | 預設模式隔離損壞快照不擠掉前一份有效快照；指定還原損壞快照零寫入拒絕 (`INCOMPLETE_CORRUPTED_SNAPSHOT`)，未指定 ID 自動選用前一份有效快照 | **PASS** (179ms) |
| `P0-01-A3` | 合法空銷售 (`[]`) 標記為 `empty_array`（區別於 `not_loaded` 與 `corrupted`），可正常備份並還原為 `[]` | **PASS** (135ms) |
| `P0-01-A4 & A5` | 舊版無清單且缺銷售模組之快照禁止覆蓋現有銷售 (`MISSING_REQUIRED_CORE_MODULE`)；局部還原 (`mode: 'partial'`) 僅更新指定模組且不刪除未列入模組 | **PASS** (138ms) |
| `P0-01-A6` | 還原前核對組織 (`SNAPSHOT_ORG_MISMATCH`)、店別 (`SNAPSHOT_STORE_SCOPE_MISMATCH`) 與筆數 (`SNAPSHOT_RECORD_COUNT_MISMATCH`)，不符時零寫入拒絕 | **PASS** (123ms) |
| `P0-02-B1 & B2` | 正式切換中途持續 `QuotaExceededError`（連回滾寫入亦失敗）時回報 `RESTORE_ROLLBACK_INCOMPLETE`（「回復未完成」）、暫停結帳與交班 (`DR_RECOVERY_INCOMPLETE_TX_PAUSED`)，釋放空間並重啟後自動復原至同一版本再開放結帳 | **PASS** (279ms) |
| `P0-02-B3` | 還原途中瀏覽器突然關閉（殘留 `APPLYING` 保護日誌與半套資料），重啟後於首次結帳前自動完成復原並保持商品、銷售、庫存版本一致 | **PASS** (232ms) |
| `P0-03-C1` | 跨店同號 (`BRANCH_A`、`BRANCH_B` `sales/S-101`) 落盤至 IndexedDB v3 `replica_failures_v2`，關閉重啟後仍為 2 筆；只修復 A 店時 B 店於記憶體與磁碟均完整保留，再修復 B 店互不覆蓋 | **PASS** (27ms) |
| `P0-03-C2` | 同店同號重送 3 次自動去重 (`attempts === 3`)；跨組織 (`ORG_ALPHA` vs `ORG_BETA`) 同店同號隔離為 2 筆獨立任務 | **PASS** (13ms) |
| `P0-03-C3` | 舊版 v2 無店別副本紀錄且主帳存在多店同號時，移轉標記 `requiresManualReview: true` (`AMBIGUOUS_STORE_REQUIRES_SUPERVISOR_REVIEW`) 保留交主管核對，禁止自動合併 | **PASS** (17ms) |
| `P0-03-C4` | 後端 `SharedCloudStore` 正規化副本路徑依分店隔離 (`BRANCH_A__S-101` vs `BRANCH_B__S-101`)，跨店同號互不覆蓋 | **PASS** (20ms) |
| `R6-DRILL` | 雙獨立瀏覽器工作階段 (`BROWSER_SESSION_A`、`BROWSER_SESSION_B`) + 磁碟持久化 IndexedDB + 隔離 `SharedCloudStore` 全流程：斷線重啟、跨店同號、最後一張搶售及雙店日結對帳 | **PASS** (777ms) |

---

## 三、雙瀏覽器工作階段 + 持久化 IndexedDB + 隔離後端對帳實測數據與失敗日誌

以下為 `R6-DRILL` 實際執行輸出之 `[R6_TWO_SESSION_RECONCILIATION_EVIDENCE]` 對帳紀錄：

### 1. 門市交易、庫存與日結對帳表

| 對帳指標 | `BRANCH_A` (`BROWSER_SESSION_A`) | `BRANCH_B` (`BROWSER_SESSION_B`) | 合計 / 判定 |
|---|---|---|---|
| 離線排入 IndexedDB 並重啟續傳成交筆數 | `3` 筆（含 `S-CROSS-101` NT$ 400） | `2` 筆（含 `S-CROSS-101` NT$ 600） | `5` 筆（跨店同號兩筆並存） |
| 最後一張彩券 (`611-099001-050`) 並發搶售成交 | `1` 筆 (`SESSION_A_TERMINAL_1` 勝出，NT$ 500) | `0` 筆 (`SESSION_B_TERMINAL_2` 收到 `409 DUPLICATE_TICKET_SOLD`) | 僅 1 筆成交、0 超賣 |
| **確認成交總筆數** | **`4` 筆** | **`2` 筆** | **`6` 筆** |
| **當日現金銷售總額** | **NT$ `1,700`** | **NT$ `1,200`** | **NT$ `2,900`** |
| 期初在席散張庫存 | `21` 張（`p-std` 20 張 + `p-last` 1 張） | `20` 張（`p-std` 20 張） | `41` 張 |
| 預期期末在席散張庫存 | `14` 張（`p-std` 14 張 + `p-last` 0 張） | `14` 張（`p-std` 14 張） | `28` 張 |
| 實際期末在席散張庫存 | `14` 張 | `14` 張 | `28` 張 |
| **庫存差額 (`inventoryDiff`)** | **`0` 張** | **`0` 張** | **`0` 張（完全吻合）** |
| 交班應有錢櫃現金（含開班金 NT$ 5,000） | NT$ `6,700` | NT$ `6,200` | NT$ `12,900` |
| 交班實點錢櫃現金 | NT$ `6,700` | NT$ `6,200` | NT$ `12,900` |
| **日結交班差額 (`dailySettlementDiff`)** | **NT$ `0`** | **NT$ `0`** | **NT$ `0`（完全吻合）** |
| 正規化副本跨店同號驗證 | `ORG_MAIN__BRANCH_A__S-CROSS-101` = NT$ `400` | `ORG_MAIN__BRANCH_B__S-CROSS-101` = NT$ `600` | 兩店副本獨立並存無覆蓋 |

### 2. 演練過程捕獲之預期失敗與攔截日誌 (`failureLogs`)

```json
[
  { "stage": "OFFLINE_QUEUE_ENQUEUE", "session": "BROWSER_SESSION_A", "code": "NETWORK_OFFLINE_QUEUED", "detail": "opId=OP-SESS-A-1, saleId=S-CROSS-101" },
  { "stage": "OFFLINE_QUEUE_ENQUEUE", "session": "BROWSER_SESSION_A", "code": "NETWORK_OFFLINE_QUEUED", "detail": "opId=OP-SESS-A-2, saleId=S-OFF-A-2" },
  { "stage": "OFFLINE_QUEUE_ENQUEUE", "session": "BROWSER_SESSION_A", "code": "NETWORK_OFFLINE_QUEUED", "detail": "opId=OP-SESS-A-3, saleId=S-OFF-A-3" },
  { "stage": "OFFLINE_QUEUE_ENQUEUE", "session": "BROWSER_SESSION_B", "code": "NETWORK_OFFLINE_QUEUED", "detail": "opId=OP-SESS-B-1, saleId=S-CROSS-101" },
  { "stage": "OFFLINE_QUEUE_ENQUEUE", "session": "BROWSER_SESSION_B", "code": "NETWORK_OFFLINE_QUEUED", "detail": "opId=OP-SESS-B-2, saleId=S-OFF-B-2" },
  { "stage": "LAST_TICKET_CONCURRENT_RACE", "session": "SESSION_B_TERMINAL_2", "code": "DUPLICATE_TICKET_SOLD", "detail": "status=409, ticket=611-099001-050" }
]
```

---

## 四、強制驗證指令完整執行證據 (`npm run lint` / `npm run build` / `npm test`)

| 執行指令 | 結束代碼 (Exit Code) | 實際執行結果摘要 |
|---|---|---|
| `npm run lint` (`tsc --noEmit`) | `0` | **PASS** — 0 型別錯誤（含 `server.ts`、`src/services/*`、`src/server/*`、`src/__tests__/*` 全量通過） |
| `npm run build` (`vite build && esbuild server.ts ...`) | `0` | **PASS** — 前端 `2210 modules transformed` 產出 `dist/`，後端產出 `dist/server.cjs` (`278.0kb`) |
| `npm test` (`vitest run`) | `0` | **PASS** — **33 個測試檔全數通過，共 308 項測試通過、0 項失敗、0 個未處理錯誤**（耗時 `213.98s`） |

### 測試數量結構核對（嚴格遵守 >= 296 項要求）

- 既有測試套件（31 檔）：**293 項**（100% 完整保留，0 刪減、0 降標、293/293 通過）
- R5 第三方回歸測試（`src/__tests__/R5-regression.test.ts`，1 檔）：**3 項**（原檔未改一字，3/3 通過）
- R6 新增邊界與 IndexedDB 雙工作階段對帳測試（`src/__tests__/R6-acceptance-20261218.test.ts`，1 檔）：**12 項**（12/12 通過）
- **總計**：**33 檔 / 308 項測試全數通過**。

---

## 五、環境限制與未執行項目誠實揭露（嚴禁未測列為 PASS）

| 項目 | 狀態 | 具體說明與後續建議 |
|---|---|---|
| 多程序實體 Chromium / Firefox 瀏覽器跨視窗自動化測試 | **BLOCKED（環境未安裝瀏覽器執行檔）** | 經實測 `which chromium chromium-browser google-chrome firefox playwright` 回傳 `none`，且為遵守 `--frozen-lockfile` 未變動 `package.json`。本輪已於 Node 隔離程序中實作兩個獨立磁碟持久化 IndexedDB 工作階段驗證斷線重啟與對帳；正式上線前仍建議於具備實體 Chromium 的 QA 機器執行雙瀏覽器視窗人工/E2E 複核。 |
| 正式雲端 Firestore (`ai-studio-f8b2c31b-ecf6-4b06-b55a-466b2e495dee`) 多門市實機壓測 | **BLOCKED（嚴格遵守不得修改正式營運資料規範）** | 依修正規範第 4 條嚴禁觸碰正式營運資料庫，所有壓測與故障注入均在隔離 `FirestoreAdapter` 與隔離 `SharedCloudStore` 執行。 |
| 受限沙盒本機 `listen EPERM` 說明 | **ENV NOTE** | R5 報告提及部分無 Socket Bind 權限之外部沙盒執行舊有 HTTP 監聽測試會遇 `listen EPERM`。為遵守「保留既有 293 項測試不刪改」原則，既有 HTTP 測試於本容器（允許 loopback 監聽）33/33 全數通過；本次新增之 `R6-acceptance-20261218.test.ts` 則採直接驅動 `SharedCloudStore` 與磁碟持久化 IndexedDB 架構，即使在禁止開啟埠號的受限本機沙盒亦可 100% 獨立執行通過。 |
