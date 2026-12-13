"use client";

/**
 * Colyseus 재접속 유틸.
 *
 * 흐름:
 *   1. `joinOrReconnect`가 localStorage 에 저장된 reconnectionToken 을 꺼내 client.reconnect() 먼저 시도.
 *   2. 실패하면 토큰을 지우고 `client.joinOrCreate(roomName, options)` 로 fallback.
 *   3. `client.reconnect` / `joinOrCreate` 는 모두 duplicate_room_for_session 경합 가능 — 최대 4회 재시도.
 *   4. 성공한 Room 의 reconnectionToken 을 즉시 다시 저장 (갱신됨).
 *
 * 각 게임 클라이언트는 이 파일의 `joinOrReconnect` + `clearReconnectionToken` 두 함수만 쓰면 됨.
 */

import type { Client, Room } from "colyseus.js";

const STORAGE_PREFIX = "colyseus:reconnect:";

function storageKey(gameId: string): string {
  return `${STORAGE_PREFIX}${gameId}`;
}

function loadToken(gameId: string): string | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage.getItem(storageKey(gameId));
  } catch {
    return null;
  }
}

function saveToken(gameId: string, token: string): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(storageKey(gameId), token);
  } catch {
    // quota 초과 등은 무시 — 재접속은 포기하고 다음에는 새로 join
  }
}

/** 게임 정상 종료 / 명시적 leave 시 호출해 토큰 삭제 (다음 접속은 fresh join). */
export function clearReconnectionToken(gameId: string): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(storageKey(gameId));
  } catch {
    // ignore
  }
}

/**
 * 재접속 먼저 시도, 실패 시 joinOrCreate fallback.
 * `gameId` 는 토큰 key 분리용. 각 게임 세션마다 구분된 토큰을 저장함.
 * `roomName` 은 Colyseus gameServer.define 이름 ("game", "tower", "omok" 등).
 * `options` 는 joinOrCreate 에 넘길 페이로드 (일반적으로 `{ gameId, token }`).
 */
export async function joinOrReconnect(
  client: Client,
  gameId: string,
  roomName: string,
  options: Record<string, unknown>,
): Promise<Room> {
  const token = loadToken(gameId);

  // 1) reconnect 먼저 시도
  if (token) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const room = await client.reconnect(token);
        saveToken(gameId, room.reconnectionToken);
        return room;
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        // 레이스/일시적 에러면 짧게 재시도
        if (attempt === 0 && (msg.includes("duplicate_room_for_session") || msg.includes("timeout"))) {
          await sleep(200);
          continue;
        }
        // reconnect 실패 — 토큰 폐기 후 joinOrCreate 로 넘어감
        clearReconnectionToken(gameId);
        break;
      }
    }
  }

  // 2) joinOrCreate fallback (filterBy 레이스 재시도 포함)
  let lastError: unknown = null;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const room = await client.joinOrCreate(roomName, options);
      saveToken(gameId, room.reconnectionToken);
      return room;
    } catch (e) {
      lastError = e;
      const msg = e instanceof Error ? e.message : String(e);
      if (msg.includes("duplicate_room_for_session") && attempt < 3) {
        await sleep(150 * (attempt + 1));
        continue;
      }
      throw e;
    }
  }
  throw lastError instanceof Error ? lastError : new Error("joinOrReconnect failed");
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
