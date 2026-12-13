"use client";

import { useState } from "react";

/**
 * 게임 포기 버튼. 헤더 우측에 두고, 클릭 시 확인 모달 → room.send("forfeit").
 *
 * 포기 시:
 *   - 서버가 player.forfeited = true 로 마크
 *   - 다인전: 해당 플레이어는 자동 패스/폴드 처리, 게임은 다른 플레이어로 계속
 *   - 1:1: 즉시 게임 종료, 상대 승 처리
 *   - **점수는 -20점 고정 (랭킹 무관)**
 */

type Props = {
  onConfirm: () => void;
  disabled?: boolean;
};

export function ForfeitButton({ onConfirm, disabled }: Props) {
  const [open, setOpen] = useState(false);

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        disabled={disabled}
        className="rounded-md border border-rose-500/30 bg-rose-500/5 px-3 py-1 text-xs font-medium text-rose-300 hover:bg-rose-500/10 disabled:opacity-40"
      >
        게임 포기
      </button>

      {open && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-sm rounded-xl border border-white/10 bg-zinc-900 p-5 shadow-xl">
            <h3 className="text-base font-semibold text-rose-200">게임을 포기하시겠어요?</h3>
            <p className="mt-2 text-sm text-zinc-300">
              포기하면 이 게임에서 <span className="font-semibold text-rose-300">-20점</span>이 적용됩니다.
              순위·보상과 무관하게 차감되며, 되돌릴 수 없습니다.
            </p>
            <p className="mt-1 text-xs text-zinc-500">
              다인전이라면 다른 플레이어는 계속 진행됩니다. 1:1이라면 상대가 즉시 승리 처리됩니다.
            </p>
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="rounded-md border border-white/10 bg-white/5 px-3 py-1.5 text-sm text-zinc-200 hover:bg-white/10"
              >
                취소
              </button>
              <button
                type="button"
                onClick={() => {
                  setOpen(false);
                  onConfirm();
                }}
                className="rounded-md bg-rose-500 px-3 py-1.5 text-sm font-semibold text-white hover:bg-rose-400"
              >
                포기하고 나가기
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
