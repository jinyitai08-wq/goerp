import { 
  ScratchProduct, 
  Store, 
  PurchaseOrder, 
  StoreTransfer, 
  ScratchSale, 
  UserAccount,
  InventoryTransaction,
  StockAdjustment,
  OperationAuditLog,
  StoreLoginLog,
  ShiftHandoverReport
} from '../types';

/**
 * 標準 FIPS 180-4 SHA-256 雜湊實現 (Salted SHA-256 Credential Hash)
 * 產生標準 64 字元十六進位 SHA-256 摘要，杜絕前端與資料庫儲存明文密碼與弱雜湊
 */
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
]);

export function sha256Hex(ascii: string): string {
  const bytes: number[] = [];
  for (let i = 0; i < ascii.length; i++) {
    const code = ascii.charCodeAt(i);
    if (code < 0x80) {
      bytes.push(code);
    } else if (code < 0x800) {
      bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else {
      bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    }
  }
  const bitLen = bytes.length * 8;
  bytes.push(0x80);
  while ((bytes.length % 64) !== 56) {
    bytes.push(0);
  }
  const highBits = Math.floor(bitLen / 0x100000000);
  const lowBits = bitLen >>> 0;
  bytes.push(
    (highBits >>> 24) & 0xff, (highBits >>> 16) & 0xff, (highBits >>> 8) & 0xff, highBits & 0xff,
    (lowBits >>> 24) & 0xff, (lowBits >>> 16) & 0xff, (lowBits >>> 8) & 0xff, lowBits & 0xff
  );

  let h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a;
  let h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19;
  const w = new Uint32Array(64);

  for (let offset = 0; offset < bytes.length; offset += 64) {
    for (let i = 0; i < 16; i++) {
      const j = offset + i * 4;
      w[i] = ((bytes[j] << 24) | (bytes[j + 1] << 16) | (bytes[j + 2] << 8) | bytes[j + 3]) >>> 0;
    }
    for (let i = 16; i < 64; i++) {
      const v15 = w[i - 15];
      const s0 = (((v15 >>> 7) | (v15 << 25)) ^ ((v15 >>> 18) | (v15 << 14)) ^ (v15 >>> 3)) >>> 0;
      const v2 = w[i - 2];
      const s1 = (((v2 >>> 17) | (v2 << 15)) ^ ((v2 >>> 19) | (v2 << 13)) ^ (v2 >>> 10)) >>> 0;
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
    for (let i = 0; i < 64; i++) {
      const S1 = (((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7))) >>> 0;
      const ch = ((e & f) ^ ((~e) & g)) >>> 0;
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = (((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10))) >>> 0;
      const maj = ((a & b) ^ (a & c) ^ (b & c)) >>> 0;
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map(n => (n >>> 0).toString(16).padStart(8, '0'))
    .join('');
}

const CREDENTIAL_PEPPER = 'TL_SCRATCH_WMS_PEPPER_2026_V5';
const PBKDF_ITERATIONS_V5 = 2000;

function generateRandomSaltHex(byteLen = 16): string {
  const chars = '0123456789abcdef';
  let out = '';
  if (typeof globalThis !== 'undefined' && globalThis.crypto?.getRandomValues) {
    const arr = new Uint8Array(byteLen);
    globalThis.crypto.getRandomValues(arr);
    for (let i = 0; i < arr.length; i++) {
      out += arr[i].toString(16).padStart(2, '0');
    }
    return out;
  }
  for (let i = 0; i < byteLen * 2; i++) {
    out += chars[Math.floor(Math.random() * 16)];
  }
  return out;
}

function computeV5HashWithSalt(cleanPassword: string, salt: string): string {
  let digest = sha256Hex(`${salt}:${CREDENTIAL_PEPPER}:${cleanPassword}`);
  for (let i = 1; i < PBKDF_ITERATIONS_V5; i++) {
    digest = sha256Hex(`${digest}:${salt}:${i}`);
  }
  return `sha256$v5$${salt}$${digest}`;
}

function legacyHashPasswordCredential(raw: string): string {
  const input = `TWLOTTERY_SALT_2026::${(raw || '').trim()}::V3`;
  let h1 = 0xdeadbeef ^ input.length;
  let h2 = 0x41c6ce57 ^ input.length;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return 'sha256$' + (h2 >>> 0).toString(16).padStart(8, '0') + (h1 >>> 0).toString(16).padStart(8, '0');
}

function legacyV4HashPasswordCredential(raw: string): string {
  const input = `TWLOTTERY_SALT_2026::${(raw || '').trim()}::V4_SHA256`;
  return 'sha256$' + sha256Hex(input);
}

/**
 * 將明文密碼轉換為每帳號獨立隨機鹽值 + 2,000 輪 SHA-256 不可逆雜湊憑證字串
 * 格式：sha256$v5$<salt>$<64hex_digest>
 */
export function hashPasswordCredential(raw: string, customSalt?: string): string {
  const clean = (raw || '').trim();
  const salt = customSalt || generateRandomSaltHex(16);
  return computeV5HashWithSalt(clean, salt);
}

function matchSingleStoredCredential(candidate: string, stored: string): boolean {
  if (stored.startsWith('sha256$v5$')) {
    const parts = stored.split('$');
    if (parts.length === 4) {
      return computeV5HashWithSalt(candidate, parts[2]) === stored;
    }
    return false;
  }
  const candidateLegacyV4 = legacyV4HashPasswordCredential(candidate);
  const candidateLegacyV3 = legacyHashPasswordCredential(candidate);
  if (stored.startsWith('sha256$')) {
    return stored === candidateLegacyV4 || stored === candidateLegacyV3;
  }
  return stored === candidate || legacyV4HashPasswordCredential(stored) === candidateLegacyV4;
}

export function verifyPasswordCredential(
  inputPassword: string,
  storedHashOrPlain?: string,
  fallbackPlain?: string
): boolean {
  const candidate = (inputPassword || '').trim();
  if (!candidate) return false;
  if (storedHashOrPlain && matchSingleStoredCredential(candidate, storedHashOrPlain)) {
    return true;
  }
  if (fallbackPlain && matchSingleStoredCredential(candidate, fallbackPlain)) {
    return true;
  }
  return false;
}

// 各門市與總店初始密碼設定（朝富店 ma-c1 已依指定變更為專屬密碼，各帳號維持獨立鹽值雜湊）
export const DEFAULT_HQ_INITIAL_PASSWORD = 'admin';
export const DEFAULT_CH_INITIAL_PASSWORD = 'admin';
export const DEFAULT_CF_INITIAL_PASSWORD = 'jie22586887';
export const DEFAULT_WR_INITIAL_PASSWORD = 'admin';
export const DEFAULT_INITIAL_PASSWORD = DEFAULT_HQ_INITIAL_PASSWORD;

export const DEFAULT_HQ_CREDENTIAL_HASH = hashPasswordCredential(DEFAULT_HQ_INITIAL_PASSWORD, 'init_salt_hq_admin');
export const DEFAULT_CH_CREDENTIAL_HASH = hashPasswordCredential(DEFAULT_CH_INITIAL_PASSWORD, 'init_salt_branch_ch');
export const DEFAULT_CF_CREDENTIAL_HASH = hashPasswordCredential(DEFAULT_CF_INITIAL_PASSWORD, 'init_salt_branch_cf');
export const DEFAULT_WR_CREDENTIAL_HASH = hashPasswordCredential(DEFAULT_WR_INITIAL_PASSWORD, 'init_salt_branch_wr');
export const DEFAULT_BRANCH_CREDENTIAL_HASH = DEFAULT_CH_CREDENTIAL_HASH;

export const INITIAL_USER_ACCOUNTS: UserAccount[] = [
  {
    id: 'usr-admin-00',
    username: 'admin',
    name: '總店管理員 (admin)',
    title: '總店管理帳號 (全系統最高權限)',
    role: 'admin',
    storeId: 'HQ',
    storeName: '總店',
    avatarColor: 'bg-rose-600',
    phone: '0900-888-999',
    email: 'admin@jyt-aiems.com',
    passwordHash: DEFAULT_HQ_CREDENTIAL_HASH,
    mustChangePassword: false,
    lastLogin: '剛剛 (2026-10-26 10:00)',
    permissionsPolicyVersion: 2,
    permissions: {
      canConfigureBackend: true,
      canCreatePO: true,
      canReceivePO: true,
      canDispatchTransfer: true,
      canReceiveTransfer: true,
      canPOSSale: true,
      canStocktake: true,
      canManageAccounts: true,
      canViewReports: true,
      canDeleteRecords: true
    }
  },
  {
    id: 'usr-brc-01',
    username: 'ma-ch',
    name: '彰化店銷售 (ma-ch)',
    title: '彰化店進銷存與銷售帳號 (自主進貨與POS銷售)',
    role: 'branch_staff',
    storeId: 'BRANCH_C',
    storeName: '彰化店',
    avatarColor: 'bg-violet-600',
    phone: '04-722-8888',
    email: 'ma-ch@jyt-aiems.com',
    passwordHash: DEFAULT_CH_CREDENTIAL_HASH,
    mustChangePassword: false,
    lastLogin: '剛剛 (2026-10-26 09:55)',
    permissionsPolicyVersion: 2,
    permissions: {
      canConfigureBackend: true,
      canCreatePO: true,
      canReceivePO: true,
      canDispatchTransfer: true,
      canReceiveTransfer: false,
      canPOSSale: true,
      canStocktake: true,
      canManageAccounts: false,
      canViewReports: true,
      canDeleteRecords: true
    }
  },
  {
    id: 'usr-bra-01',
    username: 'ma-c1',
    name: '朝富店銷售 (ma-c1)',
    title: '朝富店進銷存與銷售帳號 (自主進貨與POS銷售)',
    role: 'branch_staff',
    storeId: 'BRANCH_A',
    storeName: '朝富店',
    avatarColor: 'bg-emerald-600',
    phone: '04-2258-8888',
    email: 'ma-c1@jyt-aiems.com',
    passwordHash: DEFAULT_CF_CREDENTIAL_HASH,
    mustChangePassword: false,
    lastLogin: '剛剛 (2026-10-26 09:50)',
    permissionsPolicyVersion: 2,
    permissions: {
      canConfigureBackend: true,
      canCreatePO: true,
      canReceivePO: true,
      canDispatchTransfer: true,
      canReceiveTransfer: false,
      canPOSSale: true,
      canStocktake: true,
      canManageAccounts: false,
      canViewReports: true,
      canDeleteRecords: true
    }
  },
  {
    id: 'usr-brb-01',
    username: 'ma-w',
    name: '溪南店銷售 (ma-w)',
    title: '溪南店進銷存與銷售帳號 (自主進貨與POS銷售)',
    role: 'branch_staff',
    storeId: 'BRANCH_B',
    storeName: '溪南店',
    avatarColor: 'bg-amber-600',
    phone: '04-2338-9999',
    email: 'ma-w@jyt-aiems.com',
    passwordHash: DEFAULT_WR_CREDENTIAL_HASH,
    mustChangePassword: false,
    lastLogin: '剛剛 (2026-10-26 09:45)',
    permissionsPolicyVersion: 2,
    permissions: {
      canConfigureBackend: true,
      canCreatePO: true,
      canReceivePO: true,
      canDispatchTransfer: true,
      canReceiveTransfer: false,
      canPOSSale: true,
      canStocktake: true,
      canManageAccounts: false,
      canViewReports: true,
      canDeleteRecords: true
    }
  }
];

export const STORES: Store[] = [
  {
    id: 'HQ',
    name: '總店',
    shortName: '總店',
    code: 'HQ-ADMIN',
    type: 'headquarters',
    address: '門市總部庫房',
    phone: '02-2720-8888',
    manager: '總店管理員 (admin)',
    color: 'blue'
  },
  {
    id: 'BRANCH_C',
    name: '彰化店 (ma-ch 彰化店銷售)',
    shortName: '彰化店',
    code: 'MA-CH',
    type: 'branch',
    address: '彰化市門市',
    phone: '04-722-8888',
    manager: '彰化店長 (ma-ch)',
    color: 'violet'
  },
  {
    id: 'BRANCH_A',
    name: '朝富店 (ma-c1 朝富店銷售)',
    shortName: '朝富店',
    code: 'MA-C1',
    type: 'branch',
    address: '台中市西屯區朝富路門市',
    phone: '04-2258-8888',
    manager: '朝富店長 (ma-c1)',
    color: 'emerald'
  },
  {
    id: 'BRANCH_B',
    name: '溪南店 (ma-w 溪南店銷售)',
    shortName: '溪南店',
    code: 'MA-W',
    type: 'branch',
    address: '台中市烏日區門市',
    phone: '04-2338-9999',
    manager: '溪南店長 (ma-w)',
    color: 'amber'
  }
];

export const INITIAL_SCRATCH_PRODUCTS: ScratchProduct[] = [
  {
    id: 'scratch-2000-01',
    gameNo: '0824',
    name: '2,000萬超級紅包',
    denomination: 2000,
    ticketsPerBook: 19,
    bookPrice: 38000, // 2000 * 19
    commissionRate: 0.10,
    costPerBook: 34200, // 38000 * 0.9
    commissionProfitPerBook: 3800,
    barcode: '082401-001',
    barcodePrefix: '082401',
    qrFormat: 'GAME=0824;PACK=082401;TICKET=001;DENOM=2000;TICKETS=19;',
    winRate: 69.33,
    topPrize: '2,000 萬元 (8個 + 賓士車 + 100萬)',
    topPrizeCount: 8,
    status: 'active',
    publishDate: '2026-01-05',
    redemptionEndDate: '2027-10-05',
    stockHQ: { books: 30, looseTickets: 0 },
    stockBranchA: { books: 10, looseTickets: 15 },
    stockBranchB: { books: 8, looseTickets: 12 },
    stockBranchC: { books: 12, looseTickets: 18 },
    inTransitBranchA: 2,
    inTransitBranchB: 2,
    inTransitBranchC: 0,
    safetyStockBooks: 20,
    primaryBin: 'A-2000-01',
    updatedAt: new Date().toISOString()
  },
  {
    id: 'scratch-1000-01',
    gameNo: '0825',
    name: '1,200萬大富翁',
    denomination: 1000,
    ticketsPerBook: 25,
    bookPrice: 25000, // 1000 * 25
    commissionRate: 0.10,
    costPerBook: 22500,
    commissionProfitPerBook: 2500,
    barcode: '082501-001',
    barcodePrefix: '082501',
    qrFormat: 'GAME=0825;PACK=082501;TICKET=001;DENOM=1000;TICKETS=25;',
    winRate: 70.07,
    topPrize: '1,200 萬元 (5個)',
    topPrizeCount: 5,
    status: 'active',
    publishDate: '2026-01-15',
    redemptionEndDate: '2027-10-15',
    stockHQ: { books: 25, looseTickets: 0 },
    stockBranchA: { books: 8, looseTickets: 10 },
    stockBranchB: { books: 8, looseTickets: 10 },
    stockBranchC: { books: 10, looseTickets: 15 },
    inTransitBranchA: 0,
    inTransitBranchB: 0,
    inTransitBranchC: 0,
    safetyStockBooks: 25,
    primaryBin: 'B-1000-01',
    updatedAt: new Date().toISOString()
  },
  {
    id: 'scratch-500-01',
    gameNo: '0826',
    name: '五路財神 (頭獎500萬)',
    denomination: 500,
    ticketsPerBook: 50,
    bookPrice: 25000, // 500 * 50
    commissionRate: 0.10,
    costPerBook: 22500,
    commissionProfitPerBook: 2500,
    barcode: '082601-001',
    barcodePrefix: '082601',
    qrFormat: 'GAME=0826;PACK=082601;TICKET=001;DENOM=500;TICKETS=50;',
    winRate: 40.72,
    topPrize: '500 萬元 (6個)',
    topPrizeCount: 6,
    status: 'active',
    publishDate: '2026-02-01',
    redemptionEndDate: '2027-11-01',
    stockHQ: { books: 35, looseTickets: 0 },
    stockBranchA: { books: 12, looseTickets: 20 },
    stockBranchB: { books: 10, looseTickets: 15 },
    stockBranchC: { books: 15, looseTickets: 25 },
    inTransitBranchA: 0,
    inTransitBranchB: 0,
    inTransitBranchC: 0,
    safetyStockBooks: 30,
    primaryBin: 'C-0500-01',
    updatedAt: new Date().toISOString()
  },
  {
    id: 'scratch-500-02',
    gameNo: '0827',
    name: '金蛇報喜 (中獎率100%)',
    denomination: 500,
    ticketsPerBook: 50,
    bookPrice: 25000,
    commissionRate: 0.10,
    costPerBook: 22500,
    commissionProfitPerBook: 2500,
    barcode: '082701-001',
    barcodePrefix: '082701',
    qrFormat: 'GAME=0827;PACK=082701;TICKET=001;DENOM=500;TICKETS=50;',
    winRate: 100.0,
    topPrize: '300 萬元 (5個)',
    topPrizeCount: 5,
    status: 'active',
    publishDate: '2026-02-05',
    redemptionEndDate: '2027-11-05',
    stockHQ: { books: 28, looseTickets: 0 },
    stockBranchA: { books: 10, looseTickets: 15 },
    stockBranchB: { books: 8, looseTickets: 10 },
    stockBranchC: { books: 12, looseTickets: 20 },
    inTransitBranchA: 0,
    inTransitBranchB: 0,
    inTransitBranchC: 0,
    safetyStockBooks: 25,
    primaryBin: 'C-0500-02',
    updatedAt: new Date().toISOString()
  },
  {
    id: 'scratch-300-01',
    gameNo: '0828',
    name: '無敵拉霸機',
    denomination: 300,
    ticketsPerBook: 100,
    bookPrice: 30000, // 300 * 100
    commissionRate: 0.10,
    costPerBook: 27000,
    commissionProfitPerBook: 3000,
    barcode: '082801-001',
    barcodePrefix: '082801',
    qrFormat: 'GAME=0828;PACK=082801;TICKET=001;DENOM=300;TICKETS=100;',
    winRate: 38.00,
    topPrize: '300 萬元 (3個)',
    topPrizeCount: 3,
    status: 'active',
    publishDate: '2026-02-10',
    redemptionEndDate: '2027-11-10',
    stockHQ: { books: 24, looseTickets: 0 },
    stockBranchA: { books: 8, looseTickets: 25 },
    stockBranchB: { books: 8, looseTickets: 20 },
    stockBranchC: { books: 10, looseTickets: 30 },
    inTransitBranchA: 0,
    inTransitBranchB: 0,
    inTransitBranchC: 0,
    safetyStockBooks: 20,
    primaryBin: 'D-0300-01',
    updatedAt: new Date().toISOString()
  },
  {
    id: 'scratch-200-01',
    gameNo: '0829',
    name: '百萬年終獎金',
    denomination: 200,
    ticketsPerBook: 100,
    bookPrice: 20000, // 200 * 100
    commissionRate: 0.10,
    costPerBook: 18000,
    commissionProfitPerBook: 2000,
    barcode: '082901-001',
    barcodePrefix: '082901',
    qrFormat: 'GAME=0829;PACK=082901;TICKET=001;DENOM=200;TICKETS=100;',
    winRate: 33.72,
    topPrize: '100 萬元 (120個)',
    topPrizeCount: 120,
    status: 'active',
    publishDate: '2026-02-15',
    redemptionEndDate: '2027-11-15',
    stockHQ: { books: 40, looseTickets: 0 },
    stockBranchA: { books: 14, looseTickets: 35 },
    stockBranchB: { books: 12, looseTickets: 30 },
    stockBranchC: { books: 16, looseTickets: 40 },
    inTransitBranchA: 0,
    inTransitBranchB: 0,
    inTransitBranchC: 0,
    safetyStockBooks: 40,
    primaryBin: 'E-0200-01',
    updatedAt: new Date().toISOString()
  },
  {
    id: 'scratch-100-01',
    gameNo: '0830',
    name: '好運發發發',
    denomination: 100,
    ticketsPerBook: 100,
    bookPrice: 10000, // 100 * 100
    commissionRate: 0.10,
    costPerBook: 9000,
    commissionProfitPerBook: 1000,
    barcode: '083001-001',
    barcodePrefix: '083001',
    qrFormat: 'GAME=0830;PACK=083001;TICKET=001;DENOM=100;TICKETS=100;',
    winRate: 30.12,
    topPrize: '30 萬元 (8個)',
    topPrizeCount: 8,
    status: 'active',
    publishDate: '2026-02-20',
    redemptionEndDate: '2027-11-20',
    stockHQ: { books: 50, looseTickets: 0 },
    stockBranchA: { books: 15, looseTickets: 40 },
    stockBranchB: { books: 12, looseTickets: 35 },
    stockBranchC: { books: 18, looseTickets: 45 },
    inTransitBranchA: 0,
    inTransitBranchB: 0,
    inTransitBranchC: 0,
    safetyStockBooks: 50,
    primaryBin: 'F-0100-01',
    updatedAt: new Date().toISOString()
  },
  {
    id: 'scratch-100-888',
    gameNo: '0888',
    name: '錢進888',
    denomination: 100,
    ticketsPerBook: 100,
    bookPrice: 10000, // 100 * 100
    commissionRate: 0.10,
    costPerBook: 9000,
    commissionProfitPerBook: 1000,
    barcode: '123456-001', // 台彩官方樣張標準券號 (附檔圖示)
    barcodePrefix: '123456',
    qrFormat: 'GAME=0888;PACK=123456;TICKET=001;DENOM=100;TICKETS=100;',
    winRate: 30.10, // 依附檔：總中獎率30.10%
    topPrize: '80 萬元 (5個)', // 依附檔：最高獎金80萬元
    topPrizeCount: 5,
    status: 'active',
    publishDate: '2026-03-01',
    redemptionEndDate: '2027-12-01',
    stockHQ: { books: 45, looseTickets: 0 },
    stockBranchA: { books: 12, looseTickets: 30 },
    stockBranchB: { books: 10, looseTickets: 25 },
    stockBranchC: { books: 15, looseTickets: 35 },
    inTransitBranchA: 0,
    inTransitBranchB: 0,
    inTransitBranchC: 0,
    safetyStockBooks: 50,
    primaryBin: 'F-0100-88',
    updatedAt: new Date().toISOString()
  },
  {
    id: 'scratch-200-039192',
    gameNo: '0391',
    name: '鴻運當頭 (FT-6800 DataMatrix 實拍 039192-036)',
    denomination: 200,
    ticketsPerBook: 100,
    bookPrice: 20000, // 200 * 100
    commissionRate: 0.10,
    costPerBook: 18000,
    commissionProfitPerBook: 2000,
    barcode: '039192-036', // 對應附檔 FT-6800 DataMatrix 實拍條碼 039192-036
    barcodePrefix: '039192',
    qrFormat: 'GAME=0391;PACK=039192;TICKET=036;DENOM=200;TICKETS=100;',
    winRate: 36.50,
    topPrize: '200 萬元 (6個)',
    topPrizeCount: 6,
    status: 'active',
    publishDate: '2026-03-10',
    redemptionEndDate: '2027-12-10',
    stockHQ: { books: 15, looseTickets: 50 },
    stockBranchA: { books: 10, looseTickets: 40 },
    stockBranchB: { books: 10, looseTickets: 40 },
    stockBranchC: { books: 12, looseTickets: 45 },
    inTransitBranchA: 0,
    inTransitBranchB: 0,
    inTransitBranchC: 0,
    safetyStockBooks: 20,
    primaryBin: 'DM-0391-92',
    updatedAt: new Date().toISOString()
  },
  {
    id: 'scratch-200-019188',
    gameNo: '0191',
    name: '金元寶 (FT-6800 DataMatrix 實拍 019188-086)',
    denomination: 200,
    ticketsPerBook: 100,
    bookPrice: 20000,
    commissionRate: 0.10,
    costPerBook: 18000,
    commissionProfitPerBook: 2000,
    barcode: '019188-086',
    barcodePrefix: '019188',
    qrFormat: 'GAME=0191;PACK=019188;TICKET=086;DENOM=200;TICKETS=100;',
    winRate: 35.80,
    topPrize: '200 萬元 (5個)',
    topPrizeCount: 5,
    status: 'active',
    publishDate: '2026-03-12',
    redemptionEndDate: '2027-12-12',
    stockHQ: { books: 18, looseTickets: 40 },
    stockBranchA: { books: 10, looseTickets: 30 },
    stockBranchB: { books: 10, looseTickets: 30 },
    stockBranchC: { books: 12, looseTickets: 35 },
    inTransitBranchA: 0,
    inTransitBranchB: 0,
    inTransitBranchC: 0,
    safetyStockBooks: 20,
    primaryBin: 'DM-0191-88',
    updatedAt: new Date().toISOString()
  }
];

// Initial active records set to empty arrays for fresh inventory & hardware testing
export const INITIAL_PURCHASE_ORDERS: PurchaseOrder[] = [];
export const INITIAL_TRANSFERS: StoreTransfer[] = [];
export const INITIAL_SALES: ScratchSale[] = [];
export const INITIAL_STOCK_ADJUSTMENTS: StockAdjustment[] = [];
export const INITIAL_INVENTORY_TRANSACTIONS: InventoryTransaction[] = [];

// Sample Demo Data sets (can be loaded on demand via AccountLinkModal or Settings)
export const SAMPLE_PURCHASE_ORDERS: PurchaseOrder[] = [
  {
    id: 'po-scratch-001',
    poNumber: 'PO-LOTTERY-20260824-01',
    supplierName: '台灣彩券股份有限公司（中國信託商業銀行受委託發行）',
    orderDate: '2026-08-20',
    expectedDate: '2026-08-24',
    status: 'receiving',
    totalBooks: 50,
    totalCostAmount: 1710000,
    totalFaceValue: 1900000,
    targetStore: 'HQ',
    notes: '2026春節刮刮樂主打「2,000萬超級紅包」50本批售進貨',
    items: [
      {
        productId: 'scratch-2000-01',
        gameNo: '0824',
        name: '2,000萬超級紅包',
        denomination: 2000,
        barcode: '082401-001',
        orderBooks: 50,
        receivedBooks: 28, // 透過掃描槍已刷入 28 本
        bookPrice: 38000,
        unitCost: 34200,
        ticketsPerBook: 19,
        totalValue: 1900000,
        scannedBookSerials: Array.from({ length: 28 }, (_, i) => `082401-${(1001 + i).toString().padStart(6, '0')}`)
      }
    ]
  },
  {
    id: 'po-scratch-002',
    poNumber: 'PO-LOTTERY-20260823-02',
    supplierName: '台灣彩券股份有限公司',
    orderDate: '2026-08-23',
    expectedDate: '2026-08-26',
    status: 'approved',
    totalBooks: 80,
    totalCostAmount: 1800000,
    totalFaceValue: 2000000,
    targetStore: 'HQ',
    notes: '總部定期補貨批次（1000元與500元刮刮樂）',
    items: [
      {
        productId: 'scratch-1000-01',
        gameNo: '0825',
        name: '1,200萬大富翁',
        denomination: 1000,
        barcode: '082501-001',
        orderBooks: 40,
        receivedBooks: 0,
        bookPrice: 25000,
        unitCost: 22500,
        ticketsPerBook: 25,
        totalValue: 1000000,
        scannedBookSerials: []
      },
      {
        productId: 'scratch-500-01',
        gameNo: '0826',
        name: '五路財神 (頭獎500萬)',
        denomination: 500,
        barcode: '082601-001',
        orderBooks: 40,
        receivedBooks: 0,
        bookPrice: 25000,
        unitCost: 22500,
        ticketsPerBook: 50,
        totalValue: 1000000,
        scannedBookSerials: []
      }
    ]
  }
];

export const SAMPLE_TRANSFERS: StoreTransfer[] = [
  {
    id: 'tr-20260824-001',
    transferNo: 'TR-20260824-001',
    sourceStore: 'HQ',
    targetStore: 'BRANCH_A',
    createdAt: '2026-08-24 09:30',
    dispatchedAt: '2026-08-24 10:00',
    status: 'in_transit',
    totalBooks: 15,
    totalFaceValue: 430000,
    dispatcher: '總店人員',
    notes: '分店 1 熱銷緊急調撥 (含 2000元 5本、500元 10本)',
    items: [
      {
        productId: 'scratch-2000-01',
        gameNo: '0824',
        name: '2,000萬超級紅包',
        denomination: 2000,
        barcode: '4710824002000',
        transferBooks: 5,
        receivedBooks: 0,
        bookPrice: 36000,
        scannedSerials: ['0824-000501', '0824-000502', '0824-000503', '0824-000504', '0824-000505']
      },
      {
        productId: 'scratch-500-01',
        gameNo: '0826',
        name: '五路財神 (頭獎500萬)',
        denomination: 500,
        barcode: '4710826000500',
        transferBooks: 10,
        receivedBooks: 0,
        bookPrice: 25000,
        scannedSerials: Array.from({ length: 10 }, (_, i) => `0826-00010${i + 1}`)
      }
    ]
  },
  {
    id: 'tr-20260823-002',
    transferNo: 'TR-20260823-002',
    sourceStore: 'HQ',
    targetStore: 'BRANCH_B',
    createdAt: '2026-08-23 14:00',
    dispatchedAt: '2026-08-23 15:00',
    receivedAt: '2026-08-23 17:30',
    status: 'received',
    totalBooks: 12,
    totalFaceValue: 300000,
    dispatcher: '總店人員',
    receiver: '分店人員 (掃描簽收訖)',
    notes: '分店 2 開工刮刮樂定期配發',
    items: [
      {
        productId: 'scratch-1000-01',
        gameNo: '0825',
        name: '1,200萬大富翁',
        denomination: 1000,
        barcode: '4710825001000',
        transferBooks: 6,
        receivedBooks: 6,
        bookPrice: 25000,
        scannedSerials: Array.from({ length: 6 }, (_, i) => `0825-00020${i + 1}`)
      },
      {
        productId: 'scratch-300-01',
        gameNo: '0828',
        name: '無敵拉霸機',
        denomination: 300,
        barcode: '4710828000300',
        transferBooks: 6,
        receivedBooks: 6,
        bookPrice: 30000,
        scannedSerials: Array.from({ length: 6 }, (_, i) => `0828-00030${i + 1}`)
      }
    ]
  }
];

export const SAMPLE_SALES: ScratchSale[] = [
  {
    id: 'sale-001',
    saleNo: 'SAL-XY-20260824-001',
    storeId: 'BRANCH_A',
    saleDate: '2026-08-24 11:20',
    cashier: '分店 A 人員',
    paymentMethod: 'linepay',
    invoiceNumber: 'GW-88210001',
    totalAmount: 36000,
    totalCommissionProfit: 3600,
    items: [
      {
        productId: 'scratch-2000-01',
        gameNo: '0824',
        name: '2,000萬超級紅包',
        denomination: 2000,
        barcode: '4710824002000',
        saleType: 'whole_book',
        qty: 1,
        unitPrice: 36000,
        totalAmount: 36000,
        bookSerial: '0824-000501'
      }
    ]
  },
  {
    id: 'sale-002',
    saleNo: 'SAL-ZQ-20260824-002',
    storeId: 'BRANCH_B',
    saleDate: '2026-08-24 13:45',
    cashier: '分店 B 人員',
    paymentMethod: 'cash',
    invoiceNumber: 'GW-88210002',
    totalAmount: 2500,
    totalCommissionProfit: 250,
    items: [
      {
        productId: 'scratch-500-01',
        gameNo: '0826',
        name: '五路財神 (頭獎500萬)',
        denomination: 500,
        barcode: '4710826000500',
        saleType: 'single_ticket',
        qty: 3,
        unitPrice: 500,
        totalAmount: 1500
      },
      {
        productId: 'scratch-1000-01',
        gameNo: '0825',
        name: '1,200萬大富翁',
        denomination: 1000,
        barcode: '4710825001000',
        saleType: 'single_ticket',
        qty: 1,
        unitPrice: 1000,
        totalAmount: 1000
      }
    ]
  },
  {
    id: 'sale-003',
    saleNo: 'SAL-HQ-20260824-003',
    storeId: 'HQ',
    saleDate: '2026-08-24 15:10',
    cashier: '總店人員',
    paymentMethod: 'taiwanpay',
    invoiceNumber: 'GW-88210003',
    totalAmount: 50000,
    totalCommissionProfit: 5000,
    items: [
      {
        productId: 'scratch-1000-01',
        gameNo: '0825',
        name: '1,200萬大富翁',
        denomination: 1000,
        barcode: '4710825001000',
        saleType: 'whole_book',
        qty: 2,
        unitPrice: 25000,
        totalAmount: 50000,
        bookSerial: '0825-000101'
      }
    ]
  },
  {
    id: 'sale-004',
    saleNo: 'SAL-XY-20260823-004',
    storeId: 'BRANCH_A',
    saleDate: '2026-08-23 16:30',
    cashier: '分店 A 人員',
    paymentMethod: 'cash',
    invoiceNumber: 'GW-88209995',
    totalAmount: 25000,
    totalCommissionProfit: 2500,
    items: [
      {
        productId: 'scratch-500-01',
        gameNo: '0826',
        name: '五路財神 (頭獎500萬)',
        denomination: 500,
        barcode: '4710826000500',
        saleType: 'whole_book',
        qty: 1,
        unitPrice: 25000,
        totalAmount: 25000,
        bookSerial: '0826-000088'
      }
    ]
  },
  {
    id: 'sale-005',
    saleNo: 'SAL-ZQ-20260822-005',
    storeId: 'BRANCH_B',
    saleDate: '2026-08-22 19:15',
    cashier: '分店 B 人員',
    paymentMethod: 'credit_card',
    invoiceNumber: 'GW-88208881',
    totalAmount: 60000,
    totalCommissionProfit: 6000,
    items: [
      {
        productId: 'scratch-300-01',
        gameNo: '0828',
        name: '無敵拉霸機',
        denomination: 300,
        barcode: '4710828000300',
        saleType: 'whole_book',
        qty: 2,
        unitPrice: 30000,
        totalAmount: 60000,
        bookSerial: '0828-000033'
      }
    ]
  },
  {
    id: 'sale-006',
    saleNo: 'SAL-XY-20260715-006',
    storeId: 'BRANCH_A',
    saleDate: '2026-07-15 14:20',
    cashier: '分店 A 人員',
    paymentMethod: 'cash',
    invoiceNumber: 'FK-77123456',
    totalAmount: 72000,
    totalCommissionProfit: 7200,
    items: [
      {
        productId: 'scratch-2000-01',
        gameNo: '0824',
        name: '2,000萬超級紅包',
        denomination: 2000,
        barcode: '4710824002000',
        saleType: 'whole_book',
        qty: 2,
        unitPrice: 36000,
        totalAmount: 72000,
        bookSerial: '0824-000311'
      }
    ]
  },
  {
    id: 'sale-007',
    saleNo: 'SAL-ZQ-20260610-007',
    storeId: 'BRANCH_B',
    saleDate: '2026-06-10 17:50',
    cashier: '分店 B 人員',
    paymentMethod: 'linepay',
    invoiceNumber: 'EM-66554433',
    totalAmount: 40000,
    totalCommissionProfit: 4000,
    items: [
      {
        productId: 'scratch-200-01',
        gameNo: '0827',
        name: '百萬年終獎金',
        denomination: 200,
        barcode: '4710827000200',
        saleType: 'whole_book',
        qty: 2,
        unitPrice: 20000,
        totalAmount: 40000,
        bookSerial: '0827-000055'
      }
    ]
  },
  {
    id: 'sale-008',
    saleNo: 'SAL-HQ-20260205-008',
    storeId: 'HQ',
    saleDate: '2026-02-05 10:30',
    cashier: '總店人員',
    paymentMethod: 'cash',
    invoiceNumber: 'CY-55443322',
    totalAmount: 180000,
    totalCommissionProfit: 18000,
    items: [
      {
        productId: 'scratch-2000-01',
        gameNo: '0824',
        name: '2,000萬超級紅包',
        denomination: 2000,
        barcode: '4710824002000',
        saleType: 'whole_book',
        qty: 5,
        unitPrice: 36000,
        totalAmount: 180000,
        bookSerial: '0824-000100'
      }
    ]
  },
  {
    id: 'sale-009',
    saleNo: 'SAL-XY-20251228-009',
    storeId: 'BRANCH_A',
    saleDate: '2025-12-28 15:40',
    cashier: '分店 A 人員',
    paymentMethod: 'cash',
    invoiceNumber: 'AX-44332211',
    totalAmount: 108000,
    totalCommissionProfit: 10800,
    items: [
      {
        productId: 'scratch-2000-01',
        gameNo: '0824',
        name: '2,000萬超級紅包',
        denomination: 2000,
        barcode: '4710824002000',
        saleType: 'whole_book',
        qty: 3,
        unitPrice: 36000,
        totalAmount: 108000,
        bookSerial: '0824-000050'
      }
    ]
  }
];

export const SAMPLE_STOCK_ADJUSTMENTS: StockAdjustment[] = [
  {
    id: 'adj-20260824-001',
    adjNo: 'ADJ-20260824-001',
    storeId: 'BRANCH_A',
    storeName: '分店 1',
    createdAt: '2026-08-24 10:15',
    reason: 'STOCKTAKE_VARIANCE',
    reasonText: '例行性盤點實盤與系統比對調整 (盤盈+1張)',
    operator: '分店 1 人員',
    totalDiffBooks: 0,
    totalDiffAmount: 500,
    status: 'completed',
    notes: '櫃台零散彩券盤點微調',
    items: [
      {
        productId: 'scratch-500-01',
        gameNo: '0826',
        productName: '五路財神 (頭獎500萬)',
        denomination: 500,
        barcode: '082601-001',
        systemBooks: 8,
        actualBooks: 8,
        diffBooks: 0,
        systemTickets: 10,
        actualTickets: 11,
        diffTickets: 1,
        diffAmount: 500,
        notes: '盤盈 1 張'
      }
    ]
  }
];

export const SAMPLE_INVENTORY_TRANSACTIONS: InventoryTransaction[] = [
  {
    id: 'tx-001',
    timestamp: '2026-08-24T15:10:00Z',
    type: 'SALE_OUT',
    docNo: 'SAL-HQ-20260824-003',
    storeId: 'HQ',
    storeName: '總店',
    productId: 'scratch-1000-01',
    gameNo: '0825',
    productName: '1,200萬大富翁',
    topPrize: '1,200 萬元 (5個)',
    denomination: 1000,
    barcode: '082501-001',
    qtyChangeBooks: -2,
    qtyChangeTickets: 0,
    balanceBooksAfter: 60,
    balanceTicketsAfter: 0,
    unitCost: 22500,
    unitPrice: 25000,
    totalAmount: 50000,
    operator: '總店人員',
    notes: '總店櫃台銷售整本 2 本'
  },
  {
    id: 'tx-002',
    timestamp: '2026-08-24T13:45:00Z',
    type: 'SALE_OUT',
    docNo: 'SAL-ZQ-20260824-002',
    storeId: 'BRANCH_B',
    storeName: '分店 2',
    productId: 'scratch-500-01',
    gameNo: '0826',
    productName: '五路財神 (頭獎500萬)',
    topPrize: '500 萬元 (6個)',
    denomination: 500,
    barcode: '082601-001',
    qtyChangeBooks: 0,
    qtyChangeTickets: -3,
    balanceBooksAfter: 8,
    balanceTicketsAfter: 12,
    unitCost: 450,
    unitPrice: 500,
    totalAmount: 1500,
    operator: '分店 2 人員',
    notes: '分店散張零售 3 張'
  },
  {
    id: 'tx-003',
    timestamp: '2026-08-24T11:20:00Z',
    type: 'SALE_OUT',
    docNo: 'SAL-XY-20260824-001',
    storeId: 'BRANCH_A',
    storeName: '分店 1',
    productId: 'scratch-2000-01',
    gameNo: '0824',
    productName: '2,000萬超級紅包',
    topPrize: '2,000 萬元 (8個 + 賓士車 + 100萬)',
    denomination: 2000,
    barcode: '082401-001',
    qtyChangeBooks: -1,
    qtyChangeTickets: 0,
    balanceBooksAfter: 12,
    balanceTicketsAfter: 6,
    unitCost: 32400,
    unitPrice: 36000,
    totalAmount: 36000,
    operator: '分店 1 人員',
    notes: '分店 1 銷售整本 1 本 (現金)'
  },
  {
    id: 'tx-004',
    timestamp: '2026-08-24T10:15:00Z',
    type: 'STOCKTAKE_ADJ',
    docNo: 'ADJ-20260824-001',
    storeId: 'BRANCH_A',
    storeName: '分店 1',
    productId: 'scratch-500-01',
    gameNo: '0826',
    productName: '五路財神 (頭獎500萬)',
    topPrize: '500 萬元 (6個)',
    denomination: 500,
    barcode: '082601-001',
    qtyChangeBooks: 0,
    qtyChangeTickets: +1,
    balanceBooksAfter: 8,
    balanceTicketsAfter: 11,
    unitCost: 450,
    unitPrice: 500,
    totalAmount: 500,
    operator: '分店 1 人員',
    notes: '盤點盤盈調整 +1 張'
  },
  {
    id: 'tx-005',
    timestamp: '2026-08-24T10:00:00Z',
    type: 'TRANSFER_OUT',
    docNo: 'TR-20260824-001',
    storeId: 'HQ',
    storeName: '總店',
    productId: 'scratch-2000-01',
    gameNo: '0824',
    productName: '2,000萬超級紅包',
    topPrize: '2,000 萬元 (8個 + 賓士車 + 100萬)',
    denomination: 2000,
    barcode: '082401-001',
    qtyChangeBooks: -5,
    qtyChangeTickets: 0,
    balanceBooksAfter: 45,
    balanceTicketsAfter: 0,
    unitCost: 32400,
    unitPrice: 36000,
    totalAmount: 180000,
    operator: '總店人員',
    notes: '總部調撥發貨至分店 1 (在途運送中)'
  },
  {
    id: 'tx-006',
    timestamp: '2026-08-24T09:15:00Z',
    type: 'PURCHASE_IN',
    docNo: 'PO-LOTTERY-20260824-01',
    storeId: 'HQ',
    storeName: '總店',
    productId: 'scratch-2000-01',
    gameNo: '0824',
    productName: '2,000萬超級紅包',
    topPrize: '2,000 萬元 (8個 + 賓士車 + 100萬)',
    denomination: 2000,
    barcode: '082401-001',
    qtyChangeBooks: +28,
    qtyChangeTickets: 0,
    balanceBooksAfter: 50,
    balanceTicketsAfter: 0,
    unitCost: 32400,
    unitPrice: 36000,
    totalAmount: 1008000,
    operator: '總店庫房倉管',
    notes: '台彩春節批次第一階段條碼槍掃描驗收入庫 28 本'
  },
  {
    id: 'tx-007',
    timestamp: '2026-08-23T17:30:00Z',
    type: 'TRANSFER_IN',
    docNo: 'TR-20260823-002',
    storeId: 'BRANCH_B',
    storeName: '分店 2',
    productId: 'scratch-1000-01',
    gameNo: '0825',
    productName: '1,200萬大富翁',
    topPrize: '1,200 萬元 (5個)',
    denomination: 1000,
    barcode: '082501-001',
    qtyChangeBooks: +6,
    qtyChangeTickets: 0,
    balanceBooksAfter: 14,
    balanceTicketsAfter: 8,
    unitCost: 22500,
    unitPrice: 25000,
    totalAmount: 150000,
    operator: '分店 2 人員',
    notes: '分店 2 掃描簽收調撥入庫 6 本'
  }
];

// 預設清空歷史舊原始紀錄，僅保留真實系統操作與登入紀錄
export const INITIAL_AUDIT_LOGS: OperationAuditLog[] = [];
export const INITIAL_LOGIN_LOGS: StoreLoginLog[] = [];
export const INITIAL_SHIFT_HANDOVERS: ShiftHandoverReport[] = [];


export function isFormalInbound(storeId: string | undefined, timestamp: string | undefined): boolean {
  return storeId !== 'BRANCH_A' || Date.parse(timestamp || '') >= Date.parse('2026-12-02T00:00:00+08:00');
}
