/**
 * 수식 토크나이저.
 *   - 단일 자리 숫자만 허용 (34 금지 → 'numbers_adjacent' 에러)
 *   - 입력 전처리: × → *, ÷ → /, −(U+2212) → -, 공백 무시
 *   - √, !, (, ), 그리고 + - * / ^ 만 허용. 그 외 문자는 'bad_char'.
 */

export class TokenError extends Error {
  constructor(message: string, public code: string) {
    super(message);
    this.name = "TokenError";
  }
}

export type Token =
  | { kind: "num"; value: number; pos: number }
  | { kind: "op"; value: "+" | "-" | "*" | "/" | "^"; pos: number }
  | { kind: "sqrt"; pos: number }
  | { kind: "fact"; pos: number }
  | { kind: "lparen"; pos: number }
  | { kind: "rparen"; pos: number };

const CHAR_MAP: Record<string, string> = {
  "×": "*",
  "÷": "/",
  "−": "-",
  "–": "-",
  "—": "-",
};

export function preprocess(input: string): string {
  let out = "";
  for (const ch of input) {
    const mapped = CHAR_MAP[ch] ?? ch;
    if (/\s/.test(mapped)) continue;
    out += mapped;
  }
  return out;
}

export function tokenize(input: string): Token[] {
  const s = preprocess(input);
  const out: Token[] = [];
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    const prev = out[out.length - 1];
    if (c >= "0" && c <= "9") {
      if (prev && prev.kind === "num") {
        throw new TokenError("숫자를 붙여 쓸 수 없습니다.", "numbers_adjacent");
      }
      out.push({ kind: "num", value: Number(c), pos: i });
    } else if (c === "+" || c === "-" || c === "*" || c === "/" || c === "^") {
      out.push({ kind: "op", value: c, pos: i });
    } else if (c === "√") {
      out.push({ kind: "sqrt", pos: i });
    } else if (c === "!") {
      out.push({ kind: "fact", pos: i });
    } else if (c === "(") {
      out.push({ kind: "lparen", pos: i });
    } else if (c === ")") {
      out.push({ kind: "rparen", pos: i });
    } else {
      throw new TokenError(`허용되지 않은 문자: "${c}"`, "bad_char");
    }
  }
  return out;
}
