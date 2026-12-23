export type UserRole = 'admin' | 'hq_admin' | 'hq_warehouse' | 'branch_a_manager' | 'branch_b_manager' | 'branch_c_manager' | 'hq_finance' | 'branch_staff' | 'staff' | 'clerk';

export interface UserPermissions {
  canConfigureBackend: boolean; // 是否可進入後端設定 (變更彩券名稱/金額/條碼主檔)
  canCreatePO: boolean; // 是否可向台彩下採購單
  canReceivePO: boolean; // 是否可掃描驗收入庫
  canDispatchTransfer: boolean; // 是否可發起總店調撥配發
  canReceiveTransfer: boolean; // 是否可簽收調撥
  canPOSSale: boolean; // 是否可進行門市收銀
  canStocktake: boolean; // 是否可盤點
  canManageAccounts: boolean; // 是否可管理所有人員帳號與權限調整
  canViewReports: boolean; // 是否可檢視與匯出日/月/年報表
  canDeleteRecords: boolean; // 是否可刪除與作廢單據
  canViewCostAndProfit?: boolean; // 是否可檢視進貨批售成本與總毛利 (店員強制關閉)
}

export interface UserAccount {
  id: string;
  username: string;
  name: string;
  title: string;
  role: UserRole;
  storeId: StoreId;
  storeName: string;
  avatarColor: string;
  phone: string;
  email: string;
  password?: string; // 僅供向下相容，正式環境改用雜湊驗證
  passwordHash?: string; // SHA-256 雜湊憑證 (杜絕明文密碼暴露)
  passwordUpdatedAt?: string;
  mustChangePassword?: boolean; // 是否為預設密碼，提醒使用者變更密碼
  lastLogin: string;
  permissions: UserPermissions;
  permissionsPolicyVersion?: number;
  isActive?: boolean; // 帳號啟用狀態（停用時立即拒絕操作與雲端同步）
}

export interface HqCustomConfig {
  defaultAdminEmail: string; // 固定預設系統管理帳號 'admin@jyt-aiems.com'
  hqCustomEmail: string;     // 總店自用自備 Email (由 admin 自行設定)
  defaultAdminPassword?: string;
  defaultAdminPasswordHash?: string;
  authMigratedV5?: boolean;  // 雲端同步之帳號密碼初始化旗標，避免新瀏覽器重設雲端密碼
  updatedAt?: string;
  updatedBy?: string;
}

export type StoreId = 'HQ' | 'BRANCH_A' | 'BRANCH_B' | 'BRANCH_C';

export interface Store {
  id: StoreId;
  name: string;
  shortName: string;
  code: string;
  type: 'headquarters' | 'branch';
  address: string;
  phone: string;
  manager: string;
  color: string;
}

export type TicketDenomination = 100 | 200 | 300 | 500 | 1000 | 2000;

export interface ScratchProduct {
  id: string;
  gameNo: string; // 期別，如 0824, 0825
  name: string; // 名稱，如「2,000萬超級紅包」
  denomination: TicketDenomination; // 單張面額: 100, 200, 300, 500, 1000, 2000
  ticketsPerBook: number; // 每本張數: 2000元19張, 1000元25張, 500元50張, 300/200/100元100張
  bookPrice: number; // 整本面額總值 = denomination * ticketsPerBook
  commissionRate: number; // 佣金率 (預設 0.10 即 10%)
  costPerBook: number; // 批售成本 = bookPrice * (1 - commissionRate)
  commissionProfitPerBook?: number; // 每本佣金利潤 = bookPrice - costPerBook
  barcode: string; // 整本預設條碼 (EAN-13 / Code128)
  barcodePrefix: string; // 期別前綴 (如 4710824)
  qrFormat: string; // 2D QR 格式定義
  winRate: number; // 中獎率 (如 69.33%)
  topPrize: string; // 頭獎 (如 2,000 萬元)
  topPrizeCount: number; // 頭獎個數
  status: 'active' | 'discontinued' | 'upcoming';
  publishDate: string;
  redemptionEndDate: string;
  explicitRedemptionEndDate?: boolean; // 是否由管理員/設定明確指定截止日（區分舊版自動預設值以防誤鎖現役期別）
  // 多店各在庫存記錄 (以本為單位，亦記錄拆零散張)
  stockHQ: { books: number; looseTickets: number }; // 總店庫存
  stockBranchA: { books: number; looseTickets: number }; // 朝富店庫存 (ma-c1)
  stockBranchB: { books: number; looseTickets: number }; // 溪南店庫存 (ma-w)
  stockBranchC: { books: number; looseTickets: number }; // 彰化店庫存 (ma-ch)
  inTransitBranchA: number; // 總店調撥至朝富店在途本數
  inTransitBranchB: number; // 總店調撥至溪南店在途本數
  inTransitBranchC: number; // 總店調撥至彰化店在途本數
  currentStock?: number; // 全門市即時總在席張數 (由資料庫 increment 原子加減維護，免重算歷史帳本)
  openedBooksCount?: number; // 累計拆本開賣本數
  activeBookInventory?: Partial<Record<StoreId, ScannedBookDetail[]>>; // 各門市 6 碼本號級別 (Book-Level) 在庫與櫃台拆封狀態清冊
  // 一般零售商品分類與兌獎手續費率 (UAT 1.1 & 2.3)
  category?: 'lottery' | 'general_merchandise';
  redemptionFeeRate?: number; // 兌獎手續費率 (例如 0.005 即 0.5% 或固定補貼)
  safetyStockBooks: number; // 安全庫存本數 (總部)
  primaryBin: string; // 總部庫房儲位
  updatedAt: string;
}

// 刮刮樂每本張數明細與條碼記錄
export interface ScannedBookDetail {
  bookSerial: string; // 6碼本號 (例如 019188)
  rawBarcode?: string; // 原始刷入條碼
  startTicket: string; // 第一張條碼，如 019188-001
  endTicket: string; // 最後一張條碼，如 019188-100
  ticketCount: number; // 該面額對應張數 (19, 25, 50, 100)
  remainingTickets?: number; // 該本剩餘散張數
  shiftCheckpointTicketNo?: number; // 上一班交班結存起始張號 (供下一班首尾張號盤點法比對)
  numberingBase?: 0 | 1; // 0 代表 000~099，1 代表 001~100
  status?: 'SEALED' | 'OPENED_AT_COUNTER' | 'SOLD_OUT' | 'IN_TRANSIT' | 'RETURNED_DISCONTINUED' | 'RETURNED_TO_BANK' | 'VOIDED'; // 整本未拆封 | 櫃台已拆本零售中 | 已售罄 | 調撥在途 | 下市退回 | 未拆封退回銀行 | 作廢
  ticketBarcodes: string[]; // 整本全部單張條碼
  scannedAt: string;
  scannedBy: string; // 驗收人員 (admin)
}

// 刮刮樂批售採購進貨單 (總店向台彩批發進貨)
export interface PurchaseOrderItem {
  productId: string;
  gameNo: string;
  name: string;
  denomination: TicketDenomination;
  barcode: string;
  orderBooks: number; // 採購本數
  receivedBooks: number; // 實收本數 (透過條碼槍掃描驗收)
  bookPrice: number; // 每本面額
  unitCost: number; // 批售每本成本
  ticketsPerBook: number;
  totalValue: number; // 本面額總值
  scannedBookSerials: string[]; // 掃描入庫的本號清單 (如 0824-0001, 0824-0002)
  scannedBooks?: ScannedBookDetail[]; // 包含每本張數、起訖條碼與每張清單
}

export interface PurchaseOrder {
  id: string;
  poNumber: string;
  supplierName: string; // 台灣彩券股份有限公司 / 中國信託彩券部
  orderDate: string;
  expectedDate: string;
  status: 'draft' | 'approved' | 'receiving' | 'completed' | 'cancelled';
  totalBooks: number;
  totalCostAmount: number;
  totalFaceValue: number;
  targetStore: StoreId; // 支援總店或各分店各自採購進貨 (HQ / BRANCH_C / BRANCH_A / BRANCH_B)
  storeName?: string;
  items: PurchaseOrderItem[];
  notes?: string;
  receivedAt?: string;
  operatorRole?: string;
  operatorName?: string;
}

// 分店調貨進貨每本每張條碼驗收記錄
export interface TransferBookDetail {
  bookSerial: string;
  startTicket: string; // 出庫起始號
  endTicket: string; // 出庫結束號
  ticketCount: number; // 張數
  ticketBarcodes: string[]; // 出庫時包含的每一張條碼
  verifiedBarcodes: string[]; // 分店調貨進貨時重新掃描核對成功的條碼
  verifiedTickets?: string[]; // 已核驗的張號，如 ['001','002']，同一張只會有一筆
  isVerified: boolean; // 是否已全數核對完成變更為門市庫存
}

// 總店/門市調撥配發至分店單據
export interface StoreTransferItem {
  productId: string;
  gameNo: string;
  name: string;
  denomination: TicketDenomination;
  barcode: string;
  transferBooks: number; // 調撥本數
  receivedBooks: number; // 分店實收本數
  bookPrice: number;
  ticketsPerBook?: number;
  scannedSerials: string[];
  bookDetails?: TransferBookDetail[]; // 出貨每本之張數與條碼清單
}

export interface StoreTransfer {
  id: string;
  transferNo: string; // 如 TR-20260824-001
  sourceStore: StoreId; // 來源門市（總店或調出分店）
  targetStore: StoreId; // 目的門市（朝富店 / 溪南店 / 彰化店 / 總店）
  createdAt: string;
  transferDate?: string;
  dispatchedAt?: string; // 出庫確認時間
  receivedAt?: string; // 接收店簽收時間
  status: 'draft' | 'in_transit' | 'received' | 'cancelled'; // 草稿 -> 在途運送中 -> 接收店已點收確認
  totalBooks: number;
  totalFaceValue: number;
  items: StoreTransferItem[];
  dispatcher: string; // 調出確認人員
  dispatcherTitle?: string;
  receiver?: string; // 接收店點收人員
  notes?: string;
}

// 門市刮刮樂櫃台銷售紀錄 (Retail Sales at Stores)
export interface ScratchSaleItem {
  productId: string;
  gameNo: string;
  name: string;
  denomination: TicketDenomination;
  barcode: string;
  saleType: 'whole_book' | 'single_ticket' | 'general_item'; // 整本銷售、散張零售 或 一般商品
  qty: number; // 本數或張數
  unitPrice: number; // 單價 (本價或張面額)
  totalAmount: number;
  bookSerial?: string;
  ticketSerial?: string; // 單張完整序號 (例如 0824-000123-001 或 123456-005)
  ticketSerials?: string[]; // 連號區間快刷展開之全部單張完整序號清單
  bookDeductions?: { bookSerial: string; qty: number }[]; // 散張銷售實際扣到的本號與張數（沒刷票的張數不計入）
  rangeStartTicket?: string; // 連號區間起始張號 (例如 123456-011)
  rangeEndTicket?: string;   // 連號區間結束張號 (例如 123456-020)
  category?: 'lottery' | 'general_merchandise';
}

export interface ScratchSale {
  id: string;
  saleNo: string;
  clientTxId?: string;           // 斷網離線佇列與重試防重複扣庫冪等鍵
  idempotentReplay?: boolean;    // 是否為離線補傳冪等命中紀錄
  storeId: StoreId;
  saleDate: string;
  items: ScratchSaleItem[];
  subtotalAmount?: number;       // 折讓前原價小計
  discountAmount?: number;       // 單筆折讓/折扣金額
  totalAmount: number;           // 應收商品總額 (subtotalAmount - discountAmount)
  totalCommissionProfit: number; // 佣金利潤 (依各款刮刮樂實際批購折數計算)
  commissionEarned?: number;     // 向下相容佣金欄位
  customerType?: string;         // 顧客類型 (如 VIP / walk-in)
  paymentMethod: 'cash' | 'linepay' | 'taiwanpay' | 'credit_card';
  invoiceNumber?: string;
  cashier: string;
  workstationId?: string;        // POS 結帳機台代號 (如 WS-1024)
  prizeRedemptionAmount?: number; // 顧客中獎兌獎折抵/墊付金額 (例如中 $500 換購新彩券)
  redeemedTicketBarcodes?: string[]; // 本筆交易一併核銷之中獎彩券條碼清單
  netCashAmount?: number;         // 應收顧客現金淨額 (totalAmount - prizeRedemptionAmount，負數代表應退還顧客中獎差額)
  netReceivedAmount?: number;     // 應收顧客現金淨額 (向下相容欄位)
  cashReceived?: number;         // 實收現金 (例如 1000)
  changeAmount?: number;         // 找零金額 (例如 500)
  bookSerials?: string[];        // 本筆銷售涉及之 6 碼本號清單 (例如 ['019188'])
  ticketSerials?: string[];      // 本筆銷售涉及之單張序號清單
  status?: 'completed' | 'voided'; // 單據狀態：已完成 或 已作廢回沖
  voidedAt?: string;             // 作廢時間
  voidedBy?: string;             // 作廢經辦人員
  voidReason?: string;           // 作廢原因說明
  authorizedManager?: string;    // 二次授權覆核主管
  strictSealedCheck?: boolean;   // 是否強制檢核整本已拆封才可賣散張
  originalTotalAmount?: number;  // 修改金額前之原始銷售總額
  adjustedAt?: string;           // 金額修正時間
  adjustedBy?: string;           // 金額修正經辦主管
  adjustmentReason?: string;     // 金額修正原因說明
}

// 交班首尾張號盤點法輸入與跳號/短少稽核結果
export interface BookBoundaryStocktakeInput {
  barcode?: string; // 掃描檯面目前剩餘第一張（或最後一張）條碼，例如 880100-016
  scannedBarcode?: string;
  endBarcode?: string; // 區間張號自動檢查：結束張號條碼，例如 880100-100
  productId?: string;
  boundaryType?: 'FIRST_REMAINING' | 'LAST_REMAINING' | 'SOLD_OUT' | 'RANGE';
  previousStartTicketNo?: number; // 選填覆寫上一班起始張號 (預設自動讀取上一班紀錄或本頭 001 / 000)
}

export interface BookBoundaryStocktakeAuditItem {
  productId: string;
  gameNo: string;
  productName: string;
  denomination: number;
  bookSerial: string;
  ticketsPerBook: number;
  boundaryType: 'FIRST_REMAINING' | 'LAST_REMAINING' | 'SOLD_OUT' | 'RANGE';
  previousStartTicketNo: number;
  scannedTicketNo: number;
  scannedTicketCode: string;
  expectedSoldRange: string;
  expectedSoldCount: number;
  expectedSalesAmount: number;
  systemRecordedSoldCount: number;
  systemRecordedSalesAmount: number;
  missingTickets: string[];
  missingRanges: string[];
  shortageTicketsCount: number;
  shortageAmount: number;
  remainingTicketsCount: number;
  nextShiftStartTicketNo: number;
  hasAnomaly: boolean;
}

export interface ShiftTicketStocktakeAuditSummary {
  auditedBooksCount: number;
  totalExpectedSoldTickets: number;
  totalExpectedSalesAmount: number;
  totalSystemRecordedTickets: number;
  totalSystemRecordedAmount: number;
  totalShortageTickets: number;
  totalShortageAmount: number;
  hasAnyAnomaly: boolean;
  anomalyBooksCount: number;
  items: BookBoundaryStocktakeAuditItem[];
}

// 門市每日交班現金對帳與日結報表 (Shift Handover & Daily Settlement Report)
export interface ShiftHandoverReport {
  id: string;
  shiftNo: string;               // 交班單號 如 SH-20260824-001
  shiftDate: string;             // 交班日期 YYYY-MM-DD
  storeId: StoreId;
  storeName: string;
  cashierName: string;           // 交班收銀員
  openingCash: number;           // 期初零用金 (找零備用金)
  cashSalesTotal: number;        // 今日現金銷售總額
  digitalSalesTotal: number;     // 今日電子支付總額
  totalPrizeRedemptionPayout?: number; // 今日櫃台兌獎墊付總額
  voidedTotal: number;           // 今日作廢沖銷總額
  voidedCount: number;           // 今日作廢單數
  activeSalesCount: number;      // 今日有效交易筆數
  expectedDrawerCash: number;    // 應有錢櫃現金 (openingCash + cashSalesTotal - totalPrizeRedemptionPayout)
  actualCountedCash: number;     // 實點錢櫃現金
  cashVariance: number;          // 現金溢短差額 (actualCountedCash - expectedDrawerCash)
  variance?: number;             // 現金溢短差額 (相容欄位)
  varianceTolerance?: number;    // 容許差異閾值
  openedBooksToday: number;      // 今日拆本開賣本數
  totalBooksOnHand: number;      // 交班在席未拆封總本數
  totalLooseTicketsOnHand: number; // 交班在席櫃台總散張數
  ticketStocktakeAudit?: ShiftTicketStocktakeAuditSummary; // 首尾張號/區間張號盤點法與跳號短少警示紀錄
  missingRanges?: string[];      // 盤點缺失彩券區間清單
  authorizedManager?: string;    // 盤點不符時簽核放行之管理員
  status: 'matched' | 'over' | 'short'; // 帳實相符 / 現金溢收 / 現金短少
  notes?: string;
  createdAt: string;
}

// 進銷存異動記錄 (Inventory Transaction Log / Ledger)
export type InventoryTransactionType = 
  | 'PURCHASE_IN'    // 進: 採購入庫 (PO)
  | 'TRANSFER_OUT'   // 存: 總店調撥出庫 (TR)
  | 'TRANSFER_IN'    // 存: 分店調撥入庫 (TR)
  | 'SALE_OUT'       // 銷: 門市銷售出庫 (SAL)
  | 'SALE_VOID'      // 退: 銷售單據作廢紅字回沖 (VOID)
  | 'BOOK_OPEN'      // 拆: 櫃台拆本開賣登記 (OPEN)
  | 'STOCKTAKE_ADJ'  // 存: 盤差調整 (ADJ)
  | 'RETURN_OUT'     // 退: 退貨出庫
  | 'UNPACK';        // 拆: 整本拆封轉散張備售

export interface InventoryTransaction {
  id: string;
  timestamp: string; // ISO 8601
  type: InventoryTransactionType;
  docNo: string; // 單據編號 (如 PO-..., TR-..., SAL-..., ADJ-...)
  storeId: StoreId;
  storeName: string;
  productId: string;
  gameNo: string;
  productName: string;
  topPrize?: string;
  denomination: TicketDenomination;
  barcode: string;
  bookSerial?: string; // 6碼本號追蹤 (如 019188)
  qtyChangeBooks: number; // 本數變動 (+為增加, -為減少)
  qtyChangeTickets: number; // 散張變動
  balanceBooksAfter: number; // 異動後結存本數
  balanceTicketsAfter: number; // 異動後結存散張
  unitCost: number; // 批售成本
  unitPrice: number; // 銷售面額
  totalAmount: number; // 交易總金額
  operator: string; // 操作人員 / 收銀員
  notes?: string;
}

// 盤差調整單 (Stocktake Variance Adjustment Order)
export interface StockAdjustmentItem {
  productId: string;
  gameNo: string;
  productName: string;
  denomination: TicketDenomination;
  barcode: string;
  systemBooks: number;
  actualBooks: number;
  diffBooks: number; // 盤差本數 (actual - system)
  systemTickets: number;
  actualTickets: number;
  diffTickets: number;
  diffAmount: number; // 盤差金額 (diffBooks * bookPrice + diffTickets * denomination)
  notes?: string;
}

export interface StockAdjustment {
  id: string;
  adjNo: string; // 如 ADJ-20260824-001
  storeId: StoreId;
  storeName: string;
  createdAt: string;
  reason: 'STOCKTAKE_VARIANCE' | 'DAMAGED_SCRATCH' | 'DISPLAY_SAMPLE' | 'SYSTEM_RECONCILE' | 'OTHER';
  reasonText: string;
  operator: string;
  items: StockAdjustmentItem[];
  totalDiffBooks: number;
  totalDiffAmount: number;
  status: 'completed';
  notes?: string;
  authorizedManager?: string;
  missingRanges?: string[];
  scannedRangeSummary?: string;
}

export interface ScratchStocktakeSession {
  id: string;
  sessionNumber: string;
  storeId: StoreId;
  storeName?: string;
  createdAt: string;
  updatedAt?: string;
  operator?: string;
  notes?: string;
  status: 'in_progress' | 'completed';
  type: 'blind' | 'open';
  items: {
    productId: string;
    gameNo: string;
    name: string;
    denomination: TicketDenomination;
    ticketsPerBook?: number;
    barcode: string;
    systemBooks: number;
    actualBooks: number;
    systemLoose: number;
    actualLoose: number;
    varianceBooks: number;
    varianceLoose?: number;
    status: 'matched' | 'over' | 'short' | 'pending';
  }[];
}

export interface ScanLog {
  id: string;
  timestamp: number;
  barcode: string;
  parsedData?: {
    type: '1D_BARCODE' | '2D_QR' | 'GAME_SERIAL' | 'CUSTOM';
    gameNo?: string;
    bookNo?: string;
    denomination?: number;
    rawText: string;
  };
  type: 'success' | 'warning' | 'error' | 'duplicate_blocked';
  message: string;
  action: string;
  storeId?: StoreId;
}

export interface HardwareState {
  isSerialConnected: boolean;
  serialPortName: string | null;
  baudRate: number;
  isLocalAgentConnected: boolean;
  localAgentUrl: string;
  isGlobalScanEnabled: boolean;
  isImeFilterEnabled: boolean;
  isSoundEnabled: boolean;
  offlineQueueCount: number;
}

export interface OfflineScanRecord {
  id: string;
  timestamp: number | string;
  rawBarcode?: string;
  barcode: string;
  actionType: 'receive_po' | 'dispatch_transfer' | 'receive_transfer' | 'retail_sale' | 'stocktake' | 'pos' | 'lookup' | 'general';
  targetDocId?: string;
  storeId: StoreId;
  storeName?: string;
  qty: number;
  synced: boolean;
  status?: 'pending' | 'syncing' | 'synced' | 'failed';
  errorMessage?: string;
  retryCount?: number;
  operatorName?: string;
  operatorId?: string;
  clientTxId?: string;
  salePayload?: Partial<ScratchSale>;
  parsedInfo?: {
    gameNo?: string;
    productName?: string;
    denomination?: number;
    bookNo?: string;
    ticketNo?: string;
    format?: string;
    targetAction?: string;
  };
}

// 系統操作審計日誌 (Operation Audit Log - 5年保存政策)
export type LogModule = 
  | 'PURCHASE_PO'      // 採購入庫
  | 'TRANSFER_TR'      // 調撥配發/簽收
  | 'SALES_POS'        // 門市收銀
  | 'PRIZE_REDEMPTION' // 兌獎與派彩控制
  | 'PRODUCT_MASTER'   // 彩券主檔
  | 'BACKEND_CONFIG'   // 後端設定 (面額/條碼)
  | 'STOCKTAKE_ADJ'    // 盤點與盤差調整
  | 'FINANCE_RECON'    // 財務對帳與分潤結算
  | 'ACCOUNT_MGMT'     // 帳號與權限變更
  | 'SYSTEM_SECURITY'  // 資安與硬體設定
  | 'REPORT_EXPORT'    // 報表匯出
  | 'AUTH';            // 身分驗證與登入日誌

export type LogActionType = 
  | 'CREATE'          // 新增/建立
  | 'UPDATE'          // 修改/編輯
  | 'DELETE'          // 刪除/作廢
  | 'RECEIVE'         // 驗收入庫/簽收
  | 'DISPATCH'        // 調撥出庫
  | 'SALE'            // 銷售結帳
  | 'REDEEM'          // 中獎兌付核銷
  | 'DUAL_AUTH'       // 主管二次授權覆核
  | 'PRICE_CHANGE'    // 價格/佣金調整
  | 'CONFIG_CHANGE'   // 系統參數變更
  | 'PERMISSION_EDIT' // 權限修改
  | 'EXPORT'          // 匯出報表/資料
  | 'LOGIN'           // 使用者登入
  | 'LOGOUT'          // 使用者登出
  | 'PASSWORD_CHANGE';// 密碼變更

export type LogRiskLevel = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';

export interface OperationAuditLog {
  id: string;
  timestamp: string; // ISO 8601, e.g. "2026-08-31T16:45:22.000Z"
  dateFormatted: string; // "2026-08-31 16:45:22"
  userId: string;
  userName: string;
  userRole: UserRole;
  storeId: StoreId;
  storeName: string;
  module: LogModule;
  moduleText: string;
  actionType: LogActionType;
  actionTypeText: string;
  targetDocId?: string; // 如 PO-20260824-001, TR-..., SAL-...
  summary: string; // 簡要描述
  detailsBefore?: string; // 異動前摘要
  detailsAfter?: string; // 異動後摘要
  ipAddress: string;
  deviceInfo: string;
  riskLevel: LogRiskLevel;
  status: 'SUCCESS' | 'WARNING' | 'FAILED';
  retentionYears: number; // 預設 5
  expiresAt: string; // 5年後到期日
  hashChecksum?: string; // 防竄改校驗碼 (sha256:<64 碼>，舊紀錄為模擬雜湊、無法驗證)
  immutableHash?: string; // 不可竄改 SHA256 雜湊
  authorizedManager?: string; // 二次授權覆核主管
  authorizedByManagerId?: string;
  authorizedByManagerName?: string;
  immutable?: boolean; // 不可竄改標記
  workstationId?: string; // 操作工作站代號
  gameNo?: string; // 涉及商品期別（如 0824, 5172）
  reason?: string; // 操作原因說明
  syncStatus?: 'CONFIRMED' | 'PENDING_CONFIRMATION' | 'CONFLICT' | 'FAILED' | 'LOCAL_STORAGE_FAILED'; // 雲端同步確認狀態
  cloudConfirmedAt?: string | null; // 雲端正式確認時間（台北時間 UTC+8，未確認前為 null）
}

// 分店人員與管理者登入日誌 (Store & Staff Login Log - 5年保存政策)
export interface StoreLoginLog {
  id: string;
  timestamp: string;
  dateFormatted: string;
  userId: string;
  username: string;
  userName: string;
  userRole: UserRole;
  storeId: StoreId;
  storeName: string;
  loginMethod: 'PASSWORD' | 'QUICK_SWITCH' | 'BIOMETRIC_PDA' | 'ADMIN_OVERRIDE' | 'ADMIN_EMAIL' | 'STAFF_EMAIL';
  loginMethodText: string;
  ipAddress: string;
  locationCity: string;
  deviceInfo: string;
  userAgent: string;
  status: 'SUCCESS' | 'FAILED_PASSWORD' | 'ACCOUNT_LOCKED' | 'SESSION_EXPIRED' | 'LOGOUT';
  statusText: string;
  sessionDurationMinutes?: number;
  activeUntil?: string;
  retentionYears: number; // 預設 5
  expiresAt: string;
}

export interface LogRetentionPolicyInfo {
  retentionYears: number; // 5
  retentionDays: number; // 1825
  complianceStandard: string; // "財政部公益彩券管理辦法第 32 條 & 營業稅法稽核紀錄保存規範 (5年)"
  totalAuditLogsCount: number;
  totalLoginLogsCount: number;
  storageUsageKb: number;
  oldestLogDate: string;
  newestLogDate: string;
  autoArchiveEnabled: boolean;
  tamperProofEnabled: boolean;
  lastBackupTime: string;
}

// =========================================================================
// UAT 驗收標準擴充型別定義 (Items 1 ~ 10)
// =========================================================================

// 1. 單張彩券銷售與狀態追蹤紀錄
export interface SoldTicketRecord {
  serial: string;          // 標準化完整序號 (例如 082401-005 或 0824-000123-005)
  rawBarcode: string;
  gameNo: string;
  productName: string;
  denomination: number;
  bookSerial: string;
  ticketNo: string;
  saleId: string;
  saleNo: string;
  storeId: StoreId;
  storeName: string;
  cashier: string;
  workstationId: string;
  soldAt: string;
  status: 'SOLD' | 'VOIDED' | 'DAMAGED_LOCKED' | 'RESTOCKED';
  restockedAt?: string;    // 再次進貨入庫解鎖時間 (ISO 8601)
  restockedDocNo?: string; // 再次進貨入庫單號 (如 LOOSE-... / PO-... / SCAN-IN-...)
}

// 2. 中獎扣繳憑單與稅額計算明細 (超過 5,000 元自動扣 20% 所得稅 + 0.4% 印花稅)
export interface WithholdingCertificate {
  certificateNo: string;
  ticketSerial: string;
  gameNo: string;
  productName: string;
  grossPrizeAmount: number;
  isTaxable: boolean;
  taxThreshold: number;       // 5000
  incomeTaxRate: number;      // 0.20 (20%)
  incomeTaxAmount: number;
  stampDutyRate: number;      // 0.004 (0.4%)
  stampDutyAmount: number;
  totalTaxDeducted: number;
  netPayoutAmount: number;
  winnerName: string;
  winnerIdNumber: string;
  storeId: StoreId;
  storeName: string;
  cashier: string;
  issuedAt: string;
  printableReceiptText: string;
}

// 3. 已兌獎票券鎖定紀錄 (0.1 秒內鎖定防重複兌獎)
export interface RedeemedTicketRecord {
  id: string;
  redemptionNo: string;
  ticketSerial: string;       // 標準化完整票號
  rawBarcode: string;
  gameNo: string;
  productName: string;
  bookSerial: string;
  ticketNo: string;
  grossPrizeAmount: number;
  incomeTaxAmount: number;
  stampDutyAmount: number;
  netPayoutAmount: number;
  redemptionFeeEarned: number; // 門市兌獎手續費分潤
  payoutChannel: 'STORE_CASH' | 'BANK_GUIDED' | 'STORE_WITHHOLDING_AGENT';
  storeId: StoreId;
  storeName: string;
  cashier: string;
  workstationId: string;
  redeemedAt: string;
  lockedTimestampMs: number;
  withholdingCertificate?: WithholdingCertificate;
  status: 'REDEEMED' | 'UNLOCKED_BY_MANAGER';
}

// 4. 全生命週期追溯 (5 階段流向)
export interface TicketLifecycleTrace {
  querySerial: string;
  canonicalSerial: string;
  gameNo: string;
  productName: string;
  denomination: number;
  bookSerial: string;
  ticketNo: string;
  currentStatus: 'IN_WAREHOUSE_SEALED' | 'IN_TRANSIT' | 'OPENED_ON_COUNTER' | 'SOLD' | 'REDEEMED' | 'VOIDED' | 'DISCONTINUED_LOCKED' | 'NOT_FOUND';
  elapsedMs: number;
  timelineSummary: string; // 「總倉進貨 → 調撥門市 → 拆封啟用 → 銷售時間/機台 → 兌獎時間/門市」
  stages: {
    inbound?: {
      poNumber: string;
      supplierName: string;
      storeId: StoreId;
      storeName: string;
      inboundAt: string;
      operator: string;
      bookRange: string;
    };
    transfer?: {
      transferNo: string;
      sourceStore: StoreId;
      sourceStoreName: string;
      targetStore: StoreId;
      targetStoreName: string;
      dispatchedAt: string;
      receivedAt?: string;
      status: 'draft' | 'in_transit' | 'received' | 'cancelled';
      receiver?: string;
    };
    activation?: {
      docNo: string;
      activatedAt: string;
      storeId: StoreId;
      storeName: string;
      operator: string;
      remainingTicketsInBook: number;
      totalTicketsInBook: number;
    };
    sale?: {
      saleNo: string;
      soldAt: string;
      storeId: StoreId;
      storeName: string;
      workstationId: string;
      cashier: string;
      paymentMethod: string;
      saleAmount: number;
      status: 'completed' | 'voided';
    };
    redemption?: {
      redemptionNo: string;
      redeemedAt: string;
      storeId: StoreId;
      storeName: string;
      workstationId: string;
      cashier: string;
      grossPrizeAmount: number;
      netPayoutAmount: number;
      payoutChannel: string;
    };
  };
}

// 5. 下市退貨清單 (Discontinued Return Manifest)
export interface DiscontinuedReturnItem {
  productId: string;
  gameNo: string;
  productName: string;
  denomination: number;
  redemptionEndDate: string;
  storeId: StoreId;
  storeName: string;
  unsoldWholeBooks: number;
  unsoldLooseTickets: number;
  totalUnsoldTickets: number;
  totalFaceValue: number;
  totalRefundCostAmount: number;
  lockedBookSerials: string[];
}

export interface DiscontinuedReturnManifest {
  manifestNo: string;
  generatedAt: string;
  referenceDate: string;
  lockedProductsCount: number;
  totalReturnBooks: number;
  totalReturnLooseTickets: number;
  totalReturnFaceValue: number;
  totalReturnCostValue: number;
  items: DiscontinuedReturnItem[];
  csvContent: string;
}

// 6. 銀行/台彩對帳單與三方比對 (POS 銷售 vs ERP 庫存異動 vs 銀行資金流水)
export interface BankStatementEntry {
  id?: string;
  statementDate: string;
  type: 'WHOLESALE_DEBIT' | 'REDEMPTION_CREDIT'; // 批購扣款 或 兌獎撥款
  storeId: StoreId;
  gameNo?: string;
  referenceNo?: string;
  bankAmount: number;
  redemptionFeeIncluded?: number;
  notes?: string;
}

export interface ThreeWayReconciliationRow {
  date: string;
  storeId: StoreId;
  storeName: string;
  type: 'WHOLESALE_DEBIT' | 'REDEMPTION_CREDIT';
  typeName: string;
  gameNo: string;
  posAmount: number;           // 第一方：POS 前台銷售/兌獎紀錄金額
  erpInventoryAmount: number;  // 第二方：ERP 進銷存異動成本/核銷金額
  bankStatementAmount: number; // 第三方：銀行/台彩對帳單資金流水金額
  posVsErpDiff: number;
  erpVsBankDiff: number;
  posVsBankDiff: number;
  isMatched: boolean;
  highlightColor: 'GREEN' | 'RED'; // 差異自動標紅提示
  discrepancyReason?: string;
}

export interface ThreeWayReconciliationReport {
  reportNo: string;
  generatedAt: string;
  totalRows: number;
  matchedCount: number;
  discrepancyCount: number;
  totalPosAmount?: number;
  totalErpAmount?: number;
  totalBankAmount?: number;
  totalDiscrepancyAmount?: number;
  rows: ThreeWayReconciliationRow[];
}

// 7. 主管二次授權覆核憑證 (店長卡 / 主管密碼)
export interface ManagerDualAuthCredentials {
  managerUsernameOrEmail?: string;
  managerUsername?: string;
  managerPassword?: string;
  managerCardCode?: string; // 例如 MGR-CARD-HQ-8888 或 MGR-CARD-BRANCH-A
  managerCardToken?: string;
  reason?: string;
}

// 8. 銷售模組新增交易「即時重複/已售出條碼檢查」結果
export interface RealtimeBarcodeSoldCheckResult {
  isBlocked: boolean;
  isSold: boolean;
  errorCode?:
    | 'TICKET_ALREADY_SOLD'
    | 'BOOK_ALREADY_SOLD'
    | 'ALREADY_IN_CART'
    | 'TICKET_DAMAGED_OR_VOIDED'
    | 'BOOK_VOIDED_OR_RETURNED'
    | 'SCAN_INDEX_NOT_READY';
  canonicalSerial: string;
  bookSerial?: string;
  ticketNo?: string;
  title?: string;
  message: string;
  soldRecord?: SoldTicketRecord;
  matchedSaleNo?: string;
  soldAt?: string;
  soldStoreName?: string;
  cashier?: string;
}

// 9. 盤點模組「區間張號自動檢查」結果
export interface StocktakeRangeCheckResult {
  ok: boolean;
  isMatched: boolean;
  requiresAdminPassword: boolean;
  productId: string;
  gameNo: string;
  productName: string;
  denomination: number;
  bookSerial: string;
  ticketsPerBook: number;
  scannedStartCode: string;
  scannedEndCode: string;
  scannedRemainingCount: number;
  systemExpectedRemainingCount: number;
  expectedSoldCount: number;
  systemRecordedSoldCount: number;
  discrepancyTickets: number;
  discrepancyAmount: number;
  missingTickets: string[];
  missingRanges: string[];
  soldConflictTickets?: string[];
  message: string;
}

// 10. 'scratch_stocktake_v1' 與即時庫存差異稽核與一鍵修正結構
export type StocktakeCompareStatus = 'MATCHED' | 'MISMATCH' | 'UNRECORDED';
export type StocktakeReconcileDirection = 'APPLY_STOCKTAKE_TO_LIVE' | 'SYNC_LIVE_TO_STOCKTAKE';

export interface StocktakeDiscrepancyItem {
  key: string; // `${storeId}::${productId}`
  storeId: StoreId;
  storeName: string;
  productId: string;
  gameNo: string;
  productName: string;
  denomination: TicketDenomination;
  ticketsPerBook: number;
  barcode: string;
  hasStocktakeRecord: boolean;
  sessionId?: string;
  sessionNumber?: string;
  stocktakeUpdatedAt?: string;
  stocktakeOperator?: string;
  stocktakeBooks: number;
  stocktakeLoose: number;
  stocktakeTotalTickets: number;
  liveBooks: number;
  liveLoose: number;
  liveTotalTickets: number;
  diffBooks: number; // stocktakeBooks - liveBooks
  diffLoose: number; // stocktakeLoose - liveLoose
  diffTotalTickets: number; // stocktakeTotalTickets - liveTotalTickets
  diffFaceAmount: number; // diffTotalTickets * denomination
  status: StocktakeCompareStatus;
}

export interface StocktakeAuditComparisonReport {
  comparedAt: string; // YYYY-MM-DD HH:mm:ss (Asia/Taipei)
  comparedAtIso: string; // +08:00 ISO
  cloudSource: 'firestore' | 'server' | 'local';
  rawStocktakeRecordsCount: number;
  totalEvaluatedItems: number;
  recordedItemsCount: number;
  matchedCount: number;
  mismatchCount: number;
  unrecordedCount: number;
  netDiffTickets: number;
  netDiffFaceAmount: number;
  absDiffTickets: number;
  absDiffFaceAmount: number;
  items: StocktakeDiscrepancyItem[];
}

export interface StocktakeReconcileResult {
  ok: boolean;
  reconcileDocNo: string;
  direction: StocktakeReconcileDirection;
  reconciledCount: number;
  reconciledAt: string;
  reconciledItems: Array<{
    key: string;
    storeId: StoreId;
    storeName: string;
    productId: string;
    gameNo: string;
    productName: string;
    beforeLiveBooks: number;
    beforeLiveLoose: number;
    beforeStocktakeBooks: number;
    beforeStocktakeLoose: number;
    afterBooks: number;
    afterLoose: number;
    diffTicketsResolved: number;
    diffFaceAmountResolved: number;
  }>;
  auditLog?: OperationAuditLog;
  message: string;
}



