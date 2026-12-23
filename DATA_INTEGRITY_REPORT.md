# 台灣彩券刮刮樂雲端進銷存系統 — 資料一致性與帳務平衡報告 (DATA_INTEGRITY_REPORT)

- **查核日期**：2026-12-16（R4 驗收）
- **正式資料庫狀態**：本次所有修復與自動化驗證均於獨立隔離暫存檔案及模擬記憶體層執行，**未觸動正式 Firebase Firestore 資料庫（`ai-studio-f8b2c31b-ecf6-4b06-b55a-466b2e495dee`）中之任何正式歷史交易、庫存、帳號或分店資料**。

---

## 一、庫存帳務平衡公式驗證

系統遵循核心帳務守恆方程式（統一以「張」為最小不可分割單位，禁止負庫存與小數張數）：

$$\text{Ending} = \text{Beginning} + \text{Inbound} + \text{TransferIn} - \text{TransferOut} - \text{Sales} + \text{Returns} \pm \text{Adjustments}$$

### 40 項完整商業場景對帳明細（`acceptance-r4-20261216.test.ts`，彰化店 `BRANCH_C`，商品面額 200 元 / 每本 100 張）

| 帳務項目 | 異動說明 | 張數變化 |
| :--- | :--- | :---: |
| **期初庫存 (`Beginning`)** | 5 本 + 30 張 | `+530` |
| **進貨入庫 (`Inbound`)** | 整本進貨 3 本 (+300) + 散張進貨 10 張 (+10) | `+310` |
| **調撥入庫 (`TransferIn`)** | 總部調撥入庫 2 本 (+200) | `+200` |
| **調撥出庫 (`TransferOut`)** | 調撥至朝富店 1 本 (-100) | `-100` |
| **拆本作業** | -1 本、+100 散張（總張數守恆） | `0` |
| **銷售出庫 (`Sales`)** | 單張銷售 (-1) + 多張含兌獎折抵 (-10) + 整本銷售 2 本 (-200) + 連續 19 筆各 2 張 (-38) + 19 次冪等重送 (0) | `-249` |
| **違規交易攔截** | 重複票號銷售 (409 拒絕)、重複沖正回補 (409 拒絕) | `0` |
| **沖正退回 (`Returns`)** | 沖正單張銷售 `S-BIZ-06` (+1) | `+1` |
| **盤點調整 (`Adjustments`)** | 盤盈 (+5) + 盤虧 (-3) | `+2` |
| **公式預期期末 (`Expected`)** | `530 + 310 + 200 - 100 - 249 + 1 + 2` | **`694` 張** |
| **系統實測期末 (`Actual`)** | 讀自 `scratch_products_v1.stockBranchC` | **`694` 張** |
| **帳務差異 (`Variance`)** | `Actual - Expected` | **`0` 張（零誤差）** |

---

## 二、關鍵一致性防線查核

1. **單價與金額權威重算 (`saleStockConsistency.ts`)**：
   - 以商品主檔 `denomination` / `bookPrice` / `ticketsPerBook` 驗證每筆明細之單價與小計，及整單總金額、折扣、兌獎折抵與實收現金；前後端採用同一套檢核規則。
2. **整本 / 散張換算與防負庫存**：
   - 原子交易內計算異動後之 `books` 與 `looseTickets`，任何小於 0 或非整數異動一律拒收並整筆回滾。
3. **防重複銷售相同票號**：
   - 後端於交易內檢查 `scratch_sold_tickets_v1` 已售狀態，相同票號若非 `RESTOCKED` 狀態一律回傳 `409 TICKET_ALREADY_SOLD`。
4. **防重複沖正 / 作廢重複回補庫存**：
   - 已標記 `status: 'voided'` 或 `isVoided: true` 之銷售單再次提交正向庫存回補時，回傳 `409 DOUBLE_VOID_RESTOCK_BLOCKED` 並攔截寫入。
5. **冪等去重與內容防竄改**：
   - 同 `opId`/`saleId` 且標準化內容摘要 (SHA-256 `digest`) 相同 -> 冪等重放，不重扣庫存（1,000 筆服務重啟重放測試中重複扣庫 = 0）。
   - 同 `opId`/`saleId` 但金額或明細不同 -> 立即回傳 `409 IDEMPOTENCY_CONFLICT`。
6. **離線資料零遺失與安全移轉 (`offlineTxQueueDb.ts`)**：
   - 201 / 500 / 1,000 筆待傳交易重啟後完整保留（遺失 0 筆）。
   - 舊版 `localStorage` 移轉至 IndexedDB 經寫入與筆數核對通過後才清理舊鍵；移轉失敗時保留舊鍵不刪資料。
7. **查詢副本修復與主帳本分離 (`P1-02`)**：
   - 大批次查詢副本寫入失敗時，於 IndexedDB 持久化 `failedIds`，後續修復僅重建查詢文件索引，絕不重新執行庫存扣減或重複建立銷售主檔。
8. **系統快照備份與完整性校驗 (`src/utils/systemBackup.ts`)**：
   - 實作純 JS SHA-256 快照雜湊產生與驗證，任何單一文件遭竄改皆可即時檢出（`verifySystemBackupSnapshot().valid === false`）。
