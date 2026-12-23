# 台灣彩券刮刮樂雲端進銷存系統 — R6 最終獨立驗收報告 (R6_FINAL_ACCEPTANCE_REPORT)

- **驗收版本識別碼**：`ACC-20261218-R6-3104cdd4-c0d2f21b`
- **版本樹總雜湊 (Release Tree SHA-256)**：`3104cdd43b952c2b9404ec0f8303a334f5af870f561771d4f297caa547baf5f5`
- **驗收完成時間**：`2026-12-18T10:28:16.674Z` (`2026-12-18 18:28:16 UTC+8`)
- **前次複驗基準**：`ACC-20261218-R5-6369588e-6ea3b980`
- **綜合驗收結論**：**隔離環境程式碼與回歸驗收通過（CONDITIONAL GO FOR SMALL-SCALE PILOT / 建議於具備實體瀏覽器之預備環境完成雙視窗實機核對後啟動小規模門市試營運）**

---

## 一、十項強制驗收條件逐項查核表 (AI Reviewer Loop)

| 項次 | 強制遵守條件 | 查核結果 | 實際查核證據 |
|---|---|---|---|
| 1 | 保留現有 293 項測試 | **VERIFIED** | 原 31 個測試檔共 293 項測試一字未刪、全數執行通過 (`293/293`)。 |
| 2 | 保留本次新增 3 項測試 (`R5-regression.test.ts`) | **VERIFIED** | `src/__tests__/R5-regression.test.ts` SHA-256 為 `92b055e30ef8881f00a834373fc9ce3781340eee45c974401cf7ddbbb809e196`，與附件逐位元組一致；修正前 `3/3` 失敗重現，修正後 `3/3` 通過。 |
| 3 | 不得刪除測試或降低驗收條件 | **VERIFIED** | 測試總數由 `293` 提升至 **`308`**（新增 R5 3 項 + R6 12 項），未弱化任何斷言或容差。 |
| 4 | 不得修改正式營運資料 | **VERIFIED** | 未執行任何正式雲端寫入或規則部署，正式資料庫 `ai-studio-f8b2c31b-ecf6-4b06-b55a-466b2e495dee` 零存取、零異動。 |
| 5 | 不得改變既有 UI 及正常業務流程 | **VERIFIED** | 未改動任何前端 React 畫面元件（`src/components/**`、`src/App.tsx` 零變更）；正常 POS 掃碼、結帳、進貨、調撥與交班流程維持不變。 |
| 6 | 修正後重新執行完整回歸測試 | **VERIFIED** | `npm test` 實際執行 33 檔 / 308 項測試，結果 `308 passed (308)`、結束代碼 `0`。 |
| 7 | 驗證 IndexedDB 持久化及重新啟動資料一致性 | **VERIFIED** | `R6-acceptance-20261218.test.ts` 以磁碟落盤之 W3C 規範 IndexedDB v3 引擎驗證關閉連線、模組重置重啟後，`pending_ops_v2`、`replica_failures_v2` 與 `dr_active_restore_journal_v2` 資料 100% 完整還原並完成對帳。 |
| 8 | 驗證備份還原及持續寫入失敗的復原能力 | **VERIFIED** | 已實測建立時拒絕/隔離損壞來源、還原前零寫入拒絕、合法空銷售、舊版缺項快照防誤刪、局部還原、暫存階段容量不足零污染、正式切換中途持續失敗回報 `RESTORE_ROLLBACK_INCOMPLETE`（「回復未完成」）並暫停結帳與交班、重啟後自動復原至同一版本再開放結帳。 |
| 9 | 重新產生正確 64 碼 SHA-256 版本識別資料 | **VERIFIED** | 由 Node.js `crypto.createHash('sha256')` 自動計算並以正則 `/^[0-9a-f]{64}$/` 強制斷言每筆長度皆為精確 64 碼（修正 R5 指出之 `server.ts` 人工 65 碼筆誤）。 |
| 10 | 執行完整 AI Reviewer Loop | **VERIFIED** | 於 Reviewer Loop 期間實際發現並修正：(a) `retryFailedReplicaSyncTasks` 局部店別修復時 `remainingIds` 應回報全域剩餘佇列、(b) `createShiftHandoverReport` 同步納入 `DR_RECOVERY_INCOMPLETE_TX_PAUSED` 鎖定保護、(c) `tsconfig.json` 排除 `public/` 靜態附件目錄使 `npm run lint` 零錯誤通過。 |

---

## 二、R5 三項 P0 問題複驗判定

1. **P0-01（不完整快照能刪除現有銷售資料）— 已解決 (`RESOLVED`)**
   - 快照建立時明確區分 `ok`、`empty_array`、`not_loaded`、`corrupted`；損壞快照絕不擠掉前 10 份有效快照。
   - 還原前強制比對完整性狀態、必備核心模組清單、組織、店別範圍、紀錄筆數與 SHA-256 校驗碼，並徹底移除「未列入快照即自動刪除其他儲存鍵」之行為。
2. **P0-02（持續寫入失敗時誤報完整回滾）— 已解決 (`RESOLVED`)**
   - 採用 Phase 2A 影子暫存 + 持久化保護副本 + Phase 2B 切換與逐項回讀核對。
   - 切換前失敗時正式營運鍵零污染；切換中途與回滾皆遇持續磁碟滿載時，誠實回報 `RESTORE_ROLLBACK_INCOMPLETE`（「回復未完成」）及 `unrecoveredModules` 清單，立即暫停 POS 結帳與交班日結，待空間釋放或重啟完成一致復原後方重新開放。
3. **P0-03（跨店同號的副本修復任務互相覆蓋）— 已解決 (`RESOLVED`)**
   - 記憶體、IndexedDB v3 (`replica_failures_v2`)、重啟載入、局部修復與刪除全面改用 `[orgId, storeId, collectionKey, docId]` 複合唯一鍵；後端與前端正規化副本文件路徑亦按分店隔離（`${storeId}__${docId}`）。
   - 舊版缺少店別且主帳存在多店同號之模糊紀錄，自動標記 `requiresManualReview: true` 保留交主管核對，絕不自動合併或覆蓋。

---

## 三、受保護環境限制項目（誠實標記 BLOCKED，未列為 PASS）

1. **跨程序實體瀏覽器（多台實體 Chromium / POS 機台）UI 與 IndexedDB 實機聯測**：**`BLOCKED`**
   - **原因**：目前建置容器未安裝實體瀏覽器執行檔（`browsersDetected: "none"`），且為維持 lockfile 不變（支援 `bun install --frozen-lockfile`）未額外安裝 Playwright 二進位檔。本輪已透過 Node 雙獨立工作階段磁碟持久化 IndexedDB + 隔離 `SharedCloudStore` 完成斷線重啟、跨店同號、最後一張搶售與日結零差額對帳（6 筆成交、庫存差額 `0`、日結差額 `0`）。
2. **正式雲端環境多門市高併發實機負載測試**：**`BLOCKED`**
   - **原因**：嚴格遵守「不得修改正式營運資料」之限制，未對正式雲端資料庫發起壓測寫入。

---

## 四、R6 自動產生並程式校驗之 64 碼 SHA-256 檔案雜湊清單

以下所有雜湊值均於 `npm run lint`、`npm run build`、`npm test` 全數通過後，由 `crypto.createHash('sha256')` 直接讀取檔案位元組計算，並通過 `sha256.length === 64` 程式校驗：

| 檔案路徑 | 位元組數 (Bytes) | SHA-256（精確 64 碼十六進位） | 長度校驗 |
|---|---:|---|---:|
| `server.ts` | `65,835` | `d97cbfe9687f5a4ec0b4c3c216c7de7c796ac034e3e5be57f378dc3b3a19676c` | `64` |
| `tsconfig.json` | `604` | `47130069d1c53a8d6ccffd1533fce69eb2c8bd8a44206ffedf79d362144902e6` | `64` |
| `src/services/api.ts` | `711,915` | `c0d2f21b5b59dac5dfcd7d51d015e55a4fcde96f086b0b4d6b4ea65f025a263a` | `64` |
| `src/services/cloudSync.ts` | `263,091` | `7d1028e2da540cf5560e31ff227a9972306a1850b7f36e1ab079a4bf6ee56f66` | `64` |
| `src/services/offlineTxQueueDb.ts` | `43,125` | `af0da1ab9c918994d3a1bc57413a05a8f97ef868ad83e62cc82a1d41a1612e92` | `64` |
| `src/server/sharedCloudStore.ts` | `195,365` | `0a425077a0032afadead0fefa664237680da9b60e233700c1e0a1424a189fb3c` | `64` |
| `src/__tests__/R5-regression.test.ts` | `12,497` | `92b055e30ef8881f00a834373fc9ce3781340eee45c974401cf7ddbbb809e196` | `64` |
| `src/__tests__/R6-acceptance-20261218.test.ts` | `77,343` | `0f594c2a7f9bcfe20c19cd56464004d549c576801c281b6492092ab94d6c15c9` | `64` |
| `src/__tests__/independent-acceptance-20261218.test.ts` | `74,395` | `221bf217223ec38c4a3a193c1145af8bb1beaac3344458f24c6d252f832950c1` | `64` |
| `package.json` | `1,495` | `6d5dd56839d7fa1fd906618da4e8cad57e58a7a97612f198f894d1379fcf8bae` | `64` |
| `firestore.rules` | `37,176` | `5ab7728ec0b0c23ced3cd96634e34412fd620598adc3c03c19f720b0040e1687` | `64` |

---

## 五、試營運前建議操作步驟

1. 先維持各門市終端現有待傳佇列與本機快取不清除，部署 R6 版本後系統啟動時將自動把舊版待修復項目安全移轉至 v3 複合鍵結構（若有無法唯一辨識店別的歷史紀錄將自動保留並標示待主管核對）。
2. 於預備環境開啟兩個實際瀏覽器視窗完成一次人工斷網結帳、重開續傳與日結核對無誤後，即可評估啟動單店或小規模門市試營運。
