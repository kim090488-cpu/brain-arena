/**
 * 대회 자동 집계 훅 (Phase T2).
 *
 * 각 게임 Room의 persistEnd 끝에서 fire-and-forget으로 호출:
 *   void maybeAutoResolveRound(sessionId).catch((e) => console.error(...));
 *
 * 라운드 phase:
 *  - 'main'       : 전원 동시 참여 (기존 로직)
 *  - 'deathmatch' : 직전 main 하위권 1:1 생존 결투 (use_deathmatch=true일 때 각 main 뒤에 삽입)
 *
 * Race 방지:
 *  - UPDATE tournament_rounds SET status='resolving' WHERE id=? AND status='in_progress'
 *    1행 반환 성공한 호출자만 집계 수행.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import { getServiceClient } from "../supabase";
import { ALL_GAME_TYPES, GAME_LIMITS, isGameType, type GameType } from "./games";
import {
  assignToGroups,
  resolveRound as resolveRoundPure,
  selectDeathmatchCandidates,
  splitIntoGroups,
  type RoundResultInput,
} from "./rules";

type AutoResolveOutcome =
  | { kind: "skip"; reason: string }
  | { kind: "pending"; remaining: number }
  | { kind: "resolved"; roundId: string; ended: boolean };

type TournamentRow = {
  id: string;
  status: string;
  current_round: number;
  round_game_types: string[];
  elimination_per_round: number;
  use_deathmatch: boolean;
  deathmatch_game_type: string | null;
};

type RoundSessionRow = { game_session_id: string; group_index: number };

export async function maybeAutoResolveRound(
  sessionId: string,
  client?: SupabaseClient,
): Promise<AutoResolveOutcome> {
  const sb = client ?? getServiceClient();

  const { data: session, error: sErr } = await sb
    .from("game_sessions")
    .select("id, tournament_round_id, ended_at")
    .eq("id", sessionId)
    .maybeSingle();
  if (sErr) throw new Error(`session lookup failed: ${sErr.message}`);
  if (!session) return { kind: "skip", reason: "session_not_found" };
  if (!session.tournament_round_id) return { kind: "skip", reason: "not_tournament" };
  if (!session.ended_at) return { kind: "skip", reason: "session_not_ended" };

  const roundId: string = session.tournament_round_id;

  const { data: rs, error: rsErr } = await sb
    .from("tournament_round_sessions")
    .select("game_session_id, group_index")
    .eq("round_id", roundId);
  if (rsErr) throw new Error(`round_sessions lookup failed: ${rsErr.message}`);
  if (!rs || rs.length === 0) return { kind: "skip", reason: "no_sessions" };

  const sessionIds = rs.map((r) => r.game_session_id);
  const { data: sessions, error: sessErr } = await sb
    .from("game_sessions")
    .select("id, ended_at")
    .in("id", sessionIds);
  if (sessErr) throw new Error(`sessions lookup failed: ${sessErr.message}`);
  const notEnded = (sessions ?? []).filter((s) => !s.ended_at);
  if (notEnded.length > 0) return { kind: "pending", remaining: notEnded.length };

  const { data: locked, error: lockErr } = await sb
    .from("tournament_rounds")
    .update({ status: "resolving" })
    .eq("id", roundId)
    .eq("status", "in_progress")
    .select("id, tournament_id, round_index, game_type, phase, bye_user_ids");
  if (lockErr) throw new Error(`round lock failed: ${lockErr.message}`);
  if (!locked || locked.length === 0) {
    return { kind: "skip", reason: "already_resolving" };
  }
  const round = locked[0];
  const tid: string = round.tournament_id;
  const byeUserIds: string[] = (round.bye_user_ids as string[] | null) ?? [];
  const phase: "main" | "deathmatch" = round.phase;

  try {
    const ended = await resolveLockedRound(sb, tid, {
      roundId: round.id,
      roundIndex: round.round_index,
      phase,
      sessionIds,
      rs: rs as RoundSessionRow[],
      byeUserIds,
    });
    return { kind: "resolved", roundId: round.id, ended };
  } catch (e) {
    await sb
      .from("tournament_rounds")
      .update({ status: "in_progress" })
      .eq("id", round.id)
      .eq("status", "resolving");
    throw e;
  }
}

async function resolveLockedRound(
  sb: SupabaseClient,
  tid: string,
  ctx: {
    roundId: string;
    roundIndex: number;
    phase: "main" | "deathmatch";
    sessionIds: string[];
    rs: RoundSessionRow[];
    byeUserIds: string[];
  },
): Promise<boolean> {
  const { data: tRaw, error: tErr } = await sb
    .from("tournaments")
    .select(
      "id, status, current_round, round_game_types, elimination_per_round, use_deathmatch, deathmatch_game_type",
    )
    .eq("id", tid)
    .maybeSingle();
  if (tErr) throw new Error(`tournament lookup failed: ${tErr.message}`);
  if (!tRaw) throw new Error("tournament not found");
  const t = tRaw as TournamentRow;
  if (t.status !== "running") throw new Error(`tournament not running (status=${t.status})`);

  if (ctx.phase === "deathmatch") {
    return await resolveDeathmatchRound(sb, t, ctx);
  }
  return await resolveMainRound(sb, t, ctx);
}

/**
 * phase='main' 집계.
 *  - use_deathmatch=true && 데스매치 가능 → 탈락 유보, 데스매치 라운드 생성
 *  - 그 외 → 기존대로 꼴찌 N명 탈락, 다음 main 또는 종료
 */
async function resolveMainRound(
  sb: SupabaseClient,
  t: TournamentRow,
  ctx: {
    roundId: string;
    roundIndex: number;
    sessionIds: string[];
    rs: RoundSessionRow[];
    byeUserIds: string[];
  },
): Promise<boolean> {
  const { data: results, error: resErr } = await sb
    .from("game_session_results")
    .select("session_id, user_id, rank, points_awarded")
    .in("session_id", ctx.sessionIds);
  if (resErr) throw new Error(`session_results lookup failed: ${resErr.message}`);

  const sessResults = (results ?? []) as Array<{
    session_id: string;
    user_id: string;
    rank: number;
    points_awarded: number;
  }>;

  const { data: ps, error: psErr } = await sb
    .from("tournament_participants")
    .select("user_id, cumulative_points, status")
    .eq("tournament_id", t.id)
    .eq("status", "active");
  if (psErr) throw new Error(`participants lookup failed: ${psErr.message}`);

  const prevById = new Map<string, number>();
  for (const p of ps ?? []) prevById.set(p.user_id, p.cumulative_points);

  const sessionGroup = new Map<string, number>();
  for (const r of ctx.rs) sessionGroup.set(r.game_session_id, r.group_index);

  const inputs: RoundResultInput[] = sessResults
    .filter((r) => prevById.has(r.user_id))
    .map((r) => ({
      userId: r.user_id,
      groupIndex: sessionGroup.get(r.session_id) ?? 0,
      rankInGroup: r.rank,
      pointsThisRound: r.points_awarded,
      prevCumulative: prevById.get(r.user_id) ?? 0,
    }));

  for (const byeId of ctx.byeUserIds) {
    if (!prevById.has(byeId)) continue;
    inputs.push({
      userId: byeId,
      groupIndex: -1,
      rankInGroup: 1,
      pointsThisRound: 100,
      prevCumulative: prevById.get(byeId) ?? 0,
    });
  }

  // 데스매치로 넘길지 결정 — cumulative는 "이번 라운드 포함" 기준으로 판단
  const postRoundCumulative = new Map<string, number>();
  for (const inp of inputs) {
    postRoundCumulative.set(inp.userId, inp.prevCumulative + inp.pointsThisRound);
  }
  const survivorList = Array.from(postRoundCumulative.entries()).map(([userId, cumulative]) => ({
    userId,
    cumulative,
  }));
  const deathmatchSelection =
    t.use_deathmatch && t.deathmatch_game_type
      ? selectDeathmatchCandidates(survivorList, t.elimination_per_round)
      : { ok: false as const, reason: "disabled" as const };

  if (deathmatchSelection.ok) {
    // 탈락 X. 결과 row만 insert, cumulative 업데이트. 데스매치 라운드 생성.
    const resultRows = inputs.map((inp) => ({
      round_id: ctx.roundId,
      user_id: inp.userId,
      group_index: inp.groupIndex,
      rank_in_group: inp.rankInGroup,
      points: inp.pointsThisRound,
      is_eliminated: false,
    }));
    if (resultRows.length > 0) {
      const { error } = await sb.from("tournament_round_results").insert(resultRows);
      if (error) throw new Error(`round_results insert failed: ${error.message}`);
    }
    for (const inp of inputs) {
      const { error } = await sb
        .from("tournament_participants")
        .update({ cumulative_points: inp.prevCumulative + inp.pointsThisRound })
        .eq("tournament_id", t.id)
        .eq("user_id", inp.userId);
      if (error) throw new Error(`participants update failed: ${error.message}`);
    }

    await markRoundResolved(sb, ctx.roundId);

    const dmRoundIndex = ctx.roundIndex + 1;
    const err = await createDeathmatchRound(
      sb,
      t.id,
      dmRoundIndex,
      t.deathmatch_game_type as GameType,
      deathmatchSelection.userIds,
    );
    if (err) throw new Error(`deathmatch round create failed: ${err}`);
    {
      const { error } = await sb
        .from("tournaments")
        .update({ current_round: dmRoundIndex })
        .eq("id", t.id);
      if (error) throw new Error(`current_round update failed: ${error.message}`);
    }
    return false;
  }

  // 데스매치 미사용 또는 불가 → 기존 꼴찌 탈락 경로
  const outputs = resolveRoundPure(inputs, t.elimination_per_round);
  const resultRows = outputs.map((o) => ({
    round_id: ctx.roundId,
    user_id: o.userId,
    group_index: o.groupIndex,
    rank_in_group: o.rankInGroup,
    points: o.points,
    is_eliminated: o.eliminated,
  }));
  if (resultRows.length > 0) {
    const { error } = await sb.from("tournament_round_results").insert(resultRows);
    if (error) throw new Error(`round_results insert failed: ${error.message}`);
  }
  for (const o of outputs) {
    const { error } = await sb
      .from("tournament_participants")
      .update({
        cumulative_points: o.newCumulative,
        status: o.eliminated ? "eliminated" : "active",
        eliminated_round: o.eliminated ? ctx.roundIndex : null,
      })
      .eq("tournament_id", t.id)
      .eq("user_id", o.userId);
    if (error) throw new Error(`participants update failed: ${error.message}`);
  }
  await markRoundResolved(sb, ctx.roundId);

  return await advanceAfterMain(sb, t, ctx.roundIndex);
}

/**
 * phase='deathmatch' 집계.
 *  - 각 세션 rank=2(패자) 탈락. 포인트는 안 줌 (cumulative 변동 X).
 *  - 다음 main 라운드 결정 or 종료.
 */
async function resolveDeathmatchRound(
  sb: SupabaseClient,
  t: TournamentRow,
  ctx: {
    roundId: string;
    roundIndex: number;
    sessionIds: string[];
    rs: RoundSessionRow[];
  },
): Promise<boolean> {
  const { data: results, error: resErr } = await sb
    .from("game_session_results")
    .select("session_id, user_id, rank")
    .in("session_id", ctx.sessionIds);
  if (resErr) throw new Error(`session_results lookup failed: ${resErr.message}`);

  const sessResults = (results ?? []) as Array<{
    session_id: string;
    user_id: string;
    rank: number;
  }>;
  const sessionGroup = new Map<string, number>();
  for (const r of ctx.rs) sessionGroup.set(r.game_session_id, r.group_index);

  const { data: ps, error: psErr } = await sb
    .from("tournament_participants")
    .select("user_id, status")
    .eq("tournament_id", t.id)
    .eq("status", "active");
  if (psErr) throw new Error(`participants lookup failed: ${psErr.message}`);
  const activeSet = new Set((ps ?? []).map((p) => p.user_id));

  const resultRows: Array<{
    round_id: string;
    user_id: string;
    group_index: number;
    rank_in_group: number;
    points: number;
    is_eliminated: boolean;
  }> = [];
  const loserIds: string[] = [];
  for (const r of sessResults) {
    if (!activeSet.has(r.user_id)) continue;
    const eliminated = r.rank >= 2; // 1:1 세션: rank=1 승자, 2 패자
    resultRows.push({
      round_id: ctx.roundId,
      user_id: r.user_id,
      group_index: sessionGroup.get(r.session_id) ?? 0,
      rank_in_group: r.rank,
      points: 0,
      is_eliminated: eliminated,
    });
    if (eliminated) loserIds.push(r.user_id);
  }

  if (resultRows.length > 0) {
    const { error } = await sb.from("tournament_round_results").insert(resultRows);
    if (error) throw new Error(`deathmatch results insert failed: ${error.message}`);
  }

  if (loserIds.length > 0) {
    const { error } = await sb
      .from("tournament_participants")
      .update({ status: "eliminated", eliminated_round: ctx.roundIndex })
      .eq("tournament_id", t.id)
      .in("user_id", loserIds);
    if (error) throw new Error(`deathmatch eliminations failed: ${error.message}`);
  }

  await markRoundResolved(sb, ctx.roundId);
  return await advanceAfterDeathmatch(sb, t, ctx.roundIndex);
}

/** 라운드 resolved 마크 */
async function markRoundResolved(sb: SupabaseClient, roundId: string): Promise<void> {
  const { error } = await sb
    .from("tournament_rounds")
    .update({ status: "resolved", resolved_at: new Date().toISOString() })
    .eq("id", roundId);
  if (error) throw new Error(`round status update failed: ${error.message}`);
}

/** main 라운드 탈락 처리 후 종료/다음 라운드 결정 (데스매치 미사용 경로) */
async function advanceAfterMain(
  sb: SupabaseClient,
  t: TournamentRow,
  roundIndex: number,
): Promise<boolean> {
  const { data: survivors, error: survErr } = await sb
    .from("tournament_participants")
    .select("user_id")
    .eq("tournament_id", t.id)
    .eq("status", "active");
  if (survErr) throw new Error(`survivors lookup failed: ${survErr.message}`);
  const nSurvivors = survivors?.length ?? 0;

  // 다음 main 라운드 결정
  const mainResolvedCount = await countResolvedMainRounds(sb, t.id);
  const gameTypes = (t.round_game_types as string[]) ?? [];
  const noMoreMain = mainResolvedCount >= gameTypes.length;

  if (nSurvivors <= 1 || noMoreMain) {
    return await endTournament(sb, t.id, survivors ?? []);
  }

  const nextRoundIndex = roundIndex + 1;
  const nextGameType = gameTypes[mainResolvedCount]; // mainResolvedCount 는 다음 main 인덱스와 같음
  const err = await createMainRound(sb, t.id, nextRoundIndex, nextGameType);
  if (err) throw new Error(`next main round failed: ${err}`);
  const { error } = await sb
    .from("tournaments")
    .update({ current_round: nextRoundIndex })
    .eq("id", t.id);
  if (error) throw new Error(`current_round update failed: ${error.message}`);
  return false;
}

/** deathmatch 종료 후 다음 main 라운드 결정 */
async function advanceAfterDeathmatch(
  sb: SupabaseClient,
  t: TournamentRow,
  roundIndex: number,
): Promise<boolean> {
  const { data: survivors, error: survErr } = await sb
    .from("tournament_participants")
    .select("user_id")
    .eq("tournament_id", t.id)
    .eq("status", "active");
  if (survErr) throw new Error(`survivors lookup failed: ${survErr.message}`);
  const nSurvivors = survivors?.length ?? 0;

  const mainResolvedCount = await countResolvedMainRounds(sb, t.id);
  const gameTypes = (t.round_game_types as string[]) ?? [];
  const noMoreMain = mainResolvedCount >= gameTypes.length;

  if (nSurvivors <= 1 || noMoreMain) {
    return await endTournament(sb, t.id, survivors ?? []);
  }

  const nextRoundIndex = roundIndex + 1;
  const nextGameType = gameTypes[mainResolvedCount];
  const err = await createMainRound(sb, t.id, nextRoundIndex, nextGameType);
  if (err) throw new Error(`next main round failed: ${err}`);
  const { error } = await sb
    .from("tournaments")
    .update({ current_round: nextRoundIndex })
    .eq("id", t.id);
  if (error) throw new Error(`current_round update failed: ${error.message}`);
  return false;
}

async function countResolvedMainRounds(sb: SupabaseClient, tid: string): Promise<number> {
  const { count, error } = await sb
    .from("tournament_rounds")
    .select("*", { count: "exact", head: true })
    .eq("tournament_id", tid)
    .eq("phase", "main")
    .eq("status", "resolved");
  if (error) throw new Error(`main count failed: ${error.message}`);
  return count ?? 0;
}

async function endTournament(
  sb: SupabaseClient,
  tid: string,
  survivors: Array<{ user_id: string }>,
): Promise<boolean> {
  const winnerId = survivors.length === 1 ? survivors[0].user_id : null;
  const { error } = await sb
    .from("tournaments")
    .update({ status: "ended", ended_at: new Date().toISOString(), winner_id: winnerId })
    .eq("id", tid);
  if (error) throw new Error(`tournament end failed: ${error.message}`);
  return true;
}

/**
 * main 라운드 생성 (phase='main'). 기존 createNextRound 로직.
 */
export async function createMainRound(
  sb: SupabaseClient,
  tid: string,
  roundIndex: number,
  gameTypeSpec: string,
): Promise<string | null> {
  const { data: survivors } = await sb
    .from("tournament_participants")
    .select("user_id")
    .eq("tournament_id", tid)
    .eq("status", "active")
    .order("user_id", { ascending: true });
  if (!survivors || survivors.length < 2) return "생존자가 2명 미만";

  const ids = survivors.map((s) => s.user_id);
  for (let i = ids.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [ids[i], ids[j]] = [ids[j], ids[i]];
  }

  let gameType: GameType;
  if (gameTypeSpec === "random") {
    const candidates = ALL_GAME_TYPES.filter((g) => splitIntoGroups(ids.length, g).ok);
    if (candidates.length === 0) {
      return `${ids.length}명에 맞는 게임이 없습니다 (랜덤 후보 없음)`;
    }
    gameType = candidates[Math.floor(Math.random() * candidates.length)];
  } else if (isGameType(gameTypeSpec)) {
    gameType = gameTypeSpec;
  } else {
    return `알 수 없는 게임 타입: ${gameTypeSpec}`;
  }

  const split = splitIntoGroups(ids.length, gameType);
  if (!split.ok) {
    return `${gameType}에 ${ids.length}명을 배정할 수 없습니다 (${split.reason})`;
  }

  const byeCount = split.byes;
  const byeUserIds = byeCount > 0 ? ids.slice(ids.length - byeCount) : [];
  const pairedIds = byeCount > 0 ? ids.slice(0, ids.length - byeCount) : ids;
  const groups = assignToGroups(pairedIds, split.sizes);

  const { data: round, error: roundErr } = await sb
    .from("tournament_rounds")
    .insert({
      tournament_id: tid,
      round_index: roundIndex,
      game_type: gameType,
      phase: "main",
      bye_user_ids: byeUserIds,
    })
    .select("id")
    .single();
  if (roundErr || !round) return roundErr?.message ?? "라운드 생성 실패";

  for (let gi = 0; gi < groups.length; gi++) {
    const members = groups[gi];
    const err = await createRoundSession(sb, tid, round.id, roundIndex, gi, gameType, members);
    if (err) return err;
  }
  return null;
}

/**
 * 데스매치 라운드 생성 (phase='deathmatch'). 1:1 세션 N개.
 *   candidates: cumulative 오름차순. 짝 지어 세션 생성 (하위1 vs 하위2, 하위3 vs 하위4...).
 */
async function createDeathmatchRound(
  sb: SupabaseClient,
  tid: string,
  roundIndex: number,
  gameType: GameType,
  candidates: string[],
): Promise<string | null> {
  if (candidates.length % 2 !== 0) return `데스매치 후보가 홀수(${candidates.length})`;
  if (candidates.length === 0) return `데스매치 후보 없음`;

  const { data: round, error: roundErr } = await sb
    .from("tournament_rounds")
    .insert({
      tournament_id: tid,
      round_index: roundIndex,
      game_type: gameType,
      phase: "deathmatch",
      bye_user_ids: [],
    })
    .select("id")
    .single();
  if (roundErr || !round) return roundErr?.message ?? "데스매치 라운드 생성 실패";

  for (let gi = 0; gi < candidates.length / 2; gi++) {
    const pair = [candidates[gi * 2], candidates[gi * 2 + 1]];
    const err = await createRoundSession(sb, tid, round.id, roundIndex, gi, gameType, pair);
    if (err) return err;
  }
  return null;
}

async function createRoundSession(
  sb: SupabaseClient,
  tid: string,
  roundId: string,
  roundIndex: number,
  groupIndex: number,
  gameType: GameType,
  members: string[],
): Promise<string | null> {
  const limits = GAME_LIMITS[gameType];
  const { data: room, error: roomErr } = await sb
    .from("rooms")
    .insert({
      host_id: members[0],
      name: `[대회 R${roundIndex}] 그룹 ${groupIndex + 1}`,
      max_players: Math.max(limits.min, Math.min(limits.max, members.length)),
      is_private: true,
      status: "in_game",
      game_type: gameType,
      started_at: new Date().toISOString(),
    })
    .select("id")
    .single();
  if (roomErr || !room) return roomErr?.message ?? "방 생성 실패";
  const { error: rpErr } = await sb.from("room_players").insert(
    members.map((uid, i) => ({
      room_id: room.id,
      user_id: uid,
      seat_index: i,
      is_ready: true,
    })),
  );
  if (rpErr) return rpErr.message;
  const { data: newSession, error: sErr } = await sb
    .from("game_sessions")
    .insert({
      room_id: room.id,
      game_type: gameType,
      player_order: members,
      tournament_round_id: roundId,
    })
    .select("id")
    .single();
  if (sErr || !newSession) return sErr?.message ?? "세션 생성 실패";
  const { error: trsErr } = await sb
    .from("tournament_round_sessions")
    .insert({ round_id: roundId, game_session_id: newSession.id, group_index: groupIndex });
  if (trsErr) return trsErr.message;
  // tid는 room RLS 등 추후 사용에 대비해 시그니처에 유지 (현재는 room에 직접 필요 없음)
  void tid;
  return null;
}
