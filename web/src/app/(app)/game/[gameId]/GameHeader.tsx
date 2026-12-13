"use client";

import { useEffect, useState, type ReactNode } from "react";

/**
 * 모든 게임 공용 헤더.
 * 각 Client 는 `<GameHeader gameType="..." gameIdShort=... statusLine=... right=... />` 만 쓰면 됨.
 * title/icon/accent/룰 콘텐츠는 모두 이 파일의 `GAME_THEME` + `GAME_RULES` 에서 조회.
 *
 * `gameType` 이 전달되면 우측에 자동으로 "규칙" 버튼이 표시되고, 클릭 시 모달로 룰 요약 노출.
 */

type Props = {
  gameType?: string;
  title?: string;         // gameType 없는 경우의 폴백
  icon?: string;
  accent?: string;        // hex (e.g. "#22d3ee")
  gameIdShort: string;
  statusLine?: ReactNode;
  right?: ReactNode;
};

export function GameHeader({
  gameType,
  title: titleProp,
  icon: iconProp,
  accent: accentProp,
  gameIdShort,
  statusLine,
  right,
}: Props) {
  const theme = gameType ? GAME_THEME[gameType] : undefined;
  const title = titleProp ?? theme?.title ?? "게임";
  const icon = iconProp ?? theme?.icon ?? "●";
  const accent = accentProp ?? theme?.accent ?? "#22d3ee";
  const rules = gameType ? GAME_RULES[gameType] : undefined;

  const [rulesOpen, setRulesOpen] = useState(false);

  return (
    <header className="mb-6 flex flex-wrap items-center justify-between gap-3">
      <div className="flex items-center gap-3">
        <div
          className="grid h-10 w-10 shrink-0 place-items-center rounded-xl text-base font-bold shadow-lg ring-1 ring-white/10"
          style={{
            background: `linear-gradient(135deg, ${accent}40, ${accent}18)`,
            color: lighten(accent, 0.3),
            boxShadow: `0 10px 30px -14px ${accent}99`,
          }}
        >
          {icon}
        </div>
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h1 className="bg-gradient-to-r from-zinc-50 to-zinc-300 bg-clip-text text-xl font-semibold tracking-tight text-transparent">
              {title}
            </h1>
            <span className="rounded-md bg-white/5 px-1.5 py-0.5 text-[10px] font-mono text-zinc-500 ring-1 ring-white/10">
              {gameIdShort}
            </span>
          </div>
          {statusLine && (
            <p className="mt-0.5 truncate text-xs text-zinc-500">{statusLine}</p>
          )}
        </div>
      </div>
      <div className="flex items-center gap-2">
        {rules && (
          <button
            type="button"
            onClick={() => setRulesOpen(true)}
            className="group inline-flex items-center gap-1.5 rounded-md border border-white/10 bg-white/5 px-2.5 py-1 text-xs text-zinc-300 transition hover:bg-white/10"
            aria-label="게임 규칙 보기"
            style={{ ["--ring" as string]: accent }}
          >
            <span
              className="inline-flex h-4 w-4 items-center justify-center rounded-full text-[10px] font-bold"
              style={{
                background: `${accent}30`,
                color: lighten(accent, 0.4),
              }}
            >
              ?
            </span>
            규칙
          </button>
        )}
        {right}
      </div>

      {rules && rulesOpen && (
        <RulesModal
          title={title}
          icon={icon}
          accent={accent}
          rules={rules}
          onClose={() => setRulesOpen(false)}
        />
      )}
    </header>
  );
}

// ---------- 규칙 모달 ----------

function RulesModal({
  title,
  icon,
  accent,
  rules,
  onClose,
}: {
  title: string;
  icon: string;
  accent: string;
  rules: GameRules;
  onClose: () => void;
}) {
  // ESC 로 닫기
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="relative w-full max-w-lg overflow-hidden rounded-2xl border border-white/10 shadow-2xl"
        style={{
          background:
            "linear-gradient(180deg, rgba(24,24,32,0.98), rgba(10,10,16,0.98))",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* accent glow 상단 */}
        <div
          className="pointer-events-none absolute -top-12 left-1/2 h-24 w-56 -translate-x-1/2 rounded-full opacity-40 blur-3xl"
          style={{ backgroundColor: accent }}
        />
        <div className="relative flex items-center justify-between gap-3 border-b border-white/10 px-5 py-4">
          <div className="flex items-center gap-3">
            <div
              className="grid h-9 w-9 place-items-center rounded-lg text-base font-bold ring-1 ring-white/10"
              style={{
                background: `linear-gradient(135deg, ${accent}40, ${accent}18)`,
                color: lighten(accent, 0.3),
              }}
            >
              {icon}
            </div>
            <div>
              <div className="text-base font-semibold text-zinc-50">{title}</div>
              <div className="text-xs text-zinc-500">{rules.summary}</div>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md border border-white/10 bg-white/5 px-2 py-1 text-xs text-zinc-300 hover:bg-white/10"
          >
            닫기 ✕
          </button>
        </div>
        <div className="relative max-h-[70vh] overflow-y-auto px-5 py-4">
          {rules.sections.map((sec, i) => (
            <section key={i} className={i > 0 ? "mt-4" : ""}>
              <h3
                className="mb-1.5 text-[11px] font-semibold uppercase tracking-[0.18em]"
                style={{ color: lighten(accent, 0.3) }}
              >
                {sec.title}
              </h3>
              <ul className="space-y-1 text-sm text-zinc-300">
                {sec.items.map((item, j) => (
                  <li key={j} className="flex gap-2">
                    <span
                      className="mt-1.5 inline-block h-1 w-1 shrink-0 rounded-full"
                      style={{ backgroundColor: accent }}
                    />
                    <span className="leading-relaxed">{item}</span>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}

// ---------- 색 utility ----------

const DEFAULT_ACCENT = "#22d3ee";

function hexToRgb(hex: string | undefined): [number, number, number] {
  const src = hex ?? DEFAULT_ACCENT;
  const h = src.replace("#", "");
  const n = h.length === 3 ? h.split("").map((c) => c + c).join("") : h;
  const num = parseInt(n, 16);
  if (Number.isNaN(num)) return [34, 211, 238]; // DEFAULT_ACCENT rgb fallback
  return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
}

function lighten(hex: string | undefined, amount: number): string {
  const [r, g, b] = hexToRgb(hex);
  const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
  const rr = clamp(r + (255 - r) * amount);
  const gg = clamp(g + (255 - g) * amount);
  const bb = clamp(b + (255 - b) * amount);
  return `#${[rr, gg, bb].map((v) => v.toString(16).padStart(2, "0")).join("")}`;
}

// ---------- 게임별 테마 메타 ----------

export const GAME_THEME: Record<
  string,
  { title: string; icon: string; accent: string }
> = {
  baffle_v1:         { title: "배틀주식",     icon: "株", accent: "#22d3ee" },
  wallgo_v1:         { title: "벽바둑",       icon: "壁", accent: "#22d3ee" },
  sniper_v1:         { title: "스나이퍼 홀덤", icon: "狙", accent: "#f43f5e" },
  russian_v1:        { title: "러시안 룰렛",   icon: "弾", accent: "#a855f7" },
  cubecount_v1:      { title: "큐브 세기",     icon: "□", accent: "#10b981" },
  pixel_v1:          { title: "픽셀 넘버",     icon: "⚐", accent: "#d946ef" },
  blackwhite_v1:     { title: "흑과 백",       icon: "☯", accent: "#e5e7eb" },
  archery_v1:        { title: "수식 양궁",     icon: "弓", accent: "#f59e0b" },
  point_omok_v1:     { title: "포인트 오목",   icon: "五", accent: "#818cf8" },
  unknown_v1:        { title: "언노운",       icon: "?", accent: "#2dd4bf" },
  tower_equation_v1: { title: "수식 타워",     icon: "塔", accent: "#f97316" },
};

// ---------- 게임별 룰 요약 ----------

type GameRules = {
  summary: string;
  sections: Array<{ title: string; items: string[] }>;
};

export const GAME_RULES: Record<string, GameRules> = {
  baffle_v1: {
    summary: "추론형 주식 게임 · 20라운드 · 숨겨진 규칙 역추적",
    sections: [
      {
        title: "진행",
        items: [
          "2~10인, 20라운드, 라운드당 120초, 시작 자본 100,000원",
          "매 세션마다 종목(A~H)의 상승·하락 조건이 완전히 새로 생성됨",
          "매 라운드 종료 시 힌트 토큰 3개가 공개됨 (조건을 역추적하는 핵심)",
        ],
      },
      {
        title: "거래",
        items: [
          "원하는 종목을 수량 지정 매수/매도. 공매도 없음",
          "매수 % 버튼(20/50/100%)은 현금 기준, 매도 % 는 보유 주식 기준",
        ],
      },
      {
        title: "승리 조건",
        items: [
          "20라운드 종료 시 총자산(현금 + 평가액) 최대",
          "선형 점수 분포: 1위 +100 ~ 꼴등 -50 (N명 사이 선형 보간)",
        ],
      },
    ],
  },

  wallgo_v1: {
    summary: "영역 쟁탈 · 턴제 이동 + 벽 설치",
    sections: [
      {
        title: "말 2개",
        items: [
          "원형(●) — 대각선 포함 8방향 1칸 이동",
          "사각형(■) — 상하좌우 2칸 이동 (중간 칸의 말/벽이 통과를 막음)",
        ],
      },
      {
        title: "턴 흐름",
        items: [
          "말 하나 이동 → 벽 하나 설치 (두 액션 모두 필수)",
          "이동 불가능 / 벽 설치 불가능 시 스킵 가능",
        ],
      },
      {
        title: "종료",
        items: [
          "모든 영역이 단색이 되면 게임 종료",
          "자기 색만 있는 영역의 칸 수 합계로 승부 (영역은 상하좌우로만 연결)",
          "동점 시 벽을 적게 놓은 쪽 승리",
        ],
      },
    ],
  },

  sniper_v1: {
    summary: "40장 덱 + 비밀 저격 홀덤 · 10핸드 승부",
    sections: [
      {
        title: "기본",
        items: [
          "40장 덱 (1~10 각 4장, 무늬 없음). 포카드 가능",
          "개인 2장 + 공용 4장. 공용 2장 공개 → 1차 베팅 → 2장 추가 → 2차 베팅 → 저격 → 쇼다운",
          "블라인드 없음. 시작 칩 1000. 10핸드 고정",
        ],
      },
      {
        title: "저격 (핵심)",
        items: [
          "각자 최대 1명. 폴드한 플레이어도 저격 선언 가능",
          "예상 족보 = 실제 족보 완전 일치 시 성공",
          "성공 → 타겟은 그 핸드 패배 처리 (팟 분배 제외)",
          "전원 저격당하면 → 모두 투자액 환불",
          "저격자 자체는 직접 보상 없음. 통계만 기록 (상대 1위 떨어뜨리기 용)",
        ],
      },
      {
        title: "족보 (높→낮)",
        items: [
          "포카드 > 풀하우스 > 스트레이트 > 트리플 > 투페어 > 원페어 > 하이카드",
          "스트레이트는 1-2-3-4-5 부터 6-7-8-9-10 까지 (wrap 없음)",
        ],
      },
    ],
  },

  russian_v1: {
    summary: "탄환 추적 · 행동/격발 번갈아 생존",
    sections: [
      {
        title: "인원 · 설정",
        items: [
          "4~6인. 실린더 6칸 · 탄환 2발 · 시작 크레딧 16",
          "탈락 목표 2명 (2명 탈락하면 게임 종료)",
        ],
      },
      {
        title: "턴 구조",
        items: [
          "action 페이즈 (60초): 조사(2)/회전(3)/교환(5)/완료 중 선택. 크레딧 범위 내 여러 번",
          "trigger 페이즈 (20초): 자기 또는 다른 생존자에게 격발. 미선택 시 자기 자신",
          "조사 = 특정 칸 비밀 확인 / 회전 = 전체 셔플 + 조사기록 전부 무효 / 교환 = 두 칸 swap (공개)",
        ],
      },
      {
        title: "종료 · 순위",
        items: [
          "탈락자 2명 or 생존자 ≤ 1명",
          "생존자 먼저 (크레딧 내림차순) → 탈락자 (늦게 탈락한 사람 상위)",
        ],
      },
    ],
  },

  cubecount_v1: {
    summary: "3D 쌓인 큐브 개수 맞추기 · 10스테이지 속도전",
    sections: [
      {
        title: "진행",
        items: [
          "2~4인. 10스테이지. 스테이지당 90초",
          "스테이지가 올라갈수록 보드 커지고 높이 상승, 빈칸·중앙 몰림 증가",
        ],
      },
      {
        title: "입력 · 페널티",
        items: [
          "숫자패드로 큐브 개수 추측 후 제출",
          "오답 시 본인만 입력 잠금 (5 + stage/5 초, 최대 10초)",
          "다른 플레이어는 계속 시도 가능",
        ],
      },
      {
        title: "점수",
        items: [
          "먼저 정답 맞힌 사람만 +1점 → 즉시 스테이지 종료",
          "90초 내 아무도 못 맞히면 전원 0점",
        ],
      },
    ],
  },

  pixel_v1: {
    summary: "5×7 비트맵 조합으로 숫자 만들기 · 버저 선점",
    sections: [
      {
        title: "진행",
        items: [
          "4~6인. 5라운드. 라운드당 공개 목표 3개 + 5R에 비공개 1개",
          "15장의 카드 각각이 5×7 비트맵 조각. 여러 장 OR 합성으로 숫자 완성",
        ],
      },
      {
        title: "버저 시스템",
        items: [
          "목표가 열리면 버저 → 선점한 사람만 답변 (10초)",
          "정답: +1점 (비공개 목표는 +3점)",
          "오답/타임아웃: 해당 target 답변 기회 상실, 다른 사람이 버저 가능",
          "전원 답변 기회 소진 시 target 미해결로 종료",
        ],
      },
    ],
  },

  blackwhite_v1: {
    summary: "0~8 숫자 타일 1:1 심리전 · 9라운드",
    sections: [
      {
        title: "기본",
        items: [
          "1:1 전용. 각자 0~8 숫자 타일 9장 (짝수=흑 5장, 홀수=백 4장)",
          "숫자는 서버 메모리 전용 — 게임 종료 시에만 공개",
        ],
      },
      {
        title: "라운드 흐름",
        items: [
          "선: 비공개로 타일 제출 → 색만 공개",
          "후: 선의 색을 보고 타일 제출 → 색 공개 → 결과 판정",
          "큰 숫자가 1점, 같으면 둘 다 0점(무)",
        ],
      },
      {
        title: "선 결정 · 종료",
        items: [
          "다음 선 = 이번 라운드 승자. 무승부면 이전 선 유지",
          "9라운드 완료 or |점수차| > 남은 라운드 수 시 조기 종료",
        ],
      },
    ],
  },

  archery_v1: {
    summary: "1:1 수식 과녁 점령전 · 6라운드 또는 25점 선도달",
    sections: [
      {
        title: "진행",
        items: [
          "1:1. 각자 1~6 숫자 × 2세트 = 12장. 라운드당 2장 제출",
          "card_select(20s) → reveal(2s) → battle(3m) → round_end(2.5s)",
        ],
      },
      {
        title: "과녁 · 점수",
        items: [
          "5개 동심원 링: white 1pt / black 2pt / blue 3pt / red 4pt / yellow 5pt (중앙)",
          "같은 링 원형 인접 3칸 같은 팀 = +2pt 보너스 (한 칸은 하나의 보너스에만)",
        ],
      },
      {
        title: "수식",
        items: [
          "허용 기호: + − × ÷ ^ √ ( ) ! . 공개된 4장 숫자만 사용",
          "BigInt 유리수 산술 (오차 없음). √ 는 유리수 제곱수만 허용",
          "오답: 본인만 10초 입력 잠금",
        ],
      },
      {
        title: "종료",
        items: [
          "25점 선도달 즉시 승리, 또는 6라운드 완료 후 점수 높은 쪽 승",
          "양쪽 전원 pass 또는 battle 타임아웃 시 라운드 종료",
        ],
      },
    ],
  },

  point_omok_v1: {
    summary: "비공개 배팅으로 좌표 선점 · 5목 수 경쟁",
    sections: [
      {
        title: "기본",
        items: [
          "2인(원작 1:1) 또는 4~6인 개인전. 15×15 교차점",
          "cells 는 교차점 단위. 각자 고유 색",
        ],
      },
      {
        title: "라운드 흐름",
        items: [
          "선택자가 빈 가로/세로/대각 연속 3칸 지정 (90초)",
          "모두 비공개로 3칸에 배팅 금액 제출 (합계 ≤ 보유 포인트)",
          "같은 칸 중 배팅 최대인 사람이 그 칸 차지 → 돌 놓음",
        ],
      },
      {
        title: "포인트",
        items: [
          "매 라운드 시작 시 +10포인트 지급",
          "남은 포인트는 1/2 비율로 다음 라운드 이월",
        ],
      },
      {
        title: "승리",
        items: [
          "정확히 5목 (장목은 0으로 집계)",
          "fiveCount 가장 많은 사람 승. 동률 시 stonesPlaced 적은 쪽",
        ],
      },
    ],
  },

  unknown_v1: {
    summary: "큐브 굴리며 중앙 골인 · 라운드마다 히든 룰 하나씩 공개",
    sections: [
      {
        title: "기본",
        items: [
          "4~6인. 보드 5×5 / 6×6 / 7×7. 중앙 1칸 = 골",
          "큐브 6면 대면쌍: red↔yellow / blue↔green / purple↔white",
          "턴 60초 · 이동 시 큐브 실제 회전 (윗면 임의 변경 금지)",
        ],
      },
      {
        title: "히든 룰 8개 (라운드별 공개)",
        items: [
          "① 흰색 추방: 윗면이 흰색 or 흰색 칸 도착 → 외곽으로 추방 + 표식 +1",
          "② 추방 표식 3개 페널티: 가장 먼저 3개 도달한 2명은 점수 -30",
          "③ 밀어내기 연쇄 제한: 밀려난 말은 추가 효과 X (단 추방은 예외)",
          "④ 주변 색 확인 / ⑤ 윗면 색상 변경 / ⑥ 같은 색 다른 말 이동",
          "⑦ 노란색 특별 이동 / ⑧ 추가 이동(3목 보너스)",
        ],
      },
      {
        title: "종료",
        items: [
          "1명 골인 즉시 종료 or 생존자 전원 골인 or 30라운드 경과",
          "골인한 사람 우선 → 체비셰프 거리 가까운 순",
        ],
      },
    ],
  },

  tower_equation_v1: {
    summary: "하노이 스타일 수식 퍼즐 · 선언 낮은 사람이 도전",
    sections: [
      {
        title: "블록",
        items: [
          "숫자 블록 (0~9) + 연산 블록 (+N/−N/×N/÷N, 전문가는 %N/^N 추가)",
          "수식은 위→아래. 맨 위 숫자 + 아래 연산. 예: [7][×6][−3][+2] = 41",
        ],
      },
      {
        title: "조작",
        items: [
          "move: 타워 맨 위 블록을 다른 타워로 드래그 (1 move)",
          "flip: 한 타워 내 연속된 2개 이상 블록 선택 → 상하 반전 (1 move)",
          "submit: 타워 클릭 → 그 타워의 수식 == 목표수 체크",
        ],
      },
      {
        title: "선언 · 도전",
        items: [
          "선언값 = 자기가 걸 이동 횟수. 현재 최저보다 엄격히 낮게만 유효",
          "최저 선언자 = 도전자. movesUsed > bid 초과 즉시 실패",
          "도전 성공 시 +1점, 실패 시 -1점. 먼저 7점 도달 승리",
        ],
      },
    ],
  },
};
