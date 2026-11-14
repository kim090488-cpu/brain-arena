import { Room, Client } from "colyseus";
import { Schema, MapSchema, type } from "@colyseus/schema";

class PlayerState extends Schema {
  @type("string") id = "";
  @type("string") nickname = "";
  @type("boolean") ready = false;
}

class LobbyState extends Schema {
  @type({ map: PlayerState }) players = new MapSchema<PlayerState>();
  @type("string") phase: "waiting" | "starting" = "waiting";
}

export class LobbyRoom extends Room<LobbyState> {
  maxClients = 8;

  onCreate() {
    this.state = new LobbyState();

    this.onMessage("ready", (client, payload: { ready: boolean }) => {
      const p = this.state.players.get(client.sessionId);
      if (!p) return;
      p.ready = !!payload?.ready;
    });
  }

  onJoin(client: Client, options: { nickname?: string }) {
    const p = new PlayerState();
    p.id = client.sessionId;
    p.nickname = options?.nickname?.slice(0, 20) || `player-${client.sessionId.slice(0, 4)}`;
    this.state.players.set(client.sessionId, p);
    console.log(`[lobby] join ${p.nickname} (${client.sessionId})`);
  }

  onLeave(client: Client) {
    this.state.players.delete(client.sessionId);
    console.log(`[lobby] leave ${client.sessionId}`);
  }

  onDispose() {
    console.log(`[lobby] disposed ${this.roomId}`);
  }
}
