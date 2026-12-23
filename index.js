// Divination Siege relay: a tiny message relay for two players.
// Each game code is one "room". The host and the guest both connect to the room,
// and every message one sends is passed straight to the other. Nothing is stored.
import { DurableObject } from 'cloudflare:workers';

// Pages allowed to use this relay. Add your own address here if the game moves.
const ALLOW_ORIGINS = ['https://aquaeloi.github.io'];
const allowed = origin => !origin || ALLOW_ORIGINS.includes(origin) || /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const m = url.pathname.match(/^\/room\/([A-Za-z0-9]{3,24})$/);
    if (!m) return new Response('Divination Siege relay is running.', { headers: { 'content-type': 'text/plain' } });
    if (request.headers.get('Upgrade') !== 'websocket') return new Response('Expected a websocket connection.', { status: 426 });
    if (!allowed(request.headers.get('Origin'))) return new Response('Not allowed from this page.', { status: 403 });
    const room = env.ROOMS.get(env.ROOMS.idFromName(m[1].toUpperCase()));
    return room.fetch(request);
  }
};

const say = (ws, r) => { try { ws.send(JSON.stringify({ r })); } catch (e) {} };
// A connection is "out" once it was turned away or told the other side left. Out connections are ignored.
const isOut = ws => { try { return !!ws.deserializeAttachment(); } catch (e) { return false; } };
const markOut = ws => { try { ws.serializeAttachment('out'); } catch (e) {} };

export class Room extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    // 'ping' is answered with 'pong' without waking the room, which keeps connections alive cheaply
    this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  live(tag) { return this.ctx.getWebSockets(tag).filter(w => !isOut(w) && w.readyState === 1); }

  async fetch(request) {
    const role = new URL(request.url).searchParams.get('role') === 'host' ? 'host' : 'guest';
    const hosts = this.live('host'), guests = this.live('guest');
    const pair = new WebSocketPair(); const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server, [role]);
    const turnAway = (why, code) => { markOut(server); say(server, why); try { server.close(code, why); } catch (e) {} };
    if (role === 'host') {
      if (hosts.length) turnAway('taken', 4001); else say(server, 'ready');
    } else if (!hosts.length) turnAway('nohost', 4002);
    else if (guests.length) turnAway('busy', 4003);
    else { say(server, 'hello'); say(hosts[0], 'joined'); }
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws, message) {
    if (typeof message !== 'string' || message.length > 200000 || isOut(ws)) return;
    for (const other of this.live()) if (other !== ws) { try { other.send(message); } catch (e) {} }
  }

  async webSocketClose(ws) { this.left(ws); }
  async webSocketError(ws) { this.left(ws); }

  left(ws) {
    if (isOut(ws)) return;   // a turned-away connection closing must not disturb the real players
    markOut(ws);
    for (const other of this.live()) { markOut(other); say(other, 'gone'); try { other.close(1000, 'gone'); } catch (e) {} }
    try { ws.close(1000, 'bye'); } catch (e) {}
  }
}
