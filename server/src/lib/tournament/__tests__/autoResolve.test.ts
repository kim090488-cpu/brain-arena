import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { maybeAutoResolveRound } from "../autoResolve";

/**
 * autoResolve 는 I/O가 많으므로 Supabase PostgREST 체인을 흉내낸 fake 로 분기만 검증.
 * DB 통합 테스트는 로컬 Supabase에서 e2e로 별도 수행.
 */

type QueryStep = {
  table?: string;
  op: "select" | "insert" | "update";
  // chain state
  eqs: Array<[string, unknown]>;
  ins: Array<[string, unknown[]]>;
  values?: Record<string, unknown>;
  // returned
  rows?: unknown[] | null;
  row?: unknown | null;
  error?: { message: string } | null;
};

/**
 * 테이블/op 조합별로 응답을 지정하는 fake 빌더.
 * 각 .from()은 new chain 을 만들고, 최종 await 결과를 handler 가 결정.
 */
type Handler = (step: Pick<QueryStep, "op" | "eqs" | "ins" | "values">) => {
  data?: unknown;
  error?: { message: string } | null;
};
type TableHandlers = Record<string, Handler>;

function makeFake(tables: TableHandlers): SupabaseClient {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const sb: any = {
    from(table: string) {
      const step: QueryStep = { table, op: "select", eqs: [], ins: [] };
      const run = () => {
        const h = tables[table];
        if (!h) return Promise.resolve({ data: null, error: null });
        const r = h({ op: step.op, eqs: step.eqs, ins: step.ins, values: step.values });
        return Promise.resolve({ data: r.data ?? null, error: r.error ?? null });
      };
      const chain = {
        select(_cols?: string) {
          // select after update returns rows; before everything is just a chain step
          return chain;
        },
        insert(values: unknown) {
          step.op = "insert";
          step.values = values as Record<string, unknown>;
          return chain;
        },
        update(values: Record<string, unknown>) {
          step.op = "update";
          step.values = values;
          return chain;
        },
        eq(col: string, val: unknown) {
          step.eqs.push([col, val]);
          return chain;
        },
        in(col: string, vals: unknown[]) {
          step.ins.push([col, vals]);
          return chain;
        },
        order() {
          return chain;
        },
        single() {
          return run().then(({ data, error }) => ({
            data: Array.isArray(data) ? data[0] ?? null : data,
            error,
          }));
        },
        maybeSingle() {
          return run().then(({ data, error }) => ({
            data: Array.isArray(data) ? data[0] ?? null : data,
            error,
          }));
        },
        // await chain → run
        then(onFulfilled: (v: unknown) => unknown, onRejected?: (e: unknown) => unknown) {
          return run().then(onFulfilled, onRejected);
        },
      };
      return chain;
    },
  };
  return sb as SupabaseClient;
}

describe("maybeAutoResolveRound (분기만)", () => {
  it("세션 없음 → skip:session_not_found", async () => {
    const sb = makeFake({
      game_sessions: () => ({ data: null }),
    });
    const r = await maybeAutoResolveRound("missing", sb);
    expect(r).toEqual({ kind: "skip", reason: "session_not_found" });
  });

  it("tournament_round_id 없으면 skip:not_tournament", async () => {
    const sb = makeFake({
      game_sessions: () => ({
        data: [{ id: "s1", tournament_round_id: null, ended_at: "2026-11-28T00:00:00Z" }],
      }),
    });
    const r = await maybeAutoResolveRound("s1", sb);
    expect(r).toEqual({ kind: "skip", reason: "not_tournament" });
  });

  it("session ended_at 없으면 skip:session_not_ended", async () => {
    const sb = makeFake({
      game_sessions: () => ({
        data: [{ id: "s1", tournament_round_id: "r1", ended_at: null }],
      }),
    });
    const r = await maybeAutoResolveRound("s1", sb);
    expect(r).toEqual({ kind: "skip", reason: "session_not_ended" });
  });

  it("라운드 내 다른 세션이 아직 안 끝나면 pending", async () => {
    let step = 0;
    const sb = makeFake({
      game_sessions: ({ op, ins }) => {
        step += 1;
        // 1차: 현재 세션 lookup
        if (step === 1 && op === "select") {
          return {
            data: [{ id: "s1", tournament_round_id: "r1", ended_at: "T" }],
          };
        }
        // 2차: 라운드 세션 ids 조회
        if (op === "select" && ins.length > 0) {
          return {
            data: [
              { id: "s1", ended_at: "T" },
              { id: "s2", ended_at: null },
            ],
          };
        }
        return { data: null };
      },
      tournament_round_sessions: () => ({
        data: [
          { game_session_id: "s1", group_index: 0 },
          { game_session_id: "s2", group_index: 1 },
        ],
      }),
    });
    const r = await maybeAutoResolveRound("s1", sb);
    expect(r).toEqual({ kind: "pending", remaining: 1 });
  });

  it("라운드가 이미 resolving/resolved 이면 skip:already_resolving (UPDATE 0행)", async () => {
    let gsStep = 0;
    const sb = makeFake({
      game_sessions: ({ op, ins }) => {
        gsStep += 1;
        if (gsStep === 1 && op === "select") {
          return { data: [{ id: "s1", tournament_round_id: "r1", ended_at: "T" }] };
        }
        if (op === "select" && ins.length > 0) {
          return {
            data: [
              { id: "s1", ended_at: "T" },
              { id: "s2", ended_at: "T" },
            ],
          };
        }
        return { data: null };
      },
      tournament_round_sessions: () => ({
        data: [
          { game_session_id: "s1", group_index: 0 },
          { game_session_id: "s2", group_index: 1 },
        ],
      }),
      // UPDATE ... WHERE status='in_progress' → 0행 반환 (이미 다른 호출자가 잠금 획득)
      tournament_rounds: () => ({ data: [] }),
    });
    const r = await maybeAutoResolveRound("s1", sb);
    expect(r).toEqual({ kind: "skip", reason: "already_resolving" });
  });
});
