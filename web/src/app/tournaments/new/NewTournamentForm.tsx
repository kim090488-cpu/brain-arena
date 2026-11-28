"use client";

import Link from "next/link";
import { useState } from "react";
import { ALL_GAME_TYPES, GAME_LABEL, type GameType } from "@/lib/games";
import { createTournament } from "../actions";

type RoundChoice = GameType | "random";

type Props = {
  initialError?: string;
};

export function NewTournamentForm({ initialError }: Props) {
  const [name, setName] = useState("");
  const [maxParticipants, setMaxParticipants] = useState(4);
  const [elimPerRound, setElimPerRound] = useState(1);
  const [rounds, setRounds] = useState<RoundChoice[]>(["random"]);
  const [useDeathmatch, setUseDeathmatch] = useState(false);
  const [deathmatchGame, setDeathmatchGame] = useState<"blackwhite_v1" | "archery_v1">(
    "blackwhite_v1",
  );

  const addRound = () => setRounds((cur) => [...cur, "random"]);
  const setRound = (idx: number, gt: RoundChoice) =>
    setRounds((cur) => cur.map((r, i) => (i === idx ? gt : r)));
  const removeRound = (idx: number) =>
    setRounds((cur) => (cur.length <= 1 ? cur : cur.filter((_, i) => i !== idx)));

  return (
    <div className="rounded-2xl border border-white/10 bg-zinc-900/60 p-8 backdrop-blur">
      <h1 className="mb-1 text-2xl font-semibold text-zinc-50">대회 열기</h1>
      <p className="mb-6 text-sm text-zinc-400">
        여러 라운드를 거쳐 꼴찌가 탈락하는 서바이벌 대회를 엽니다.
      </p>

      <form action={createTournament} className="flex flex-col gap-4">
        <label className="flex flex-col gap-1 text-sm text-zinc-300">
          대회 이름
          <input
            type="text"
            name="name"
            required
            maxLength={60}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="예: 두뇌 서바이벌 시즌 1"
            className="rounded-md border border-white/10 bg-black/40 px-3 py-2 text-zinc-50 outline-none focus:border-cyan-400"
          />
        </label>

        <div className="grid grid-cols-2 gap-4">
          <label className="flex flex-col gap-1 text-sm text-zinc-300">
            최대 참가 인원
            <input
              type="number"
              name="maxParticipants"
              min={2}
              max={32}
              value={maxParticipants}
              onChange={(e) => setMaxParticipants(Number(e.target.value))}
              className="rounded-md border border-white/10 bg-black/40 px-3 py-2 text-zinc-50 outline-none focus:border-cyan-400"
            />
          </label>
          <label className="flex flex-col gap-1 text-sm text-zinc-300">
            라운드당 탈락자 수
            <input
              type="number"
              name="eliminationPerRound"
              min={1}
              max={5}
              value={elimPerRound}
              onChange={(e) => setElimPerRound(Number(e.target.value))}
              className="rounded-md border border-white/10 bg-black/40 px-3 py-2 text-zinc-50 outline-none focus:border-cyan-400"
            />
          </label>
        </div>

        <div className="flex flex-col gap-2">
          <div className="flex items-center justify-between text-sm text-zinc-300">
            <span>
              라운드 순서{" "}
              <span className="ml-1 text-xs text-zinc-500">(총 {rounds.length}라운드)</span>
            </span>
            <button
              type="button"
              onClick={addRound}
              className="rounded-md border border-white/10 px-2 py-1 text-xs text-zinc-300 transition hover:bg-white/5"
            >
              + 라운드
            </button>
          </div>
          <input type="hidden" name="roundGameTypes" value={rounds.join(",")} />
          <ul className="flex flex-col gap-1.5">
            {rounds.map((gt, i) => (
              <li
                key={i}
                className="flex items-center gap-2 rounded-md border border-white/10 bg-black/20 p-2"
              >
                <span className="w-10 shrink-0 font-mono text-xs text-zinc-400">R{i + 1}</span>
                <select
                  value={gt}
                  onChange={(e) => setRound(i, e.target.value as RoundChoice)}
                  className="flex-1 rounded-md border border-white/10 bg-black/40 px-2 py-1 text-sm text-zinc-50 outline-none focus:border-cyan-400"
                >
                  <option value="random">🎲 랜덤 (매번 자동 선택)</option>
                  {ALL_GAME_TYPES.map((g) => (
                    <option key={g} value={g}>
                      {GAME_LABEL[g]}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={() => removeRound(i)}
                  disabled={rounds.length <= 1}
                  className="rounded-md border border-white/10 px-2 py-1 text-xs text-zinc-300 transition hover:bg-white/5 disabled:opacity-40"
                >
                  삭제
                </button>
              </li>
            ))}
          </ul>
          <p className="text-xs text-zinc-500">
            팁: 참가 인원이 많을수록 게임의 maxPlayers보다 많으면 자동으로 여러 그룹으로 분할됩니다.{" "}
            <span className="text-amber-300">🎲 랜덤</span>은 라운드 시작 시 그 시점 생존자 수에 맞는 게임 중 하나를 자동 선택.
          </p>
        </div>

        <div className="flex flex-col gap-2 rounded-md border border-white/10 bg-black/20 p-3">
          <label className="flex items-center gap-2 text-sm text-zinc-200">
            <input
              type="checkbox"
              name="useDeathmatch"
              checked={useDeathmatch}
              onChange={(e) => setUseDeathmatch(e.target.checked)}
              className="h-4 w-4 accent-rose-400"
            />
            데스매치 포맷 사용
          </label>
          <p className="text-xs text-zinc-500">
            켜면 각 메인 라운드 뒤에 하위권 1:1 생존 결투가 삽입됩니다. 꼴찌가 바로 탈락하지 않고,
            하위권 {elimPerRound * 2}명이 1:1 데스매치 → 패자 {elimPerRound}명 탈락.
          </p>
          {useDeathmatch && (
            <label className="flex flex-col gap-1 text-sm text-zinc-200">
              <span>데스매치 게임 (1:1 전용)</span>
              <select
                name="deathmatchGameType"
                value={deathmatchGame}
                onChange={(e) =>
                  setDeathmatchGame(e.target.value as "blackwhite_v1" | "archery_v1")
                }
                className="rounded-md border border-white/10 bg-black/40 px-2 py-1 text-sm text-zinc-50 outline-none focus:border-rose-400"
              >
                <option value="blackwhite_v1">{GAME_LABEL["blackwhite_v1"]}</option>
                <option value="archery_v1">{GAME_LABEL["archery_v1"]}</option>
              </select>
            </label>
          )}
        </div>

        {initialError && (
          <p className="rounded-md bg-red-500/10 px-3 py-2 text-sm text-red-300">{initialError}</p>
        )}

        <div className="mt-2 flex gap-2">
          <Link
            href="/tournaments"
            className="flex-1 rounded-md border border-white/10 py-2 text-center text-zinc-200 transition hover:bg-white/5"
          >
            취소
          </Link>
          <button
            type="submit"
            className="flex-1 rounded-md bg-cyan-500 py-2 font-semibold text-black transition hover:bg-cyan-400"
          >
            대회 생성
          </button>
        </div>
      </form>
    </div>
  );
}
