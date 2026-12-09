/**
 * Zero-dependency ISO/IEC 18004 (QR Code Model 2) encoder.
 * Supports UTF-8 Byte mode across Versions 1–12 (ECC Level M with automatic fallback to Level L)
 * and renders crisp, run-length-optimized SVG or Canvas matrices.
 */

export type QrEccLevel = 'M' | 'L';

interface VersionSpec {
  version: number;
  size: number;
  alignment: number[];
  remainderBits: number;
  M: { blocks: Array<[count: number, dataCw: number, ecCw: number]> };
  L: { blocks: Array<[count: number, dataCw: number, ecCw: number]> };
}

const VERSION_SPECS: VersionSpec[] = [
  { version: 1, size: 21, alignment: [], remainderBits: 0, M: { blocks: [[1, 16, 10]] }, L: { blocks: [[1, 19, 7]] } },
  { version: 2, size: 25, alignment: [6, 18], remainderBits: 7, M: { blocks: [[1, 28, 16]] }, L: { blocks: [[1, 34, 10]] } },
  { version: 3, size: 29, alignment: [6, 22], remainderBits: 7, M: { blocks: [[1, 44, 26]] }, L: { blocks: [[1, 55, 15]] } },
  { version: 4, size: 33, alignment: [6, 26], remainderBits: 7, M: { blocks: [[2, 32, 18]] }, L: { blocks: [[1, 80, 20]] } },
  { version: 5, size: 37, alignment: [6, 30], remainderBits: 7, M: { blocks: [[2, 43, 24]] }, L: { blocks: [[1, 108, 26]] } },
  { version: 6, size: 41, alignment: [6, 34], remainderBits: 7, M: { blocks: [[4, 27, 16]] }, L: { blocks: [[2, 68, 18]] } },
  { version: 7, size: 45, alignment: [6, 22, 38], remainderBits: 0, M: { blocks: [[4, 31, 18]] }, L: { blocks: [[2, 78, 20]] } },
  { version: 8, size: 49, alignment: [6, 24, 42], remainderBits: 0, M: { blocks: [[2, 38, 22], [2, 39, 22]] }, L: { blocks: [[2, 97, 24]] } },
  { version: 9, size: 53, alignment: [6, 26, 46], remainderBits: 0, M: { blocks: [[3, 36, 22], [2, 37, 22]] }, L: { blocks: [[2, 116, 30]] } },
  { version: 10, size: 57, alignment: [6, 28, 50], remainderBits: 0, M: { blocks: [[4, 43, 26], [1, 44, 26]] }, L: { blocks: [[2, 68, 18], [2, 69, 18]] } },
  { version: 11, size: 61, alignment: [6, 30, 54], remainderBits: 0, M: { blocks: [[1, 50, 30], [4, 51, 30]] }, L: { blocks: [[4, 81, 20]] } },
  { version: 12, size: 65, alignment: [6, 32, 58], remainderBits: 0, M: { blocks: [[6, 36, 22], [2, 37, 22]] }, L: { blocks: [[2, 92, 24], [2, 93, 24]] } },
];

// GF(256) lookup tables for Reed-Solomon (primitive polynomial 0x11D)
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) {
    GF_EXP[i] = GF_EXP[i - 255];
  }
})();

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGeneratorPoly(degree: number): Uint8Array {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1);
    const factor = GF_EXP[i];
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly;
}

function rsComputeEc(data: Uint8Array, ecCount: number): Uint8Array {
  const gen = rsGeneratorPoly(ecCount);
  const rem = new Uint8Array(ecCount);
  for (let i = 0; i < data.length; i++) {
    const factor = data[i] ^ rem[0];
    rem.copyWithin(0, 1);
    rem[ecCount - 1] = 0;
    if (factor !== 0) {
      for (let j = 0; j < ecCount; j++) {
        rem[j] ^= gfMul(gen[j + 1], factor);
      }
    }
  }
  return rem;
}

function totalDataCodewords(blocks: Array<[number, number, number]>): number {
  let sum = 0;
  for (const [count, dataCw] of blocks) {
    sum += count * dataCw;
  }
  return sum;
}

function selectSpec(byteLen: number): { spec: VersionSpec; ecc: QrEccLevel } {
  for (const ecc of ['M', 'L'] as const) {
    for (const spec of VERSION_SPECS) {
      const charCountBits = spec.version <= 9 ? 8 : 16;
      const overheadBits = 4 + charCountBits;
      const capBits = totalDataCodewords(spec[ecc].blocks) * 8;
      if (overheadBits + byteLen * 8 <= capBits) {
        return { spec, ecc };
      }
    }
  }
  // Fallback to largest supported version with truncated input if extraordinarily long
  return { spec: VERSION_SPECS[VERSION_SPECS.length - 1], ecc: 'L' };
}

function buildDataCodewords(bytes: Uint8Array, spec: VersionSpec, ecc: QrEccLevel): Uint8Array {
  const capCw = totalDataCodewords(spec[ecc].blocks);
  const capBits = capCw * 8;
  const charCountBits = spec.version <= 9 ? 8 : 16;
  const maxBytes = Math.floor((capBits - 4 - charCountBits) / 8);
  const payload = bytes.length > maxBytes ? bytes.subarray(0, maxBytes) : bytes;

  const bits: number[] = [];
  const pushBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) {
      bits.push((val >>> i) & 1);
    }
  };

  // Mode 0100 (Byte)
  pushBits(0b0100, 4);
  pushBits(payload.length, charCountBits);
  for (let i = 0; i < payload.length; i++) {
    pushBits(payload[i], 8);
  }

  // Terminator (up to 4 zero bits)
  const termLen = Math.min(4, capBits - bits.length);
  pushBits(0, termLen);

  // Pad to byte boundary
  while (bits.length % 8 !== 0) {
    bits.push(0);
  }

  const out = new Uint8Array(capCw);
  let byteIdx = 0;
  for (let i = 0; i < bits.length; i += 8) {
    let b = 0;
    for (let j = 0; j < 8; j++) {
      b = (b << 1) | bits[i + j];
    }
    out[byteIdx++] = b;
  }

  const padBytes = [0xec, 0x11];
  let padIdx = 0;
  while (byteIdx < capCw) {
    out[byteIdx++] = padBytes[padIdx % 2];
    padIdx++;
  }

  return out;
}

function interleaveCodewords(dataCw: Uint8Array, spec: VersionSpec, ecc: QrEccLevel): number[] {
  const blockGroups = spec[ecc].blocks;
  const dataBlocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];

  let offset = 0;
  for (const [count, dLen, ecLen] of blockGroups) {
    for (let b = 0; b < count; b++) {
      const slice = dataCw.subarray(offset, offset + dLen);
      offset += dLen;
      dataBlocks.push(slice);
      ecBlocks.push(rsComputeEc(slice, ecLen));
    }
  }

  const result: number[] = [];
  const maxDataLen = Math.max(...dataBlocks.map((b) => b.length));
  for (let i = 0; i < maxDataLen; i++) {
    for (const block of dataBlocks) {
      if (i < block.length) result.push(block[i]);
    }
  }

  const maxEcLen = Math.max(...ecBlocks.map((b) => b.length));
  for (let i = 0; i < maxEcLen; i++) {
    for (const block of ecBlocks) {
      if (i < block.length) result.push(block[i]);
    }
  }

  return result;
}

function computeFormatBits(ecc: QrEccLevel, mask: number): number {
  // ECC indicator: M = 00 (0), L = 01 (1)
  const eccBits = ecc === 'M' ? 0 : 1;
  const data = (eccBits << 3) | (mask & 0x7);
  let rem = data << 10;
  const gen = 0x537;
  for (let i = 14; i >= 10; i--) {
    if ((rem >>> i) & 1) {
      rem ^= gen << (i - 10);
    }
  }
  return ((data << 10) | rem) ^ 0x5412;
}

function computeVersionBits(version: number): number {
  let rem = version << 12;
  const gen = 0x1f25;
  for (let i = 17; i >= 12; i--) {
    if ((rem >>> i) & 1) {
      rem ^= gen << (i - 12);
    }
  }
  return (version << 12) | rem;
}

function applyMaskCondition(mask: number, r: number, c: number): boolean {
  switch (mask) {
    case 0: return (r + c) % 2 === 0;
    case 1: return r % 2 === 0;
    case 2: return c % 3 === 0;
    case 3: return (r + c) % 3 === 0;
    case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    case 7: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
    default: return false;
  }
}

function evaluatePenalty(modules: Uint8Array[], size: number): number {
  let penalty = 0;

  // N1: Adjacent modules in row/column in same color
  for (let r = 0; r < size; r++) {
    let runColor = modules[r][0];
    let runLen = 1;
    for (let c = 1; c < size; c++) {
      if (modules[r][c] === runColor) {
        runLen++;
      } else {
        if (runLen >= 5) penalty += 3 + (runLen - 5);
        runColor = modules[r][c];
        runLen = 1;
      }
    }
    if (runLen >= 5) penalty += 3 + (runLen - 5);
  }

  for (let c = 0; c < size; c++) {
    let runColor = modules[0][c];
    let runLen = 1;
    for (let r = 1; r < size; r++) {
      if (modules[r][c] === runColor) {
        runLen++;
      } else {
        if (runLen >= 5) penalty += 3 + (runLen - 5);
        runColor = modules[r][c];
        runLen = 1;
      }
    }
    if (runLen >= 5) penalty += 3 + (runLen - 5);
  }

  // N2: 2x2 blocks of same color
  for (let r = 0; r < size - 1; r++) {
    for (let c = 0; c < size - 1; c++) {
      const v = modules[r][c];
      if (v === modules[r][c + 1] && v === modules[r + 1][c] && v === modules[r + 1][c + 1]) {
        penalty += 3;
      }
    }
  }

  // N3: Finder-like 1:1:3:1:1 patterns
  const matchPattern = (arr: number[], start: number): boolean => {
    const p1 = [1, 0, 1, 1, 1, 0, 1, 0, 0, 0, 0];
    const p2 = [0, 0, 0, 0, 1, 0, 1, 1, 1, 0, 1];
    let m1 = true;
    let m2 = true;
    for (let k = 0; k < 11; k++) {
      if (arr[start + k] !== p1[k]) m1 = false;
      if (arr[start + k] !== p2[k]) m2 = false;
    }
    return m1 || m2;
  };

  for (let r = 0; r < size; r++) {
    const row = Array.from(modules[r]);
    for (let c = 0; c <= size - 11; c++) {
      if (matchPattern(row, c)) penalty += 40;
    }
  }

  for (let c = 0; c < size; c++) {
    const col: number[] = [];
    for (let r = 0; r < size; r++) col.push(modules[r][c]);
    for (let r = 0; r <= size - 11; r++) {
      if (matchPattern(col, r)) penalty += 40;
    }
  }

  // N4: Balance of dark modules
  let darkCount = 0;
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (modules[r][c] === 1) darkCount++;
    }
  }
  const total = size * size;
  const k = Math.floor(Math.abs(darkCount * 100 - total * 50) / (total * 5));
  penalty += k * 10;

  return penalty;
}

export interface QrMatrix {
  size: number;
  modules: Uint8Array[];
  version: number;
  ecc: QrEccLevel;
}

export function generateQrMatrix(text: string): QrMatrix {
  const bytes = new TextEncoder().encode(text);
  const { spec, ecc } = selectSpec(bytes.length);
  const { size, version } = spec;

  const dataCw = buildDataCodewords(bytes, spec, ecc);
  const codewords = interleaveCodewords(dataCw, spec, ecc);

  const bitStream: number[] = [];
  for (const cw of codewords) {
    for (let b = 7; b >= 0; b--) {
      bitStream.push((cw >>> b) & 1);
    }
  }
  for (let i = 0; i < spec.remainderBits; i++) {
    bitStream.push(0);
  }

  const baseModules: Uint8Array[] = Array.from({ length: size }, () => new Uint8Array(size));
  const isFunction: Uint8Array[] = Array.from({ length: size }, () => new Uint8Array(size));

  const setFunctionModule = (r: number, c: number, dark: boolean) => {
    if (r < 0 || r >= size || c < 0 || c >= size) return;
    baseModules[r][c] = dark ? 1 : 0;
    isFunction[r][c] = 1;
  };

  // Finder patterns + separators
  const drawFinder = (topR: number, leftC: number) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = topR + dr;
        const c = leftC + dc;
        if (r < 0 || r >= size || c < 0 || c >= size) continue;
        const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const inRing = dr === 0 || dr === 6 || dc === 0 || dc === 6;
        const inCore = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
        setFunctionModule(r, c, inOuter && (inRing || inCore));
      }
    }
  };

  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  // Alignment patterns
  const coords = spec.alignment;
  for (const rCenter of coords) {
    for (const cCenter of coords) {
      const overlapsTopLeft = rCenter <= 8 && cCenter <= 8;
      const overlapsTopRight = rCenter <= 8 && cCenter >= size - 9;
      const overlapsBottomLeft = rCenter >= size - 9 && cCenter <= 8;
      if (overlapsTopLeft || overlapsTopRight || overlapsBottomLeft) continue;

      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const isDark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
          setFunctionModule(rCenter + dr, cCenter + dc, isDark);
        }
      }
    }
  }

  // Timing patterns
  for (let i = 8; i < size - 8; i++) {
    setFunctionModule(6, i, i % 2 === 0);
    setFunctionModule(i, 6, i % 2 === 0);
  }

  // Dark module
  setFunctionModule(size - 8, 8, true);

  // Reserve format info modules
  for (let i = 0; i <= 8; i++) {
    if (i !== 6) {
      setFunctionModule(8, i, false);
      setFunctionModule(i, 8, false);
    }
  }
  for (let i = 0; i < 8; i++) {
    setFunctionModule(8, size - 1 - i, false);
  }
  for (let i = 0; i < 7; i++) {
    setFunctionModule(size - 1 - i, 8, false);
  }

  // Version info (Version >= 7)
  if (version >= 7) {
    const vBits = computeVersionBits(version);
    for (let i = 0; i < 18; i++) {
      const bit = ((vBits >>> i) & 1) === 1;
      const a = Math.floor(i / 3);
      const b = (i % 3) + size - 11;
      setFunctionModule(a, b, bit);
      setFunctionModule(b, a, bit);
    }
  }

  // Zig-zag data bit placement
  let bitIdx = 0;
  let upward = true;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < size; step++) {
      const r = upward ? size - 1 - step : step;
      for (let dx = 0; dx < 2; dx++) {
        const c = right - dx;
        if (!isFunction[r][c]) {
          const bit = bitIdx < bitStream.length ? bitStream[bitIdx++] : 0;
          baseModules[r][c] = bit;
        }
      }
    }
    upward = !upward;
  }

  const writeFormatInfo = (grid: Uint8Array[], mask: number) => {
    const fBits = computeFormatBits(ecc, mask);
    // Top-left horizontal & vertical
    const tlCoords: Array<[number, number]> = [
      [8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8],
      [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8],
    ];
    for (let i = 0; i < 15; i++) {
      const bit = (fBits >>> (14 - i)) & 1;
      const [r, c] = tlCoords[i];
      grid[r][c] = bit;
    }
    // Bottom-left vertical (bits 14..8) & top-right horizontal (bits 7..0)
    for (let i = 0; i < 7; i++) {
      grid[size - 1 - i][8] = (fBits >>> (14 - i)) & 1;
    }
    for (let i = 0; i < 8; i++) {
      grid[8][size - 8 + i] = (fBits >>> (7 - i)) & 1;
    }
  };

  // Evaluate all 8 masks and pick best
  let bestPenalty = Number.POSITIVE_INFINITY;
  let bestGrid: Uint8Array[] = baseModules;

  for (let mask = 0; mask < 8; mask++) {
    const candidate = baseModules.map((row) => new Uint8Array(row));
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        if (!isFunction[r][c] && applyMaskCondition(mask, r, c)) {
          candidate[r][c] ^= 1;
        }
      }
    }
    writeFormatInfo(candidate, mask);
    const penalty = evaluatePenalty(candidate, size);
    if (penalty < bestPenalty) {
      bestPenalty = penalty;
      bestGrid = candidate;
    }
  }

  return {
    size,
    modules: bestGrid,
    version,
    ecc,
  };
}

export interface QrSvgOptions {
  quietZone?: number;
  darkColor?: string;
  lightColor?: string;
  sizePx?: number;
  ariaLabel?: string;
}

/**
 * Renders a run-length-optimized standalone SVG string for the QR Code.
 */
export function renderQrSvg(text: string, options: QrSvgOptions = {}): string {
  const {
    quietZone = 4,
    darkColor = '#0f172a',
    lightColor = '#ffffff',
    sizePx = 180,
    ariaLabel = 'QR Code',
  } = options;

  const { size, modules } = generateQrMatrix(text);
  const fullSize = size + quietZone * 2;

  // Merge adjacent dark modules per row into single horizontal runs to avoid subpixel gaps
  const pathParts: string[] = [];
  for (let r = 0; r < size; r++) {
    let c = 0;
    while (c < size) {
      if (modules[r][c] === 1) {
        let run = 1;
        while (c + run < size && modules[r][c + run] === 1) {
          run++;
        }
        pathParts.push(`M${c + quietZone} ${r + quietZone}h${run}v1h-${run}z`);
        c += run;
      } else {
        c++;
      }
    }
  }

  const safeLabel = ariaLabel.replace(/["&<>]/g, (ch) =>
    ch === '"' ? '&quot;' : ch === '&' ? '&amp;' : ch === '<' ? '&lt;' : '&gt;'
  );

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${fullSize} ${fullSize}" width="${sizePx}" height="${sizePx}" shape-rendering="crispEdges" role="img" aria-label="${safeLabel}">`,
    `<rect width="${fullSize}" height="${fullSize}" fill="${lightColor}"/>`,
    `<path d="${pathParts.join('')}" fill="${darkColor}"/>`,
    `</svg>`,
  ].join('');
}
