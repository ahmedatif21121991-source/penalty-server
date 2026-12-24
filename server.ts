// سيرفر لعبة ركلات الجزاء: غرف، مباراة سريعة، والحكم على كل ركلة.
// بيشتغل كملف واحد على Bun (Railway Function). ما في قاعدة بيانات.

const HALF_W = 3.66, BAR_H = 2.44, BALL_R = 0.11, POST_R = 0.06;
const DIVE_TIME = 0.5, HOME: [number, number] = [0, 1];
const KEEPER_FEET = 0.9, KEEPER_HANDS = 1.2, KEEPER_RADIUS = 0.34;
const TURN_MS = 25000, ANIMATION_MS = 20000, KICKS = 5, MAX_CLIENTS = 400;

// نفس تقييمات اللاعبين في roster.gd (السيرفر ما بيثق في أرقام التطبيق)
const KICKERS: Record<string, [number, number]> = {
  k1: [78, 72], k2: [70, 80], k3: [82, 64], k4: [66, 76], k5: [74, 70],
  k6: [68, 68], k7: [90, 74], k8: [76, 92], k9: [94, 90],
};
const KEEPERS: Record<string, [number, number]> = {
  g1: [76, 72], g2: [70, 80], g3: [66, 66], g4: [88, 84], g5: [95, 92],
};

type Point = [number, number];
type Move = { x: number; y: number; power: number };
type Player = {
  ws: any; name: string; lineup: string[]; keeper: string;
  room: Room | null; msgs: number; since: number;
};
type Room = {
  code: string; players: Player[]; results: boolean[][]; kick: number;
  moves: (Move | null)[]; ready: boolean[]; phase: "wait" | "turn" | "anim" | "done";
  timer: any;
};

const rooms = new Map<string, Room>();
let waiting: Room | null = null;
let clients = 0;

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const skill = (v: number) => clamp((v - 50) / 49, 0, 1);
const gauss = (sd: number) =>
  sd * Math.sqrt(-2 * Math.log(1 - Math.random())) * Math.cos(2 * Math.PI * Math.random());

function keeperReaches(ball: Point, aim: Point, k: number, reach: number): boolean {
  const side: Point = [aim[0] - HOME[0], aim[1] - HOME[1]];
  const angle = clamp(Math.atan2(side[0], Math.max(side[1] + 0.9, 0.05)), -1.45, 1.45);
  const end: Point = [
    clamp(aim[0] - Math.sin(angle) * KEEPER_HANDS, -2.9, 2.9),
    clamp(aim[1] - Math.cos(angle) * KEEPER_HANDS, 0.4, 1.5),
  ];
  const e = 1 - Math.pow(1 - clamp(k, 0, 1), 2);
  const cx = lerp(HOME[0], end[0], e), cy = lerp(HOME[1], end[1], e);
  const ax = Math.sin(angle * e), ay = Math.cos(angle * e);
  const along = clamp((ball[0] - cx) * ax + (ball[1] - cy) * ay, -KEEPER_FEET, KEEPER_HANDS);
  return Math.hypot(ball[0] - cx - ax * along, ball[1] - cy - ay * along) <= KEEPER_RADIUS * reach + BALL_R;
}

// 0 هدف، 1 تصدي، 2 خشبة، 3 برة (نفس ترتيب Shot.Outcome)
function judge(t: Point, aim: Point, k: number, reach: number): number {
  const r = BALL_R + POST_R;
  if ((Math.abs(Math.abs(t[0]) - HALF_W) <= r && t[1] <= BAR_H + r) ||
      (Math.abs(t[1] - BAR_H) <= r && Math.abs(t[0]) <= HALF_W + r)) return 2;
  if (Math.abs(t[0]) > HALF_W || t[1] > BAR_H) return 3;
  return keeperReaches(t, aim, k, reach) ? 1 : 0;
}

const send = (p: Player, data: object) => { try { p.ws.send(JSON.stringify(data)); } catch {} };
const broadcast = (room: Room, data: object) => room.players.forEach((p) => send(p, data));
const score = (room: Room, side: number) => room.results[side].filter(Boolean).length;
const kickerSide = (room: Room) => (room.results[0].length <= room.results[1].length ? 0 : 1);

function winner(room: Room): number {
  const [a, b] = [score(room, 0), score(room, 1)];
  const [na, nb] = [room.results[0].length, room.results[1].length];
  if (na <= KICKS && nb <= KICKS) {
    if (a > b + (KICKS - nb)) return 0;
    if (b > a + (KICKS - na)) return 1;
  }
  if (na >= KICKS && na === nb && a !== b) return a > b ? 0 : 1;
  return -1;
}

function startTurn(room: Room) {
  clearTimeout(room.timer);
  room.phase = "turn";
  room.moves = [null, null];
  room.ready = [false, false];
  broadcast(room, { t: "turn", kick: room.kick, kicker: kickerSide(room) });
  room.timer = setTimeout(() => resolve(room), TURN_MS);
}

function resolve(room: Room) {
  if (room.phase !== "turn") return;
  clearTimeout(room.timer);
  const side = kickerSide(room), other = 1 - side;
  const shooter = room.players[side], goalie = room.players[other];
  const [power_, accuracy] = KICKERS[shooter.lineup[room.results[side].length % KICKS]];
  const [range, quick] = KEEPERS[goalie.keeper];
  // لو الوقت خلص: تسديدة ضعيفة في النص، أو حارس واقف
  const shot = room.moves[side] ?? { x: 0, y: 0.8, power: 0.2 };
  const dive = room.moves[other];

  const spread = (0.08 + 0.45 * Math.pow(shot.power, 3)) * lerp(1.45, 0.55, skill(accuracy));
  const target: Point = [shot.x + gauss(spread), Math.max(shot.y + gauss(spread * 0.6), BALL_R)];
  const flight = lerp(0.85, 0.42, shot.power) * lerp(1.1, 0.9, skill(power_));
  const diveTime = DIVE_TIME * lerp(1.12, 0.85, skill(quick));
  const diveStart = lerp(0.02, 0.14, Math.random());
  const aim: Point = dive ? [dive.x, dive.y] : HOME;
  const k = dive ? clamp((flight - diveStart) / diveTime, 0, 1) : 0;
  const outcome = judge(target, aim, k, lerp(0.85, 1.3, skill(range)));

  room.results[side].push(outcome === 0);
  room.phase = "anim";
  broadcast(room, {
    t: "result", kick: room.kick, kicker: side, target, aim, flight,
    dive_start: diveStart, dive_time: diveTime, dived: !!dive, outcome,
  });
  room.kick++;
  const won = winner(room);
  if (won >= 0) {
    room.phase = "done";
    broadcast(room, { t: "over", winner: won, reason: "score" });
    rooms.delete(room.code);
    return;
  }
  room.timer = setTimeout(() => startTurn(room), ANIMATION_MS);
}

function leave(player: Player) {
  const room = player.room;
  if (!room) return;
  player.room = null;
  clearTimeout(room.timer);
  if (waiting === room) waiting = null;
  if (room.players.length === 2 && room.phase !== "done") {
    const side = room.players.indexOf(player);
    send(room.players[1 - side], { t: "over", winner: 1 - side, reason: "left" });
    room.players[1 - side].room = null;
  }
  room.phase = "done";
  rooms.delete(room.code);
}

function newRoom(player: Player): Room {
  const letters = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
  let code = "";
  do {
    code = Array.from({ length: 5 }, () => letters[Math.floor(Math.random() * letters.length)]).join("");
  } while (rooms.has(code));
  const room: Room = {
    code, players: [player], results: [[], []], kick: 0,
    moves: [null, null], ready: [false, false], phase: "wait", timer: null,
  };
  // غرفة ما دخلها زول تتقفل بعد 10 دقايق
  room.timer = setTimeout(() => {
    send(player, { t: "error", msg: "انتهى وقت الانتظار" });
    leave(player);
  }, 600000);
  rooms.set(code, room);
  player.room = room;
  return room;
}

function joinRoom(room: Room, player: Player) {
  clearTimeout(room.timer);
  room.players.push(player);
  player.room = room;
  if (waiting === room) waiting = null;
  room.players.forEach((p, you) => send(p, {
    t: "start", you,
    names: room.players.map((x) => x.name),
    lineups: room.players.map((x) => x.lineup),
    keepers: room.players.map((x) => x.keeper),
  }));
  startTurn(room);
}

function handle(player: Player, m: any) {
  if (m.t === "quick" || m.t === "create" || m.t === "join") {
    if (player.room) return;
    const lineup = Array.isArray(m.lineup) ? m.lineup.map(String) : [];
    if (lineup.length !== KICKS || !lineup.every((id: string) => Object.hasOwn(KICKERS, id)) ||
        !Object.hasOwn(KEEPERS, String(m.keeper))) {
      return send(player, { t: "error", msg: "تشكيلة غير صحيحة" });
    }
    player.lineup = lineup;
    player.keeper = String(m.keeper);
    player.name = String(m.name ?? "").replace(/[\u0000-\u001f\u007f\u200e\u200f\u202a-\u202e]/g, "")
      .trim().slice(0, 12) || "لاعب";
    if (m.t === "join") {
      const room = rooms.get(String(m.code ?? "").trim().toUpperCase());
      if (!room || room.players.length !== 1) return send(player, { t: "error", msg: "الرمز ما موجود" });
      return joinRoom(room, player);
    }
    if (m.t === "quick") {
      if (waiting) return joinRoom(waiting, player);
      waiting = newRoom(player);
      return send(player, { t: "waiting" });
    }
    return send(player, { t: "room", code: newRoom(player).code });
  }

  const room = player.room;
  if (!room || room.players.length !== 2 || m.kick !== room.kick) return;
  const side = room.players.indexOf(player);
  if (m.t === "move" && room.phase === "turn" && !room.moves[side]) {
    const x = Number(m.x), y = Number(m.y), power = Number(m.power ?? 0);
    if (![x, y, power].every(Number.isFinite)) return;
    room.moves[side] = { x: clamp(x, -4.5, 4.5), y: clamp(y, BALL_R, 3), power: clamp(power, 0, 0.9) };
    send(room.players[1 - side], { t: "opponent_moved" });
    if (room.moves[0] && room.moves[1]) resolve(room);
  } else if (m.t === "ready" && room.phase === "anim") {
    // الاتنين خلصو العرض: نبدا الركلة الجاية طوالي
    room.ready[side] = true;
    if (room.ready[0] && room.ready[1]) startTurn(room);
  }
}

Bun.serve({
  port: Number(Bun.env.PORT ?? 3000),
  fetch(req, server) {
    if (server.upgrade(req, { data: {} })) return;
    return new Response(`penalty-online ok, players ${clients}, rooms ${rooms.size}`);
  },
  websocket: {
    maxPayloadLength: 2048,
    idleTimeout: 120,
    open(ws: any) {
      if (clients >= MAX_CLIENTS) return ws.close(1013, "full");
      clients++;
      ws.data.player = { ws, name: "", lineup: [], keeper: "", room: null, msgs: 0, since: Date.now() };
    },
    message(ws: any, raw) {
      const player: Player | undefined = ws.data.player;
      if (!player) return;
      if (Date.now() - player.since > 10000) { player.since = Date.now(); player.msgs = 0; }
      if (++player.msgs > 60) return ws.close(1008, "too many messages");
      let m: any;
      try { m = JSON.parse(String(raw)); } catch { return; }
      if (m && typeof m === "object") handle(player, m);
    },
    close(ws: any) {
      const player: Player | undefined = ws.data.player;
      if (!player) return;
      clients--;
      leave(player);
    },
  },
});

console.log("penalty-online listening");
