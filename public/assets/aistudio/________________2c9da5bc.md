# 台灣彩券刮刮樂雲端進銷存系統：修改建議彙整

檢查範圍：上傳的原始碼壓縮檔（React + Vite + Express + Firebase Firestore）
檢查方式：靜態閱讀程式碼、`tsc` 型別檢查、`vitest` 測試、`vite build`、實拍條碼解碼

**狀態標記**

- ✅ 已在 `scratch-wms-fixes.patch` 修正
- 🔧 需要你手動處理
- ⚠️ 未驗證或需先確認

> 限制說明：我無法連到你的 Firebase 專案與實體掃描槍，雲端同步與帳號問題是從程式碼推導的原因，尚未在你的環境重現。

---

## 一、目前狀態總覽

| 項目 | 修改前 | 套用補丁後 |
|---|---|---|
| `vite build` | 成功（主檔 2.9 MB） | 成功 |
| `tsc --noEmit` | 24 個錯誤 | 24 個（無新增） |
| `vitest` | 46 項中 11 項失敗 | 52 項中 4 項失敗（皆為修改前就有） |
| 結論 | **不建議用真實資料上線** | 條碼、同步、帳號三項已止血，安全性與帳務邏輯仍須處理 |

---

## 二、P0：上線前必須修正（安全性與資料可靠性）

### 2.1 Firestore 規則沒有實質保護 🔧

- `scratch_products_v1`、`scratch_sales_v1`、`scratch_inventory_tx_v1`、`scratch_users_v1` 等集合都是 `allow read: if true`，寫入也不要求登入，只檢查欄位格式。
- Firebase `apiKey` 寫在專案內（公開），任何人都能讀取或改寫全部庫存與銷售資料。
- `/users/{uid}` 任何人可建立或修改，可自行寫入 `role: 'admin'`；`isHQ()` 又以這份文件判斷權限，等於可被提權。
- `scratch_audit_logs_v1` 宣稱不可竄改，但規則允許 `update`，且日誌由前端寫入，可被偽造。

**改進**

1. 所有集合改為 `signedIn()` 才能讀寫。
2. 依 `storeId` 限制分店只能讀寫自己的資料。
3. `role` 只能由總店修改，建議改用 Firebase Auth 的 custom claims。
4. 稽核日誌只允許 `create`，由後端（Cloud Functions）寫入。

### 2.2 登入驗證全在前端，且預設密碼是 `admin` 🔧

- `admin`、`ma-ch`、`ma-c1`、`ma-w` 四個帳號的密碼雜湊相同，密碼都是 `admin`，登入頁的錯誤訊息還會提示這點。
- `login()` 中，查不到帳號但密碼是 `admin` 時會直接放行並自動建立分店帳號。
- `hashPasswordCredential` 註解寫 SHA-256，實際是自製的 32-bit 雜湊且固定 salt，可輕易碰撞或暴力破解。
- 角色與權限由前端判斷，使用者可在瀏覽器自行修改。

**改進**

1. 全面改用 Firebase Auth（或後端驗證 + session/JWT）。
2. 移除預設密碼，首次登入強制改密碼。
3. 移除「查無帳號就放行」的邏輯與自製雜湊。
4. 分店帳號密碼至少 6 碼，才能取得 Firebase 登入狀態。

### 2.3 後端 API 完全沒有驗證 🔧

- `POST /api/sync/all`、`/api/sync/:docKey`、`/api/sync/atomic-transaction` 沒有身分檢查，任何人都能覆寫整個資料庫。
- `POST /api/system/test-stability` 會對正式資料庫做寫入測試。
- `/api/ai/advise` 無登入限制，僅有記憶體內以 IP 計的限流，可能被濫用消耗 Gemini 額度。

**改進**

1. 所有 `/api/*` 加驗證 middleware（驗證 Firebase ID token），並依角色與門市授權。
2. 上線時移除或限制 `test-stability`。
3. 加上 `helmet`、CORS 白名單，把 20 MB 的 body 上限調低。
4. `GEMINI_API_KEY` 放 Secret Manager。

### 2.4 資料持久化方式不適合正式帳務 🔧

- 後端以 `data/scratch_db.json` 存資料，每次同步都同步重寫整個 JSON 檔。
- Cloud Run 磁碟是暫存的，重啟或多實例會遺失或不一致。
- 防重刷鎖存在記憶體，多實例時失效。

**改進**

1. 改以 Firestore（或 Cloud SQL）作為唯一資料來源。
2. 防重刷鎖改用 Firestore transaction 實作。
3. 過渡期：Cloud Run 最大執行個體數設為 1，並從映像檔移除 `data/scratch_db.json`。

---

## 三、P1：會造成帳務或庫存錯誤

### 3.1 庫存扣帳在瀏覽器端執行 🔧

`createSale` 讀取 localStorage 的庫存、在本機扣庫存，再非同步推送雲端，失敗被 `.catch(() => {})` 吞掉。兩家分店同時賣同一商品，或網路中斷後重連，會出現後寫覆蓋前寫，庫存與流水帳對不上。

**改進**

1. 結帳、調撥、驗收、盤點改成 Cloud Functions 或後端 API。
2. 以 Firestore `runTransaction` 一次完成「扣庫存 + 銷售單 + 流水帳」。
3. 推送失敗要進離線佇列並顯示明顯警示。

### 3.2 佣金固定算 10% 🔧

`totalCommissionProfit: Math.round(finalGrandTotal * 0.10)` 寫死 10%，但商品本身有 `commissionRate`，報表利潤會與實際不符。
**改進**：依各品項的 `commissionRate` 逐項計算。

### 3.3 單號與發票號碼在客戶端產生 🔧

- `saleCounter` 是記憶體變數，重新整理後歸零，多台收銀機可能重複。
- 發票號碼是隨機產生（`GW-` + 隨機數字），不能用於報稅。

**改進**：單號用 Firestore `counters` 在 transaction 中遞增；發票號碼須串接正式電子發票服務。

### 3.4 超賣與調撥防呆未被測試真正驗證 🔧

S02（同單重複品項超賣）與 T01（調撥超量）測試失敗，原因是測試用的商品分店庫存為 0，數量算成 0 就在更早的檢查被擋下，沒有驗到超賣邏輯本身。我讀程式碼，彙總需求檢查看起來是正確的，但需要先在測試中設定庫存再驗證。

---

## 四、四項回報問題的原因與修正

### 4.1 DataMatrix 讀不到、條碼不完整

**已確認的原因**

1. 實拍照（券面印刷 `019188-086`）解碼後，DataMatrix 實際內容是 `0019188086`（10 碼、無連字號）。舊程式沒有 10 碼規則，解析成本號 `0019188`（7 碼），與券面不符且對不到商品。
2. 掉字不會被發現：10 碼掉了最後一碼變成 `001918808`，被當成本號 `001918`、張號 `808` 照單全收。
3. `keypress` 用 `Date.now()`（事件被處理的時間）算字元間隔，頁面忙碌時延遲被誤判為人在打字，緩衝區在掃描中途被清空，只剩尾段。
4. 沒收到結束符時，停頓 140 毫秒就把殘缺內容送出。

| 修正 | 狀態 |
|---|---|
| 新增 10 碼規則（前導 `0` + 6 碼本號 + 3 碼張號） | ✅ |
| 新增 `isComplete` 旗標；張號超過 100 視為不完整 | ✅ |
| 字元間隔改用 `e.timeStamp` | ✅ |
| 自動送出前檢查完整性，不完整則再等 400 毫秒，仍不完整就丟棄並警告 | ✅ |
| FT-6800 啟用 Data Matrix：依專案內設定 PDF 掃「啟動設定 → 開啟 Data Matrix → 退出設置」 | 🔧 |
| 掃描槍結尾符設為 Enter、關閉 AIM ID / Code ID 前綴、輸入法切成英文 | 🔧 |
| POS、入庫、調撥畫面檢查 `isComplete`，為 `false` 時提示重掃並禁止入帳 | 🔧 |
| 前導 `0` 的意義：只有 1 張樣張，需收集不同遊戲、不同面額各 3 到 5 張實拍解碼內容確認 | ⚠️ |
| 條碼內容看不到遊戲別，程式中「本號前 4 碼 = 期別」是推測；建議入庫時登記本號對應商品 | ⚠️ |

另外，專案內的「100% 讀取率壓測」是用程式自造字串測解析器，不代表掃描槍實際讀取率。建議拿 30 張真實刮刮樂各掃 5 次實測。

### 4.2 Firestore 每次開瀏覽器都顯示舊資料

**已確認的原因**

1. 程式用 `sessionStorage` 的 clientId 判斷「是不是自己寫的」，每次重開瀏覽器 ID 都變，上次寫入的雲端鏡像被當成別台電腦的更新，無條件覆蓋本機。
2. 遠端推送不比對時間，且鏡像只保留前 400 筆，覆蓋後資料變少或變舊。
3. 輪詢版本號從 0 開始，第一次輪詢必定判定「有更新」；全域版本號只讓第一個監聽者抓資料；伺服器單文件 GET 也不回傳 `clientId`。
4. `data/scratch_db.json`（版本 14，2026-10-26）被打包進映像檔，重啟或重新部署就還原成舊資料。
5. POS 結帳的 Firestore 批次含舊版 `sales` 集合，規則要求 `signedIn()`，但系統以本機雜湊登入沒有 Firebase 登入狀態，整批被拒絕，錯誤只寫 `console.warn`。

| 修正 | 狀態 |
|---|---|
| 每份文件在本機記錄最後修改時間，雲端資料「新於本機」才覆蓋 | ✅ |
| 忽略 `fromCache` 與 `hasPendingWrites` 快照 | ✅ |
| 輪詢改為逐文件比對，首次輪詢只建立基準 | ✅ |
| 伺服器新增逐文件 `__meta`（時間戳 + clientId） | ✅ |
| 移除會讓整批被拒的舊版 `sales` 寫入 | ✅ |
| `.gitignore` 加入 `data/` | ✅ |
| 從專案與映像檔移除 `data/scratch_db.json`（`git rm --cached data/scratch_db.json`）後重新部署 | 🔧 |
| 挑資料最正確的電腦，用「上傳至雲端」推上雲端；其他電腦清除該網站資料後重新登入 | 🔧 |
| 根本做法：改為每筆一份文件並以 transaction 寫入，不再整包陣列覆寫、不再 400 筆截斷 | 🔧 |

### 4.3 分店帳號無法使用

全新環境下 `ma-ch`、`ma-c1`、`ma-w` 搭配密碼 `admin` 可以登入（測試通過）；原本失敗的 6 項登入測試是因為測試還在用舊帳號與舊密碼。所以問題在「狀態」：

1. 登入發生在雲端同步之前，只用本機帳號清冊驗證，在別台電腦改過的密碼、新增的分店帳號都看不到。
2. 「v5 初始化」旗標只存在本機，每個新瀏覽器第一次讀取帳號，就把四個帳號重設為 `admin`，且這個讀取函式還會寫回雲端。
3. `scratch_accounts_v1` 沒有任何 Firestore 規則，帳號文件寫入一律被拒絕。
4. `admin` 只有 5 碼，不會嘗試 Firebase Auth（需 6 碼以上），分店帳號永遠沒有 Firebase 登入狀態。

| 修正 | 狀態 |
|---|---|
| 新增 `pullAuthDataFromCloud()`，登入驗證前先拉取雲端帳號與設定（逾時 2.5 秒沿用本機） | ✅ |
| 初始化旗標改存在雲端設定 `authMigratedV5`，已完成就不再重設密碼 | ✅ |
| 過時的登入測試改為目前帳號與密碼 | ✅ |
| 所有帳號改密碼，分店改用 Firebase Auth（密碼 6 碼以上），首次登入強制改密碼 | 🔧 |
| 補上 `scratch_accounts_v1` 規則（臨時，需搭配 Firebase Auth 後改為驗證身分，見附錄） | 🔧 |
| 確認權限規則：測試依現有程式調整為分店 `canCreatePO = true`、`canReceiveTransfer = false`，若營運規則不同須改程式 | ⚠️ |

---

## 五、P2：運行穩定性與維護

- **型別錯誤 24 個** 🔧：`App.tsx` 呼叫不存在的 `simulateAttachmentScan`、`simulateRapidDoubleScan`、`StoreWorkstationPlace`，以及 `rawBarcode` 等屬性；`auth.ts` 呼叫不存在的 `api.purgeLegacyRecordsAndAutoUpdate`（目前被 try/catch 吞掉，管理員登入的自動清理其實沒有執行）。
- **示範資料混入** 🔧：`scratch_db.json` 與 `scratchData.ts` 內有「FT-6800 DataMatrix 實拍 039192-036」等測試商品。上線前清除並匯入真實商品主檔。
- **偽造條碼圖形** 🔧：`barcode.ts` 的 `generateBarcodeSvgLines` 不是真正的 Code 128，畫面上的條碼圖形掃不到。TSPL/ZPL 指令是真實的，但螢幕預覽與發票列印請改用真實條碼函式庫。
- **單檔過大** 🔧：`api.ts` 約 168 KB，多個 View 元件超過 100 KB，主 bundle 沒有做 code splitting。
- **Firestore 文件限制** 🔧：整包陣列存成單一文件，受 1 MB 上限限制，因此被截斷為 400 筆。
- **備份** 🔧：設定 Firestore 排程匯出，並提供報表匯出。

---

## 六、建議的上線路線

1. **第一週（阻擋項）**：重寫 Firestore 規則、導入真正的身分驗證、API 加驗證、移除預設密碼與「查無帳號放行」、關閉 `test-stability`。套用 `scratch-wms-fixes.patch`。
2. **第二週**：結帳、調撥、驗收、盤點搬到伺服器端 transaction；資料改存 Firestore；單號改由 counters 產生；修正佣金計算。
3. **第三週**：修完型別錯誤與失敗測試；清除示範資料並匯入真實主檔；加上備份與錯誤監控；完成掃描槍實測與樣張收集。
4. **試運行期**：先只開一間分店，用小額實測，每日對帳（系統庫存對實盤），保留紙本流程作備援，穩定後再擴到三店。

> 刮刮樂的進貨、退貨與銷售對帳最終以台灣彩券公司的系統為準，本系統屬內部進銷存。若需對接官方資料，須另外確認格式與授權。

---

## 附錄 A：套用補丁

```bash
cd <專案根目錄>
git apply scratch-wms-fixes.patch
npm install
npm test
npx tsc --noEmit
```

補丁修改的檔案：`.gitignore`、`server.ts`、`src/services/api.ts`、`src/services/auth.ts`、`src/services/cloudSync.ts`、`src/types/index.ts`、`src/utils/scratchBarcodeRules.ts`、`src/utils/webSerial.ts`，以及兩個測試檔（`scanner-and-portals.test.ts` 修改、`real-sample-and-sync.test.ts` 新增）。

## 附錄 B：臨時補上的 Firestore 規則（僅供除錯）

```
match /scratch_accounts_v1/{docId} {
  allow read, create, update: if isValidNormalizedDoc(request.resource.data, docId) &&
    (!('passwordHash' in request.resource.data) || request.resource.data.passwordHash is string);
  allow delete: if false;
}
```

此規則與現有 `scratch_*` 規則一樣沒有驗證身分，只是讓帳號文件能寫入。正式上線前必須與 2.1、2.2 一併改為驗證登入身分。

## 附錄 C：仍未解決的測試失敗（4 項，修改前就存在）

| 測試 | 原因 |
|---|---|
| S02 超賣防呆 | 測試用商品的分店庫存為 0，數量算成 0 就被更早的檢查擋下 |
| T01 調撥超量 | 同上 |
| 交班日結 | 測試期望門市名稱「朝富路分店」，程式是「朝富店」 |
| 分店人員無權建立採購單 | 測試期望 `canCreatePO = false`，程式為 `true`，需先確認營運規則 |
