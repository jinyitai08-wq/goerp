# 同步修補 R4｜工程試用版

適用原始 ZIP 的 SHA-256 為 d2da8dcceb692a9ff8e2fa57977778bfbcb336567efb2f631e85019feedf9880。這是局部修補，原系統、資料及相依套件不在此包。先備份原始碼與終端未同步資料。請在獨立測試分支操作，勿直接覆蓋營業中的收銀機。

## 套用

將 sync-r4.patch 複製到與 package.json 相同目錄。使用 Git 在專案根目錄依次執行。若檢查失敗，先比對版本及既有修改。

```sh
git apply --check sync-r4.patch
git apply sync-r4.patch
npm run lint
npm run build
npm test -- src/__tests__/sync-receipt-queue.test.ts
npm test
npm run test:load
```

以上假設已依專案鎖檔安裝相依套件。原版 244 項，套用後 252 項。預期新增 8 項通過。完整測試和負載測試必須在可啟動本機 HTTP 監聽的測試環境執行。測試用的 localStorage 與 HTTP 回應是模擬資料。

原版檔案 SHA-256

- src/services/cloudSync.ts　04f5e0fb87ea1431c7382bc5b53aea7cde3c76415cb95fe371c13a861a935d9e
- src/services/api.ts　ad079ff5781f9d1a0d846000303314807f046baf0bbd97ed304252ad17b17d2a

## 範圍

取消前 200 筆截斷，提示本機寫入失敗，檢查首次與重送的 HTTP 回條，調整 POS 稽核摘要，新增 8 項測試。仍沿用 localStorage，未處理跨分頁併發、硬碟容量、歷史資料復原或後端授權。請配合複驗報告完成其餘工作。

## 還原

尚未有後續修改時，可先執行 `git apply --reverse --check sync-r4.patch`，成功後執行 `git apply --reverse sync-r4.patch`。這只還原原始碼。若已產生 200 筆以上待傳或衝突資料，勿直接用舊版重開終端，應先備份佇列並逐筆確認。保留未結交易及原操作 ID。
