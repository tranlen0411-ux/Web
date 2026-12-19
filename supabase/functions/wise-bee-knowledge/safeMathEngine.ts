// supabase/functions/wise-bee-knowledge/safeMathEngine.ts
// Wise Bee Offline Knowledge Assistant V1 (Phase 2) — Deterministic Elementary Safe Math Engine
// STRICTLY ZERO eval(), ZERO new Function(), ZERO dynamic code execution.
// Uses exact BigInt rational arithmetic with hard resource, depth, and magnitude limits.

import { foldVietnamese } from './vietnameseNlp.ts';

export const MATH_LIMITS = Object.freeze({
  MAX_EXPRESSION_LENGTH: 80,
  MAX_TOKENS: 48,
  MAX_OPERATORS: 6,
  MAX_PAREN_DEPTH: 3,
  MAX_INPUT_OPERAND_ABS: 1_000_000_000n, // 10^9
  MAX_INTERMEDIATE_ABS: 1_000_000_000_000n, // 10^12
  MAX_FRACTION_PART_ABS: 1_000_000n, // 10^6
  MAX_DECIMAL_PLACES_INPUT: 4,
  MAX_DECIMAL_PLACES_OUTPUT: 4,
});

export type SafeMathResult =
  | {
      matched: false;
    }
  | {
      matched: true;
      ok: true;
      kind:
        | 'ARITHMETIC'
        | 'EUCLIDEAN_DIVISION'
        | 'FRACTION_SIMPLIFY'
        | 'FRACTION_ARITHMETIC'
        | 'GEOMETRY'
        | 'UNIT_CONVERSION';
      replyMarkdown: string;
      studyHint: string;
      sourceCitation: string;
    }
  | {
      matched: true;
      ok: false;
      errorCode:
        | 'DIVISION_BY_ZERO'
        | 'AMBIGUOUS_NUMBER_SEPARATOR'
        | 'MATH_LIMIT_EXCEEDED'
        | 'MATH_OVERFLOW'
        | 'INVALID_MATH_EXPRESSION';
      replyMarkdown: string;
    };

interface Rational {
  num: bigint;
  den: bigint;
}

function absBigInt(x: bigint): bigint {
  return x < 0n ? -x : x;
}

function gcdBigInt(a: bigint, b: bigint): bigint {
  let x = absBigInt(a);
  let y = absBigInt(b);
  while (y !== 0n) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x === 0n ? 1n : x;
}

function makeRational(num: bigint, den: bigint): Rational {
  if (den === 0n) {
    throw new Error('DIVISION_BY_ZERO');
  }
  const sign = den < 0n ? -1n : 1n;
  const n = num * sign;
  const d = absBigInt(den);
  const g = gcdBigInt(n, d);
  const rNum = n / g;
  const rDen = d / g;
  if (absBigInt(rNum) > MATH_LIMITS.MAX_INTERMEDIATE_ABS * rDen) {
    throw new Error('MATH_OVERFLOW');
  }
  return { num: rNum, den: rDen };
}

function addRat(a: Rational, b: Rational): Rational {
  return makeRational(a.num * b.den + b.num * a.den, a.den * b.den);
}
function subRat(a: Rational, b: Rational): Rational {
  return makeRational(a.num * b.den - b.num * a.den, a.den * b.den);
}
function mulRat(a: Rational, b: Rational): Rational {
  return makeRational(a.num * b.num, a.den * b.den);
}
function divRat(a: Rational, b: Rational): Rational {
  if (b.num === 0n) throw new Error('DIVISION_BY_ZERO');
  return makeRational(a.num * b.den, a.den * b.num);
}

/**
 * Checks whether a numeric token is ambiguous in Vietnamese notation
 * (e.g., "1.000" or "1,000" could mean 1000 or 1.000).
 */
export function findAmbiguousThousandSeparator(text: string): string | null {
  const match = text.match(/(?:^|[^\d.,])(\d{1,3}[.,]\d{3})(?!\d)/);
  if (match && match[1]) {
    return match[1];
  }
  return null;
}

function parseDecimalToRational(rawNum: string): Rational {
  const cleaned = rawNum.trim().replace(',', '.');
  if (!/^\d+(?:\.\d+)?$/.test(cleaned)) {
    throw new Error('INVALID_MATH_EXPRESSION');
  }
  const parts = cleaned.split('.');
  const intPart = parts[0];
  const fracPart = parts[1] ?? '';
  if (fracPart.length > MATH_LIMITS.MAX_DECIMAL_PLACES_INPUT) {
    throw new Error('MATH_LIMIT_EXCEEDED');
  }
  const den = 10n ** BigInt(fracPart.length);
  const num = BigInt(intPart + fracPart);
  if (num > MATH_LIMITS.MAX_INPUT_OPERAND_ABS * den) {
    throw new Error('MATH_LIMIT_EXCEEDED');
  }
  return makeRational(num, den);
}

function formatRationalVietnamese(r: Rational): {
  exactText: string;
  isExactDecimal: boolean;
  fractionText: string;
} {
  const neg = r.num < 0n;
  const n = absBigInt(r.num);
  const d = r.den;
  const signStr = neg && n !== 0n ? '-' : '';
  const fractionText = d === 1n ? `${signStr}${n}` : `${signStr}${n}/${d}`;

  if (d === 1n) {
    return { exactText: `${signStr}${n}`, isExactDecimal: true, fractionText };
  }

  // Check if denominator only has factors of 2 and 5 (terminating decimal)
  let remDen = d;
  while (remDen % 2n === 0n) remDen /= 2n;
  while (remDen % 5n === 0n) remDen /= 5n;

  if (remDen === 1n) {
    const scale = 10n ** BigInt(MATH_LIMITS.MAX_DECIMAL_PLACES_OUTPUT);
    const scaled = (n * scale) / d;
    const intPart = scaled / scale;
    let fracStr = (scaled % scale).toString().padStart(MATH_LIMITS.MAX_DECIMAL_PLACES_OUTPUT, '0');
    fracStr = fracStr.replace(/0+$/, '');
    if ((n * scale) % d === 0n) {
      const exactText = fracStr ? `${signStr}${intPart},${fracStr}` : `${signStr}${intPart}`;
      return { exactText, isExactDecimal: true, fractionText };
    }
  }

  // Non-terminating decimal: round half-up to 2 decimal places for display, keep exact fraction
  const scale2 = 100n;
  const scaled2 = (n * scale2 * 2n + d) / (d * 2n);
  const intPart = scaled2 / scale2;
  const fracStr = (scaled2 % scale2).toString().padStart(2, '0').replace(/0+$/, '');
  const approx = fracStr ? `${signStr}${intPart},${fracStr}` : `${signStr}${intPart}`;
  return { exactText: `${fractionText} (xấp xỉ ${approx})`, isExactDecimal: false, fractionText };
}

type Token =
  | { type: 'num'; value: Rational; raw: string }
  | { type: 'op'; value: '+' | '-' | '*' | '/' }
  | { type: 'lparen' }
  | { type: 'rparen' };

function tokenizeArithmeticExpression(expr: string): Token[] {
  if (expr.length > MATH_LIMITS.MAX_EXPRESSION_LENGTH) {
    throw new Error('MATH_LIMIT_EXCEEDED');
  }
  if (/\^|\*\*|%|&|\||[a-zA-Z_]/.test(expr)) {
    throw new Error('INVALID_MATH_EXPRESSION');
  }

  const tokens: Token[] = [];
  let i = 0;
  let opCount = 0;
  let parenDepth = 0;

  while (i < expr.length) {
    const ch = expr[i];
    if (ch === ' ' || ch === '\t') {
      i += 1;
      continue;
    }
    if (ch >= '0' && ch <= '9') {
      let j = i;
      let dotOrComma = 0;
      while (j < expr.length && ((expr[j] >= '0' && expr[j] <= '9') || expr[j] === '.' || expr[j] === ',')) {
        if (expr[j] === '.' || expr[j] === ',') dotOrComma += 1;
        j += 1;
      }
      if (dotOrComma > 1) throw new Error('INVALID_MATH_EXPRESSION');
      const rawNum = expr.slice(i, j);
      tokens.push({ type: 'num', value: parseDecimalToRational(rawNum), raw: rawNum });
      i = j;
    } else if (ch === '+' || ch === '-' || ch === '*' || ch === '/') {
      opCount += 1;
      if (opCount > MATH_LIMITS.MAX_OPERATORS) throw new Error('MATH_LIMIT_EXCEEDED');
      tokens.push({ type: 'op', value: ch });
      i += 1;
    } else if (ch === '(') {
      parenDepth += 1;
      if (parenDepth > MATH_LIMITS.MAX_PAREN_DEPTH) throw new Error('MATH_LIMIT_EXCEEDED');
      tokens.push({ type: 'lparen' });
      i += 1;
    } else if (ch === ')') {
      parenDepth -= 1;
      if (parenDepth < 0) throw new Error('INVALID_MATH_EXPRESSION');
      tokens.push({ type: 'rparen' });
      i += 1;
    } else {
      throw new Error('INVALID_MATH_EXPRESSION');
    }

    if (tokens.length > MATH_LIMITS.MAX_TOKENS) {
      throw new Error('MATH_LIMIT_EXCEEDED');
    }
  }

  if (parenDepth !== 0 || tokens.length === 0 || opCount === 0) {
    throw new Error('INVALID_MATH_EXPRESSION');
  }
  return tokens;
}

function evaluateArithmeticTokens(tokens: Token[]): Rational {
  let pos = 0;

  function parseExpr(): Rational {
    let left = parseTerm();
    while (pos < tokens.length) {
      const tok = tokens[pos];
      if (tok.type === 'op' && (tok.value === '+' || tok.value === '-')) {
        pos += 1;
        const right = parseTerm();
        left = tok.value === '+' ? addRat(left, right) : subRat(left, right);
      } else {
        break;
      }
    }
    return left;
  }

  function parseTerm(): Rational {
    let left = parseFactor();
    while (pos < tokens.length) {
      const tok = tokens[pos];
      if (tok.type === 'op' && (tok.value === '*' || tok.value === '/')) {
        pos += 1;
        const right = parseFactor();
        left = tok.value === '*' ? mulRat(left, right) : divRat(left, right);
      } else {
        break;
      }
    }
    return left;
  }

  function parseFactor(): Rational {
    if (pos >= tokens.length) throw new Error('INVALID_MATH_EXPRESSION');
    const tok = tokens[pos];
    if (tok.type === 'num') {
      pos += 1;
      return tok.value;
    }
    if (tok.type === 'lparen') {
      pos += 1;
      const val = parseExpr();
      if (pos >= tokens.length || tokens[pos].type !== 'rparen') {
        throw new Error('INVALID_MATH_EXPRESSION');
      }
      pos += 1;
      return val;
    }
    throw new Error('INVALID_MATH_EXPRESSION');
  }

  const result = parseExpr();
  if (pos !== tokens.length) {
    throw new Error('INVALID_MATH_EXPRESSION');
  }
  return result;
}

interface UnitDefinition {
  label: string;
  toBaseNum: bigint;
  toBaseDen: bigint;
}

interface UnitGroup {
  groupName: string;
  units: Readonly<Record<string, UnitDefinition>>;
}

// Unit conversion tables in exact rational ratios relative to base unit
const UNIT_GROUP_LIST: UnitGroup[] = [
  {
    groupName: 'độ dài',
    units: Object.freeze<Record<string, UnitDefinition>>({
      mm: { label: 'mm', toBaseNum: 1n, toBaseDen: 1n },
      cm: { label: 'cm', toBaseNum: 10n, toBaseDen: 1n },
      dm: { label: 'dm', toBaseNum: 100n, toBaseDen: 1n },
      m: { label: 'm', toBaseNum: 1000n, toBaseDen: 1n },
      km: { label: 'km', toBaseNum: 1_000_000n, toBaseDen: 1n },
    }),
  },
  {
    groupName: 'khối lượng',
    units: Object.freeze<Record<string, UnitDefinition>>({
      g: { label: 'g', toBaseNum: 1n, toBaseDen: 1n },
      kg: { label: 'kg', toBaseNum: 1000n, toBaseDen: 1n },
      yen: { label: 'yến', toBaseNum: 10_000n, toBaseDen: 1n },
      ta: { label: 'tạ', toBaseNum: 100_000n, toBaseDen: 1n },
      tan: { label: 'tấn', toBaseNum: 1_000_000n, toBaseDen: 1n },
    }),
  },
  {
    groupName: 'thời gian',
    units: Object.freeze<Record<string, UnitDefinition>>({
      giay: { label: 'giây', toBaseNum: 1n, toBaseDen: 1n },
      phut: { label: 'phút', toBaseNum: 60n, toBaseDen: 1n },
      gio: { label: 'giờ', toBaseNum: 3600n, toBaseDen: 1n },
      ngay: { label: 'ngày', toBaseNum: 86400n, toBaseDen: 1n },
    }),
  },
];

const UNIT_GROUPS: ReadonlyArray<UnitGroup> = Object.freeze(UNIT_GROUP_LIST);

function mapMathError(errCode: string): SafeMathResult {
  if (errCode === 'DIVISION_BY_ZERO') {
    return {
      matched: true,
      ok: false,
      errorCode: 'DIVISION_BY_ZERO',
      replyMarkdown:
        '🐝 Lưu ý quan trọng: Trong Toán học **không thể chia cho 0** nhé em! Em hãy kiểm tra lại số chia hoặc mẫu số trong phép tính nhé.',
    };
  }
  if (errCode === 'MATH_OVERFLOW') {
    return {
      matched: true,
      ok: false,
      errorCode: 'MATH_OVERFLOW',
      replyMarkdown:
        '🐝 Kết quả phép tính vượt quá phạm vi số học Tiểu học cho phép (tối đa 10¹²). Em hãy thử với các số nhỏ hơn nhé!',
    };
  }
  if (errCode === 'MATH_LIMIT_EXCEEDED') {
    return {
      matched: true,
      ok: false,
      errorCode: 'MATH_LIMIT_EXCEEDED',
      replyMarkdown:
        '🐝 Biểu thức dài hoặc phức tạp quá giới hạn hỗ trợ Tiểu học (tối đa 6 phép tính, 3 tầng ngoặc và số không quá 1 tỷ). Em hãy tách thành từng bước nhỏ rồi hỏi Ong nhé!',
    };
  }
  return {
    matched: true,
    ok: false,
    errorCode: 'INVALID_MATH_EXPRESSION',
    replyMarkdown:
      '🐝 Ong chưa đọc được rõ biểu thức Toán học này. Em hãy viết lại bằng các số và phép tính `+`, `-`, `×`, `:` nhé!',
  };
}

function trySolveUnitConversion(folded: string): SafeMathResult | null {
  const m = folded.match(
    /(?:doi\s+)?(\d+(?:[.,]\d+)?)\s*(mm|cm|dm|m|km|kg|g|yen|ta|tan|giay|phut|gio|ngay)\s*(?:sang|ra|bang\s+bao\s+nhieu|=)\s*(mm|cm|dm|m|km|kg|g|yen|ta|tan|giay|phut|gio|ngay)\b/
  );
  if (!m) return null;

  const amb = findAmbiguousThousandSeparator(m[1]);
  if (amb) {
    return {
      matched: true,
      ok: false,
      errorCode: 'AMBIGUOUS_NUMBER_SEPARATOR',
      replyMarkdown: `🐝 Ong chưa chắc \`${amb}\` là số hàng nghìn hay số thập phân. Em hãy viết liền không dùng dấu chấm/phẩy hàng nghìn để Ong đổi đơn vị chính xác nhé!`,
    };
  }

  const fromKey = m[2];
  const toKey = m[3];
  for (const group of UNIT_GROUPS) {
    const fromUnit = group.units[fromKey];
    const toUnit = group.units[toKey];
    if (fromUnit && toUnit) {
      try {
        const val = parseDecimalToRational(m[1]);
        const inBase = mulRat(val, makeRational(fromUnit.toBaseNum, fromUnit.toBaseDen));
        const converted = divRat(inBase, makeRational(toUnit.toBaseNum, toUnit.toBaseDen));
        const formatted = formatRationalVietnamese(converted);
        return {
          matched: true,
          ok: true,
          kind: 'UNIT_CONVERSION',
          replyMarkdown: [
            `### Đổi đơn vị ${group.groupName} (${fromUnit.label} → ${toUnit.label})`,
            `1. Quy đổi **${m[1]} ${fromUnit.label}** sang đơn vị **${toUnit.label}** theo bảng đơn vị đo ${group.groupName}.`,
            `2. Kết quả: **${m[1]} ${fromUnit.label} = ${formatted.exactText} ${toUnit.label}**.`,
          ].join('\n'),
          studyHint: 'Em hãy nhẩm ngược lại để chắc chắn không bị dịch nhầm dấu phẩy nhé!',
          sourceCitation: 'Safe Math Engine V1 • Bảng đơn vị đo Tiểu học',
        };
      } catch (err) {
        return mapMathError(err instanceof Error ? err.message : 'INVALID_MATH_EXPRESSION');
      }
    }
  }
  return {
    matched: true,
    ok: false,
    errorCode: 'INVALID_MATH_EXPRESSION',
    replyMarkdown:
      '🐝 Hai đơn vị này không thuộc cùng một nhóm đo (độ dài, khối lượng hoặc thời gian) nên không thể đổi trực tiếp cho nhau nhé em!',
  };
}

function trySolveGeometry(folded: string): SafeMathResult | null {
  // Rectangle perimeter / area with explicit numbers
  const rectMatch = folded.match(
    /(chu vi|dien tich)\s+hinh\s+chu\s+nhat.*?(?:chieu\s+dai|dai)\s*(\d+(?:[.,]\d+)?)\s*(mm|cm|dm|m)?.*?(?:chieu\s+rong|rong)\s*(\d+(?:[.,]\d+)?)\s*(mm|cm|dm|m)?/
  );
  if (rectMatch) {
    const measure = rectMatch[1];
    const amb = findAmbiguousThousandSeparator(rectMatch[2]) || findAmbiguousThousandSeparator(rectMatch[4]);
    if (amb) {
      return {
        matched: true,
        ok: false,
        errorCode: 'AMBIGUOUS_NUMBER_SEPARATOR',
        replyMarkdown: `🐝 Số \`${amb}\` có thể bị hiểu nhầm giữa hàng nghìn và số thập phân. Em viết liền không dấu ngăn cách hàng nghìn rồi hỏi lại Ong nhé!`,
      };
    }
    const unitA = rectMatch[3] || rectMatch[5] || '';
    const unitB = rectMatch[5] || rectMatch[3] || '';
    if (unitA && unitB && unitA !== unitB) {
      return {
        matched: true,
        ok: false,
        errorCode: 'INVALID_MATH_EXPRESSION',
        replyMarkdown: `🐝 Chiều dài đang ở đơn vị **${unitA}** còn chiều rộng ở đơn vị **${unitB}**. Em hãy đổi hai kích thước về **cùng một đơn vị đo** trước rồi tính nhé!`,
      };
    }
    try {
      const length = parseDecimalToRational(rectMatch[2]);
      const width = parseDecimalToRational(rectMatch[4]);
      if (length.num <= 0n || width.num <= 0n) {
        return mapMathError('INVALID_MATH_EXPRESSION');
      }
      if (measure === 'chu vi') {
        const sum = addRat(length, width);
        const perimeter = mulRat(sum, makeRational(2n, 1n));
        const sumFmt = formatRationalVietnamese(sum).exactText;
        const perFmt = formatRationalVietnamese(perimeter).exactText;
        const unitLabel = unitA ? ` ${unitA}` : '';
        return {
          matched: true,
          ok: true,
          kind: 'GEOMETRY',
          replyMarkdown: [
            '### Hướng dẫn tính Chu vi hình chữ nhật',
            '1. **Quy tắc:** Chu vi hình chữ nhật = `(Chiều dài + Chiều rộng) × 2` (cùng đơn vị đo).',
            `2. **Bước 1 (Tổng dài + rộng):** \`${rectMatch[2]} + ${rectMatch[4]} = ${sumFmt}\`${unitLabel}.`,
            `3. **Bước 2 (Nhân 2):** \`${sumFmt} × 2 = ${perFmt}\`${unitLabel}.`,
            `✅ Kết quả minh họa: **${perFmt}${unitLabel}**.`,
          ].join('\n'),
          studyHint: 'Em nhớ kiểm tra xem hai cạnh đã cùng đơn vị đo chưa trước khi áp dụng công thức nhé!',
          sourceCitation: 'Safe Math Engine V1 • Hình học Tiểu học (Chu vi HCN)',
        };
      }
      const area = mulRat(length, width);
      const areaFmt = formatRationalVietnamese(area).exactText;
      const unitLabel = unitA ? ` ${unitA}²` : '';
      return {
        matched: true,
        ok: true,
        kind: 'GEOMETRY',
        replyMarkdown: [
          '### Hướng dẫn tính Diện tích hình chữ nhật',
          '1. **Quy tắc:** Diện tích hình chữ nhật = `Chiều dài × Chiều rộng` (cùng đơn vị đo).',
          `2. **Thay số:** \`${rectMatch[2]} × ${rectMatch[4]} = ${areaFmt}\`${unitLabel}.`,
          `✅ Kết quả minh họa: **${areaFmt}${unitLabel}**.`,
        ].join('\n'),
        studyHint: 'Đừng nhầm đơn vị diện tích (`cm²`, `m²`) với đơn vị chu vi (`cm`, `m`) nhé!',
        sourceCitation: 'Safe Math Engine V1 • Hình học Tiểu học (Diện tích HCN)',
      };
    } catch (err) {
      return mapMathError(err instanceof Error ? err.message : 'INVALID_MATH_EXPRESSION');
    }
  }

  // Square perimeter / area with explicit side length
  const sqMatch = folded.match(
    /(chu vi|dien tich)\s+hinh\s+vuong.*?(?:canh)\s*(\d+(?:[.,]\d+)?)\s*(mm|cm|dm|m)?/
  );
  if (sqMatch) {
    const measure = sqMatch[1];
    const amb = findAmbiguousThousandSeparator(sqMatch[2]);
    if (amb) {
      return {
        matched: true,
        ok: false,
        errorCode: 'AMBIGUOUS_NUMBER_SEPARATOR',
        replyMarkdown: `🐝 Số \`${amb}\` có thể bị hiểu nhầm giữa hàng nghìn và số thập phân. Em viết liền không dấu ngăn cách hàng nghìn nhé!`,
      };
    }
    const unit = sqMatch[3] || '';
    try {
      const side = parseDecimalToRational(sqMatch[2]);
      if (side.num <= 0n) return mapMathError('INVALID_MATH_EXPRESSION');
      if (measure === 'chu vi') {
        const res = mulRat(side, makeRational(4n, 1n));
        const fmt = formatRationalVietnamese(res).exactText;
        const u = unit ? ` ${unit}` : '';
        return {
          matched: true,
          ok: true,
          kind: 'GEOMETRY',
          replyMarkdown: [
            '### Hướng dẫn tính Chu vi hình vuông',
            '1. **Quy tắc:** Chu vi hình vuông = `Cạnh × 4`.',
            `2. **Thay số:** \`${sqMatch[2]} × 4 = ${fmt}\`${u}.`,
            `✅ Kết quả minh họa: **${fmt}${u}**.`,
          ].join('\n'),
          studyHint: 'Hình vuông có 4 cạnh bằng nhau nên chỉ cần lấy độ dài 1 cạnh nhân với 4!',
          sourceCitation: 'Safe Math Engine V1 • Hình học Tiểu học (Chu vi HV)',
        };
      }
      const res = mulRat(side, side);
      const fmt = formatRationalVietnamese(res).exactText;
      const u = unit ? ` ${unit}²` : '';
      return {
        matched: true,
        ok: true,
        kind: 'GEOMETRY',
        replyMarkdown: [
          '### Hướng dẫn tính Diện tích hình vuông',
          '1. **Quy tắc:** Diện tích hình vuông = `Cạnh × Cạnh`.',
          `2. **Thay số:** \`${sqMatch[2]} × ${sqMatch[2]} = ${fmt}\`${u}.`,
          `✅ Kết quả minh họa: **${fmt}${u}**.`,
        ].join('\n'),
        studyHint: 'Hãy phân biệt kỹ: Chu vi là `cạnh × 4`, còn Diện tích là `cạnh × cạnh`!',
        sourceCitation: 'Safe Math Engine V1 • Hình học Tiểu học (Diện tích HV)',
      };
    } catch (err) {
      return mapMathError(err instanceof Error ? err.message : 'INVALID_MATH_EXPRESSION');
    }
  }

  return null;
}

function trySolveFraction(folded: string): SafeMathResult | null {
  // Simplify single fraction: "rut gon phan so 12/18"
  const simp = folded.match(/rut\s+gon\s+(?:phan\s+so\s+)?(\d+)\s*\/\s*(\d+)/);
  if (simp) {
    try {
      const n = BigInt(simp[1]);
      const d = BigInt(simp[2]);
      if (d === 0n) return mapMathError('DIVISION_BY_ZERO');
      if (n > MATH_LIMITS.MAX_FRACTION_PART_ABS || d > MATH_LIMITS.MAX_FRACTION_PART_ABS) {
        return mapMathError('MATH_LIMIT_EXCEEDED');
      }
      const g = gcdBigInt(n, d);
      const sn = n / g;
      const sd = d / g;
      const reduced = sd === 1n ? `${sn}` : `${sn}/${sd}`;
      return {
        matched: true,
        ok: true,
        kind: 'FRACTION_SIMPLIFY',
        replyMarkdown: [
          `### Hướng dẫn rút gọn phân số \`${n}/${d}\``,
          g === 1n
            ? `1. Tử số **${n}** và mẫu số **${d}** không cùng chia hết cho số tự nhiên nào lớn hơn 1 → Đây đã là **phân số tối giản**.`
            : `1. Tìm số lớn nhất mà cả **${n}** và **${d}** cùng chia hết là **${g}**.`,
          g === 1n
            ? `✅ Kết quả: **${reduced}**.`
            : `2. Chia cả tử và mẫu cho ${g}: \`(${n} : ${g}) / (${d} : ${g}) = ${reduced}\`.`,
        ].join('\n'),
        studyHint: 'Em hãy kiểm tra lại xem tử số và mẫu số mới còn cùng chia hết cho 2, 3 hoặc 5 không nhé!',
        sourceCitation: 'Safe Math Engine V1 • Phân số Tiểu học',
      };
    } catch (err) {
      return mapMathError(err instanceof Error ? err.message : 'INVALID_MATH_EXPRESSION');
    }
  }

  // Two-fraction arithmetic: "2/3 + 1/6", "2/3 : 4/5"
  const binFrac = folded.match(/(\d+)\s*\/\s*(\d+)\s*([+\-*x×:÷])\s*(\d+)\s*\/\s*(\d+)/);
  if (binFrac) {
    try {
      const n1 = BigInt(binFrac[1]);
      const d1 = BigInt(binFrac[2]);
      const opRaw = binFrac[3];
      const n2 = BigInt(binFrac[4]);
      const d2 = BigInt(binFrac[5]);
      if (d1 === 0n || d2 === 0n) return mapMathError('DIVISION_BY_ZERO');
      if (
        n1 > MATH_LIMITS.MAX_FRACTION_PART_ABS ||
        d1 > MATH_LIMITS.MAX_FRACTION_PART_ABS ||
        n2 > MATH_LIMITS.MAX_FRACTION_PART_ABS ||
        d2 > MATH_LIMITS.MAX_FRACTION_PART_ABS
      ) {
        return mapMathError('MATH_LIMIT_EXCEEDED');
      }
      const r1 = makeRational(n1, d1);
      const r2 = makeRational(n2, d2);
      let res: Rational;
      let rule = '';
      if (opRaw === '+') {
        res = addRat(r1, r2);
        rule = 'Quy đồng mẫu số chung rồi cộng hai tử số, sau đó rút gọn kết quả.';
      } else if (opRaw === '-') {
        res = subRat(r1, r2);
        rule = 'Quy đồng mẫu số chung rồi trừ hai tử số, sau đó rút gọn kết quả.';
      } else if (opRaw === '*' || opRaw === 'x' || opRaw === '×') {
        res = mulRat(r1, r2);
        rule = 'Lấy tử số nhân tử số, mẫu số nhân mẫu số rồi rút gọn.';
      } else {
        res = divRat(r1, r2);
        rule = 'Lấy phân số thứ nhất nhân với phân số thứ hai đảo ngược rồi rút gọn.';
      }
      const fmt = formatRationalVietnamese(res);
      return {
        matched: true,
        ok: true,
        kind: 'FRACTION_ARITHMETIC',
        replyMarkdown: [
          `### Hướng dẫn tính phép toán phân số \`${n1}/${d1} ${opRaw} ${n2}/${d2}\``,
          `1. **Quy tắc:** ${rule}`,
          `2. **Kết quả tối giản:** **${fmt.fractionText}**${fmt.isExactDecimal && res.den !== 1n ? ` (bằng \`${fmt.exactText}\`)` : ''}.`,
        ].join('\n'),
        studyHint: 'Em hãy thử tự viết bước quy đồng (hoặc đảo ngược) ra nháp để nhớ chắc quy tắc nhé!',
        sourceCitation: 'Safe Math Engine V1 • Phép tính phân số Tiểu học',
      };
    } catch (err) {
      return mapMathError(err instanceof Error ? err.message : 'INVALID_MATH_EXPRESSION');
    }
  }

  return null;
}

function trySolveEuclideanDivision(rawNormalized: string, folded: string): SafeMathResult | null {
  const m = folded.match(/^\s*(?:tinh\s+|phep\s+chia\s+co\s+du\s+)?(\d+)\s*(?::|\/|÷|chia)\s*(\d+)\s*(?:du\s+may|bang\s+bao\s+nhieu|=|\?)?\s*$/);
  if (!m) return null;
  const explicitlyRemainder = /\bdu\b/.test(folded) || rawNormalized.includes(':');
  try {
    const dividend = BigInt(m[1]);
    const divisor = BigInt(m[2]);
    if (divisor === 0n) return mapMathError('DIVISION_BY_ZERO');
    if (dividend > MATH_LIMITS.MAX_INPUT_OPERAND_ABS || divisor > MATH_LIMITS.MAX_INPUT_OPERAND_ABS) {
      return mapMathError('MATH_LIMIT_EXCEEDED');
    }
    const quotient = dividend / divisor;
    const remainder = dividend % divisor;

    if (remainder !== 0n && explicitlyRemainder) {
      const rat = makeRational(dividend, divisor);
      const fmt = formatRationalVietnamese(rat);
      const exactLine = fmt.isExactDecimal
        ? `3. Dạng phân số tối giản: **${fmt.fractionText}** (dạng thập phân: **${fmt.exactText}**).`
        : `3. Dạng phân số tối giản: **${fmt.fractionText}**.`;
      return {
        matched: true,
        ok: true,
        kind: 'EUCLIDEAN_DIVISION',
        replyMarkdown: [
          `### Phép chia có dư \`${dividend} : ${divisor}\``,
          `1. **Thương** là **${quotient}**, **số dư** là **${remainder}** (vì \`${remainder} < ${divisor}\`).`,
          `2. **Kiểm tra ngược lại:** \`${quotient} × ${divisor} + ${remainder} = ${dividend}\`.`,
          exactLine,
        ].join('\n'),
        studyHint: 'Trong phép chia có dư, số dư luôn phải nhỏ hơn số chia nhé em!',
        sourceCitation: 'Safe Math Engine V1 • Phép chia có dư Tiểu học',
      };
    }
    return null;
  } catch (err) {
    return mapMathError(err instanceof Error ? err.message : 'INVALID_MATH_EXPRESSION');
  }
}

export function trySolveElementaryMath(rawQuestion: string): SafeMathResult {
  const trimmed = rawQuestion.normalize('NFC').trim();
  const folded = foldVietnamese(trimmed);

  // 1. Unit conversions
  const unitRes = trySolveUnitConversion(folded);
  if (unitRes) return unitRes;

  // 2. Geometry with concrete dimensions
  const geoRes = trySolveGeometry(folded);
  if (geoRes) return geoRes;

  // 3. Fractions (simplify or binary operation)
  const fracRes = trySolveFraction(folded);
  if (fracRes) return fracRes;

  // 4. Euclidean division with remainder (e.g. "17 : 5" or "17 chia 5 dư mấy")
  const eucRes = trySolveEuclideanDivision(trimmed, folded);
  if (eucRes) return eucRes;

  // 5. General arithmetic expression extraction (only if clearly a math calculation prompt)
  const cleanedForExpr = trimmed
    .replace(/^(?:tính|tinh|kết quả của|ket qua cua|giá trị biểu thức|gia tri bieu thuc)\s*:?\s*/iu, '')
    .replace(/\s*(?:bằng bao nhiêu|bang bao nhieu|=|\?)+$/iu, '')
    .trim();

  // Must contain at least one digit and one math operator
  const normalizedOps = cleanedForExpr
    .replace(/[×xX](?=\s*[\d(])/g, '*')
    .replace(/(?<=[\d)])\s*[×xX]/g, '*')
    .replace(/[÷:]/g, '/')
    .replace(/[–−]/g, '-');

  const looksLikeArithmetic =
    /\d/.test(normalizedOps) &&
    /[+\-*/^]/.test(normalizedOps) &&
    /^[\d.,+\-*/^()\s]+$/.test(normalizedOps);

  if (!looksLikeArithmetic) {
    return { matched: false };
  }

  const amb = findAmbiguousThousandSeparator(normalizedOps);
  if (amb) {
    return {
      matched: true,
      ok: false,
      errorCode: 'AMBIGUOUS_NUMBER_SEPARATOR',
      replyMarkdown: `🐝 Ong chưa chắc \`${amb}\` em muốn ghi là số hàng nghìn hay số thập phân. Em hãy viết liền không dùng dấu chấm/phẩy ngăn cách hàng nghìn (ví dụ \`1000\`) để Ong tính chính xác nhé!`,
    };
  }

  try {
    const tokens = tokenizeArithmeticExpression(normalizedOps);
    const result = evaluateArithmeticTokens(tokens);
    const fmt = formatRationalVietnamese(result);
    return {
      matched: true,
      ok: true,
      kind: 'ARITHMETIC',
      replyMarkdown: [
        `### Hướng dẫn tính biểu thức \`${cleanedForExpr}\``,
        '1. **Quy tắc ưu tiên:** Tính trong ngoặc `(...)` trước → làm **nhân, chia** trước → **cộng, trừ** từ trái sang phải.',
        `2. **Kết quả xác định:** **${fmt.exactText}**.`,
      ].join('\n'),
      studyHint: 'Em hãy thử tự đặt tính từng bước ra nháp rồi so chiếu lại với kết quả này nhé!',
      sourceCitation: 'Safe Math Engine V1 • Số học chính xác Tiểu học',
    };
  } catch (err) {
    return mapMathError(err instanceof Error ? err.message : 'INVALID_MATH_EXPRESSION');
  }
}
