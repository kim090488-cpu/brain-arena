import "dotenv/config";
import { createServer } from "http";
import express from "express";
import cors from "cors";
import { Server } from "colyseus";
import { WebSocketTransport } from "@colyseus/ws-transport";
import { monitor } from "@colyseus/monitor";

import { BaffleGameRoom } from "./baffle/BaffleGameRoom";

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
 * "game" 룸: gameId(= game_sessions.id) 기준으로 매칭.
 * 클라이언트는 colyseus.js로 joinOrCreate("game", { gameId, token }) 호출.
 */
gameServer.define("game", BaffleGameRoom).filterBy(["gameId"]);

gameServer.listen(PORT).then(() => {
  console.log(`[baffle-server] listening on :${PORT}`);
});
