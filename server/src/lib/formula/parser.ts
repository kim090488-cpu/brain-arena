/**
 * 재귀 하강 파서.
 *
 * 문법 (우선순위 낮음→높음):
 *   E  = T (('+' | '-') T)*
 *   T  = F (('*' | '/') F)*
 *   F  = U ('^' F)?            // 지수는 우결합
 *   U  = '√' U | P              // √는 prefix, 중첩 가능
 *   P  = A ('!' )*              // 팩토리얼은 postfix, 중첩 가능
 *   A  = NUMBER | '(' E ')' | '-' A      // 단항 음수 허용
 *
 * 반환 AST:
 *   - { type: 'num', value: number, pos }
 *   - { type: 'neg', expr }
 *   - { type: 'bin', op, left, right }
 *   - { type: 'sqrt', expr }
 *   - { type: 'fact', expr }
 */

import { Token } from "./tokenize";

export class ParseError extends Error {
  constructor(message: string, public code: string) {
    super(message);
    this.name = "ParseError";
  }
}

export type AstNum = { type: "num"; value: number; pos: number };
export type AstNeg = { type: "neg"; expr: Ast };
export type AstBin = {
  type: "bin";
  op: "+" | "-" | "*" | "/" | "^";
  left: Ast;
  right: Ast;
};
export type AstSqrt = { type: "sqrt"; expr: Ast };
export type AstFact = { type: "fact"; expr: Ast };
export type Ast = AstNum | AstNeg | AstBin | AstSqrt | AstFact;

export function parse(tokens: Token[]): Ast {
  const p = new Parser(tokens);
  const ast = p.parseE();
  if (!p.done()) throw new ParseError("수식 뒤에 불필요한 문자가 있습니다.", "trailing");
  return ast;
}

class Parser {
  private i = 0;
  constructor(private tokens: Token[]) {}

  done(): boolean {
    return this.i >= this.tokens.length;
  }
  peek(): Token | undefined {
    return this.tokens[this.i];
  }
  consume(): Token {
    const t = this.tokens[this.i];
    if (!t) throw new ParseError("수식이 비어 있거나 중간에 끊겼습니다.", "unexpected_end");
    this.i++;
    return t;
  }

  parseE(): Ast {
    let left = this.parseT();
    while (true) {
      const t = this.peek();
      if (t && t.kind === "op" && (t.value === "+" || t.value === "-")) {
        this.consume();
        const right = this.parseT();
        left = { type: "bin", op: t.value, left, right };
      } else break;
    }
    return left;
  }

  parseT(): Ast {
    let left = this.parseF();
    while (true) {
      const t = this.peek();
      if (t && t.kind === "op" && (t.value === "*" || t.value === "/")) {
        this.consume();
        const right = this.parseF();
        left = { type: "bin", op: t.value, left, right };
      } else break;
    }
    return left;
  }

  parseF(): Ast {
    const base = this.parseU();
    const t = this.peek();
    if (t && t.kind === "op" && t.value === "^") {
      this.consume();
      const exp = this.parseF(); // right associative
      return { type: "bin", op: "^", left: base, right: exp };
    }
    return base;
  }

  parseU(): Ast {
    const t = this.peek();
    if (t && t.kind === "sqrt") {
      this.consume();
      const inner = this.parseU();
      return { type: "sqrt", expr: inner };
    }
    return this.parseP();
  }

  parseP(): Ast {
    let expr = this.parseA();
    while (true) {
      const t = this.peek();
      if (t && t.kind === "fact") {
        this.consume();
        expr = { type: "fact", expr };
      } else break;
    }
    return expr;
  }

  parseA(): Ast {
    const t = this.consume();
    if (t.kind === "num") {
      return { type: "num", value: t.value, pos: t.pos };
    }
    if (t.kind === "op" && t.value === "-") {
      const inner = this.parseA();
      return { type: "neg", expr: inner };
    }
    if (t.kind === "op" && t.value === "+") {
      // 단항 +는 무시
      return this.parseA();
    }
    if (t.kind === "lparen") {
      const inner = this.parseE();
      const close = this.consume();
      if (close.kind !== "rparen") throw new ParseError(") 가 필요합니다.", "paren_mismatch");
      return inner;
    }
    throw new ParseError(`예상치 못한 토큰: ${JSON.stringify(t)}`, "unexpected_token");
  }
}
