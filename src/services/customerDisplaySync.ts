import { ScratchSaleItem, ScratchSale, TicketDenomination, ScratchProduct } from '../types';
import { getStandardTicketsPerBook } from '../utils/scratchBarcodeRules';

export interface DenominationSummaryItem {
  denomination: TicketDenomination;
  name: string;
  booksCount: number;
  looseCount: number;
  ticketsInBooks: number;
  totalTickets: number;
  totalAmount: number;
}

export interface CustomerDisplayState {
  cartItems: ScratchSaleItem[];
  totalAmount: number;
  totalTicketsCount: number; // 真正的彩券總張數 (整本張數 + 散張)
  totalBooksCount: number;   // 購買總本數
  totalLooseCount: number;   // 購買總散張數
  denominationBreakdown: DenominationSummaryItem[]; // 各式彩券面額張數匯總
  paymentMethod: 'cash' | 'linepay' | 'taiwanpay' | 'credit_card';
  cashReceived: number | '';
  changeDue: number;
  status: 'idle' | 'in_progress' | 'completed';
  lastCompletedSale: ScratchSale | null;
  storeName: string;
  cashierName: string;
  lastScannedCode?: string;
  updatedAt: number;
}

const STORAGE_KEY = 'taiwan_lottery_customer_display_state';
const BROADCAST_CHANNEL_NAME = 'taiwan_lottery_customer_display_channel';

// 合併連刷彩券品項（供購物車與即掃即銷連刷累計共用，確保連刷第 1 張、第 2 張... 金額與張數即時累加）
export function mergeConsecutiveSaleItem(
  prevItems: ScratchSaleItem[],
  incoming: ScratchSaleItem
): ScratchSaleItem[] {
  const isBook = incoming.saleType === 'whole_book';
  const incomingSerials = Array.isArray(incoming.ticketSerials) && incoming.ticketSerials.length > 0
    ? incoming.ticketSerials
    : incoming.ticketSerial
    ? [incoming.ticketSerial]
    : [];

  const existingIdx = incoming.rangeStartTicket
    ? -1
    : prevItems.findIndex(
        item =>
          item.productId === incoming.productId &&
          item.saleType === incoming.saleType &&
          !item.rangeStartTicket &&
          (!isBook || !incoming.bookSerial || item.bookSerial === incoming.bookSerial)
      );

  if (existingIdx !== -1) {
    const copy = [...prevItems];
    const prevItem = copy[existingIdx];
    const mergedSerials = Array.from(
      new Set([
        ...(prevItem.ticketSerials || (prevItem.ticketSerial ? [prevItem.ticketSerial] : [])),
        ...incomingSerials
      ])
    );
    const nextQty = prevItem.qty + incoming.qty;
    copy[existingIdx] = {
      ...prevItem,
      qty: nextQty,
      totalAmount: nextQty * prevItem.unitPrice,
      bookSerial: incoming.bookSerial || prevItem.bookSerial,
      ticketSerial: mergedSerials.length === 1 ? mergedSerials[0] : prevItem.ticketSerial,
      ticketSerials: mergedSerials.length > 0 ? mergedSerials : prevItem.ticketSerials
    };
    return copy;
  }

  return [...prevItems, { ...incoming }];
}

// 計算購物車或本客連刷累計之各式彩券張數、總金額與面額分類（確保外接小螢幕即時顯示累計金額）
export function calculateCustomerCartStats(
  cartItems: ScratchSaleItem[],
  paymentMethod: 'cash' | 'linepay' | 'taiwanpay' | 'credit_card' = 'cash',
  cashReceived: number | '' = '',
  storeName: string = '門市收銀台',
  cashierName: string = '收銀專員',
  lastCompletedSale: ScratchSale | null = null,
  statusOverride?: 'idle' | 'in_progress' | 'completed'
): CustomerDisplayState {
  // 當購物車為空但存在剛成交/連刷累計單據時，自動採用該累計品項計算，防止外接小螢幕顯示 NT$ 0
  const effectiveItems =
    cartItems.length > 0
      ? cartItems
      : lastCompletedSale && Array.isArray(lastCompletedSale.items) && lastCompletedSale.items.length > 0
      ? lastCompletedSale.items
      : [];

  let totalAmount = 0;
  let totalBooksCount = 0;
  let totalLooseCount = 0;
  let totalTicketsCount = 0;

  const denomMap = new Map<TicketDenomination, {
    denomination: TicketDenomination;
    name: string;
    booksCount: number;
    looseCount: number;
    ticketsInBooks: number;
    totalTickets: number;
    totalAmount: number;
  }>();

  for (const item of effectiveItems) {
    totalAmount += item.totalAmount;
    const ticketsPerBook = getStandardTicketsPerBook(item.denomination);

    if (!denomMap.has(item.denomination)) {
      denomMap.set(item.denomination, {
        denomination: item.denomination,
        name: item.name,
        booksCount: 0,
        looseCount: 0,
        ticketsInBooks: 0,
        totalTickets: 0,
        totalAmount: 0
      });
    }

    const d = denomMap.get(item.denomination)!;
    d.totalAmount += item.totalAmount;

    if (item.saleType === 'whole_book') {
      const books = item.qty;
      const tInBooks = books * ticketsPerBook;
      totalBooksCount += books;
      totalTicketsCount += tInBooks;
      d.booksCount += books;
      d.ticketsInBooks += tInBooks;
      d.totalTickets += tInBooks;
    } else {
      const loose = item.qty;
      totalLooseCount += loose;
      totalTicketsCount += loose;
      d.looseCount += loose;
      d.totalTickets += loose;
    }
  }

  // 面額由大到小排序 (2000 -> 1000 -> 500 -> 300 -> 200 -> 100)
  const denominationBreakdown = Array.from(denomMap.values()).sort(
    (a, b) => b.denomination - a.denomination
  );

  const changeDue =
    typeof cashReceived === 'number' && cashReceived >= totalAmount
      ? cashReceived - totalAmount
      : 0;

  const status =
    statusOverride ||
    (lastCompletedSale
      ? 'completed'
      : effectiveItems.length > 0
      ? 'in_progress'
      : 'idle');

  return {
    cartItems: effectiveItems,
    totalAmount,
    totalTicketsCount,
    totalBooksCount,
    totalLooseCount,
    denominationBreakdown,
    paymentMethod,
    cashReceived,
    changeDue,
    status,
    lastCompletedSale,
    storeName,
    cashierName,
    updatedAt: Date.now()
  };
}

// 建立跨視窗廣播通道
class CustomerDisplaySyncService {
  private channel: BroadcastChannel | null = null;
  private listeners: Set<(state: CustomerDisplayState) => void> = new Set();
  private scanListeners: Set<(barcode: string) => void> = new Set();

  constructor() {
    if (typeof window !== 'undefined' && 'BroadcastChannel' in window) {
      try {
        this.channel = new BroadcastChannel(BROADCAST_CHANNEL_NAME);
        this.channel.onmessage = (event) => {
          if (event.data?.type === 'STATE_UPDATE' && event.data.payload) {
            this.notifyStateListeners(event.data.payload);
          } else if (event.data?.type === 'BARCODE_SCANNED' && event.data.barcode) {
            this.notifyScanListeners(event.data.barcode);
          }
        };
      } catch (err) {
        console.warn('BroadcastChannel not available, falling back to localStorage', err);
      }
    }

    // 跨分頁 / 視窗 storage 事件備援
    if (typeof window !== 'undefined') {
      window.addEventListener('storage', (e) => {
        if (e.key === STORAGE_KEY && e.newValue) {
          try {
            const parsed = JSON.parse(e.newValue) as CustomerDisplayState;
            this.notifyStateListeners(parsed);
          } catch (err) {
            console.error('Failed to parse customer display state from storage', err);
          }
        }
      });
    }
  }

  // 取得初始狀態 (從 localStorage 或預設空狀態)
  public getInitialState(): CustomerDisplayState {
    if (typeof window !== 'undefined') {
      try {
        const saved = localStorage.getItem(STORAGE_KEY);
        if (saved) {
          return JSON.parse(saved);
        }
      } catch (e) {
        console.warn('Could not read saved customer display state', e);
      }
    }
    return calculateCustomerCartStats([]);
  }

  // 主收銀台發布最新購物車 / 結帳狀態至外接客顯
  public publishState(state: CustomerDisplayState) {
    if (typeof window !== 'undefined') {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
      } catch (e) {
        // quota exceeded or private mode
      }
    }

    if (this.channel) {
      try {
        this.channel.postMessage({
          type: 'STATE_UPDATE',
          payload: state
        });
      } catch (e) {
        console.warn('Failed to postMessage on BroadcastChannel', e);
      }
    }

    this.notifyStateListeners(state);
  }

  // 外接客顯刷條碼機時，轉發給收銀台
  public sendBarcodeScanned(barcode: string) {
    if (this.channel) {
      try {
        this.channel.postMessage({
          type: 'BARCODE_SCANNED',
          barcode
        });
      } catch (e) {
        console.warn('Failed to broadcast barcode scan', e);
      }
    }
    this.notifyScanListeners(barcode);
  }

  // 訂閱狀態變更 (客顯畫面接收更新)
  public subscribe(listener: (state: CustomerDisplayState) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  // 訂閱客顯端刷條碼事件 (主收銀台加入購物車)
  public subscribeBarcodeScan(listener: (barcode: string) => void): () => void {
    this.scanListeners.add(listener);
    return () => {
      this.scanListeners.delete(listener);
    };
  }

  private notifyStateListeners(state: CustomerDisplayState) {
    this.listeners.forEach((fn) => {
      try {
        fn(state);
      } catch (err) {
        console.error('Error in customer display listener', err);
      }
    });
  }

  private notifyScanListeners(barcode: string) {
    this.scanListeners.forEach((fn) => {
      try {
        fn(barcode);
      } catch (err) {
        console.error('Error in barcode scan listener', err);
      }
    });
  }
}

export const customerDisplaySync = new CustomerDisplaySyncService();
