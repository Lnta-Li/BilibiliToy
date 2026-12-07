// One persistent response per viewer; changes only, with bounded backpressure and full resync on reconnect.
export function wireSnapshot(view) {
  const data = { ...view };
  if (view.rules) {
    const { obstacles, ...rules } = view.rules;
    data.rules = rules;
  }
  if (view.phase === "active" || view.phase === "result") {
    data.roundEndsAt = Math.round(view.serverNow + view.remaining * 1000);
    delete data.remaining;
    delete data.serverNow;
    data.actors = view.actors.map((a) => {
      if (a.motion && !a.motion.linear)
        return {
          ...a,
          x: a.motion.points[0].x,
          y: a.motion.points[0].y,
          heading: 0,
        };
      return a;
    });
    const me = data.actors.find((a) => a.id === view.me.id);
    data.me = me ? { ...view.me, ...me } : view.me;
    delete data.path;
  }
  return data;
}
export function stateChanges(previous, next) {
  const patch = {};
  for (const [key, value] of Object.entries(next))
    if (JSON.stringify(previous?.[key]) !== JSON.stringify(value))
      patch[key] = value;
  for (const key of Object.keys(previous ?? {}))
    if (!(key in next)) patch[key] = null;
  return patch;
}
export function createRaidStreams(raids, { now = Date.now } = {}) {
  const clients = new Set();
  const metrics = { connections: 0, packets: 0, bytes: 0 };
  function send(client, force = false) {
    if (client.res.destroyed) {
      clients.delete(client);
      return;
    }
    if (client.res.writableLength > 262144) {
      client.res.end();
      clients.delete(client);
      return;
    }
    const view = wireSnapshot(raids.view(client.visitor));
    const next = stateChanges(client.state, view);
    const full = force || !client.state || view.id !== client.state.id;
    if (!full && !Object.keys(next).length && now() - client.last < 5000)
      return;
    const message = {
      kind: full ? "snapshot" : "patch",
      seq: ++client.seq,
      serverNow: now(),
      data: full ? view : next,
    };
    const body = "data: " + JSON.stringify(message) + "\n\n";
    client.res.write(body);
    client.state = view;
    client.last = now();
    metrics.packets++;
    metrics.bytes += Buffer.byteLength(body);
  }
  return {
    open(visitor, res) {
      if ([...clients].filter((c) => c.visitor === visitor).length >= 3) {
        res.writeHead(429, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "同一账号的状态连接过多" }));
        return;
      }
      res.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
      });
      res.flushHeaders();
      const client = { visitor, res, seq: 0, last: 0, state: null };
      clients.add(client);
      metrics.connections++;
      res.on("close", () => clients.delete(client));
      send(client, true);
    },
    flush() {
      for (const c of clients) {
        try {
          send(c);
        } catch {
          c.res.end();
          clients.delete(c);
        }
      }
    },
    metrics() {
      return { ...metrics, active: clients.size };
    },
  };
}
