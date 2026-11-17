import "dotenv/config";
import { createServer } from "http";
import express from "express";
import cors from "cors";
import { Server } from "colyseus";
import { WebSocketTransport } from "@colyseus/ws-transport";
import { monitor } from "@colyseus/monitor";

import { GameRoom } from "./rooms/GameRoom";

const PORT = Number(process.env.PORT ?? 2567);
const CORS_ORIGIN = process.env.CORS_ORIGIN ?? "*";

const app = express();
app.use(cors({ origin: CORS_ORIGIN }));
app.use(express.json());

app.get("/health", (_req, res) => {
  res.json({ ok: true, service: "brain-arena-server", ts: Date.now() });
});

app.use("/colyseus", monitor());

const httpServer = createServer(app);
const gameServer = new Server({
  transport: new WebSocketTransport({ server: httpServer }),
});

/**
 * "game" 룸: gameId 기준으로 매칭. 같은 gameId면 같은 방에 join.
 * 클라이언트는 colyseus.js로 joinOrCreate("game", { gameId, token }) 호출.
 */
gameServer.define("game", GameRoom).filterBy(["gameId"]);

gameServer.listen(PORT).then(() => {
  console.log(`[brain-arena-server] listening on :${PORT}`);
});
