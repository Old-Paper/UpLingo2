import { useMemo } from 'react';

interface QrVersionSpec {
  version: number;
  dataCodewords: number;
  ecPerBlock: number;
  g1Blocks: number;
  g1Data: number;
  g2Blocks: number;
  g2Data: number;
  alignment: readonly number[];
}

// ISO/IEC 18004 Table 9 — Error Correction Level M, Versions 1..10 (up to 213 UTF-8 bytes)
const QR_SPECS_M: readonly QrVersionSpec[] = [
  { version: 1, dataCodewords: 16, ecPerBlock: 10, g1Blocks: 1, g1Data: 16, g2Blocks: 0, g2Data: 0, alignment: [] },
  { version: 2, dataCodewords: 28, ecPerBlock: 16, g1Blocks: 1, g1Data: 28, g2Blocks: 0, g2Data: 0, alignment: [6, 18] },
  { version: 3, dataCodewords: 44, ecPerBlock: 26, g1Blocks: 1, g1Data: 44, g2Blocks: 0, g2Data: 0, alignment: [6, 22] },
  { version: 4, dataCodewords: 64, ecPerBlock: 18, g1Blocks: 2, g1Data: 32, g2Blocks: 0, g2Data: 0, alignment: [6, 26] },
  { version: 5, dataCodewords: 86, ecPerBlock: 24, g1Blocks: 2, g1Data: 43, g2Blocks: 0, g2Data: 0, alignment: [6, 30] },
  { version: 6, dataCodewords: 108, ecPerBlock: 16, g1Blocks: 4, g1Data: 27, g2Blocks: 0, g2Data: 0, alignment: [6, 34] },
  { version: 7, dataCodewords: 124, ecPerBlock: 18, g1Blocks: 4, g1Data: 31, g2Blocks: 0, g2Data: 0, alignment: [6, 22, 38] },
  { version: 8, dataCodewords: 154, ecPerBlock: 22, g1Blocks: 2, g1Data: 38, g2Blocks: 2, g2Data: 39, alignment: [6, 24, 42] },
  { version: 9, dataCodewords: 182, ecPerBlock: 22, g1Blocks: 3, g1Data: 36, g2Blocks: 2, g2Data: 37, alignment: [6, 26, 46] },
  { version: 10, dataCodewords: 216, ecPerBlock: 26, g1Blocks: 4, g1Data: 43, g2Blocks: 1, g2Data: 44, alignment: [6, 28, 50] },
];

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i += 1) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i += 1) {
    GF_EXP[i] = GF_EXP[i - 255];
  }
})();

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function buildRsGenerator(degree: number): Uint8Array {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i += 1) {
    const next = new Uint8Array(poly.length + 1);
    const factor = GF_EXP[i];
    for (let j = 0; j < poly.length; j += 1) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly;
}

function computeRsEc(data: Uint8Array, ecCount: number): Uint8Array {
  const gen = buildRsGenerator(ecCount);
  const work = new Uint8Array(data.length + ecCount);
  work.set(data, 0);
  for (let i = 0; i < data.length; i += 1) {
    const coef = work[i];
    if (coef === 0) continue;
    for (let j = 0; j < gen.length; j += 1) {
      work[i + j] ^= gfMul(gen[j], coef);
    }
  }
  return work.slice(data.length);
}

function bchFormatInfo(mask: number): number {
  // EC Level M = 00
  const data = mask & 0x07;
  let rem = data << 10;
  const poly = 0x537;
  for (let bit = 14; bit >= 10; bit -= 1) {
    if ((rem >> bit) & 1) {
      rem ^= poly << (bit - 10);
    }
  }
  return ((data << 10) | rem) ^ 0x5412;
}

function bchVersionInfo(version: number): number {
  let rem = version << 12;
  const poly = 0x1f25;
  for (let bit = 17; bit >= 12; bit -= 1) {
    if ((rem >> bit) & 1) {
      rem ^= poly << (bit - 12);
    }
  }
  return (version << 12) | rem;
}

function encodeQrCodewords(bytes: Uint8Array): { spec: QrVersionSpec; bits: number[] } {
  const spec = QR_SPECS_M.find((s) => {
    const countBits = s.version <= 9 ? 8 : 16;
    return 4 + countBits + bytes.length * 8 <= s.dataCodewords * 8;
  });
  if (!spec) {
    throw new Error('QR payload exceeds supported version 10 capacity');
  }

  const bitBuf: number[] = [];
  const pushBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i -= 1) {
      bitBuf.push((val >> i) & 1);
    }
  };

  pushBits(0b0100, 4); // Byte mode
  pushBits(bytes.length, spec.version <= 9 ? 8 : 16);
  for (const b of bytes) {
    pushBits(b, 8);
  }
  const totalDataBits = spec.dataCodewords * 8;
  const term = Math.min(4, totalDataBits - bitBuf.length);
  pushBits(0, term);
  while (bitBuf.length % 8 !== 0) {
    bitBuf.push(0);
  }
  const padBytes = [0xec, 0x11];
  let padIdx = 0;
  while (bitBuf.length < totalDataBits) {
    pushBits(padBytes[padIdx % 2], 8);
    padIdx += 1;
  }

  const dataBytes = new Uint8Array(spec.dataCodewords);
  for (let i = 0; i < spec.dataCodewords; i += 1) {
    let val = 0;
    for (let b = 0; b < 8; b += 1) {
      val = (val << 1) | bitBuf[i * 8 + b];
    }
    dataBytes[i] = val;
  }

  const dataBlocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];
  let offset = 0;
  for (let i = 0; i < spec.g1Blocks; i += 1) {
    const slice = dataBytes.slice(offset, offset + spec.g1Data);
    offset += spec.g1Data;
    dataBlocks.push(slice);
    ecBlocks.push(computeRsEc(slice, spec.ecPerBlock));
  }
  for (let i = 0; i < spec.g2Blocks; i += 1) {
    const slice = dataBytes.slice(offset, offset + spec.g2Data);
    offset += spec.g2Data;
    dataBlocks.push(slice);
    ecBlocks.push(computeRsEc(slice, spec.ecPerBlock));
  }

  const interleaved: number[] = [];
  const maxDataLen = Math.max(spec.g1Data, spec.g2Data);
  for (let col = 0; col < maxDataLen; col += 1) {
    for (const blk of dataBlocks) {
      if (col < blk.length) interleaved.push(blk[col]);
    }
  }
  for (let col = 0; col < spec.ecPerBlock; col += 1) {
    for (const ec of ecBlocks) {
      interleaved.push(ec[col]);
    }
  }

  const outBits: number[] = [];
  for (const byteVal of interleaved) {
    for (let b = 7; b >= 0; b -= 1) {
      outBits.push((byteVal >> b) & 1);
    }
  }
  return { spec, bits: outBits };
}

function maskCondition(mask: number, r: number, c: number): boolean {
  switch (mask) {
    case 0:
      return (r + c) % 2 === 0;
    case 1:
      return r % 2 === 0;
    case 2:
      return c % 3 === 0;
    case 3:
      return (r + c) % 3 === 0;
    case 4:
      return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5:
      return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6:
      return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    default:
      return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
  }
}

function scorePenalty(modules: Uint8Array[], size: number): number {
  let penalty = 0;
  // N1: 5+ consecutive same-color modules in rows/cols
  for (let r = 0; r < size; r += 1) {
    let run = 1;
    for (let c = 1; c < size; c += 1) {
      if (modules[r][c] === modules[r][c - 1]) {
        run += 1;
      } else {
        if (run >= 5) penalty += 3 + (run - 5);
        run = 1;
      }
    }
    if (run >= 5) penalty += 3 + (run - 5);
  }
  for (let c = 0; c < size; c += 1) {
    let run = 1;
    for (let r = 1; r < size; r += 1) {
      if (modules[r][c] === modules[r - 1][c]) {
        run += 1;
      } else {
        if (run >= 5) penalty += 3 + (run - 5);
        run = 1;
      }
    }
    if (run >= 5) penalty += 3 + (run - 5);
  }
  // N2: 2x2 blocks
  for (let r = 0; r < size - 1; r += 1) {
    for (let c = 0; c < size - 1; c += 1) {
      const v = modules[r][c];
      if (v === modules[r][c + 1] && v === modules[r + 1][c] && v === modules[r + 1][c + 1]) {
        penalty += 3;
      }
    }
  }
  return penalty;
}

function buildQrMatrix(text: string): { size: number; modules: Uint8Array[] } {
  const bytes = new TextEncoder().encode(text);
  const { spec, bits } = encodeQrCodewords(bytes);
  const size = spec.version * 4 + 17;

  const isReserved = Array.from({ length: size }, () => new Uint8Array(size));
  const baseModules = Array.from({ length: size }, () => new Uint8Array(size));

  const placeFinder = (top: number, left: number) => {
    for (let dr = -1; dr <= 7; dr += 1) {
      for (let dc = -1; dc <= 7; dc += 1) {
        const r = top + dr;
        const c = left + dc;
        if (r < 0 || r >= size || c < 0 || c >= size) continue;
        isReserved[r][c] = 1;
        if (dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6) {
          const isDark =
            dr === 0 ||
            dr === 6 ||
            dc === 0 ||
            dc === 6 ||
            (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4);
          baseModules[r][c] = isDark ? 1 : 0;
        }
      }
    }
  };

  placeFinder(0, 0);
  placeFinder(0, size - 7);
  placeFinder(size - 7, 0);

  // Timing patterns
  for (let i = 8; i < size - 8; i += 1) {
    isReserved[6][i] = 1;
    baseModules[6][i] = i % 2 === 0 ? 1 : 0;
    isReserved[i][6] = 1;
    baseModules[i][6] = i % 2 === 0 ? 1 : 0;
  }

  // Dark module
  isReserved[size - 8][8] = 1;
  baseModules[size - 8][8] = 1;

  // Alignment patterns
  const centers = spec.alignment;
  for (const cr of centers) {
    for (const cc of centers) {
      if ((cr <= 8 && cc <= 8) || (cr <= 8 && cc >= size - 8) || (cr >= size - 8 && cc <= 8)) {
        continue;
      }
      for (let dr = -2; dr <= 2; dr += 1) {
        for (let dc = -2; dc <= 2; dc += 1) {
          const r = cr + dr;
          const c = cc + dc;
          isReserved[r][c] = 1;
          baseModules[r][c] =
            Math.abs(dr) === 2 || Math.abs(dc) === 2 || (dr === 0 && dc === 0) ? 1 : 0;
        }
      }
    }
  }

  // Reserve format info cells
  for (let i = 0; i <= 8; i += 1) {
    if (i !== 6) {
      isReserved[8][i] = 1;
      isReserved[i][8] = 1;
    }
  }
  for (let i = 0; i < 8; i += 1) {
    isReserved[8][size - 1 - i] = 1;
  }
  for (let i = 0; i < 7; i += 1) {
    isReserved[size - 1 - i][8] = 1;
  }

  // Version info for >= 7
  if (spec.version >= 7) {
    const vBits = bchVersionInfo(spec.version);
    for (let i = 0; i < 18; i += 1) {
      const bit = (vBits >> i) & 1;
      const r = Math.floor(i / 3);
      const c = size - 11 + (i % 3);
      isReserved[r][c] = 1;
      baseModules[r][c] = bit;
      isReserved[c][r] = 1;
      baseModules[c][r] = bit;
    }
  }

  let bestModules = baseModules;
  let bestScore = Number.POSITIVE_INFINITY;

  for (let mask = 0; mask < 8; mask += 1) {
    const grid = baseModules.map((row) => new Uint8Array(row));
    let bitIdx = 0;
    let upward = true;
    for (let col = size - 1; col > 0; col -= 2) {
      if (col === 6) col -= 1;
      for (let step = 0; step < size; step += 1) {
        const r = upward ? size - 1 - step : step;
        for (const c of [col, col - 1]) {
          if (isReserved[r][c]) continue;
          const dataBit = bitIdx < bits.length ? bits[bitIdx] : 0;
          bitIdx += 1;
          grid[r][c] = maskCondition(mask, r, c) ? dataBit ^ 1 : dataBit;
        }
      }
      upward = !upward;
    }

    const fmt = bchFormatInfo(mask);
    for (let i = 0; i <= 5; i += 1) {
      const bit = (fmt >> i) & 1;
      grid[8][i] = bit;
      grid[size - 1 - i][8] = bit;
    }
    grid[8][7] = (fmt >> 6) & 1;
    grid[size - 7][8] = (fmt >> 6) & 1;
    grid[8][8] = (fmt >> 7) & 1;
    grid[8][size - 8] = (fmt >> 7) & 1;
    grid[7][8] = (fmt >> 8) & 1;
    grid[8][size - 7] = (fmt >> 8) & 1;
    for (let i = 9; i < 15; i += 1) {
      const bit = (fmt >> i) & 1;
      grid[14 - i][8] = bit;
      grid[8][size - 15 + i] = bit;
    }

    const score = scorePenalty(grid, size);
    if (score < bestScore) {
      bestScore = score;
      bestModules = grid;
    }
  }

  return { size, modules: bestModules };
}

export interface QrCodeSvgProps {
  value: string;
  size?: number;
  label?: string;
  'data-testid'?: string;
}

/**
 * Zero-dependency SVG QR Code renderer (ISO/IEC 18004 Byte mode, EC Level M).
 * Renders purely graphical `<rect>` + `<path>` with zero plaintext inside DOM textContent.
 */
export function QrCodeSvg({
  value,
  size = 148,
  label = '扫描二维码安装小组件',
  'data-testid': testId,
}: QrCodeSvgProps) {
  const { totalSize, pathD } = useMemo(() => {
    const matrix = buildQrMatrix(value);
    const quiet = 2;
    const parts: string[] = [];
    for (let r = 0; r < matrix.size; r += 1) {
      for (let c = 0; c < matrix.size; c += 1) {
        if (matrix.modules[r][c] === 1) {
          parts.push(`M${c + quiet},${r + quiet}h1v1h-1z`);
        }
      }
    }
    return {
      totalSize: matrix.size + quiet * 2,
      pathD: parts.join(''),
    };
  }, [value]);

  return (
    <svg
      width={size}
      height={size}
      viewBox={`0 0 ${totalSize} ${totalSize}`}
      role="img"
      aria-label={label}
      data-testid={testId}
      style={{
        display: 'block',
        borderRadius: '8px',
        backgroundColor: '#ffffff',
        border: '1px solid var(--sketch-ink-border)',
      }}
    >
      <rect x={0} y={0} width={totalSize} height={totalSize} fill="#ffffff" />
      <path d={pathD} fill="#121215" />
    </svg>
  );
}
