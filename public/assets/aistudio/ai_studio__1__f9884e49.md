# 台灣彩券刮刮樂雲端進銷存系統 (WMS) - 正式上線架構強化與多平台部署優化藍圖

本文件專為在 **Google AI Studio** 中完善系統設計、強化商業上線穩定度，並解除「僅能在 Cloud Run 單機環境運行」的架構限制而編撰。文件中提供完整的架構改造方案、程式碼實作範例，以及可直接複製貼入 AI Studio 執行的分階段進化提示詞 (Prompts)。

---

## 一、為什麼目前系統被綁死在 Cloud Run 且無法直接正式上線？

檢視專案原始碼後，系統目前存在四大「環境耦合與上線阻礙」：

| 痛點編號 | 核心問題 | 原始碼位置 | 造成的上線阻礙 |
| :--- | :--- | :--- | :--- |
| **瓶頸 1** | **後端依賴容器本地暫態檔案 (`data/scratch_db.json`)** | `server.ts` (行 11-13, 124-134) | Cloud Run 容器縮放 (Scale-to-zero) 或重啟時，本地磁碟檔案會被清空重置；若部署到 Vercel / Netlify / Cloudflare Pages 則因無持久檔案系統而直接報錯崩溃。 |
| **瓶頸 2** | **防重刷冪等鎖 (`workstationBarcodeLockMap`) 存在單機記憶體** | `server.ts` (行 407-415) | 當流量增加、Cloud Run 自動擴展為 2 個以上實例 (Instances) 時，門市掃描請求會分散到不同實例，導致 1.5 秒防重刷鎖失效。 |
| **瓶頸 3** | **前端強依賴同源 `/api/*` Express 路由與雙軌寫入衝突** | `src/services/cloudSync.ts` (行 400-544) | 前端同時寫入 Firestore 與 `/api/sync/*`，若脫離 Node.js 容器改為純靜態前端託管，API 呼叫會全部失敗。 |
| **瓶頸 4** | **Firestore 缺乏離線持久化與 Transaction 原子鎖** | `src/services/firebase.ts`、`src/services/api.ts` | 目前使用 `setDoc` 覆寫整包 400 筆陣列，不僅容易觸發 Firestore 1MB 單一文檔上限，更會在多店同時結帳時產生覆蓋遺失 (Lost Update)。 |

---

## 二、全方位跨平台架構改造方案 (Multi-Platform Architecture)

為了讓系統不僅能在 **Cloud Run** 穩定運行，還能一鍵部署至 **Firebase Hosting、Vercel、Netlify、Docker 獨立主機或門市本地迷你主機 (Mini PC)**，應將架構升級為 **「雲端無伺服器優先 (Serverless-First) + 可選後端微服務 (Optional API Gateway)」** 雙模式架構。

### 1. 儲存層解耦：引入 `StorageAdapter` 抽象介面 (支援雲端與多環境切換)

在 `server.ts` 中，不要將資料死鎖在 `fs.writeFileSync('data/scratch_db.json')`。改為建立資料儲存配接器 (Adapter Pattern)：
* **正式雲端模式 (Production Cloud)**：後端與前端統一以 **Firestore 正規化集合 (Normalized Collections)** 為單一真理來源 (Single Source of Truth)。
* **自架 Docker / 本地主機模式 (Self-Hosted)**：當偵測到設定了 `DATA_MOUNT_PATH`（例如掛載 Google Cloud Storage FUSE 卷或 Docker Volume）時，才啟用檔案持久化並加上 Write-Ahead Queue 防損毀機制。

```typescript
// ✅ 建議在 server.ts 實作可插拔儲存層與寫入佇列 (防止並發寫檔損毀)
let writeQueuePromise = Promise.resolve();

function saveServerDbSafe(dbData: ServerDbData): Promise<void> {
  writeQueuePromise = writeQueuePromise.then(async () => {
    try {
      const normalized = ensureServerDbStructure(dbData);
      normalized.lastUpdated = new Date().toISOString();
      const tmp = `${DB_FILE}.tmp.${process.pid}.${Date.now()}`;
      await fs.promises.writeFile(tmp, JSON.stringify(normalized, null, 2), 'utf-8');
      await fs.promises.rename(tmp, DB_FILE);
    } catch (err) {
      console.error('Failed to persist server db to disk:', err);
    }
  });
  return writeQueuePromise;
}
```

### 2. 使用 Firestore `runTransaction` 實現真正跨門市原子扣庫

目前 `src/services/api.ts` 的 `createSale` 與 `openBookAtCounter` 是在瀏覽器記憶體算出剩餘庫存後，直接覆寫雲端文檔。正式上線必須改用 Firestore 原生 **`runTransaction`**，即使沒有 `server.ts` 後端，也能在純前端 + Firebase 環境下保證 100% 跨店並發安全：

```typescript
// ✅ 在 src/services/cloudSync.ts 新增 Firestore 原生原子交易扣庫
import { runTransaction, doc, collection } from 'firebase/firestore';
import { db } from './firebase';

export async function executeFirestoreSaleTransaction(params: {
  storeId: StoreId;
  saleRecord: ScratchSale;
  inventoryTxs: InventoryTransaction[];
  deductions: Array<{
    productId: string;
    booksDelta: number;       // 負數代表扣減
    ticketsDelta: number;     // 負數代表扣減，拆本時可正可負
    openedBooksIncrement: number;
  }>;
}): Promise<{ ok: boolean; error?: string }> {
  try {
    await runTransaction(db, async (transaction) => {
      // 1. 先讀取所有涉及的商品文檔 (Firestore 規定 Read 必須在 Write 之前)
      const prodRefs = params.deductions.map(d => doc(db, 'scratch_products_v1', d.productId));
      const prodSnaps = await Promise.all(prodRefs.map(ref => transaction.get(ref)));

      // 2. 驗證各商品於該門市的即時庫存是否充足
      const updates: Array<{ ref: any; data: any }> = [];
      for (let i = 0; i < params.deductions.length; i++) {
        const ded = params.deductions[i];
        const snap = prodSnaps[i];
        if (!snap.exists()) {
          throw new Error(`商品不存在: ${ded.productId}`);
        }
        const prodData = snap.data() as ScratchProduct;
        const stockKey = params.storeId === 'HQ' ? 'stockHQ' 
          : params.storeId === 'BRANCH_A' ? 'stockBranchA'
          : params.storeId === 'BRANCH_B' ? 'stockBranchB' : 'stockBranchC';

        const currentStock = prodData[stockKey] || { books: 0, looseTickets: 0 };
        const nextBooks = currentStock.books + ded.booksDelta;
        const nextTickets = currentStock.looseTickets + ded.ticketsDelta;

        if (nextBooks < 0 || nextTickets < 0) {
          throw new Error(`【雲端並發攔截】[${prodData.name}] 庫存已被其他收銀台扣減，現餘 ${currentStock.books} 本 / ${currentStock.looseTickets} 張`);
        }

        updates.push({
          ref: prodRefs[i],
          data: {
            [stockKey]: { books: nextBooks, looseTickets: nextTickets },
            openedBooksCount: (prodData.openedBooksCount || 0) + ded.openedBooksIncrement,
            updatedAt: new Date().toISOString()
          }
        });
      }

      // 3. 執行原子寫入：更新商品庫存 + 寫入銷售單 + 寫入不可竄改庫存流水帳
      for (const u of updates) {
        transaction.update(u.ref, u.data);
      }
      const saleRef = doc(db, 'scratch_sales_v1', params.saleRecord.id);
      transaction.set(saleRef, params.saleRecord);

      for (const tx of params.inventoryTxs) {
        const txRef = doc(db, 'scratch_inventory_tx_v1', tx.id);
        transaction.set(txRef, tx);
      }
    });
    return { ok: true };
  } catch (err: any) {
    return { ok: false, error: err?.message || '雲端交易失敗' };
  }
}
```

### 3. 開啟 Firestore IndexedDB 離線持久化與多視窗同步

在 `src/services/firebase.ts` 中，目前僅設定了 `experimentalAutoDetectLongPolling: true`。正式上線於門市時，應啟用 **IndexedDB 離線快取與多分頁同步 (`persistentLocalCache` + `persistentMultipleTabManager`)**。如此一來：
* 門市主收銀畫面與「客顯雙螢幕視窗」可共用同一個 IndexedDB 快取池，大幅降低 50% 以上的 Firestore 讀取配額消耗。
* 即使門市網路瞬斷，所有查詢與結帳仍可直接讀寫本地 IndexedDB，待網路恢復後由 Firebase SDK 自動在背景重送，徹底擺脫 `localStorage` 5MB 容量上限。

```typescript
// ✅ 修改 src/services/firebase.ts：啟用多視窗 IndexedDB 持久化快取
import { initializeApp, getApps, getApp } from 'firebase/app';
import { 
  initializeFirestore, 
  persistentLocalCache, 
  persistentMultipleTabManager,
  setLogLevel 
} from 'firebase/firestore';
import { firebaseConfig } from './firebaseConfig';

const app = getApps().length === 0 ? initializeApp(firebaseConfig) : getApp();

export const db = initializeFirestore(
  app,
  {
    experimentalAutoDetectLongPolling: true,
    localCache: persistentLocalCache({
      tabManager: persistentMultipleTabManager()
    })
  },
  firebaseConfig.firestoreDatabaseId || '(default)'
);

export default app;
```

---

## 三、台灣彩券刮刮樂「實務營運與硬體防呆」系統強化設計

為了讓系統在彩券行春節旺季、高強度連刷情境下穩定運作，建議在 AI Studio 中強化以下四大核心業務機制：

### 1. 「本號級別 (Book-Level)」精準追蹤與指定拆本機制
* **現況問題**：目前系統僅統計某款刮刮樂「總共有幾本 (`books: number`)、幾張散張 (`looseTickets: number`)」。但台彩實務上，每本刮刮樂都有唯一的 **6 碼本號（如 `019188`）**。若門市進了 10 本「2,000萬超級紅包」，店員在櫃台拆開其中一本時，系統目前只把 `books - 1`、`looseTickets + 19`，卻沒有記錄「究竟是哪一個本號被拆開來賣了」，導致打烊盤點時無法核對櫃台展示架上的散張屬於哪一本。
* **強化設計**：
  * 在 `ScratchProduct` 或獨立集合中維護 `activeBookInventory: Record<StoreId, ScannedBookDetail[]>`。
  * 當店員於 POS 刷入某張散張（如 `019188-086`）時，若本號 `019188` 尚在「未拆封整本庫存」中，系統自動將 `019188` 狀態改為 `OPENED_AT_COUNTER`（櫃台已拆封熱賣中），並自動將該本剩餘的 18 張票號納入散張追蹤清單，實現**「刷任一張自動定位整本並拆本」**的零誤差防呆。

### 2. 刮刮樂「中獎兌獎墊付金 (Prize Redemption)」與交班現金流整合
* **現況問題**：彩券行櫃台除了「賣出刮刮樂收現」外，每天有大量顧客拿中獎刮刮樂回櫃台「兌獎領現」或「中獎金直接換購新刮刮樂」。目前 `ShiftHandoverReport`（交班日結報表）只計算了 `cashSales`（銷售現金收入），漏掉了「櫃台兌獎支出現金」，這會導致門市每天交班點鈔時帳面現金永遠大於抽屜實際現金（出現假性短少）。
* **強化設計**：
  * 在 `SalesOrdersView.tsx` 與 `ShiftHandoverReport` 新增 **「兌獎墊付登記 / 換購折抵 (`redemptionPayoutAmount`)」** 欄位。
  * 交班應有抽屜現金公式升級為：
    $$\text{應有抽屜現金} = \text{期初找零金} + \text{現金銷售總額} - \text{櫃台兌獎墊付總額}$$

### 3. 合創 FT-6800 條碼槍「中英輸入法防呆」與前端毫秒級硬體冪等鎖
* **現況問題**：在台灣 Windows POS 收銀機上，收銀員常不小心開到「微軟注音輸入法 (ㄅㄆㄇ)」或「全形字元」。由於 FT-6800 是透過 USB HID 鍵盤模擬輸入，當處於注音輸入法時，條碼 `019188-086` 會變成亂碼或注音符號（如 `ㄢˉㄑㄧˊ...`）。
* **強化設計**：
  * 在 `src/utils/webSerial.ts` 的全域 `keydown` 監聽器中，改為攔截實體按鍵代碼 **`event.code`**（例如 `Digit0` ~ `Digit9`、`Numpad0` ~ `Numpad9`、`Minus`），而非只依賴受輸入法影響的 `event.key`。即使店員開著注音輸入法，系統也能 100% 還原出純數字條碼！
  * 將 `workstation + barcode` 的 1,500ms 防重刷冪等鎖同時下放至前端記憶體與 `BroadcastChannel`（跨視窗共享），不需等待 Cloud Run `/api/scan/datamatrix` 網路往返即可在 **0.1 毫秒內** 攔截連刷重碼。

### 4. PWA (Progressive Web App) 離線安裝與多環境自適應部署
* **強化設計**：
  * 新增 `public/manifest.json` 與 Service Worker 快取策略，讓門市電腦可透過 Chrome「安裝應用程式」將系統變成獨立桌面 POS 視窗（隱藏瀏覽器網址列、支援全螢幕 Kiosk 模式）。
  * 新增環境變數自適應設定 (`VITE_DEPLOY_MODE=cloud_run | firebase_static | docker_standalone`)，自動偵測後端 `/api/health` 是否存在；若部署於純靜態空間（如 Firebase Hosting / Vercel），自動平滑切換為純 Firestore + Gemini 前端 SDK 運作，不會產生任何 404 報錯。

---

## 四、AI Studio 專屬「分階段貼入執行」提示詞 (Copy-Paste Prompts)

請在 **Google AI Studio** 的對話框中，依序複製貼上以下 4 個階段的提示詞，即可讓 AI Studio 自動幫您完成上述所有上線強化與跨環境改造：

---

### 【階段 1 提示詞】解除 Cloud Run 綁定、啟用 IndexedDB 持久化與跨平台自適應架構

> **請複製以下內容貼給 AI Studio：**
> 
> 請幫我升級系統的雲端與資料儲存架構，解除目前「只能依賴 Cloud Run 本地暫態檔案運行」的限制，使其可正式商業上線並支援多平台部署：
> 1. 修改 `src/services/firebase.ts`：引入並啟用 Firestore 的 `persistentLocalCache` 與 `persistentMultipleTabManager`，讓所有門市資料與雙螢幕客顯支援瀏覽器 IndexedDB 本地持久化快取，解決 `localStorage` 5MB 容量上限與離線讀寫問題。
> 2. 修改 `src/services/cloudSync.ts`：
>    - 新增後端可用性自動探測機制 (`checkBackendServerAvailable`)。當部署於無 Express 後端的純靜態環境（如 Firebase Hosting / Vercel）或後端未回應時，自動將同步引擎切換為「100% Firestore 原生模式」，不拋出 `/api/sync/*` 連線錯誤。
>    - 新增 `executeFirestoreSaleTransaction` 函式，使用 Firestore `runTransaction` 實作跨門市商品庫存的原子讀取、防負數檢查與扣減，徹底杜絕多店同時結帳的 Lost Update 覆蓋問題。
> 3. 修改 `server.ts`：將 `saveServerDb` 改為非同步 Promise 寫入佇列 (`saveServerDbSafe`)，防止高並發請求同時執行 `fs.writeFileSync` 造成 JSON 檔案損毀，並支援透過環境變數 `DATA_DIR` 指定持久化掛載路徑。

---

### 【階段 2 提示詞】合創 FT-6800 條碼槍「注音輸入法防呆」與本號級別 (Book-Level) 追蹤

> **請複製以下內容貼給 AI Studio：**
> 
> 請幫我強化 `src/utils/webSerial.ts`、`src/utils/scratchBarcodeRules.ts` 與 `src/services/api.ts` 的硬體掃描防呆與刮刮樂本號追蹤邏輯：
> 1. **注音輸入法 (IME) 亂碼自動還原**：在 `src/utils/webSerial.ts` 的全域鍵盤掃描監聽器中，當偵測到高速輸入（字元間隔 < 50ms）時，優先根據 `KeyboardEvent.code`（如 `Digit0`~`Digit9`、`Numpad0`~`Numpad9`、`Minus`）將按鍵映射回標準 ASCII 數字與連字號，解決門市收銀機誤開中文注音輸入法導致刷出亂碼的問題。
> 2. **前端 + 跨視窗毫秒級防重刷鎖**：在 `webSerial.ts` 中內建 1500ms 的 `workstation + canonicalBarcode` 記憶體冪等鎖，不需等待 `/api/scan/datamatrix` 網路回應即可在本地端第一時間攔截重複刷碼，並透過 `BroadcastChannel` 同步鎖定狀態。
> 3. **刮刮樂 6 碼本號級別追蹤**：在掃描散張條碼（如 `019188-086`）進行銷售或拆本時，自動檢索入庫紀錄中的 `scannedBookSerials`（本號 `019188`），並在銷售明細與庫存異動流水中明確標註所屬 6 碼本號，方便打烊盤點核對。

---

### 【階段 3 提示詞】POS 收銀「中獎兌獎墊付 / 換購折抵」與交班日結帳務完善

> **請複製以下內容貼給 AI Studio：**
> 
> 請針對台灣彩券行實務營運需求，完善 `src/types/index.ts`、`src/services/api.ts` 與 `src/components/SalesOrdersView.tsx` 的櫃台結帳與交班日結功能：
> 1. **支援中獎彩券換購折抵與兌獎墊付**：
>    - 在 POS 結帳介面新增「顧客中獎兌獎折抵金額 (`prizeRedemptionAmount`)」快捷輸入欄（支援輸入顧客拿中獎彩券來換購新刮刮樂的折抵金額）。
>    - 應收顧客現金自動計算為：`銷售總額 - 中獎折抵金額`（若中獎金額大於購買金額，則顯示「應退還顧客中獎差額」）。
> 2. **交班日結報表 (`ShiftHandoverReport`) 公式升級**：
>    - 在每日交班對帳預覽與報表中，新增「本日櫃台兌獎墊付總額 (`totalPrizeRedemptionPayout`)」統計欄位。
>    - 將「抽屜應有現金 (`expectedDrawerCash`)」計算公式更新為：`期初找零準備金 + 現金銷售淨額 - 櫃台兌獎墊付總額`，確保門市打烊點鈔與實際抽屜現金完全吻合。
> 3. **全面移除阻塞式 `alert()`**：將 `SalesOrdersView.tsx` 中所有的 `window.alert()` 替換為右上角/頂部非阻塞式高對比狀態通知橫幅 (Toast Banner) 與音效提示，確保店員連續高速刷碼時畫面絕不卡頓。

---

### 【階段 4 提示詞】安全加固、PWA 桌面安裝模式與部署設定檔生成

> **請複製以下內容貼給 AI Studio：**
> 
> 請為系統進行最後的上線前安全加固與桌面化封裝：
> 1. **安全清理**：移除 `src/services/auth.ts` 中所有測試用硬編碼後門密碼（`admin12345678`、`branch123456`）與個人測試信箱，並將 `src/utils/scratchData.ts` 的密碼雜湊提升為標準雜湊演算法。
> 2. **Firestore 安全規則升級**：更新 `firestore.rules`，將所有 `allow read: if true;` 改為驗證登入狀態或檢驗合規的門市查詢結構，防止未授權外部爬蟲直接傾印整庫銷售資料。
> 3. **支援門市 POS 桌面安裝 (PWA)**：在 `index.html` 與 `public/` 目錄配置標準 Web App Manifest，設定名稱為「台灣彩券刮刮樂雲端 POS 系統」、顯示模式為 `standalone`，讓門市電腦可將網頁安裝為獨立全螢幕收銀程式。

---

## 五、系統正式上線檢核表 (Go-Live Checklist)

在 AI Studio 執行完上述四個階段的優化後，您可以依照下表進行最終驗收：

| 驗收面向 | 檢核項目 | 預期達標狀態 |
| :--- | :--- | :--- |
| **多平台部署能力** | 關閉 Express 後端或部署至靜態空間 | 系統自動以 Firestore + IndexedDB 運作，無 404/500 報錯 |
| **多店並發安全** | 兩台設備同時對同款剩餘 1 本的刮刮樂結帳 | `runTransaction` 成功攔截第 2 台設備並提示庫存不足 |
| **硬體掃描防呆** | 開啟中文注音輸入法並用 FT-6800 刷入條碼 | 自動透過 `event.code` 還原為純數字標準票號（如 `019188-086`） |
| **高速連刷體驗** | 1 秒內連續刷入 3 張不同刮刮樂 | 無任何 `alert()` 彈窗阻斷，全部即時入帳並同步至客顯螢幕 |
| **交班現金核對** | 發生現金銷售 $5,000、中獎兌獎墊付 $2,000 | 交班報表正確顯示抽屜應增加 $3,000，帳實完全相符 |
