"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { getServiceClient } from "@/lib/supabase/service";
import { ALL_GAME_TYPES, GAME_LIMITS, isGameType, type GameType } from "@/lib/games";
import {
  assignToGroups,
  resolveRound as resolveRoundPure,
  splitIntoGroups,
  type RoundResultInput,
} from "@/lib/tournament/rules";

// ================================================================
// create — 대회 생성
// ================================================================
export async function createTournament(formData: FormData) {
  const name = String(formData.get("name") ?? "").trim();
  const maxParticipantsRaw = Number(formData.get("maxParticipants") ?? 4);
  const eliminationPerRoundRaw = Number(formData.get("eliminationPerRound") ?? 1);
  const roundsRaw = String(formData.get("roundGameTypes") ?? "");
  const roundGameTypes = roundsRaw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .filter((s) => s === "random" || isGameType(s));
  const useDeathmatch = formData.get("useDeathmatch") === "on";
  const dmRaw = String(formData.get("deathmatchGameType") ?? "").trim();
  const deathmatchGameType: GameType | null =
    useDeathmatch && (dmRaw === "blackwhite_v1" || dmRaw === "archery_v1") ? dmRaw : null;

  if (!name || name.length > 60) {
    redirect("/tournaments/new?error=" + encodeURIComponent("대회 이름은 1~60자여야 합니다."));
  }
  if (roundGameTypes.length === 0) {
    redirect("/tournaments/new?error=" + encodeURIComponent("최소 1개 이상의 게임을 선택하세요."));
  }
  if (useDeathmatch && !deathmatchGameType) {
    redirect(
      "/tournaments/new?error=" +
        encodeURIComponent("데스매치 게임을 흑과 백 또는 수식 양궁 중에서 선택하세요."),
    );
  }
  const maxParticipants = Math.min(32, Math.max(2, Math.floor(maxParticipantsRaw)));
  const eliminationPerRound = Math.min(5, Math.max(1, Math.floor(eliminationPerRoundRaw)));

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/auth/login");

  const service = getServiceClient();
  const { data: t, error } = await service
    .from("tournaments")
    .insert({
      host_id: user.id,
      name,
      max_participants: maxParticipants,
      round_game_types: roundGameTypes,
      elimination_per_round: eliminationPerRound,
      use_deathmatch: useDeathmatch,
      deathmatch_game_type: deathmatchGameType,
    })
    .select("id")
    .single();
  if (error || !t) {
    redirect("/tournaments/new?error=" + encodeURIComponent(error?.message ?? "생성 실패"));
  }

  // 호스트 자동 참가
  await service
    .from("tournament_participants")
    .insert({ tournament_id: t.id, user_id: user.id });

  revalidatePath("/tournaments");
  redirect(`/tournaments/${t.id}`);
}

// ================================================================
// join / leave
// ================================================================
export async function joinTournament(
  tid: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { ok: false, error: "로그인이 필요합니다." };

  const service = getServiceClient();
  const { data: t } = await service
    .from("tournaments")
    .select("id, status, max_participants")
    .eq("id", tid)
    .maybeSingle();
  if (!t) return { ok: false, error: "대회를 찾을 수 없습니다." };
  if (t.status !== "recruiting") return { ok: false, error: "이미 시작된 대회입니다." };

  const { count } = await service
    .from("tournament_participants")
    .select("*", { count: "exact", head: true })
    .eq("tournament_id", tid);
  if ((count ?? 0) >= t.max_participants) {
    return { ok: false, error: "대회가 가득 찼습니다." };
  }

  const { error } = await service
    .from("tournament_participants")
    .insert({ tournament_id: tid, user_id: user.id });
  if (error && error.code !== "23505") return { ok: false, error: error.message };
  revalidatePath(`/tournaments/${tid}`);
  return { ok: true };
}

export async function leaveTournament(
  tid: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { ok: false, error: "로그인이 필요합니다." };

  const service = getServiceClient();
  const { data: t } = await service
    .from("tournaments")
    .select("status, host_id")
    .eq("id", tid)
    .maybeSingle();
  if (!t) return { ok: false, error: "대회 없음" };
  if (t.status !== "recruiting")
    return { ok: false, error: "시작된 대회에서는 나갈 수 없습니다." };
  if (t.host_id === user.id)
    return { ok: false, error: "호스트는 나갈 수 없습니다. 대회를 폐기하세요." };

  await service
    .from("tournament_participants")
    .delete()
    .eq("tournament_id", tid)
    .eq("user_id", user.id);
  revalidatePath(`/tournaments/${tid}`);
  return { ok: true };
}

// ================================================================
// abandon — 호스트가 대회 폐기 (recruiting 또는 running 상태)
//   * 진행 중이던 세션은 ended_at=now, rooms.status='abandoned'로 정리.
//   * tournament_participants는 기록 보존.
// ================================================================
export async function abandonTournament(
  tid: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { ok: false, error: "로그인이 필요합니다." };

  const service = getServiceClient();
  const { data: t } = await service
    .from("tournaments")
    .select("id, host_id, status")
    .eq("id", tid)
    .maybeSingle();
  if (!t) return { ok: false, error: "대회 없음" };
  if (t.host_id !== user.id) return { ok: false, error: "호스트만 폐기할 수 있습니다." };
  if (t.status !== "recruiting" && t.status !== "running") {
    return { ok: false, error: "이미 종료된 대회입니다." };
  }

  // 진행 중 라운드의 미종료 세션 수집
  const { data: rounds } = await service
    .from("tournament_rounds")
    .select("id, status")
    .eq("tournament_id", tid);
  const openRoundIds = (rounds ?? [])
    .filter((r) => r.status !== "resolved")
    .map((r) => r.id);

  if (openRoundIds.length > 0) {
    const { data: openSessions } = await service
      .from("tournament_round_sessions")
      .select("game_session_id")
      .in("round_id", openRoundIds);
    const sessionIds = (openSessions ?? []).map((s) => s.game_session_id);

    if (sessionIds.length > 0) {
      const nowIso = new Date().toISOString();
      // 미종료 세션만 ended_at 세팅 (이미 끝난 건 유지).
      await service
        .from("game_sessions")
        .update({ ended_at: nowIso })
        .in("id", sessionIds)
        .is("ended_at", null);
      // 연결된 룸들을 abandoned로.
      const { data: sessRows } = await service
        .from("game_sessions")
        .select("room_id")
        .in("id", sessionIds);
      const roomIds = Array.from(
        new Set((sessRows ?? []).map((r) => r.room_id).filter(Boolean)),
      );
      if (roomIds.length > 0) {
        await service
          .from("rooms")
          .update({ status: "abandoned", finished_at: nowIso })
          .in("id", roomIds)
          .neq("status", "finished");
      }
    }

    // 열린 라운드들은 resolved로 마크 (abandoned 대회의 라운드는 더 이상 집계 X).
    await service
      .from("tournament_rounds")
      .update({ status: "resolved", resolved_at: new Date().toISOString() })
      .in("id", openRoundIds);
  }

  await service
    .from("tournaments")
    .update({ status: "abandoned", ended_at: new Date().toISOString() })
    .eq("id", tid);

  revalidatePath(`/tournaments/${tid}`);
  revalidatePath("/tournaments");
  return { ok: true };
}

// ================================================================
// start — 대회 시작 + 첫 라운드 생성
// ================================================================
export async function startTournament(
  tid: string,
): Promise<{ ok: false; error: string }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { ok: false, error: "로그인이 필요합니다." };

  const service = getServiceClient();
  const { data: t } = await service
    .from("tournaments")
    .select("id, host_id, status, round_game_types")
    .eq("id", tid)
    .maybeSingle();
  if (!t) return { ok: false, error: "대회 없음" };
  if (t.host_id !== user.id) return { ok: false, error: "호스트만 시작할 수 있습니다." };
  if (t.status !== "recruiting") return { ok: false, error: "이미 시작된 대회입니다." };

  const { data: ps } = await service
    .from("tournament_participants")
    .select("user_id")
    .eq("tournament_id", tid);
  if (!ps || ps.length < 2) return { ok: false, error: "최소 2명이 필요합니다." };

  // 첫 라운드 생성
  const err = await createNextRound(service, tid, 1, (t.round_game_types as string[])[0]);
  if (err) return { ok: false, error: err };

  await service
    .from("tournaments")
    .update({
      status: "running",
      current_round: 1,
      started_at: new Date().toISOString(),
    })
    .eq("id", tid);

  revalidatePath(`/tournaments/${tid}`);
  redirect(`/tournaments/${tid}`);
}

// ================================================================
// resolveRound — 호스트가 현재 라운드 집계
// ================================================================
export async function resolveRound(
  tid: string,
): Promise<{ ok: true; ended?: boolean } | { ok: false; error: string }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { ok: false, error: "로그인이 필요합니다." };

  const service = getServiceClient();
  const { data: t } = await service
    .from("tournaments")
    .select(
      "id, host_id, status, current_round, round_game_types, elimination_per_round, use_deathmatch",
    )
    .eq("id", tid)
    .maybeSingle();
  if (!t) return { ok: false, error: "대회 없음" };
  if (t.host_id !== user.id) return { ok: false, error: "호스트만 집계할 수 있습니다." };
  if (t.status !== "running") return { ok: false, error: "진행 중인 대회가 아닙니다." };
  // 데스매치 대회는 자동 집계만 지원. 수동 fallback은 비활성.
  if (t.use_deathmatch) {
    return {
      ok: false,
      error: "데스매치 대회는 자동 집계로 처리됩니다. 잠시 기다려 주세요.",
    };
  }

  // 현재 라운드 조회
  const { data: round } = await service
    .from("tournament_rounds")
    .select("id, status, round_index, game_type, bye_user_ids")
    .eq("tournament_id", tid)
    .eq("round_index", t.current_round)
    .maybeSingle();
  if (!round) return { ok: false, error: "현재 라운드를 찾을 수 없습니다." };
  if (round.status === "resolved") return { ok: false, error: "이미 집계된 라운드입니다." };
  if (round.status === "resolving") {
    return { ok: false, error: "자동 집계가 진행 중입니다. 잠시만 기다려 주세요." };
  }
  const byeUserIds: string[] = (round.bye_user_ids as string[] | null) ?? [];

  // 이 라운드의 모든 세션 수집
  const { data: rs } = await service
    .from("tournament_round_sessions")
    .select("game_session_id, group_index")
    .eq("round_id", round.id);
  if (!rs || rs.length === 0) return { ok: false, error: "세션이 없습니다." };

  // 세션별 종료 여부 체크
  const sessionIds = rs.map((r) => r.game_session_id);
  const { data: sessions } = await service
    .from("game_sessions")
    .select("id, ended_at")
    .in("id", sessionIds);
  const notEnded = (sessions ?? []).filter((s) => !s.ended_at);
  if (notEnded.length > 0) {
    return { ok: false, error: `${notEnded.length}개 세션이 아직 종료되지 않았습니다.` };
  }

  // 자동 집계 훅과 경쟁할 수 있으므로 같은 잠금 획득 패턴 사용.
  const { data: locked } = await service
    .from("tournament_rounds")
    .update({ status: "resolving" })
    .eq("id", round.id)
    .eq("status", "in_progress")
    .select("id");
  if (!locked || locked.length === 0) {
    return { ok: false, error: "자동 집계가 먼저 진행 중입니다." };
  }

  // 세션별 결과 수집
  const { data: results } = await service
    .from("game_session_results")
    .select("session_id, user_id, rank, points_awarded")
    .in("session_id", sessionIds);
  const sessResults = (results ?? []) as Array<{
    session_id: string;
    user_id: string;
    rank: number;
    points_awarded: number;
  }>;

  // 현재 참가자의 cumulative 불러오기
  const { data: ps } = await service
    .from("tournament_participants")
    .select("user_id, cumulative_points, status")
    .eq("tournament_id", tid)
    .eq("status", "active");
  const prevById = new Map<string, number>();
  for (const p of ps ?? []) prevById.set(p.user_id, p.cumulative_points);

  // session_id → group_index 매핑
  const sessionGroup = new Map<string, number>();
  for (const r of rs) sessionGroup.set(r.game_session_id, r.group_index);

  // RoundResultInput 구성
  const inputs: RoundResultInput[] = sessResults
    .filter((r) => prevById.has(r.user_id)) // 생존자만
    .map((r) => ({
      userId: r.user_id,
      groupIndex: sessionGroup.get(r.session_id) ?? 0,
      rankInGroup: r.rank,
      pointsThisRound: r.points_awarded,
      prevCumulative: prevById.get(r.user_id) ?? 0,
    }));

  // 부전승: groupIndex=-1 로 마커, 1위 포인트 (2인전 공식 → 100).
  for (const byeId of byeUserIds) {
    if (!prevById.has(byeId)) continue;
    inputs.push({
      userId: byeId,
      groupIndex: -1,
      rankInGroup: 1,
      pointsThisRound: 100,
      prevCumulative: prevById.get(byeId) ?? 0,
    });
  }

  const outputs = resolveRoundPure(inputs, t.elimination_per_round);

  // tournament_round_results insert
  const rows = outputs.map((o) => ({
    round_id: round.id,
    user_id: o.userId,
    group_index: o.groupIndex,
    rank_in_group: o.rankInGroup,
    points: o.points,
    is_eliminated: o.eliminated,
  }));
  await service.from("tournament_round_results").insert(rows);

  // participants 업데이트
  for (const o of outputs) {
    await service
      .from("tournament_participants")
      .update({
        cumulative_points: o.newCumulative,
        status: o.eliminated ? "eliminated" : "active",
        eliminated_round: o.eliminated ? t.current_round : null,
      })
      .eq("tournament_id", tid)
      .eq("user_id", o.userId);
  }

  // 라운드 resolved
  await service
    .from("tournament_rounds")
    .update({ status: "resolved", resolved_at: new Date().toISOString() })
    .eq("id", round.id);

  // 생존자 확인
  const { data: survivors } = await service
    .from("tournament_participants")
    .select("user_id")
    .eq("tournament_id", tid)
    .eq("status", "active");
  const nSurvivors = survivors?.length ?? 0;

  // 다음 라운드 or 종료 판단
  const nextRoundIndex = t.current_round + 1;
  const gameTypes = t.round_game_types as string[];
  if (nSurvivors <= 1 || nextRoundIndex > gameTypes.length) {
    // 종료
    const winnerId = nSurvivors === 1 ? survivors![0].user_id : null;
    await service
      .from("tournaments")
      .update({ status: "ended", ended_at: new Date().toISOString(), winner_id: winnerId })
      .eq("id", tid);
    revalidatePath(`/tournaments/${tid}`);
    return { ok: true, ended: true };
  }

  // 다음 라운드 생성
  const nextGameType = gameTypes[nextRoundIndex - 1];
  const err = await createNextRound(service, tid, nextRoundIndex, nextGameType);
  if (err) return { ok: false, error: err };
  await service.from("tournaments").update({ current_round: nextRoundIndex }).eq("id", tid);

  revalidatePath(`/tournaments/${tid}`);
  return { ok: true };
}

// ================================================================
// 내부 헬퍼: 라운드 생성 (그룹 분할 + 세션 생성)
//   gameTypeSpec: 실제 GameType 또는 "random" (생존자 수에 맞는 게임 자동 선택)
// ================================================================
async function createNextRound(
  service: ReturnType<typeof getServiceClient>,
  tid: string,
  roundIndex: number,
  gameTypeSpec: string,
): Promise<string | null> {
  // 생존자 로드
  const { data: survivors } = await service
    .from("tournament_participants")
    .select("user_id")
    .eq("tournament_id", tid)
    .eq("status", "active")
    .order("user_id", { ascending: true });
  if (!survivors || survivors.length < 2) return "생존자가 2명 미만";

  // Fisher-Yates 셔플(서버액션 매 호출마다 랜덤)
  const ids = survivors.map((s) => s.user_id);
  for (let i = ids.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [ids[i], ids[j]] = [ids[j], ids[i]];
  }

  // 실제 게임 결정 (random이면 생존자 수에 맞는 후보 중 선택)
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

  // 부전승 유저는 셔플된 순서의 마지막 N명을 떼어낸다 (ids는 이미 Fisher-Yates 셔플됨).
  const byeCount = split.byes;
  const byeUserIds = byeCount > 0 ? ids.slice(ids.length - byeCount) : [];
  const pairedIds = byeCount > 0 ? ids.slice(0, ids.length - byeCount) : ids;
  const groups = assignToGroups(pairedIds, split.sizes);

  // round insert (실제 선택된 game_type 저장). 수동 집계 경로는 main만 생성.
  const { data: round, error: roundErr } = await service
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

  // 각 그룹별 room + game_session + tournament_round_session
  for (let gi = 0; gi < groups.length; gi++) {
    const members = groups[gi];
    const limits = GAME_LIMITS[gameType];
    const { data: room, error: roomErr } = await service
      .from("rooms")
      .insert({
        host_id: members[0],
        name: `[대회 R${roundIndex}] 그룹 ${gi + 1}`,
        max_players: Math.max(limits.min, Math.min(limits.max, members.length)),
        is_private: true,
        status: "in_game",
        game_type: gameType,
        started_at: new Date().toISOString(),
      })
      .select("id")
      .single();
    if (roomErr || !room) return roomErr?.message ?? "방 생성 실패";
    await service.from("room_players").insert(
      members.map((uid, i) => ({
        room_id: room.id,
        user_id: uid,
        seat_index: i,
        is_ready: true,
      })),
    );
    const { data: session, error: sErr } = await service
      .from("game_sessions")
      .insert({
        room_id: room.id,
        game_type: gameType,
        player_order: members,
        tournament_round_id: round.id,
      })
      .select("id")
      .single();
    if (sErr || !session) return sErr?.message ?? "세션 생성 실패";
    await service
      .from("tournament_round_sessions")
      .insert({ round_id: round.id, game_session_id: session.id, group_index: gi });
  }

  return null;
}

/** 지원 게임 목록 반환(폼용). */
export async function listSupportedGames(): Promise<{ games: ReadonlyArray<GameType> }> {
  return { games: ALL_GAME_TYPES };
}
