import { TicketDenomination, ScratchProduct } from '../types';

/**
 * 台灣彩券刮刮樂面額與每本張數標準規則（參考台灣彩券官網 https://www.taiwanlottery.com/instant/games）：
 * - 2,000 元面額（如 2000萬超級紅包）：每本 19 張（張號 001 ~ 019）
 * - 1,000 元面額（如 1200萬大吉利 / 大富翁）：每本 25 張（張號 001 ~ 025）
 * - 500 元面額（如 五路財神、金蛇報喜、金馬獎）：每本 50 張（張號 001 ~ 050）
 * - 300 元面額（如 海底大尋寶、無敵拉霸機）：每本 100 張（張號 001 ~ 100）
 * - 200 元面額（如 百萬年終獎金）：每本 100 張（張號 001 ~ 100）
 * - 100 元面額（如 錢進888、好運發發發）：每本 100 張（張號 001 ~ 100）
 * 
 * 註：台彩官方樣張標準券面右上角印有條碼圖示與號碼，格式為「本號-張號」，
 * 例如附檔樣張「錢進888」右上角條碼標示為「123456-001」，
 * 其中 123456 為本號/包號，001 為第一張，整本總共 100 張（123456-001 至 123456-100）。
 */
export const getStandardTicketsPerBook = (denomination: number): number => {
  switch (denomination) {
    case 2000:
      return 19;
    case 1000:
      return 25;
    case 500:
      return 50;
    case 300:
      return 100;
    case 200:
      return 100;
    case 100:
      return 100;
    default:
      throw new Error(`未知的刮刮樂面額：${denomination} 元，無法判定標準每本張數，請先向台彩核對並在主檔設定`);
  }
};

export type BarcodeFormatType = 
  | 'taiwan_standard' // 如 123456-001 (台彩官網標準券號，帶連字號)
  | 'taiwan_game_book' // 如 0888-123456-001
  | 'numeric_continuous' // 如 123456001 (條碼槍無連字號讀取)
  | 'datamatrix_f6800' // 合創 F6800 二維 DataMatrix 專屬解碼格式 (含 GS1 / HEX / 微型長方形碼)
  | 'ean13' // 如 4710888123456
  | 'qr_code' // 如 GAME=0888;PACK=123456;TICKET=001
  | 'book_serial' // 如 123456 (整本條碼)
  | 'unknown';

export interface F6800DataMatrixDecodeInfo {
  rawInput: string;
  normalizedPayload: string;
  isDataMatrix: boolean;
  isHexDecoded: boolean;
  gs1ControlDetected: boolean;
  strippedAimId?: string;
  strippedCodeId?: string;
  extractedGameNo?: string;
  hasExplicitGameNo?: boolean;
  extractedBookSerial?: string;
  extractedTicketNoStr?: string;
}

export interface ParsedLotteryBarcode {
  rawInput: string;
  cleanCode: string;
  format: BarcodeFormatType;
  gameNo?: string; // 期別代碼 (如 5162, 5171, 0888, 0824)
  hasExplicitGameNo?: boolean; // 條碼本身是否明確內嵌 4 碼期別代碼（10碼 0038460037 或 6碼-3碼 038460-037 僅含冊號+張號，不含期別）
  bookSerial: string; // 6 碼本號/包號 (如 038460, 123456)
  ticketNo?: number; // 數字張號 (如 37, 1)
  ticketNoString?: string; // 3位格式化張號 (如 "037", "001")
  standardTicketCode: string; // 台彩標準票號格式 (如 "038460-037", "123456-001")
  continuousCode: string; // 連續純數字格式 (如 "038460037", "123456001")
  isFirstTicket: boolean; // 是否為該本第一張 (001 或 000)
  isWholeBookScan: boolean; // 是否為整本掃描 (本號或第一張)
  isComplete: boolean; // 條碼是否完整有效（張號需介於 001~100 且未掉字）
  matchedProduct?: ScratchProduct;
  strippedAimId?: string; // 合創 F6800 AIM ID 前綴 (如 ]C1, ]Q1, ]E0, ]d2)
  strippedCodeId?: string; // 合創 F6800 Code ID 單字元前綴 (如 j, d, Q, s, e, u, w, x)
  isHexDecoded?: boolean; // 是否經由十六進位自動還原
  gs1ControlDetected?: boolean; // 是否包含 GS1 (0x1D / [)> / AI) 控制碼並完成解析
}

/**
 * 期數（期別代碼 GameNo）格式檢核防呆：
 * 台彩刮刮樂標準期別為 4 碼數字（例如 5162、5169、5171、5172、0824、0888）
 */
export const validateTaiwanLotteryGameNo = (
  rawGameNo: string
): { valid: boolean; normalized: string; message?: string } => {
  const clean = normalizeImeBarcodeCharacters(rawGameNo || '').trim();
  if (!clean) {
    return { valid: false, normalized: '', message: '期別代碼不可為空白，請輸入 4 碼台彩期別（如 5162、5171、0824）！' };
  }
  if (!/^\d{4}$/.test(clean)) {
    return {
      valid: false,
      normalized: clean,
      message: `期別代碼 [${clean}] 格式不符！台彩刮刮樂期別須為 4 碼純數字（例如 5162、5171、0824），請勿直接填入 6 碼冊號或票號。`
    };
  }
  return { valid: true, normalized: clean };
};

/**
 * 嘗試將合創 F6800 輸出之十六進位 (Hexadecimal) 字串還原為 ASCII 條碼內容
 * 支援：
 * - 顯式前綴：0x3031393138382d303836 或 HEX:3031393138382d303836
 * - 隱式 ASCII Hex：如 3031393138382d303836 -> "019188-086" 或 303139313838303836 -> "019188086"
 */
export const tryDecodeHexBarcodePayload = (input: string): { decoded: string; isHex: boolean } => {
  const trimmed = (input || '').trim();
  let hexCandidate = '';
  let explicitPrefix = false;

  if (/^(?:0x|HEX:)/i.test(trimmed)) {
    hexCandidate = trimmed.replace(/^(?:0x|HEX:)/i, '').replace(/\s+/g, '');
    explicitPrefix = true;
  } else if (
    trimmed.length >= 16 &&
    trimmed.length % 2 === 0 &&
    /^[0-9a-fA-F]+$/.test(trimmed)
  ) {
    // 檢查是否每個 Byte 皆對應 ASCII 數字 (0x30~0x39)、連字號 '-' (0x2D)、分號 ';' (0x3B)、等號 '=' (0x3D) 或大寫字母 (0x41~0x5A)
    // 且至少包含 2d/2D 或所有偶數位元組為 '3' (代表 ASCII 數字串)，避免將一般十進位長碼誤判為 Hex
    const hasHexLetters = /[a-fA-F]/.test(trimmed);
    let allAsciiDigitBytes = true;
    for (let i = 0; i < trimmed.length; i += 2) {
      const byteHex = trimmed.slice(i, i + 2).toUpperCase();
      if (!/^3[0-9]$/.test(byteHex) && byteHex !== '2D') {
        allAsciiDigitBytes = false;
        break;
      }
    }
    if (hasHexLetters || allAsciiDigitBytes) {
      hexCandidate = trimmed;
    }
  }

  if (!hexCandidate || hexCandidate.length < 12 || hexCandidate.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(hexCandidate)) {
    return { decoded: trimmed, isHex: false };
  }

  let ascii = '';
  for (let i = 0; i < hexCandidate.length; i += 2) {
    const code = parseInt(hexCandidate.slice(i, i + 2), 16);
    if (Number.isNaN(code) || (code < 0x20 && code !== 0x1D && code !== 0x1E) || code > 0x7E) {
      return { decoded: trimmed, isHex: false };
    }
    ascii += String.fromCharCode(code);
  }

  // 驗證還原後是否為有效條碼字元
  if (explicitPrefix || /^(?:\d{2,8}-\d{2,4}|\d{3,6}-\d{1,6}-\d{2,4}|\d{6,32}|GAME=.+)$/i.test(ascii.trim())) {
    return { decoded: ascii.trim(), isHex: true };
  }

  return { decoded: trimmed, isHex: false };
};

const IME_BARCODE_CHAR_MAP: Record<string, string> = {
  // 注音輸入法上方數字列與連字號
  'ㄢ': '0', 'ㄅ': '1', 'ㄉ': '2', 'ˇ': '3', 'ˋ': '4',
  'ㄓ': '5', 'ˊ': '6', '˙': '7', 'ㄚ': '8', 'ㄞ': '9', 'ㄦ': '-',
  // 倉頡輸入法 A~Z 字根對照 (防止倉頡狀態下刷入英文前綴或 QR 鍵值如 GAME= / PACK=)
  '日': 'A', '月': 'B', '金': 'C', '木': 'D', '水': 'E', '火': 'F', '土': 'G',
  '竹': 'H', '戈': 'I', '十': 'J', '大': 'K', '中': 'L', '一': 'M', '弓': 'N',
  '人': 'O', '心': 'P', '手': 'Q', '口': 'R', '尸': 'S', '廿': 'T', '山': 'U',
  '女': 'V', '田': 'W', '難': 'X', '卜': 'Y', '重': 'Z',
  // 全形數字、連字號與標點
  '０': '0', '１': '1', '２': '2', '３': '3', '４': '4',
  '５': '5', '６': '6', '７': '7', '８': '8', '９': '9',
  '－': '-', '—': '-', '–': '-', 'ー': '-', '；': ';', '＝': '=', '］': ']'
};

export const normalizeImeBarcodeCharacters = (input: string): string => {
  if (!input) return '';
  let out = '';
  for (const ch of String(input)) {
    if (IME_BARCODE_CHAR_MAP[ch] !== undefined) {
      out += IME_BARCODE_CHAR_MAP[ch];
    } else {
      const code = ch.charCodeAt(0);
      // 全形英文字母 Ａ~Ｚ (FF21~FF3A) / ａ~ｚ (FF41~FF5A)
      if ((code >= 0xFF21 && code <= 0xFF3A) || (code >= 0xFF41 && code <= 0xFF5A)) {
        out += String.fromCharCode(code - 0xFEE0);
      } else {
        out += ch;
      }
    }
  }
  return out;
};

/**
 * 依據《合創企業 F6800 系列 二維桌上型掃描器使用手冊》規範：
 * 自動剝離 STX(0x02)/ETX(0x03)/CR/LF/TAB 控制字元、ISO/IEC 15434 標頭、AIM ID (如 ]C1, ]E0, ]Q1, ]d1~]d6) 與 F6800 Code ID 單字元前綴，
 * 並內建中文輸入法（注音／倉頡／全形字元）無損半形英數轉換防呆。
 */
export const stripF6800HardwarePrefixAndTerminators = (
  rawInput: string,
  options: { stripAimId?: boolean; stripCodeId?: boolean; preserveGs1Separator?: boolean } = { stripAimId: true, stripCodeId: true, preserveGs1Separator: false }
): {
  cleanCode: string;
  strippedAimId?: string;
  strippedCodeId?: string;
  gs1ControlDetected?: boolean;
} => {
  const raw = normalizeImeBarcodeCharacters(rawInput || '');
  const gs1ControlDetected =
    raw.includes('\x1D') ||
    raw.includes('\x1E') ||
    raw.includes('[)>') ||
    /\(\d{2}\)\d+/.test(raw);

  // 1. 將 GS (0x1D) / RS (0x1E) 視需求轉換為分隔符或移除，並移除 STX (0x02)、ETX (0x03)、EOT (0x04)、CR、LF、TAB
  let working = raw
    .replace(/\[\)>\x1E?0[56]\x1D?/g, '') // 移除 ISO/IEC 15434 Macro 05/06 標頭
    .replace(/[\x1D\x1E]+/g, options.preserveGs1Separator ? '|' : '')
    .replace(/[\x00-\x1F\x7F]+/g, '')
    .trim();

  let strippedAimId: string | undefined;
  let strippedCodeId: string | undefined;

  // 2. 剝離 ISO/IEC 15424 AIM ID 前綴 (3 碼，格式為 ]cm，如 ]C1, ]C0, ]E0, ]Q1, ]d1~]d6, ]I0, ]A0)
  if (options.stripAimId !== false) {
    const aimMatch = working.match(/^(\][A-Za-z][0-9])(.+)$/);
    if (aimMatch) {
      strippedAimId = aimMatch[1];
      working = aimMatch[2].trim();
    }
  }

  // 3. 剝離合創 F6800 專屬單字元 Code ID 前綴 (如 j=Code128, d=EAN13, Q/s=QR, u/w/x=DataMatrix, e=ITF25, b=Code39)
  if (options.stripCodeId !== false) {
    const codeIdMatch = working.match(
      /^([jdQsebcuwxzA-Z])((?:\d{3,6}-\d{1,6}-\d{2,4})|(?:\d{2,8}-\d{2,4})|(?:\d{6,32}(?:\|\d+)*)|(?:0x[0-9a-fA-F]{12,})|(?:HEX:[0-9a-fA-F]{12,})|(?:[0-9a-fA-F]{16,40})|(?:\(\d{2}\).+)|(?:GAME=.+)|(?:PACK=.+))$/i
    );
    if (codeIdMatch) {
      // 若整個字串本身就是純 Hex (例如 303139...)，首字為數字不會進來；若首字為 u/w/x 後接 Hex 或數字則剝離
      strippedCodeId = codeIdMatch[1];
      working = codeIdMatch[2].trim();
    }
  }

  return {
    cleanCode: working.replace(/\s+/g, ''),
    strippedAimId,
    strippedCodeId,
    gs1ControlDetected
  };
};

/**
 * 合創 F6800 二維 DataMatrix 系統級專用解碼器：
 * 支援：
 * 1. 台彩刮刮樂右上角微型長方形 DataMatrix (ECC 200 矩形碼，如 019188-086 或實拍 10 碼前導 0 格式 0019188086)
 * 2. F6800 AIM ID (]d1~]d6) 與 Code ID (u, w, x) 自動識別
 * 3. GS1 DataMatrix 控制碼 (0x1D Group Separator、ISO 15434 [)> 標頭、以及 (01)/(21)/(10) AI 標籤)
 * 4. 十六進位 (Hexadecimal) 原始碼流自動還原 (如 3031393138382d303836 -> 019188-086)
 * 5. 無分隔符連號自動切分還原期別、冊號、張號
 */
export const decodeF6800DataMatrixPayload = (rawInput: string): F6800DataMatrixDecodeInfo => {
  const preStripped = stripF6800HardwarePrefixAndTerminators(rawInput, {
    stripAimId: true,
    stripCodeId: true,
    preserveGs1Separator: true
  });

  // 檢查是否為十六進位編碼
  const hexCheck = tryDecodeHexBarcodePayload(preStripped.cleanCode.replace(/\|/g, ''));
  let working = hexCheck.isHex ? hexCheck.decoded : preStripped.cleanCode;

  const isDataMatrixByPrefix =
    Boolean(preStripped.strippedAimId && preStripped.strippedAimId.toLowerCase().startsWith(']d')) ||
    Boolean(preStripped.strippedCodeId && ['u', 'w', 'x'].includes(preStripped.strippedCodeId));

  let extractedGameNo: string | undefined;
  let hasExplicitGameNo = false;
  let extractedBookSerial: string | undefined;
  let extractedTicketNoStr: string | undefined;

  // 處理 GS1 括號 AI 格式，例如 (01)04710824002001(21)019188086 或 (10)0824(21)019188-086
  if (/\(\d{2}\)/.test(working)) {
    const ai10 = working.match(/\(10\)([0-9]{4})/);
    const ai01 = working.match(/\(01\)0?471([0-9]{4})/);
    const ai21 = working.match(/\(21\)([0-9-]{6,16})/);
    if (ai10) {
      extractedGameNo = ai10[1];
      hasExplicitGameNo = true;
    } else if (ai01) {
      extractedGameNo = ai01[1];
      hasExplicitGameNo = true;
    }

    if (ai21) {
      working = ai21[1];
    } else {
      working = working.replace(/\(\d{2}\)/g, '');
    }
  }

  // 處理含有 GS1 Group Separator (| 即 0x1D) 的分段格式
  // 例如：019188|086、0824|019188|086、或 0104710824002001|21019188086
  if (working.includes('|')) {
    const segments = working.split('|').filter(Boolean);
    if (segments.length === 2 && /^\d{6}$/.test(segments[0]) && /^\d{3}$/.test(segments[1])) {
      extractedBookSerial = segments[0];
      extractedTicketNoStr = segments[1];
      working = `${segments[0]}-${segments[1]}`;
    } else if (segments.length >= 3 && /^\d{4}$/.test(segments[0]) && /^\d{6}$/.test(segments[1]) && /^\d{3}$/.test(segments[2])) {
      extractedGameNo = segments[0];
      hasExplicitGameNo = true;
      extractedBookSerial = segments[1];
      extractedTicketNoStr = segments[2];
      working = `${segments[0]}-${segments[1]}-${segments[2]}`;
    } else {
      // 尋找 21 開頭之 GS1 序號段 (AI 21 = Serial Number)
      const ai21Seg = segments.find(s => /^21(\d{6}-\d{3}|\d{9}|\d{10}|\d{13})$/.test(s));
      const ai01Seg = segments.find(s => /^010?471(\d{4})/.test(s));
      if (ai01Seg) {
        const m = ai01Seg.match(/^010?471(\d{4})/);
        if (m) {
          extractedGameNo = m[1];
          hasExplicitGameNo = true;
        }
      }
      if (ai21Seg) {
        working = ai21Seg.slice(2);
      } else {
        working = segments.join('');
      }
    }
  }

  const normalizedPayload = working.replace(/\|/g, '');
  const is10DigitLeadingZeroDm = /^0\d{9}$/.test(normalizedPayload);
  if (is10DigitLeadingZeroDm) {
    if (!extractedBookSerial) extractedBookSerial = normalizedPayload.slice(1, 7);
    if (!extractedTicketNoStr) extractedTicketNoStr = normalizedPayload.slice(7, 10);
    // 注意：台彩 10 碼前導 0 DataMatrix (如 0038460037 -> 冊號 038460、張號 037) 前 4 碼為冊號前綴而非期別 (如 5171)，禁止硬套為 extractedGameNo
  }

  const isDataMatrix =
    isDataMatrixByPrefix ||
    hexCheck.isHex ||
    Boolean(preStripped.gs1ControlDetected) ||
    is10DigitLeadingZeroDm ||
    /^\d{6}-\d{3}$/.test(normalizedPayload) ||
    /^\d{9}$/.test(normalizedPayload) ||
    /^\d{15,32}$/.test(normalizedPayload);

  return {
    rawInput,
    normalizedPayload,
    isDataMatrix,
    isHexDecoded: hexCheck.isHex,
    gs1ControlDetected: Boolean(preStripped.gs1ControlDetected),
    strippedAimId: preStripped.strippedAimId,
    strippedCodeId: preStripped.strippedCodeId,
    extractedGameNo,
    hasExplicitGameNo,
    extractedBookSerial: extractedBookSerial || (/^\d{6}-\d{3}$/.test(normalizedPayload) ? normalizedPayload.slice(0, 6) : undefined),
    extractedTicketNoStr: extractedTicketNoStr || (/^\d{6}-\d{3}$/.test(normalizedPayload) ? normalizedPayload.slice(7, 10) : undefined)
  };
};

/**
 * 智慧解析台彩刮刮樂條碼（內建合創 FT-6800 二維桌上型掃描器前綴、GS1 控制碼、十六進位解碼與微型長方形 DataMatrix 解析）：
 * 支援輸入格式：
 * 1. 附檔實拍標準券號與 FT-6800 DataMatrix：039192-036、019188-086、0019188086 (10碼前導0實拍碼) 或 123456-001 (本號-張號)
 * 2. 帶期別券號：0391-039192-036 或 0888-123456-001
 * 3. 條碼槍讀取純數字：039192036、019188086、0019188086、123456001 或 0888123456001
 * 4. 台彩微型長方形 DataMatrix 長碼 (15~32位)：自動萃取內嵌之期別(4碼)+本號(6碼)+張號(3碼)
 * 5. 商品條碼 EAN-13：4710824002001
 * 6. 台彩 QR Code：GAME=0391;PACK=039192;TICKET=036;DENOM=200;
 * 7. 整本本號：039192、123456 或 019188
 * 8. 合創 FT-6800 帶 AIM ID (]d2, ]C1) / Code ID (u, w, x, j, Q) / GS1 (0x1D, [)>) / Hex 編碼之條碼
 */
export const parseTaiwanLotteryBarcode = (
  scannedInput: string,
  products?: ScratchProduct[]
): ParsedLotteryBarcode => {
  const dmDecoded = decodeF6800DataMatrixPayload(scannedInput);
  const clean = dmDecoded.normalizedPayload;
  const strippedAimId = dmDecoded.strippedAimId;
  const strippedCodeId = dmDecoded.strippedCodeId;

  let format: BarcodeFormatType = 'unknown';
  let gameNo: string | undefined = dmDecoded.extractedGameNo;
  let hasExplicitGameNo = Boolean(dmDecoded.hasExplicitGameNo);
  let bookSerial = dmDecoded.extractedBookSerial || '';
  let ticketNo: number | undefined;
  let ticketNoString: string | undefined = dmDecoded.extractedTicketNoStr;
  let isComplete = true;

  if (ticketNoString && ticketNo === undefined) {
    ticketNo = parseInt(ticketNoString, 10);
  }

  // 1. 檢查是否為 QR Code / DataMatrix 鍵值格式
  if (clean.includes('GAME=') || clean.includes('PACK=') || clean.includes('TICKET=')) {
    format = 'qr_code';
    const gameMatch = clean.match(/GAME=([A-Za-z0-9]+)/);
    const packMatch = clean.match(/PACK=([A-Za-z0-9]+)/);
    const ticketMatch = clean.match(/TICKET=([0-9]+)/);

    if (gameMatch) {
      gameNo = gameMatch[1];
      hasExplicitGameNo = true;
    }
    if (packMatch) bookSerial = packMatch[1];
    if (ticketMatch) {
      ticketNo = parseInt(ticketMatch[1], 10);
      ticketNoString = ticketNo.toString().padStart(3, '0');
    }
  }
  // 2. 檢查是否為台彩官網標準券號格式 (如 019188-086、123456-001 或 0888-123456-001)
  else if (/^(\d{3,6})-(\d{1,6})-(\d{2,4})$/.test(clean)) {
    // 格式：0888-019188-086 (期別-本號-張號)
    format = 'taiwan_game_book';
    const parts = clean.split('-');
    gameNo = parts[0];
    hasExplicitGameNo = true;
    bookSerial = parts[1];
    ticketNo = parseInt(parts[2], 10);
    ticketNoString = parts[2].padStart(3, '0');
  } else if (/^(\d{2,8})-(\d{2,4})$/.test(clean)) {
    // 格式：038460-037、019188-086、123456-001、082401-001 或 024-049 (實拍刮刮樂右上角標準券號：本號-張號，不含顯式期別)
    format = 'taiwan_standard';
    const parts = clean.split('-');
    bookSerial = parts[0];
    ticketNo = parseInt(parts[1], 10);
    ticketNoString = parts[1].padStart(3, '0');
    if (bookSerial.length < 3 || parts[1].length < 3) {
      isComplete = false;
    }
  }
  // 3. 檢查純數字長度 (包含實拍 DataMatrix 10碼前導0、9碼、12~14碼、或 15~32碼加密長串)
  else if (/^\d+$/.test(clean)) {
    // 實拍 DataMatrix 10 碼格式：前導 '0' + 6 位本號 + 3 位張號 (例如 0038460037 -> 本號 038460、張號 037)
    if (clean.length === 10 && clean.startsWith('0')) {
      format = 'datamatrix_f6800';
      bookSerial = clean.slice(1, 7);
      ticketNoString = clean.slice(7, 10);
      ticketNo = parseInt(ticketNoString, 10);
    } else if (clean.length === 11 && clean.startsWith('00')) {
      // FT-6800 掃碼異常多出 1 位前導 '0' 容錯：'00' + 6 位本號 + 3 位合法張號 001~100 (例如 00019190094 -> 019190-094)
      const candidateTicket = parseInt(clean.slice(8, 11), 10);
      if (candidateTicket >= 1 && candidateTicket <= 100) {
        format = 'datamatrix_f6800';
        bookSerial = clean.slice(2, 8);
        ticketNoString = clean.slice(8, 11);
        ticketNo = candidateTicket;
      } else {
        format = 'numeric_continuous';
        bookSerial = clean.slice(0, -3);
        ticketNoString = clean.slice(-3);
        ticketNo = candidateTicket;
        isComplete = false;
      }
    } else if (clean.length === 10) {
      format = 'numeric_continuous';
      bookSerial = clean.slice(0, 7);
      ticketNoString = clean.slice(7, 10);
      ticketNo = parseInt(ticketNoString, 10);
    }
    // 若長度為 9 位 (例如 019188086 = 6位本號 + 3位張號；注意：若為 10 碼掉尾碼如 001918808，張號 808 > 100 會判定為 isComplete = false)
    else if (clean.length === 9) {
      format = 'numeric_continuous';
      bookSerial = clean.slice(0, 6);
      ticketNoString = clean.slice(6);
      ticketNo = parseInt(ticketNoString, 10);
      if (clean.startsWith('00') && (ticketNo === undefined || ticketNo > 100 || ticketNo < 1)) {
        isComplete = false;
      }
    }
    // 若長度為 12 ~ 14 位 (例如 0888019188086 = 4位期別 + 6位本號 + 3位張號)
    else if (clean.length >= 12 && clean.length <= 14) {
      if (clean.startsWith('471')) {
        format = 'ean13';
        // EAN: 471 + 4位期別(0888) + 3位本號 + 3位張號
        gameNo = clean.slice(3, 7);
        hasExplicitGameNo = true;
        bookSerial = clean.slice(7, 10);
        ticketNoString = clean.slice(10, 13);
        ticketNo = parseInt(ticketNoString, 10);
      } else {
        format = 'numeric_continuous';
        gameNo = clean.slice(0, 4);
        hasExplicitGameNo = true;
        bookSerial = clean.slice(4, 10);
        ticketNoString = clean.slice(10, 13);
        ticketNo = parseInt(ticketNoString, 10);
      }
    }
    // 若長度為 15 ~ 32 位 (台彩微型 DataMatrix ECC 200 高密度長碼，含檢核碼/防偽碼)
    // 結構 A: 4位期別 + 6位本號 + 3位張號(001~100) + 檢核碼
    // 結構 B: 6位本號 + 3位張號(001~100) + 檢核碼
    else if (clean.length >= 15 && clean.length <= 32) {
      format = 'numeric_continuous';
      const candidateTicketWithGame = parseInt(clean.slice(10, 13), 10);
      const candidateTicketNoGame = parseInt(clean.slice(6, 9), 10);
      if (candidateTicketWithGame >= 1 && candidateTicketWithGame <= 100) {
        gameNo = clean.slice(0, 4);
        hasExplicitGameNo = true;
        bookSerial = clean.slice(4, 10);
        ticketNo = candidateTicketWithGame;
        ticketNoString = clean.slice(10, 13);
      } else if (candidateTicketNoGame >= 1 && candidateTicketNoGame <= 100) {
        bookSerial = clean.slice(0, 6);
        ticketNo = candidateTicketNoGame;
        ticketNoString = clean.slice(6, 9);
      } else {
        gameNo = clean.slice(0, 4);
        hasExplicitGameNo = true;
        bookSerial = clean.slice(4, 10);
        ticketNoString = clean.slice(10, 13);
        ticketNo = parseInt(ticketNoString, 10);
        // 兩種結構都找不到 001~100 的張號：是亂碼或兩張券相接，不可猜測成某一本
        isComplete = false;
      }
    }
    // 若長度為 6 位 (如 019188 或 123456 整本本號)
    else if (clean.length === 6) {
      format = 'book_serial';
      bookSerial = clean;
      ticketNo = 1;
      ticketNoString = '001';
    }
    // 若長度為 4 位 (台彩 4 碼期別，如 0824, 0826, 0888, 5171)
    else if (clean.length === 4) {
      format = 'taiwan_game_book';
      gameNo = clean;
      hasExplicitGameNo = true;
      bookSerial = clean;
      ticketNo = 1;
      ticketNoString = '001';
    }
    // 其它長度 (7~8位或11位等)，通常為條碼槍掉字殘缺碼
    else if (clean.length > 6) {
      format = 'numeric_continuous';
      bookSerial = clean.slice(0, -3);
      ticketNoString = clean.slice(-3);
      ticketNo = parseInt(ticketNoString, 10);
      isComplete = false;
    } else {
      bookSerial = clean;
      isComplete = false;
    }
  } else {
    bookSerial = clean;
    isComplete = false;
  }

  // 檢查張號合法範圍 (刮刮樂每本最多 100 張，張號必須介於 1 ~ 100；000 僅允許測試本頭相容)
  if (format === 'unknown' || !bookSerial || bookSerial.length < 3) {
    isComplete = false;
  }
  // 本號不會全為 0（多半是掃描器重複送出 0 的亂碼）
  if (/^0{6,}$/.test(bookSerial)) {
    isComplete = false;
  }
  if (ticketNo !== undefined && (Number.isNaN(ticketNo) || ticketNo < 0 || ticketNo > 100)) {
    isComplete = false;
  }

  // 整理標準化標記
  if (!bookSerial) bookSerial = clean;
  if (ticketNoString === undefined && ticketNo !== undefined) {
    ticketNoString = ticketNo.toString().padStart(3, '0');
  }
  const safeTicketStr = ticketNoString || '001';
  const standardTicketCode = `${bookSerial}-${safeTicketStr}`;
  const continuousCode = `${bookSerial}${safeTicketStr}`;
  const isFirstTicket = ticketNo === 1 || ticketNo === 0;
  const isWholeBookScan = format === 'book_serial' || isFirstTicket;

  // 若提供商品清單，進行嚴格匹配（優先匹配已入庫本號清冊 activeBookInventory，杜絕 10 碼實拍碼冊號前 4 碼誤當期別）
  let matchedProduct: ScratchProduct | undefined;
  if (products && products.length > 0) {
    // 1) 若條碼帶有顯式期別 (如 0888-330100-001 或 GAME=5171;...)，且該期別存在於主檔，優先鎖定顯式期別（除非該本號已明確入庫於指定品項）
    if (bookSerial && bookSerial.length >= 5) {
      matchedProduct = products.find(p =>
        Object.values(p.activeBookInventory || {}).some(storeList =>
          (storeList || []).some(
            b =>
              b.bookSerial === bookSerial ||
              b.ticketBarcodes?.includes(clean) ||
              b.ticketBarcodes?.includes(standardTicketCode)
          )
        )
      );
    }

    // 2) 完整券號完全相符（若有正式期別主檔與誤建佔位主檔同時帶 123456-001，優先匹配正式期別）
    if (!matchedProduct) {
      matchedProduct =
        products.find(
          p =>
            !isLegacyPlaceholderProduct(p) &&
            (p.barcode === clean || p.barcode === standardTicketCode || p.barcode === continuousCode)
        ) ||
        products.find(
          p => p.barcode === clean || p.barcode === standardTicketCode || p.barcode === continuousCode
        );
    }

    // 3) 本號前綴完全相等（優先匹配正式期別主檔）
    if (!matchedProduct && bookSerial) {
      matchedProduct =
        products.find(p => !isLegacyPlaceholderProduct(p) && p.barcodePrefix === bookSerial) ||
        products.find(p => p.barcodePrefix === bookSerial);
    }

    // 4) 顯式期別完全相等
    if (!matchedProduct && hasExplicitGameNo && gameNo) {
      matchedProduct = products.find(p => p.gameNo === gameNo);
    }

    // 5) 相容樣張冊號前 4 碼等於既有主檔期別（如 082401-001 -> 0824、039192-036 -> 0391）：
    //    僅當主檔非誤建佔位項且其條碼前綴確實以該 4 碼開頭時才採用，防止誤建之 0406 期攔截實體 5171 期散票！
    if (!matchedProduct && !hasExplicitGameNo && bookSerial.length >= 4) {
      const candidatePrefixGame = bookSerial.slice(0, 4);
      const byPrefixGame = products.find(
        p =>
          p.gameNo === candidatePrefixGame &&
          !isLegacyPlaceholderProduct(p) &&
          ((p.barcodePrefix && p.barcodePrefix.startsWith(candidatePrefixGame)) ||
            (p.barcode && p.barcode.startsWith(candidatePrefixGame)))
      );
      if (byPrefixGame) {
        matchedProduct = byPrefixGame;
        gameNo = byPrefixGame.gameNo;
      }
    }

    if (matchedProduct && !hasExplicitGameNo) {
      gameNo = matchedProduct.gameNo;
    }
  }

  return {
    rawInput: scannedInput,
    cleanCode: clean,
    format,
    gameNo,
    hasExplicitGameNo,
    bookSerial,
    ticketNo,
    ticketNoString,
    standardTicketCode,
    continuousCode,
    isFirstTicket,
    isWholeBookScan,
    isComplete,
    matchedProduct,
    strippedAimId,
    strippedCodeId,
    isHexDecoded: dmDecoded.isHexDecoded,
    gs1ControlDetected: dmDecoded.gs1ControlDetected
  };
};

export interface ExpandedBookBarcodeInfo {
  basePrefix: string; // 如 123456 或 082401
  bookSerial: string; // 本號識別，如 123456 或 082401
  denomination: TicketDenomination;
  ticketCount: number; // 如 100, 50, 25, 19
  numberingBase: 0 | 1; // 0 代表 000~099，1 代表 001~100
  startTicket: string; // 如 123456-001 (標準台彩格式)
  endTicket: string; // 如 123456-100
  displayRange: string; // 如 123456-001 ~ 123456-100 (共 100 張)
  ticketBarcodes: string[]; // 包含所有單張標準券號與連續條碼
}

/**
 * 依據掃描的第一張條碼與彩券面額，自動展開該本完整張數條碼清單
 * 依據台彩官方標準（如附檔 123456-001）：
 * - 2,000 元面額：001 ~ 019（共 19 張）
 * - 1,000 元面額：001 ~ 025（共 25 張）
 * - 500 元面額：001 ~ 050（共 50 張）
 * - 300 / 200 / 100 元面額：001 ~ 100（共 100 張）
 * 
 * 為了保證全方位掃描相容度：
 * 同時收錄台彩標準破折號格式（123456-001）、連續純數字條碼（123456001）與 10 碼前導 0 DataMatrix（0123456001）！
 */
export const expandBookBarcodeRange = (
  scannedCode: string,
  denomination: TicketDenomination,
  customTicketsPerBook?: number
): ExpandedBookBarcodeInfo => {
  const parsed = parseTaiwanLotteryBarcode(scannedCode);
  const ticketCount = customTicketsPerBook || getStandardTicketsPerBook(denomination);
  const bookSerial = parsed.bookSerial || '123456';
  const isZeroBased = parsed.ticketNoString === '000';
  const startIdx = isZeroBased ? 0 : 1;
  const endIdx = isZeroBased ? ticketCount - 1 : ticketCount;

  const ticketBarcodes: string[] = [];
  for (let i = startIdx; i <= endIdx; i++) {
    const n = i.toString().padStart(3, '0');
    ticketBarcodes.push(`${bookSerial}-${n}`, `${bookSerial}${n}`);
    if (bookSerial.length === 6) {
      ticketBarcodes.push(`0${bookSerial}${n}`);
    }
  }

  const startTicket = `${bookSerial}-${startIdx.toString().padStart(3, '0')}`;
  const endTicket = `${bookSerial}-${endIdx.toString().padStart(3, '0')}`;
  const displayRange = `${startTicket} ~ ${endTicket} (共 ${ticketCount} 張)`;

  return {
    basePrefix: bookSerial,
    bookSerial,
    denomination,
    ticketCount,
    numberingBase: isZeroBased ? 0 : 1,
    startTicket,
    endTicket,
    displayRange,
    ticketBarcodes
  };
};

export interface ConsecutiveTicketRangeExpansion {
  ok: boolean;
  errorCode?: string;
  message: string;
  product?: ScratchProduct;
  gameNo?: string;
  bookSerial: string;
  startTicketNo: number;
  endTicketNo: number;
  startTicketCode: string;
  endTicketCode: string;
  ticketSerials: string[];
  qty: number;
  unitPrice: number;
  totalAmount: number;
}

/**
 * 整本與連號區間快刷展開：
 * 支援顧客一次購買多張連號（例如掃描起始張號 123456-011 與結束張號 123456-020），
 * 自動驗證是否為同一本彩券、合法張號區間，並展開區間內每一張標準券號與應收總金額。
 */
export const expandConsecutiveTicketRange = (
  startBarcodeInput: string,
  endBarcodeInput: string,
  products?: ScratchProduct[]
): ConsecutiveTicketRangeExpansion => {
  const pStart = parseTaiwanLotteryBarcode(startBarcodeInput, products);
  const pEnd = parseTaiwanLotteryBarcode(endBarcodeInput, products);

  if (!pStart.isComplete || pStart.ticketNo === undefined) {
    return {
      ok: false,
      errorCode: 'INVALID_START_BARCODE',
      message: `起始張號條碼 [${startBarcodeInput}] 格式異常或破損不完整，請重新掃描！`,
      bookSerial: pStart.bookSerial || '',
      startTicketNo: 0,
      endTicketNo: 0,
      startTicketCode: '',
      endTicketCode: '',
      ticketSerials: [],
      qty: 0,
      unitPrice: 0,
      totalAmount: 0
    };
  }

  if (!pEnd.isComplete || pEnd.ticketNo === undefined) {
    return {
      ok: false,
      errorCode: 'INVALID_END_BARCODE',
      message: `結束張號條碼 [${endBarcodeInput}] 格式異常或破損不完整，請重新掃描！`,
      bookSerial: pEnd.bookSerial || '',
      startTicketNo: 0,
      endTicketNo: 0,
      startTicketCode: '',
      endTicketCode: '',
      ticketSerials: [],
      qty: 0,
      unitPrice: 0,
      totalAmount: 0
    };
  }

  if (pStart.hasExplicitGameNo && pEnd.hasExplicitGameNo && pStart.gameNo && pEnd.gameNo && pStart.gameNo !== pEnd.gameNo) {
    return {
      ok: false,
      errorCode: 'CROSS_GAME_RANGE_FORBIDDEN',
      message: `【跨期別防呆阻擋】起始期別 [${pStart.gameNo}] 與結束期別 [${pEnd.gameNo}] 不同，連號區間快刷必須屬於同一期別與同一本彩券！`,
      bookSerial: pStart.bookSerial,
      startTicketNo: pStart.ticketNo,
      endTicketNo: pEnd.ticketNo,
      startTicketCode: pStart.standardTicketCode,
      endTicketCode: pEnd.standardTicketCode,
      ticketSerials: [],
      qty: 0,
      unitPrice: 0,
      totalAmount: 0
    };
  }

  if (pStart.bookSerial !== pEnd.bookSerial) {
    return {
      ok: false,
      errorCode: 'CROSS_BOOK_RANGE_FORBIDDEN',
      message: `【跨本號防呆阻擋】起始本號 [${pStart.bookSerial}] 與結束本號 [${pEnd.bookSerial}] 不同，連號區間快刷必須屬於同一本彩券！`,
      bookSerial: pStart.bookSerial,
      startTicketNo: pStart.ticketNo,
      endTicketNo: pEnd.ticketNo,
      startTicketCode: pStart.standardTicketCode,
      endTicketCode: pEnd.standardTicketCode,
      ticketSerials: [],
      qty: 0,
      unitPrice: 0,
      totalAmount: 0
    };
  }

  const matchedProd = pStart.matchedProduct || pEnd.matchedProduct;
  const maxTickets = matchedProd?.ticketsPerBook || 100;
  const minNo = Math.min(pStart.ticketNo, pEnd.ticketNo);
  const maxNo = Math.max(pStart.ticketNo, pEnd.ticketNo);

  if (minNo < 0 || maxNo > maxTickets) {
    return {
      ok: false,
      errorCode: 'TICKET_OUT_OF_BOOK_BOUNDS',
      message: `【張號超界阻擋】本號 [${pStart.bookSerial}] 每本上限為 ${maxTickets} 張，掃描區間 [${minNo.toString().padStart(3, '0')} ~ ${maxNo.toString().padStart(3, '0')}] 超出合法範圍！`,
      bookSerial: pStart.bookSerial,
      startTicketNo: minNo,
      endTicketNo: maxNo,
      startTicketCode: `${pStart.bookSerial}-${minNo.toString().padStart(3, '0')}`,
      endTicketCode: `${pStart.bookSerial}-${maxNo.toString().padStart(3, '0')}`,
      ticketSerials: [],
      qty: 0,
      unitPrice: 0,
      totalAmount: 0
    };
  }

  const ticketSerials: string[] = [];
  for (let t = minNo; t <= maxNo; t++) {
    ticketSerials.push(`${pStart.bookSerial}-${t.toString().padStart(3, '0')}`);
  }

  const qty = ticketSerials.length;
  const unitPrice = matchedProd?.denomination || 0;
  const totalAmount = qty * unitPrice;
  const startTicketCode = ticketSerials[0];
  const endTicketCode = ticketSerials[ticketSerials.length - 1];

  return {
    ok: true,
    message: `連號區間解析成功：${startTicketCode} ～ ${endTicketCode}（共 ${qty} 張${unitPrice > 0 ? `，合計 NT$ ${totalAmount.toLocaleString()}` : ''}）`,
    product: matchedProd,
    gameNo: matchedProd?.gameNo || pStart.gameNo,
    bookSerial: pStart.bookSerial,
    startTicketNo: minNo,
    endTicketNo: maxNo,
    startTicketCode,
    endTicketCode,
    ticketSerials,
    qty,
    unitPrice,
    totalAmount
  };
};

/**
 * 判斷掃描之條碼是否屬於某本彩券
 * 嚴格比對：只比對 ticketBarcodes 清單內之條碼（或經解析後之標準券號），避免前綴模糊相符導致串本誤判
 */
export const matchBarcodeInBook = (
  barcode: string,
  book: { 
    ticketBarcodes: string[]; 
    startTicket?: string; 
    endTicket?: string; 
    basePrefix?: string;
    bookSerial?: string;
    ticketCount?: number;
  }
): boolean => {
  const target = barcode.trim();
  const cleanTarget = target.replace(/[^a-zA-Z0-9]/g, '');
  const parsed = parseTaiwanLotteryBarcode(target);

  if (book.ticketBarcodes.includes(target)) return true;
  if (parsed.isComplete && book.ticketBarcodes.includes(parsed.standardTicketCode)) return true;
  if (parsed.isComplete && book.ticketBarcodes.includes(parsed.continuousCode)) return true;

  // 比對純數字或帶破折號
  for (const tb of book.ticketBarcodes) {
    if (tb === target) return true;
    if (tb.replace(/[^a-zA-Z0-9]/g, '') === cleanTarget) return true;
  }

  return false;
};

export interface InboundTicketMatchResult {
  isInboundHead: boolean; // 是否為符合整本入庫條件的本頭張號 (000 / 001 或 024)
  inboundTickets: number; // 依規則應計入入庫的張數 (19, 50, 100, 25)
  scannedTicketNoStr: string; // 掃描到的張號，如 "000"、"001" 或 "024"
  ruleDescription: string;
}

/**
 * 依據使用者規定進行掃描入庫判定（相容 000~099 與 001~100 雙編號制）：
 * 1. 19 張（2000元面額）：如果掃描到 000、001 或 024，就計入入庫 19 張！
 * 2. 500 元面額每本 50 張：掃描到 000 或 001 就計入入庫 50 張！
 * 3. 300 / 200 / 100 元面額每本 100 張：掃描到 000 或 001 就計入入庫 100 張！
 * 4. 1000 元面額每本 25 張：掃描到 000 或 001 就計入入庫 25 張！
 */
export const checkInboundTicketRule = (
  scannedCode: string,
  ticketsPerBook: number,
  denomination?: number
): InboundTicketMatchResult => {
  const parsed = parseTaiwanLotteryBarcode(scannedCode);
  const ticketStr = parsed.ticketNoString;
  const is19Tickets = ticketsPerBook === 19 || Number(denomination) === 2000;
  const isHeadZeroOrOne = ticketStr === '001' || ticketStr === '000';

  if (is19Tickets) {
    const is024 = ticketStr === '024';
    if (isHeadZeroOrOne || is024) {
      const headLabel = is024 ? '024' : (ticketStr || '001');
      return {
        isInboundHead: true,
        inboundTickets: 19,
        scannedTicketNoStr: headLabel,
        ruleDescription: `19張面額（2000元）掃描到 ${headLabel}，計入入庫 19 張`
      };
    }
  } else if (ticketsPerBook === 50 || Number(denomination) === 500) {
    if (isHeadZeroOrOne) {
      const headLabel = ticketStr || '001';
      return {
        isInboundHead: true,
        inboundTickets: 50,
        scannedTicketNoStr: headLabel,
        ruleDescription: `500元面額每本50張，掃描到 ${headLabel} 計入入庫 50 張`
      };
    }
  } else if (ticketsPerBook === 25 || Number(denomination) === 1000) {
    if (isHeadZeroOrOne) {
      const headLabel = ticketStr || '001';
      return {
        isInboundHead: true,
        inboundTickets: 25,
        scannedTicketNoStr: headLabel,
        ruleDescription: `1000元面額每本25張，掃描到 ${headLabel} 計入入庫 25 張`
      };
    }
  } else {
    // 300 / 200 / 100 或 100張
    if (isHeadZeroOrOne) {
      const headLabel = ticketStr || '001';
      return {
        isInboundHead: true,
        inboundTickets: ticketsPerBook || 100,
        scannedTicketNoStr: headLabel,
        ruleDescription: `${denomination ? denomination + '元面額' : ''}每本100張，掃描到 ${headLabel} 計入入庫 100 張`
      };
    }
  }

  // 整本純本號刷讀（如長度 6 碼或 4 碼純期別）
  if (parsed.format === 'book_serial' || parsed.format === 'taiwan_game_book') {
    const defaultTickets = ticketsPerBook || getStandardTicketsPerBook(Number(denomination) || 200);
    return {
      isInboundHead: true,
      inboundTickets: defaultTickets,
      scannedTicketNoStr: is19Tickets ? '001/024' : '001',
      ruleDescription: `整本本號刷讀，依每本${defaultTickets}張計入入庫 ${defaultTickets} 張`
    };
  }

  return {
    isInboundHead: false,
    inboundTickets: ticketsPerBook || 100,
    scannedTicketNoStr: ticketStr || '',
    ruleDescription: `非本頭號 (${ticketStr || '無'})`
  };
};

/**
 * 正規化刮刮樂核心品名（去除前綴面額如「(200元)」、「【200元】」、「$200」與空白、待命名後綴），
 * 用於比對同一面額下重複建立之同名刮刮樂（例如「獎金射手」vs「(200元)獎金射手」）。
 */
export const normalizeScratchGameTitle = (rawName: string): string => {
  if (!rawName) return '';
  return rawName
    .trim()
    .replace(/^[(\[【（]\s*\$?\s*\d[\d,]*\s*元?\s*[)\]】）]\s*/u, '')
    .replace(/^\$\s*\d[\d,]*\s*元?\s*/u, '')
    .replace(/\s*[(\[（]\s*待命名\s*[)\]）]\s*$/u, '')
    .replace(/\s+/g, '')
    .toLowerCase();
};

/**
 * 判斷是否為早期條碼前 4 碼誤切或未完成建檔所產生的佔位重複品項
 * （例如 0406 期 · 獎金射手 · 123456-001 · 規格說明待編輯）
 */
export const isLegacyPlaceholderProduct = (p?: ScratchProduct | null): boolean => {
  if (!p || p.category === 'general_merchandise') return false;
  if (/^5\d{3}$/.test((p.gameNo || '').trim())) return false;
  const hasPlaceholderPrize = p.topPrize === '規格說明待編輯' || !p.topPrize;
  const hasPlaceholderName = (p.name || '').includes('待命名');
  const hasGeneric100SampleBarcodeOnNon100 =
    (p.barcode === '123456-001' || p.barcodePrefix === '123456') && Number(p.denomination) !== 100;
  return hasPlaceholderPrize || hasPlaceholderName || hasGeneric100SampleBarcodeOnNon100;
};

/**
 * 將彩券品項依「正式 5xxx 期別 > 一般有效品項 > 待編輯佔位項 > 已下市品項」排序，
 * 確保同面額多品項時永遠優先呈現正確正式期別（如 5171 期 (200元)獎金射手），絕不誤選第一筆錯誤佔位項！
 */
export const sortProductsPreferCanonical = (list: ScratchProduct[]): ScratchProduct[] => {
  return [...(list || [])].sort((a, b) => {
    const aDisc = a.status === 'discontinued' ? 1 : 0;
    const bDisc = b.status === 'discontinued' ? 1 : 0;
    if (aDisc !== bDisc) return aDisc - bDisc;

    const aPlaceholder = isLegacyPlaceholderProduct(a) ? 1 : 0;
    const bPlaceholder = isLegacyPlaceholderProduct(b) ? 1 : 0;
    if (aPlaceholder !== bPlaceholder) return aPlaceholder - bPlaceholder;

    const aOfficial5 = /^5\d{3}$/.test((a.gameNo || '').trim()) ? 0 : 1;
    const bOfficial5 = /^5\d{3}$/.test((b.gameNo || '').trim()) ? 0 : 1;
    if (aOfficial5 !== bOfficial5) return aOfficial5 - bOfficial5;

    return 0;
  });
};

