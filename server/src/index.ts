import "dotenv/config";
import { createServer } from "http";
import express from "express";
import cors from "cors";
import { Server } from "colyseus";
import { WebSocketTransport } from "@colyseus/ws-transport";
import { monitor } from "@colyseus/monitor";

import { BaffleGameRoom } from "./baffle/BaffleGameRoom";
import { WallGoGameRoom } from "./wallgo/WallGoGameRoom";
import { SniperHoldemRoom } from "./sniper/SniperHoldemRoom";
import { RussianRoom } from "./russian/RussianRoom";
import { CubeCountRoom } from "./cubecount/CubeCountRoom";
import { PixelNumberRoom } from "./pixel/PixelNumberRoom";
import { BlackWhiteRoom } from "./blackwhite/BlackWhiteRoom";
import { ArcheryRoom } from "./archery/ArcheryRoom";
import { PointOmokRoom } from "./omok/PointOmokRoom";
import { UnknownRoom } from "./unknown/UnknownRoom";
import { TowerRoom } from "./tower/TowerRoom";

const PORT = Number(process.env.PORT ?? 2567);
const CORS_ORIGIN_RAW = process.env.CORS_ORIGIN ?? "*";
const CORS_ORIGIN: string | string[] =
  CORS_ORIGIN_RAW === "*"
    ? "*"
    : CORS_ORIGIN_RAW.split(",").map((o) => o.trim()).filter(Boolean);

const app = express();
app.use(cors({ origin: CORS_ORIGIN }));
app.use(express.json());

app.get("/health", (_req, res) => {
  res.json({ ok: true, service: "baffle-server", ts: Date.now() });
});

app.use("/colyseus", monitor());

const httpServer = createServer(app);
const gameServer = new Server({
  transport: new WebSocketTransport({ server: httpServer }),
});

/**
 * 게임별 룸 정의.
 *   - "game"   : 배플주식게임(baffle_v1). 기존 클라이언트 호환 유지.
 *   - "wallgo" : 벽바둑(wallgo_v1).
 *   - "sniper" : 스나이퍼 홀덤(sniper_v1).
 * 각 룸은 gameId(= game_sessions.id) 기준으로 매칭.
 */
gameServer.define("game", BaffleGameRoom).filterBy(["gameId"]);
gameServer.define("wallgo", WallGoGameRoom).filterBy(["gameId"]);
gameServer.define("sniper", SniperHoldemRoom).filterBy(["gameId"]);
gameServer.define("russian", RussianRoom).filterBy(["gameId"]);
gameServer.define("cubecount", CubeCountRoom).filterBy(["gameId"]);
gameServer.define("pixel", PixelNumberRoom).filterBy(["gameId"]);
gameServer.define("blackwhite", BlackWhiteRoom).filterBy(["gameId"]);
gameServer.define("archery", ArcheryRoom).filterBy(["gameId"]);
gameServer.define("omok", PointOmokRoom).filterBy(["gameId"]);
gameServer.define("unknown", UnknownRoom).filterBy(["gameId"]);
gameServer.define("tower", TowerRoom).filterBy(["gameId"]);

gameServer.listen(PORT).then(() => {
  console.log(`[baffle-server] listening on :${PORT}`);
});
