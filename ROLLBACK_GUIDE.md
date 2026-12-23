# 台灣彩券刮刮樂雲端進銷存系統 — 緊急還原與回滾指南 (ROLLBACK_GUIDE)

- **修復前原始碼備份檔**：`/tmp/pre-r4-backup/pre-r4-source.tar.gz`
- **備份檔 SHA-256 校驗碼**：`0afcae9ff3255c15f01d138032d47345e604040cc5afcb9a123a0a4ee00de75b`

---

## 一、觸發回滾條件

若正式上線後發生下列任一異常且無法於 10 分鐘內排除，應立即啟動回滾程序：
1. 門市現場 POS 無法登入或出現非預期大量 `401`/`403` 阻擋正常結帳。
2. Cloud Run 服務健康檢查連續失敗或 5xx 錯誤率超過 1%。
3. 強化版 `firestore.rules` 部署後發生既有合法工作站權限誤拒。
4. 門市回報同步異常持續累積且無法自動補送。

---

## 二、應用程式快速回滾（Cloud Run，建議優先執行，耗時 < 2 分鐘）

1. **流量切回前一個穩定修訂版 (Revision)**：
   - 登入 Google Cloud Console -> Cloud Run -> 選擇本系統服務 -> `Revisions` 分頁。
   - 選取 R4 部署前之最後穩定 Revision，點擊 `Manage Traffic`，將 `100%` 流量切回舊修訂版。
2. **驗證前端工作站資料安全**：
   - **請勿要求門市人員清除瀏覽器快取或網站資料**，以免刪除 IndexedDB 內尚未同步之離線交易紀錄。
   - 待系統恢復或排除問題後，IndexedDB 內已保存之交易仍完整保留可供補送。

---

## 三、Firestore 安全規則快速回滾（若已部署新版 `firestore.rules`）

1. 登入 Firebase Console -> Firestore Database -> `Rules` 分頁 -> 開啟版本歷史 (`Version history`)。
2. 選取部署 R4 前之最後穩定規則版本並點擊 `Restore / Publish`。
3. 規則通常於 30 秒內於全球節點生效；立即請受影響分店重新整理頁面驗證。

---

## 四、本地原始碼還原程序（開發/打包環境）

若需將專案目錄完整還原至 R4 修改前狀態：

```bash
# 1. 驗證備份檔 SHA-256 完整性
sha256sum /tmp/pre-r4-backup/pre-r4-source.tar.gz
# 預期輸出：0afcae9ff3255c15f01d138032d47345e604040cc5afcb9a123a0a4ee00de75b

# 2. 解壓至隔離目錄確認內容後再還原
mkdir -p /tmp/pre-r4-restore-check
tar -xzf /tmp/pre-r4-backup/pre-r4-source.tar.gz -C /tmp/pre-r4-restore-check

# 3. 確認無誤後覆蓋還原並重新驗證建置
tar -xzf /tmp/pre-r4-backup/pre-r4-source.tar.gz -C /app/applet
npm run lint && npm run build && npm test
```

---

## 五、回滾後資料核對（零資料遺失確認）

1. 檢查正式資料庫中回滾期間已成立之銷售與庫存流水（R4 新增之欄位如 `workstationId`、`syncStatus`、`cloudConfirmedAt` 與 `scratch_sync_events_v1` 均為純增補、向下相容格式，舊版程式可安全讀取且不會發生反序列化錯誤）。
2. 若有任何工作站留存 IndexedDB 離線交易，待修復完成後切回新版即可自動讀取並冪等補送（相同 `opId` 不會重複扣庫）。
