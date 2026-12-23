# 台灣彩券刮刮樂雲端進銷存系統 — 資安修復報告 (SECURITY_REMEDIATION)

- **評估日期**：2026-12-16（R4 驗收修補）
- **適用範圍**：Express 後端 API (`server.ts`)、共用雲端儲存層 (`src/server/sharedCloudStore.ts`)、前端驗證與同步模組 (`src/services/auth.ts`、`src/services/cloudSync.ts`)、Firebase Firestore 安全規則 (`firestore.rules`、`firebase-blueprint.json`)、以及依賴套件掃描。

---

## 一、核心資安漏洞修補明細（12 欄查核）

| 問題編號 | 風險等級 | 原始問題 | 發生原因 | 修改檔案 | 修改函式 | 修正方式 | 測試案例 | 預期結果 | 實際結果 | 是否通過 | 剩餘風險 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **SEC-01** | P0 | 後端同步 API 未全面強制驗證呼叫端登入身分，可能遭未授權讀取或寫入。 | 舊版開發環境預設未強制要求 Bearer Session Token。 | `server.ts`、`src/services/auth.ts`、`.env.example` | `authenticateApiRequest`、`signSessionToken`、`verifySessionToken`、`POST /api/auth/login` | 建立 HMAC-SHA256 簽章 Session Token 驗證機制，於正式環境（`NODE_ENV=production` / `K_SERVICE` / `REQUIRE_API_AUTH=true`）全面要求有效 Bearer Token，未帶或偽造 Token 一律回傳 `401 Unauthorized`。 | `acceptance-r4-20261216.test.ts`（P0-04） | 未登入 401、偽造 Token 401。 | 皆回傳 401。 | **通過** | 正式環境必須於 Cloud Run 設定獨立高熵 `SESSION_SECRET`（至少 32 位元組隨機值）。 |
| **SEC-02** | P0 | 停用帳號或遭撤銷工作階段之使用者，在 Token 過期前仍可能繼續存取 API 或維持 SSE 連線。 | 權限檢查未即時回查權威帳號表之 `isActive` 狀態，亦未主動切斷進行中 SSE。 | `server.ts`、`src/services/auth.ts` | `resolveAuthoritativeAccount`、`terminateSseForUser`、`terminateSseForDisabledAccounts`、`POST /api/auth/revoke`、`watchAuth` | 每次 API 請求與 SSE 建立皆即時回查帳號表 `isActive` 與撤銷名單；帳號遭停用或登出撤銷時，立即回傳 `403 ACCOUNT_DISABLED` 並主動斷開該使用者所有 SSE 連線。 | `acceptance-r4-20261216.test.ts`（P0-04 帳號停用後立即呼叫 API 與重登） | 停用後既有 Token 立即 403、重登 403。 | 兩者皆立即回傳 403。 | **通過** | 多實例 Cloud Run 下，單一實例記憶體內 `revokedTokens` 僅覆蓋本實例；停用帳號是透過外部共用資料庫即時回查，可跨實例生效。 |
| **SEC-03** | P0 | 分店帳號可能透過篡改查詢參數（如 `?role=admin&storeId=HQ`）或直接呼叫寫入 API 跨店讀寫他店帳務。 | 舊版部分路由直接採信前端傳入之 `storeId` 或 `role`。 | `server.ts` | `checkNonHqWriteScope`、`GET /api/sync/:docKey`、`GET /api/sync/all`、`POST /api/sync/atomic-transaction`、`POST /api/sync/:docKey`、`POST /api/scan/datamatrix` | 完全忽略用戶端偽造之 `role`/`storeId`；所有分店權限一律由後端查得的權威帳號 `storeId` 決定，跨店讀寫與跨店 `stockDeltas` 一律回傳 `403 CROSS_STORE_FORBIDDEN`。 | `acceptance-r4-20261216.test.ts`（P0-04 偽造 query 與跨店 POST） | 僅回傳本店資料；跨店原子寫入與單集合寫入皆回傳 403。 | 完全符合預期。 | **通過** | 無重大剩餘風險。 |
| **SEC-04** | P0 | 分店帳號不應存取帳號表、銀行對帳單等敏感集合，回應中亦不得外洩密碼雜湊欄位。 | `GET /api/sync/all` 與單集合讀取未統一過濾敏感集合與密碼欄位。 | `server.ts` | `stripSensitiveFields`、`SENSITIVE_COLLECTIONS`、`GET /api/sync/:docKey`、`GET /api/sync/all`、`GET /api/auth/session` | 將 `scratch_accounts_v1`、`scratch_bank_statements_v1`、`scratch_login_logs_v1` 等列為敏感集合，非總部直接回傳 403 且 `/api/sync/all` 自動剝除；所有回應均遞迴剔除 `password`、`passwordHash`、`credentialHash`。 | `acceptance-r4-20261216.test.ts`（P0-04 銀行/帳號存取與遮罩檢核） | 銀行與帳號集合 403；`/api/auth/session` 不含 `passwordHash`。 | 完全符合預期。 | **通過** | 無重大剩餘風險。 |
| **SEC-05** | P0 | `firestore.rules` 存在缺少 `storeId` 欄位時繞過門市隔離（`!('storeId' in existing())`）及未驗證 `isActiveUser()` 之風險。 | 舊版規則對部分舊資料結構保留豁免條件，未封閉敏感鏡像文件。 | `firestore.rules`、`firebase-blueprint.json` | `isActiveUser()`、`isDisabledAuthUser()`、`isSensitiveMirrorDocKey()`、`match /scratch_lottery_store/{docKey}`、`match /scratch_sync_events_v1/{eventId}` | 移除所有 `!('storeId' in existing())` 繞過條款；全面加入 `isSignedIn() && isActiveUser() && !isDisabledAuthUser()`；敏感鏡像文件限總部 (`isHQ()`) 讀寫；增補 `scratch_sync_events_v1` 規則與藍圖定義；保留全域 `match /{document=**} { allow read, write: if false; }`。 | `npx eslint firestore.rules` + `firestore.rules.test.ts` + `acceptance-r4-20261216.test.ts` | ESLint 0 錯誤、所有規則檢核通過。 | ESLint 0 錯誤 0 警告、所有測試通過。 | **通過** | 新版 `firestore.rules` **尚未部署至正式 Firebase 專案**，須待管理者核准並確認現場 Firebase Auth 帳號對映完成後再執行部署。 |
| **SEC-06** | P0 | 瀏覽器直寫通知通道 (`firestoreAlreadyCommitted: true`) 若未進行內容級核驗，可能被偽造金額或店別推播給其他工作站。 | 舊版僅確認文件或 ID 存在，未比對關鍵金額與欄位內容。 | `src/server/sharedCloudStore.ts`、`server.ts` | `verifyFirestoreCommit`、`POST /api/sync/atomic-transaction` | 實作內容級唯讀查核：比對 Firestore 內已落盤紀錄之 `storeId`、`totalAmount`、狀態與明細；發現內容不符回報 `contentMismatch: true` 並回傳 `409 COMMIT_CONTENT_MISMATCH`，拒絕推播任何未驗證酬載。 | `acceptance-r4-20261216.test.ts`（P0-05 竄改金額測試） | 竄改金額回傳 `verified=false, contentMismatch=true`；合法內容回傳 `verified=true` 與權威內容。 | 完全符合預期。 | **通過** | 無重大剩餘風險。 |

---

## 二、Firestore 安全規則驗證結果

- 靜態規則檢查指令：`npx eslint firestore.rules`
- 結果：**Exit Code 0（0 errors, 0 warnings）**
- 規則與藍圖一致性：`src/__tests__/firestore.rules.test.ts`（4/4 通過）＋ `src/__tests__/acceptance-r4-20261216.test.ts`（P0-04 規則靜態斷言通過）。

---

## 三、第三方相依套件弱點掃描 (`bun audit`)

於 2026-12-16 執行 `bun audit`（因專案使用 `bun.lock`，`npm audit` 顯示 `ENOLOCK`），實測回報 **35 項傳遞相依套件公告（2 critical、14 high、11 moderate、8 low）**，均來自上游框架傳遞相依（未修改現行 `package.json` 版本以免於上線前引發破壞性相容風險）：

1. **Critical (2)**：
   - `express > proxy-addr@2.0.7`（`GHSA-jqcg-44mw-7w3h`，IPv4-mapped IPv6 trust proxy 欺騙，建議後續升版至 `proxy-addr >= 2.0.8`）。
   - `firebase > @firebase/database-compat > websocket-driver@0.7.5`（`GHSA-v36f-rjg3-3v46`，本系統**未使用** Firebase Realtime Database，僅為 `firebase` 整合包之傳遞相依）。
2. **High (14)**：包含 `body-parser@1.20.6`、`@grpc/grpc-js@1.9.16`、`re2js@2.8.6`、`dompurify@3.4.14`（`jspdf` 子相依）、`source-map-js@1.2.1`（建置期工具）、`vite@6.4.3`（開發期工具）、`ws@8.21.3`（`@google/genai` 子相依）與 `websocket-driver@0.7.5` 等。
3. **建議處置**：於本次 R4 驗收部署穩定後，另開單獨維護視窗執行 `express` / `firebase` / `vite` 依賴升級並重跑完整回歸測試，避免與本次核心同步架構修補混雜變更。
