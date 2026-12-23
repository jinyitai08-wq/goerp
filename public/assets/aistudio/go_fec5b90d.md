# 刮刮樂雲端進銷存系統：Go（Golang）後端改寫架構藍圖

本文件針對 `cloudinventory.ai.studio`（台灣彩券刮刮樂進銷存與 POS 系統），規劃如何採用 **「前端保留 React（AI Studio 迭代）＋ 核心後端改寫為 Go（部署於 Cloud Run `asia-east1`）」** 的混合架構，以最低的開發成本達成 **POS 結帳與掃描入庫 < 500ms**、低冷啟動與高帳務一致性。

---

## 一、改寫範圍評估：哪些該用 Go？哪些保留？

不要把整個專案全部重寫，應把 Go 的效能優勢集中在 **「高併發讀寫、帳務原子性、極速冷啟動」** 的核心 API 層。

### ✅ 強烈建議用 Go 改寫的 5 大核心模組

| 模組名稱 | 改寫為 Go 的核心效益 | 關鍵技術實作 |
| :--- | :--- | :--- |
| **1. POS 結帳與原子扣庫引擎** | 確保高併發結帳不超賣、不重複扣款，單次請求壓在 `80–150ms` 內 | 資料庫 Transaction + `Idempotency-Key` 冪等防呆檢查 |
| **2. 條碼批次入庫服務** | 一次處理 30–50 本刮刮樂入庫，利用 Go 強大的並發與低記憶體開銷瞬間完成 | Batch Write（批次寫入）+ 條碼格式預驗證 |
| **3. 主檔快取與增量同步 API** | 讓前端開班時秒速拉取全品項主檔（期別、面額、每本張數），大幅降低資料庫讀取費 | Go 記憶體快取（`sync.Map` / `ristretto`）+ `ETag` / 時間戳增量同步 |
| **4. 營收報表與庫存對帳彙總** | 取代 Node.js 單執行緒容易卡頓的統計計算，大量銷貨單彙總不阻塞 POS 結帳請求 | Goroutines 平行聚合查詢 + 預計算日報表 |
| **5. API 閘道與權限驗證層** | 解決 Cloud Run 冷啟動痛點（Go 啟動僅需 `200–400ms`），且記憶體佔用極低 | 輕量 JWT / Session Middleware + 請求耗時監控 |

### ❌ 建議保留原狀（不需用 Go 改寫）的模組

* **前端介面（React + Vite + Tailwind）：** 繼續保留 TypeScript/React，方便你隨時在 AI Studio 快速調整 UI 畫面與 POS 操作排版，並負責前端的「本地 `Map` 快取」與「硬體條碼槍監聽」。
* **AI 輔助分析功能（Gemini API）：** 若系統有 AI 報表解讀或非同步辨識功能，必須與 POS 核心交易路徑完全隔離；可由 Go 非同步呼叫官方 `google.golang.org/genai` SDK，或保留在獨立的輕量服務中。

---

## 二、目標系統架構圖（Cloud Run `asia-east1`）

```text
[門市終端設備：PC / 平板 + 硬體條碼槍]
       │
       ▼ (0 ms 網路等待：本地 Map 查商品 + IndexedDB 暫存)
┌──────────────────────────────────────────────────────────┐
│  前端 SPA (React + Vite)                                 │
│  - 條碼槍監聽 (< 20ms) & Web Audio 提示音                 │
│  - 本地待入庫清單 / POS 購物車 (Optimistic UI)            │
└──────────────────────────┬───────────────────────────────┘
                           │ HTTPS (僅在「確認入庫」與「結帳」發送單次請求)
                           ▼
┌──────────────────────────────────────────────────────────┐
│  Google Cloud Run (asia-east1 台灣區)                    │
│  [Go Core API Server] (單一執行檔 ~15MB, min-instances=1)│
│  ├── /api/v1/sync/products  (主檔記憶體快取 / 增量同步)   │
│  ├── /api/v1/inventory/batch(批次條碼入庫引擎)            │
│  ├── /api/v1/pos/checkout   (原子交易結帳 + 冪等鎖)       │
│  ├── /api/v1/reports/*      (Goroutine 併發報表彙總)      │
│  └── /healthz               (極速健康檢查)                │
└──────────────┬───────────────────────────┬───────────────┘
               │ (同區內網低延遲 < 10ms)    │ (非同步背景呼叫)
               ▼                           ▼
┌──────────────────────────────┐  ┌────────────────────────┐
│ 資料庫 (必須同在 asia-east1) │  │ Gemini API (非同步)     │
│ Firestore 或 Cloud SQL (PG)  │  │ 僅用於後台智慧分析      │
└──────────────────────────────┘  └────────────────────────┘
```

---

## 三、Go 後端推薦技術選型（GCP 最佳實踐）

針對 Cloud Run 與進銷存場景，建議選擇輕量、零魔法、維護性高的標準技術棧：

* **Go 版本：** Go `1.23+`
* **HTTP 路由框架：** `chi` 或 `gin`（效能極高、Middleware 生態完整；若追求極簡也可用 Go 1.22+ 原生 `net/http`）
* **資料庫驅動（依你現有資料庫二選一）：**
  * **若用 Firestore：** 官方 `cloud.google.com/go/firestore`（gRPC 長連線，效能極佳）
  * **若用 Cloud SQL (PostgreSQL)：** `jackc/pgx/v5` + `pgxpool`（Go 生態最快的 PG 連線池）
* **容器打包：** Multi-stage `Dockerfile` 搭配 `gcr.io/distroless/static-debian12`，最終映像檔僅約 **15–20MB**，大幅縮短 Cloud Run 拉取與冷啟動時間。

---

## 四、建議專案目錄結構（Clean & Modular）

```text
cloudinventory-go-api/
├── cmd/
│   └── server/
│       └── main.go              # 程式進入點、DB 連線池初始化、Graceful Shutdown
├── internal/
│   ├── config/                  # 環境變數讀取 (PORT, DB_URL, JWT_SECRET)
│   ├── middleware/              # CORS、JWT 認證、API 耗時紀錄 (X-Response-Time)
│   ├── sync/                    # 商品/刮刮樂期別主檔快取與增量同步
│   ├── inventory/               # 條碼解析、批次入庫 (Batch Write)
│   ├── pos/                     # POS 結帳、原子扣庫 (Transaction)、冪等檢查
│   └── report/                  # 每日對帳、交班報表彙總
├── Dockerfile                   # Multi-stage 精簡打包
└── go.mod
```

---

## 五、核心模組設計重點（達成 < 500ms 關鍵）

### 1. POS 結帳防重複扣款（Idempotency）
前端按下結帳時在 Header 帶入 `Idempotency-Key: <UUID>`。Go 後端在 Transaction 開始時先檢查該 Key 是否已存在：
* **若已存在：** 直接回傳上次的結帳成功結果（不重複扣庫存）。
* **若不存在：** 在同一個 Transaction 內「寫入 Key → 扣除各期別庫存 → 建立銷貨單」，一次 Commit 完成。

### 2. 連線池全域復用（Connection Pooling）
在 `main.go` 啟動時就初始化 Firestore Client 或 PostgreSQL `pgxpool` 並注入到各個 Handler 中，**絕對不可在每次 HTTP Request 內重新建立資料庫連線**。

### 3. 精簡 Multi-stage Dockerfile 範例
```dockerfile
# Build stage
FROM golang:1.23-alpine AS builder
WORKDIR /app
COPY go.mod go.sum ./
RUN go mod download
COPY . .
RUN CGO_ENABLED=0 GOOS=linux go build -ldflags="-s -w" -o /server ./cmd/server

# Run stage (極小體積，極速冷啟動)
FROM gcr.io/distroless/static-debian12
COPY --from=builder /server /server
EXPOSE 8080
ENTRYPOINT ["/server"]
```

---

## 六、漸進式遷移計劃（絞殺者模式 Strangler Fig）

不需要一次停機大改，建議分 4 個階段平順切換：

1. **階段一：建立 Go 骨架並部署至 `asia-east1`（第 1–2 天）**
   * 建立專案、`GET /healthz` 與資料庫連線，部署至 Cloud Run `asia-east1`（設定 `--min-instances=1 --cpu-boost`）。
2. **階段二：遷移「商品主檔同步」讀取 API（第 3–4 天）**
   * 用 Go 實作 `/api/v1/sync/products` 並加上記憶體快取，讓前端登入改由 Go 取得主檔，驗證延遲是否降至 `< 50ms`。
3. **階段三：遷移「批次入庫」與「POS 結帳」核心寫入 API（第 5–7 天）**
   * 用 Go 完成 Transaction 扣庫與批次入庫，與現有系統並行測試帳務數字 100% 一致後，將前端寫入端點切換至 Go API。
4. **階段四：遷移報表與舊服務下線（第 8–10 天）**
   * 將耗時的交班與月結報表移至 Go，確認穩定運行一週後，關閉舊的美國區後端服務。