/**
 * 공용 수식 검증기 — 수식 양궁 + 미래 수식 게임(수식 금고/땅따먹기/데스노트)에서 재사용.
 *
 * 입력: 문자열 수식 + 규칙 옵션.
 * 출력: 성공 시 Rational 값과 사용된 숫자 목록, 실패 시 사람이 읽을 수 있는 이유와 코드.
 *
 * 옵션:
 *   - allowedNumbers: 수식에서 쓸 수 있는 숫자 리터럴(0~9 중 subset).
 *   - requireAllNumbersUsed: true면 allowedNumbers의 **각 숫자를 정확히 한 번씩** 사용해야 통과.
 *                           false(기본)면 중복 사용 허용, 일부만 써도 됨.
 *   - allowedSymbols: 허용 기호 집합. 기본은 전부 허용. (미래 게임용)
 *   - maxLength: 수식 문자열 최대 길이 (기본 60)
 */

import { evaluateAst, EvalError } from "./evaluate";
import { parse, ParseError } from "./parser";
import { Rational } from "./rational";
import { tokenize, TokenError } from "./tokenize";

export type SymbolKey = "+" | "-" | "*" | "/" | "^" | "sqrt" | "fact" | "paren";

export type ValidatorOptions = {
  allowedNumbers: number[];
  requireAllNumbersUsed?: boolean;
  allowedSymbols?: ReadonlyArray<SymbolKey>;
  maxLength?: number;
};

export type ValidatorResult =
  | {
      ok: true;
      value: Rational;
      usedNumbers: number[]; // 평가 중 사용된 숫자 (중복 포함)
      normalized: string; // 전처리된 수식 문자열 (×→*, ÷→/ 등)
    }
  | {
      ok: false;
      code: string;
      reason: string;
    };

const DEFAULT_MAX_LENGTH = 60;
const ALL_SYMBOLS: ReadonlyArray<SymbolKey> = [
  "+",
  "-",
  "*",
  "/",
  "^",
  "sqrt",
  "fact",
  "paren",
];

export function validateFormula(input: string, opts: ValidatorOptions): ValidatorResult {
  const maxLen = opts.maxLength ?? DEFAULT_MAX_LENGTH;
  if (typeof input !== "string") {
    return { ok: false, code: "bad_input", reason: "수식이 비어 있습니다." };
  }
  if (input.length === 0) {
    return { ok: false, code: "empty", reason: "수식이 비어 있습니다." };
  }
  if (input.length > maxLen) {
    return { ok: false, code: "too_long", reason: `수식이 ${maxLen}자를 넘습니다.` };
  }

  const allowedSyms = new Set(opts.allowedSymbols ?? ALL_SYMBOLS);

  // 토큰화
  let tokens;
  try {
    tokens = tokenize(input);
  } catch (e) {
    if (e instanceof TokenError) return { ok: false, code: e.code, reason: e.message };
    throw e;
  }

  // 허용 기호 체크
  for (const t of tokens) {
    if (t.kind === "op") {
      if (!allowedSyms.has(t.value as SymbolKey)) {
        return { ok: false, code: "symbol_not_allowed", reason: `'${t.value}' 는 이 게임에서 쓸 수 없습니다.` };
      }
    } else if (t.kind === "sqrt") {
      if (!allowedSyms.has("sqrt"))
        return { ok: false, code: "symbol_not_allowed", reason: "√는 이 게임에서 쓸 수 없습니다." };
    } else if (t.kind === "fact") {
      if (!allowedSyms.has("fact"))
        return { ok: false, code: "symbol_not_allowed", reason: "!는 이 게임에서 쓸 수 없습니다." };
    } else if (t.kind === "lparen" || t.kind === "rparen") {
      if (!allowedSyms.has("paren"))
        return { ok: false, code: "symbol_not_allowed", reason: "괄호는 이 게임에서 쓸 수 없습니다." };
    }
  }

  // 숫자 리터럴이 allowedNumbers 밖이면 거부
  const allowed = new Set(opts.allowedNumbers);
  for (const t of tokens) {
    if (t.kind === "num" && !allowed.has(t.value)) {
      return {
        ok: false,
        code: "number_not_allowed",
        reason: `숫자 ${t.value} 는 이번 라운드에 쓸 수 없습니다.`,
      };
    }
  }

  // 파싱
  let ast;
  try {
    ast = parse(tokens);
  } catch (e) {
    if (e instanceof ParseError) return { ok: false, code: e.code, reason: e.message };
    throw e;
  }

  // 평가
  let result;
  try {
    result = evaluateAst(ast);
  } catch (e) {
    if (e instanceof EvalError) return { ok: false, code: e.code, reason: e.message };
    throw e;
  }

  // requireAllNumbersUsed: 각 숫자를 정확히 한 번씩
  if (opts.requireAllNumbersUsed) {
    const need = [...opts.allowedNumbers].sort((a, b) => a - b);
    const got = [...result.usedNumbers].sort((a, b) => a - b);
    const sameLength = need.length === got.length;
    const same = sameLength && need.every((n, i) => n === got[i]);
    if (!same) {
      return {
        ok: false,
        code: "must_use_all_numbers",
        reason: "주어진 숫자 4개를 각각 한 번씩 모두 써야 합니다.",
      };
    }
  }

  // 정규화된 수식(공백 제거/기호 치환)도 함께 반환
  const normalized = tokens
    .map((t) => {
      if (t.kind === "num") return String(t.value);
      if (t.kind === "op") return t.value;
      if (t.kind === "sqrt") return "√";
      if (t.kind === "fact") return "!";
      if (t.kind === "lparen") return "(";
      return ")";
    })
    .join("");

  return {
    ok: true,
    value: result.value,
    usedNumbers: result.usedNumbers,
    normalized,
  };
}
