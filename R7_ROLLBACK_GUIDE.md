# 台灣彩券刮刮樂雲端進銷存系統 — R7 分批提交與獨立回復說明 (R7_ROLLBACK_GUIDE)

- **基準版本 (R6)**：`ACC-20261218-R6-3104cdd4-c0d2f21b`（33 個測試檔／308 項測試）
- **交付版本 (R7)**：`ACC-20261221-R7-e8913129`（34 個測試檔／323 項測試）
- **核心原始碼彙總 SHA-256**：`e8913129e143ae1ea848740eb6e64248c9bb8587c3e3fa58833fc27073710a06`
- **分批獨立補丁目錄**：`patches/R7/`

---

## 一、五個獨立提交批次清單與校驗碼

R7 嚴格依「先補回歸測試 → P0 營運修正 → 批次一畫面分包與 POS 預載 → 批次二登入請求合併 → 批次三掃碼索引增量更新與歷史銷售 IndexedDB 移轉」拆分為 5 個獨立可單獨套用與反向回滾的 unified diff 檔案：

| 順序 | 批次代號 | 補丁檔案路徑 | 檔案大小 | SHA-256 | 涵蓋範圍 |
|---|---|---|---|---|---|
| 0 | Batch 0 | `patches/R7/00-p0-regression-tests.patch` | 22,993 bytes | `44636e83b8100528029820331956513669894438e42cbdd142d5062e4a39495d` | 修正前新增指定差額單讀取零寫入、拉取失敗不全量上傳、同步失敗不更新成功時間之回歸測試 |
| 1 | Batch P0 | `patches/R7/01-p0-ops-fixes.patch` | 57,889 bytes | `eef20045cdd85daba843364cfcbdfb7eff7d356569ec8b34e498b8f7de6aab3e` | P0-1 差額單唯讀與主管一次性核准更正、P0-2 拉取失敗禁全量上傳與待核對保護、P0-3 `lastAttemptTime`/`lastSuccessTime` 分離、`server.ts` `ThinkingLevel.HIGH` 正式型別 |
| 2 | Batch 1 | `patches/R7/02-bundle-split-pos-preload.patch` | 44,290 bytes | `6452e6f4409ff58b53abecf9a7bfdae1c3794e154af510759ea80df8a829e66a` | 畫面分包（Retryable `React.lazy` + 局部 `<LazyViewBoundary>`）、登入後依 `canPOSSale` 預載 POS、保留購物車與掃碼焦點、`jspdf`/`html2canvas` 與 `@zxing/library` 按需動態載入 |
| 3 | Batch 2 | `patches/R7/03-login-coalesce-and-scoped-refresh.patch` | 78,512 bytes | `4337b7b276224fe93d084ec8ff9424d7a9fffabeb01056f9fc65c6c2df881d8e` | `SessionLoadCoordinator` 請求合併與 epoch 取消、兩階段優先開放 POS、45 秒聚焦改為 `/api/sync/version` 輕量差異比對、定向 `refreshModules`、異動流水讀取零補寫、部分載入失敗保護 |
| 4 | Batch 3 | `patches/R7/04-incremental-scan-index-and-idb.patch` | 120,946 bytes | `6ec3b6cdcfbd3a586ea8178079b0b8065f05efb45dd789edeeecbdbd52f93251` | 版本化 `O(k)` 掃碼索引增量更新（成交/作廢/退貨/跨分頁）、索引未就緒 `SCAN_INDEX_NOT_READY` 安全阻擋、原子切換背景重建、歷史銷售分批移轉 IndexedDB 與可逆回復 |

> **相容性原則**：所有資料結構與狀態欄位均採向下相容設計，未修改 `package.json` 或 `bun.lock`，亦未連線或改寫正式 Firestore (`ai-studio-f8b2c31b-ecf6-4b06-b55a-466b2e495dee`)。

---

## 二、觸發回復條件

正式環境或灰度門市若出現以下任一狀況且 10 分鐘內無法排除，應依受影響層級執行對應批次回復或整包退回前一修訂版：

1. **Batch 3 回復條件**：POS 連續刷條碼出現非預期 `SCAN_INDEX_NOT_READY` 持續鎖定，或歷史銷售 IndexedDB 查詢與 `localStorage` 筆數不一致。
2. **Batch 2 回復條件**：切換分店或重新整理後出現模組停留在局部載入警告無法重試，或跨頁刷新未即時反映新單據。
3. **Batch 1 回復條件**：門市網路不穩導致懶載入 chunk 重試失敗且無法開啟後台報表／相機掃碼／PDF 匯出。
4. **整包 Cloud Run 修訂版回復條件**：登入失敗率上升、Cloud Run 5xx > 1%、或門市 POS 無法完成正常現金結帳。

---

## 三、各批次獨立回復操作步驟（由後往前依序回退）

所有補丁均為標準 `a/...`、`b/...` unified diff，支援 `git apply -R`（或 `patch -R -p1`）。**回退時請依反向順序執行（先 `04`，再 `03` → `02` → `01` → `00`）**，每一批回退後皆可獨立通過 `npm run lint && npm run build && npm test`。

### 1. 僅回復「批次三：掃碼索引增量更新與歷史銷售 IndexedDB 移轉」（保留 P0 + 批次一 + 批次二）

```bash
# A. 若瀏覽器工作站曾執行歷史銷售分批移轉至 IndexedDB，可先於前端呼叫內建可逆回復 API：
#    await api.rollbackHistoricalSalesIdb()
#    系統會自動從可逆備份鍵 scratch_wms_sales_legacy_reversible_backup_v1 還原完整舊銷售陣列並核對筆數與總額。

# B. 反向回退 Batch 3 原始碼補丁
git apply -R patches/R7/04-incremental-scan-index-and-idb.patch
# （若環境無 git 而安裝有 GNU patch，可改用：patch -R -p1 < patches/R7/04-incremental-scan-index-and-idb.patch）

# C. 驗證型別、建置與回歸測試
npm run lint && npm run build && npm test
```

### 2. 再回復「批次二：登入請求合併與局部刷新」（保留 P0 + 批次一）

```bash
# 須先回退 04，再回退 03
git apply -R patches/R7/03-login-coalesce-and-scoped-refresh.patch
npm run lint && npm run build && npm test
```

### 3. 再回復「批次一：畫面分包與 POS 預載」（僅保留 P0 營運修正與回歸測試）

```bash
# 須先回退 04、03，再回退 02
git apply -R patches/R7/02-bundle-split-pos-preload.patch
npm run lint && npm run build && npm test
```

### 4. 完整退回 R6 基準版本（含回退 Batch P0 與 Batch 0）

> **注意**：`01-p0-ops-fixes.patch` 為帳務與同步安全修正（防止讀取改帳、防止離線拉取失敗全量覆蓋雲端、防止同步失敗偽造成功時間），**正式營運環境強烈建議保留 Batch P0，除非需在測試機重現 R6 原始行為，否則請勿回退 `01-p0-ops-fixes.patch`**。

```bash
# 依序完整退回至未修改之 R6 基準
git apply -R patches/R7/04-incremental-scan-index-and-idb.patch
git apply -R patches/R7/03-login-coalesce-and-scoped-refresh.patch
git apply -R patches/R7/02-bundle-split-pos-preload.patch
git apply -R patches/R7/01-p0-ops-fixes.patch
git apply -R patches/R7/00-p0-regression-tests.patch

# 驗證回到 R6 基準（33 個測試檔 / 308 項測試）
bun install --frozen-lockfile && npm run lint && npm run build && npm test
```

---

## 四、Cloud Run 線上服務 2 分鐘緊急切流回滾（免重編譯）

1. 登入 Google Cloud Console → **Cloud Run** → 選擇本系統服務 → **Revisions** 分頁。
2. 選取部署 R7 前之最後穩定 R6 Revision，點擊 **Manage Traffic** 將 **100% 流量**切回舊 Revision。
3. **嚴禁清除門市瀏覽器網站資料或 IndexedDB**：
   - 門市工作站尚未上雲之離線佇列 (`scratch_pending_atomic_ops_v1` / IndexedDB `pending_sales`) 均具備明確 `opId` 與向下相容欄位；切回舊版或修復後重新上線皆不會遺失待同步銷售單，亦不會重複扣減庫存。
