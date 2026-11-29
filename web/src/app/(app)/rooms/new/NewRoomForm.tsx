"use client";

import Link from "next/link";
import { useState } from "react";
import { createRoom } from "../actions";

type GameType =
  | "baffle_v1"
  | "wallgo_v1"
  | "sniper_v1"
  | "russian_v1"
  | "cubecount_v1"
  | "pixel_v1"
  | "blackwhite_v1"
  | "archery_v1"
  | "point_omok_v1"
  | "unknown_v1"
  | "tower_equation_v1";

type Config = {
  label: string;
  tagline: string;
  minPlayers: number;
  maxPlayers: number;
  defaultPlayers: number;
  accent: string;
};

const CONFIGS: Record<GameType, Config> = {
  baffle_v1: {
    label: "배틀주식",
    tagline: "숨겨진 규칙을 추론해 수익률 1위를 노리는 2~10인 거래 게임",
    minPlayers: 2,
    maxPlayers: 10,
    defaultPlayers: 6,
    accent: "border-cyan-400 text-cyan-300 bg-cyan-400/10",
  },
  wallgo_v1: {
    label: "벽바둑",
    tagline: "7×7 보드에서 말을 옮기고 벽을 세워 영역을 확보하는 2~4인 전략 게임",
    minPlayers: 2,
    maxPlayers: 4,
    defaultPlayers: 2,
    accent: "border-amber-400 text-amber-300 bg-amber-400/10",
  },
  sniper_v1: {
    label: "스나이퍼 홀덤",
    tagline: "포커 + 상대의 족보를 저격하는 심리전 2~6인 포커",
    minPlayers: 2,
    maxPlayers: 6,
    defaultPlayers: 4,
    accent: "border-rose-400 text-rose-300 bg-rose-400/10",
  },
  russian_v1: {
    label: "러시안 룰렛",
    tagline: "실린더를 조사·회전·교환하며 방아쇠 심리전을 벌이는 4~6인 생존 게임",
    minPlayers: 4,
    maxPlayers: 6,
    defaultPlayers: 4,
    accent: "border-purple-400 text-purple-300 bg-purple-400/10",
  },
  cubecount_v1: {
    label: "큐브 세기",
    tagline: "3D로 쌓인 큐브 개수를 먼저 맞히는 2~4인 스피드 게임 (10스테이지)",
    minPlayers: 2,
    maxPlayers: 4,
    defaultPlayers: 2,
    accent: "border-emerald-400 text-emerald-300 bg-emerald-400/10",
  },
  pixel_v1: {
    label: "픽셀 넘버",
    tagline: "15장의 픽셀 카드를 조합해 목표 숫자를 완성하는 4~6인 버저 게임 (5라운드)",
    minPlayers: 4,
    maxPlayers: 6,
    defaultPlayers: 4,
    accent: "border-fuchsia-400 text-fuchsia-300 bg-fuchsia-400/10",
  },
  blackwhite_v1: {
    label: "흑과 백",
    tagline: "0~8 숫자 타일 9장을 비공개로 겨루는 1:1 심리전 (9라운드)",
    minPlayers: 2,
    maxPlayers: 2,
    defaultPlayers: 2,
    accent: "border-zinc-300 text-zinc-100 bg-white/5",
  },
  archery_v1: {
    label: "수식 양궁",
    tagline: "1~6 카드로 수식을 만들어 과녁을 차지하는 1:1 전략 게임 (먼저 25점)",
    minPlayers: 2,
    maxPlayers: 2,
    defaultPlayers: 2,
    accent: "border-amber-300 text-amber-100 bg-amber-400/10",
  },
  point_omok_v1: {
    label: "포인트 오목",
    tagline: "15×15 보드에서 포인트로 착수 위치를 경매하는 1:1 or 4~6인 전략 오목",
    minPlayers: 2,
    maxPlayers: 6,
    defaultPlayers: 2,
    accent: "border-indigo-400 text-indigo-200 bg-indigo-400/10",
  },
  unknown_v1: {
    label: "언노운",
    tagline: "6색 큐브를 굴려 중앙 골인을 노리는 4~6인 추리 전략 (8개 숨겨진 규칙)",
    minPlayers: 4,
    maxPlayers: 6,
    defaultPlayers: 4,
    accent: "border-teal-400 text-teal-200 bg-teal-400/10",
  },
  tower_equation_v1: {
    label: "수식 타워",
    tagline: "숫자/연산 블록을 하노이 스타일로 이동·뒤집어 목표 수식을 완성하는 2~6인 선언 경쟁",
    minPlayers: 2,
    maxPlayers: 6,
    defaultPlayers: 3,
    accent: "border-orange-400 text-orange-200 bg-orange-400/10",
  },
};

// 포인트 오목은 2명(원작 1:1) 또는 4~6명(개인전)만 기본 UI 허용. 3명은 커스텀 대회 전용.
const OMOK_PLAYER_OPTIONS = [2, 4, 5, 6];

type Props = {
  initialError?: string;
};

export function NewRoomForm({ initialError }: Props) {
  const [gameType, setGameType] = useState<GameType>("wallgo_v1");
  const [name, setName] = useState("");
  const config = CONFIGS[gameType];
  const [maxPlayers, setMaxPlayers] = useState<number>(config.defaultPlayers);

  const onChangeGameType = (gt: GameType) => {
    setGameType(gt);
    const c = CONFIGS[gt];
    setMaxPlayers((prev) => {
      if (prev < c.minPlayers || prev > c.maxPlayers) return c.defaultPlayers;
      return prev;
    });
  };

  const playerOptions: number[] =
    gameType === "point_omok_v1"
      ? OMOK_PLAYER_OPTIONS
      : (() => {
          const arr: number[] = [];
          for (let n = config.minPlayers; n <= config.maxPlayers; n++) arr.push(n);
          return arr;
        })();

  return (
    <div className="w-full max-w-2xl rounded-2xl border border-white/10 bg-zinc-900/60 p-8 backdrop-blur">
      <h1 className="mb-1 text-2xl font-semibold text-zinc-50">새 방 만들기</h1>
      <p className="mb-6 text-sm text-zinc-400">
        게임을 선택하고 방 이름/인원을 설정하세요. 방장으로 자동 참가됩니다.
      </p>

      <div className="mb-5">
        <div className="mb-2 text-xs uppercase tracking-widest text-zinc-500">게임</div>
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {(Object.keys(CONFIGS) as GameType[]).map((gt) => {
            const c = CONFIGS[gt];
            const active = gameType === gt;
            return (
              <button
                key={gt}
                type="button"
                onClick={() => onChangeGameType(gt)}
                className={`rounded-xl border p-3 text-left transition ${
                  active
                    ? c.accent
                    : "border-white/10 bg-black/20 text-zinc-300 hover:border-white/20"
                }`}
              >
                <div className="flex items-center gap-1.5">
                  <span className="text-sm font-semibold">{c.label}</span>
                </div>
                <div className="mt-1 text-xs text-zinc-400">{c.tagline}</div>
                <div className="mt-2 text-[10px] uppercase tracking-widest text-zinc-500">
                  {c.minPlayers}~{c.maxPlayers}인
                </div>
              </button>
            );
          })}
        </div>
      </div>

      <form action={createRoom} className="flex flex-col gap-3">
        <input type="hidden" name="gameType" value={gameType} />

        <label className="flex flex-col gap-1 text-sm text-zinc-300">
          방 이름
          <input
            type="text"
            name="name"
            required
            maxLength={40}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={`예: ${config.label} 한 판`}
            className="rounded-md border border-white/10 bg-black/40 px-3 py-2 text-zinc-50 outline-none focus:border-cyan-400"
          />
        </label>

        <label className="flex flex-col gap-1 text-sm text-zinc-300">
          최대 인원
          <select
            name="maxPlayers"
            value={maxPlayers}
            onChange={(e) => setMaxPlayers(Number(e.target.value))}
            className="rounded-md border border-white/10 bg-black/40 px-3 py-2 text-zinc-50 outline-none focus:border-cyan-400"
          >
            {playerOptions.map((n) => (
              <option key={n} value={n}>
                {n}명
              </option>
            ))}
          </select>
        </label>

        {initialError && (
          <p className="rounded-md bg-red-500/10 px-3 py-2 text-sm text-red-300">{initialError}</p>
        )}

        <div className="mt-2 flex gap-2">
          <Link
            href="/lobby"
            className="flex-1 rounded-md border border-white/10 py-2 text-center text-zinc-200 transition hover:bg-white/5"
          >
            취소
          </Link>
          <button
            type="submit"
            className="flex-1 rounded-md bg-cyan-500 py-2 font-semibold text-black transition hover:bg-cyan-400"
          >
            방 만들기
          </button>
        </div>
      </form>
    </div>
  );
}
