import { taipeiIso } from './taipeiTime';
// Industrial Label Printing Command Generator (TSPL / ZPL) and SVG Barcode Renderer

export interface LabelParams {
  title: string;
  sku: string;
  barcode: string;
  name: string;
  spec: string;
  binLocation: string;
  qty?: number;
  batchNo?: string;
  printDate?: string;
  widthMm?: number;
  heightMm?: number;
}

// Generate TSPL-II Commands (Used by TSC, Godex, Rongta, Gainscha printers)
export function generateTSPL(params: LabelParams): string {
  const width = params.widthMm || 60;
  const height = params.heightMm || 40;
  const dateStr = params.printDate || taipeiIso().slice(0, 10);
  const batch = params.batchNo || 'B' + dateStr.replace(/-/g, '') + '-01';

  return `
SIZE ${width} mm, ${height} mm
GAP 2 mm, 0 mm
DIRECTION 1,0
REFERENCE 0,0
OFFSET 0 mm
SET PEEL OFF
SET CUTTER OFF
SET PARTIAL_CUTTER OFF
CLS
BOX 15,15,${width * 8 - 15},${height * 8 - 15},3
TEXT 30,30,"TSS24.BF2",0,1,1,"${params.name.slice(0, 16)}"
TEXT 30,65,"3",0,1,1,"SKU: ${params.sku}"
TEXT 30,95,"2",0,1,1,"規格: ${params.spec.slice(0, 20)}"
TEXT 30,125,"2",0,1,1,"儲位: ${params.binLocation} | 批號: ${batch}"
BARCODE 30,160,"128",60,1,0,2,2,"${params.barcode}"
QRCODE 360,65,L,4,A,0,"M:SKU:${params.sku}|BC:${params.barcode}|LOC:${params.binLocation}"
TEXT 30,235,"1",0,1,1,"印製日期: ${dateStr} - 雲端進銷存 WMS"
PRINT 1,1
`.trim();
}

// Generate ZPL II Commands (Used by Zebra, Sato, Honeywell printers)
export function generateZPL(params: LabelParams): string {
  const dateStr = params.printDate || taipeiIso().slice(0, 10);
  const batch = params.batchNo || 'B' + dateStr.replace(/-/g, '') + '-01';

  return `
^XA
^PW480
^LL320
^FO20,20^GB440,280,3^FS
^FO30,35^A0N,28,28^FD${params.name.slice(0, 16)}^FS
^FO30,70^A0N,22,22^FDSKU: ${params.sku}^FS
^FO30,95^A0N,18,18^FDSpec: ${params.spec.slice(0, 20)}^FS
^FO30,120^A0N,18,18^FDBin: ${params.binLocation}  Batch: ${batch}^FS
^FO30,150^BY2,3,55^BCN,55,Y,N,N^FD${params.barcode}^FS
^FO340,60^BQN,2,4^FDMA,SKU:${params.sku}|BC:${params.barcode}^FS
^FO30,270^A0N,14,14^FDPrint: ${dateStr} | Cloud ERP WMS^FS
^XZ
`.trim();
}

// Simple Code 128 Pattern generator for Crisp SVG visual rendering
export function generateBarcodeSvgLines(text: string): { x: number; width: number }[] {
  // Deterministic barcode pattern generation
  const lines: { x: number; width: number }[] = [];
  let currentX = 10;
  
  // Start guard
  lines.push({ x: currentX, width: 2 }); currentX += 4;
  lines.push({ x: currentX, width: 1 }); currentX += 3;

  for (let i = 0; i < text.length; i++) {
    const charCode = text.charCodeAt(i);
    const mod1 = (charCode % 4) + 1;
    const mod2 = ((charCode * 3) % 3) + 1;
    const mod3 = ((charCode * 7) % 4) + 1;

    lines.push({ x: currentX, width: mod1 });
    currentX += mod1 + 2;
    lines.push({ x: currentX, width: mod2 });
    currentX += mod2 + 2;
    lines.push({ x: currentX, width: mod3 });
    currentX += mod3 + 3;
  }

  // Stop guard
  lines.push({ x: currentX, width: 2 }); currentX += 3;
  lines.push({ x: currentX, width: 1 }); currentX += 2;
  lines.push({ x: currentX, width: 3 });

  return lines;
}
