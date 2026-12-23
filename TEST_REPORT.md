# 台灣彩券刮刮樂雲端進銷存系統 — 完整測試與壓力測試報告 (TEST_REPORT)

- **執行日期**：2026-12-16
- **測試環境**：隔離本機磁碟/模擬儲存（`firestoreAdapter: null`，全程未連線或寫入正式 Firebase 資料庫）
- **測試框架**：Vitest 5.0.1、TypeScript (`tsc --noEmit`)、Vite 6.4.3 + esbuild、ESLint (`firestore.rules`)

---

## 一、總體測試與建置結果摘要

| 驗證項目 | 執行指令 | 結果 | 關鍵數據 |
| :--- | :--- | :--- | :--- |
| TypeScript 型別檢查 | `npm run lint` (`tsc --noEmit`) | **通過 (PASS)** | 0 errors |
| 正式版前端 + 後端建置 | `npm run build` | **通過 (PASS)** | Vite 2,209 modules (20.86s) + `dist/server.cjs` 257.9kb (57ms) |
| Firestore 安全規則檢查 | `npx eslint firestore.rules` | **通過 (PASS)** | 0 errors, 0 warnings |
| **全套自動化測試 (`npm test`)** | `npm test` | **通過 (PASS)** | **30 / 30 測試檔案、273 / 273 測試項目全數通過（0 失敗、0 略過）**，總耗時 208.08s |
| R4 附件 8 項同步回歸測試 | `src/__tests__/sync-receipt-queue.test.ts` | **通過 (PASS)** | **8 / 8 通過**（641ms） |
| R4 P0/P1 與 40 商業場景驗收 | `src/__tests__/acceptance-r4-20261216.test.ts` | **通過 (PASS)** | **18 / 18 測試組（含 40 項完整商業場景）通過**（3,073ms） |
| R4 高併發與大量異動壓測 | `src/__tests__/stress-r4-20261216.test.ts` | **通過 (PASS)** | **4 / 4 壓測組（共 3,085 筆原子交易）通過** |
| HTTP 隔離負載測試 | `npm run test:load` | **通過 (PASS)** | 併發 1 / 8 / 24 零失敗，最高 611 req/s（P95 61ms） |

---

## 二、第一階段：R4 附件 8 項回歸測試 (`sync-receipt-queue.test.ts`)

| # | 測試案例 | 預期結果 | 實際結果 | 狀態 |
| :-: | :--- | :--- | :--- | :-: |
| 1 | `rejects HTTP 200 HTML response and retains pending op without advancing lastSyncTime` | 視為未確認、保留佇列、不推進 `lastSyncTime` | 符合 | **PASS** |
| 2 | `rejects HTTP 200 empty JSON {} and retains pending op` | 視為未確認、保留原 `opId` | 符合 | **PASS** |
| 3 | `rejects mismatched opId in receipt` | `hasAtomicReceipt` 拒絕並保留佇列 | 符合 | **PASS** |
| 4 | `moves HTTP 409 conflict out of pending queue into conflict queue` | 自待傳移入衝突佇列 | 符合 | **PASS** |
| 5 | `moves HTTP 400 and 404 out of pending queue into conflict queue` | 移入衝突佇列 | 符合 | **PASS** |
| 6 | `retains op in pending queue on HTTP 500/503 and preserves original opId` | 留待傳佇列、保留原 `opId` | 符合 | **PASS** |
| 7 | `retains all 201 records on reload after HTTP 503` | 201 筆重載後完整保留（0 遺失） | 符合（442ms） | **PASS** |
| 8 | `confirms valid receipt with matching opId, saleId, storeId and advances lastSyncTime` | 確認成功、移除佇列並更新 `lastSyncTime` | 符合 | **PASS** |

---

## 三、第二與第三階段：P0-01 ~ P0-05、P1-01 ~ P1-05 與 40 商業場景驗收 (`acceptance-r4-20261216.test.ts`)

- **P0-01（4 項）**：201 / 500 / 1,000 筆待傳資料重啟後遺失 0 筆；舊版 `localStorage` 安全移轉且失敗時不刪舊鍵；跨分頁互斥租約鎖防止重複提交；本機儲存失敗回報 `local_storage_failed` 並阻擋新增交易。 -> **4/4 PASS**
- **P0-02（3 項）**：`hasAtomicReceipt` 嚴格欄位檢查；HTML / 空物件 / 錯誤 `opId` 不誤判成功且保留原 `opId`；400/404/409 與 500/503 精準分流。 -> **3/3 PASS**
- **P0-03（2 項）**：單價/小計/總額/折扣兌獎實收校驗、停售商品攔截、重複票號 409、重複沖正回補 409；多品項任一庫存不足整筆回滾；同單號同內容冪等、不同內容 409。 -> **2/2 PASS**
- **P0-04（2 項）**：未登入 401、偽造 Token 401、偽造 query 遭忽略、跨店原子與單集合寫入 403、敏感集合（帳號/銀行）403、`/api/auth/session` 剝除 `passwordHash`、停用帳號立即 403、總部檢視跨店正常；`firestore.rules` 零繞過檢核。 -> **2/2 PASS**
- **P0-05（3 項）**：雙實例共享事件日誌重播相同 `eventId`/`eventSeq`；`verifyFirestoreCommit` 內容級核驗偵測金額竄改（`contentMismatch=true`）；前端 SSE 事件去重與單調版本防護。 -> **3/3 PASS**
- **P1-01 ~ P1-05（3 項）**：單筆衝突隔離不阻塞後續正常交易 + 人工核對必填人員與原因；30 筆批次副本寫入保留 10 筆失敗並獨立修復不重扣庫存；1,000 種商品條碼快取查詢平均 0.45ms（遠低於 300ms 上限）。 -> **3/3 PASS**
- **40 項商業場景端到端驗收（#01 ~ #40）**：涵蓋整本/散張進貨、調撥出入、拆本、單張/多張/兌獎折抵/整本銷售、重複票號阻擋、沖正退回與禁止重複沖正、盤盈盤虧、連續 19 筆銷售與冪等重放、以及系統 SHA-256 快照備份與防竄改驗證，期末庫存嚴格滿足帳務平衡公式（差異 = 0）。 -> **PASS**

---

## 四、高併發與大量異動壓力測試實測數據

### A. R4 專用原子交易壓力測試 (`src/__tests__/stress-r4-20261216.test.ts`)

| 壓測場景 | 總請求數 | 成功數 | 失敗數 | 重複扣庫 | 資料遺失 | 庫存誤差 | 平均延遲 | P95 延遲 | P99 延遲 | 驗收結果 |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| 5 台 POS 同時結帳 | 5 | 5 | 0 | 0 | 0 | 0 | 10.12 ms | 11.62 ms | 11.62 ms | **PASS** |
| 10 台 POS 同時結帳 | 10 | 10 | 0 | 0 | 0 | 0 | 7.99 ms | 12.27 ms | 12.27 ms | **PASS** |
| 20 台 POS 同時結帳 | 20 | 20 | 0 | 0 | 0 | 0 | 18.03 ms | 35.61 ms | 35.68 ms | **PASS** |
| 50 台 POS 同時結帳 | 50 | 50 | 0 | 0 | 0 | 0 | 65.12 ms | 170.91 ms | 176.19 ms | **PASS** |
| 連續 1,000 筆 POS 銷售 | 1,000 | 1,000 | 0 | 0 | 0 | 0 | 48.95 ms | 82.54 ms | 89.45 ms | **PASS** |
| 服務重啟後 1,000 筆離線補送重放（冪等） | 1,000 | 1,000 | 0 | 0 | 0 | 0 | 40.92 ms | 44.97 ms | 51.41 ms | **PASS** |
| 多店同時 1,000 筆庫存異動 | 1,000 | 1,000 | 0 | 0 | 0 | 0 | 37.46 ms | 63.20 ms | 68.69 ms | **PASS** |

### B. 既有 HTTP 隔離負載測試 (`npm run test:load`)

| 併發度 (`concurrency`) | 總請求數 (`requests`) | 失敗數 (`failures`) | 吞吐量 (`req/s`) | P95 延遲 (`p95Ms`) | 驗收結果 |
| :---: | :---: | :---: | :---: | :---: | :---: |
| 1 | 8 | 0 | 105 req/s | 14 ms | **PASS** |
| 8 | 64 | 0 | 443 req/s | 26 ms | **PASS** |
| 24 | 192 | 0 | 611 req/s | 61 ms | **PASS** |

### C. 全系統既有回歸測試保護

其餘 27 個歷史驗收與業務測試檔（含沖正 ≤ 3 秒效能驗證、整本建檔防暴增、朝富店帳務一致、DataMatrix 掃碼防重刷、5 階段 UAT、R3 24 項驗收等）全數 **100% 通過，未刪除或放寬任何既有測試斷言**。
