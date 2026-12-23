# 台灣彩券刮刮樂雲端進銷存系統 — 正式環境部署指南 (DEPLOYMENT_GUIDE)

> **重要提醒**：本指南適用於經總部管理者確認核准後的正式環境上線作業。**請勿於未完成資料備份與環境變數設定前直接套用至正式環境。**

---

## 一、部署前檢查清單 (Pre-Deployment Checklist)

1. **原始碼與建置確認**：
   - 確認 `npm run lint`（`tsc --noEmit`）退出碼為 `0`。
   - 確認 `npm run build`（Vite 前端 + `dist/server.cjs` 後端）退出碼為 `0`。
   - 確認 `npx eslint firestore.rules` 退出碼為 `0`。
   - 確認 `npm test` 全部 30 測試檔 / 273 項測試通過。
2. **正式資料庫備份（必做）**：
   - 於 Google Cloud Console / Firestore Export 對正式資料庫 `ai-studio-f8b2c31b-ecf6-4b06-b55a-466b2e495dee` 建立完整備份快照，並透過系統匯出功能保存一份 SHA-256 驗證快照。
3. **帳號啟用狀態與 Firebase Auth 對映核對（部署 `firestore.rules` 前必做）**：
   - 確認 `scratch_accounts_v1` 內所有在職門市與總部帳號皆具備正確 `storeId`、`role`，且無誤標為 `isActive: false`。
   - 若現場使用 Firebase Auth 直連 Firestore，確認每位使用者於 `/users/{uid}` 均有對應啟用紀錄（`isActive: true`）及正確 `role` / `storeId`；總部最高管理員 `jinyitai08@gmail.com` 維持 `isHQ()` 權限。

---

## 二、Cloud Run 環境變數設定

於 Cloud Run 服務組態中設定以下必要環境變數（參考 `.env.example`）：

| 環境變數 | 必填 | 建議值與說明 |
| :--- | :---: | :--- |
| `NODE_ENV` | 是 | `production` |
| `REQUIRE_API_AUTH` | 是 | `true`（強制所有 `/api/sync/*` 與 `/api/scan/*` 路由驗證 Bearer Token） |
| `SESSION_SECRET` | 是 | 至少 32 位元組高強度隨機密鑰（例如由 `openssl rand -hex 32` 產生），**必須跨所有 Cloud Run 實例一致**，且禁止提交至版本庫 |
| `SESSION_TTL_MS` | 選填 | 預設 `43200000`（12 小時），可依門市班別調整 |
| `PORT` | 是 | `3000`（或依 Cloud Run 容器預設） |
| `GEMINI_API_KEY` | 選填 | 僅於後端啟用 AI 輔助功能時設定 |

> 注意：`SESSION_SECRET` 若未設定，多實例 Cloud Run 重啟或跨容器時會造成不同實例無法驗簽彼此核發的 Token；**正式環境務必透過 Secret Manager 注入固定之 `SESSION_SECRET`**。

---

## 三、分階段上線步驟 (Staged Rollout)

### 步驟 1：部署新版本應用程式（Cloud Run）
1. 建置產物：`npm run build`（產出 `dist/` 與 `dist/server.cjs`）。
2. 部署至 Cloud Run 新修訂版（先切分 0% 流量進行冒煙測試，或於非營業時間切換 100% 流量）。
3. 啟動驗證：
   - 呼叫 `GET /api/health` 確認回傳 `200 OK` 且 `storageBackend` 為共用 Firestore。
   - 未帶 Token 呼叫 `GET /api/sync/scratch_sales_v1` 確認回傳 `401`。
   - 使用總部與單一測試分店帳號登入，驗證 `/api/auth/login` 核發 Token、門市資料隔離正常、且可正常讀取庫存與同步 SSE。

### 步驟 2：部署強化版 Firestore 安全規則（須經管理者明確核准）
1. 再次確認 `npx eslint firestore.rules` 為 0 錯誤。
2. 於確認所有現場工作站皆已完成步驟 1 更新且 Firebase Auth 使用者設定檔齊備後，透過 Firebase CLI 或 AI Studio `deploy_firebase` 部署更新後的 `firestore.rules`。
3. 立即驗證：
   - 彰化店 / 朝富店 / 總部各開啟一台工作站測試查詢、掃碼、進貨與沖正。
   - 確認管理者開啟「稽核日誌 -> 同步異常管理」畫面正常顯示各店狀態與 `0` 筆未處理異常。

### 步驟 3：舊版離線佇列自動升級觀察
- 工作站首次開啟新版頁面時，`initializeOfflineSyncLifecycle()` 會自動偵測瀏覽器 `localStorage` 內是否有舊版待傳/衝突佇列，安全移轉至 IndexedDB 並核對筆數無誤後才清理舊鍵，現場人員無須手動操作。

---

## 四、上線後 24 小時監控指標

1. Cloud Run 5xx 錯誤率應為 `0%`，`401`/`403` 應僅出現於未登入或權限拒收測試。
2. 各門市於「同步異常管理」面板中之 `待傳佇列`、`交易衝突`、`副本補寫失敗` 應於連線正常時收斂為 `0`。
3. 當日交班結帳後核對各店「期初 + 進貨 + 調入 - 調出 - 銷售 + 退回 ± 盤點 = 期末」差異應維持 `0`。
