export function connectRaidStream(
  request,
  onState,
  onStatus,
  { connectMs = 10000, idleMs = 15000, retryMs = 500 } = {},
) {
  const controller = new AbortController();
  let state,
    sequence = 0,
    failures = 0;
  async function run() {
    while (!controller.signal.aborted) {
      let reader;
      const attempt = new AbortController();
      const abortAttempt = () => attempt.abort();
      controller.signal.addEventListener("abort", abortAttempt, { once: true });
      let watchdog = setTimeout(abortAttempt, connectMs);
      try {
        onStatus("connecting");
        const response = await request("/api/raid/stream", {
          headers: { Accept: "text/event-stream" },
          signal: attempt.signal,
        });
        clearTimeout(watchdog);
        if (!response.ok || !response.body)
          throw Error("状态连接失败：" + response.status);
        reader = response.body.getReader();
        let text = "",
          decoder = new TextDecoder();
        sequence = 0;
        let hasSnapshot = false;
        failures = 0;
        onStatus("connected");
        while (!controller.signal.aborted) {
          watchdog = setTimeout(abortAttempt, idleMs);
          const chunk = await reader.read();
          clearTimeout(watchdog);
          if (chunk.done) throw Error("状态连接已断开");
          text += decoder.decode(chunk.value, { stream: true });
          let end;
          while ((end = text.indexOf("\n\n")) >= 0) {
            const event = text.slice(0, end);
            text = text.slice(end + 2);
            const data = event
              .split("\n")
              .filter((s) => s.startsWith("data: "))
              .map((s) => s.slice(6))
              .join("\n");
            if (!data) continue;
            const packet = JSON.parse(data);
            if (packet.seq <= sequence) continue;
            if (packet.kind !== "snapshot" && !hasSnapshot)
              throw Error("缺少初始快照，重新同步");
            if (packet.kind !== "snapshot" && packet.seq !== sequence + 1)
              throw Error("状态序号中断，重新同步");
            sequence = packet.seq;
            hasSnapshot = true;
            state =
              packet.kind === "snapshot"
                ? packet.data
                : { ...state, ...packet.data };
            onState({ ...state, serverNow: packet.serverNow });
          }
          if (text.length > 2000000) throw Error("状态包过大");
        }
      } catch (error) {
        if (controller.signal.aborted) break;
        onStatus("reconnecting", error);
        failures++;
        await new Promise((resolve) => {
          const timer = setTimeout(
            done,
            Math.min(5000, retryMs * 2 ** Math.min(failures, 4)),
          );
          function done() {
            clearTimeout(timer);
            controller.signal.removeEventListener("abort", done);
            resolve();
          }
          controller.signal.addEventListener("abort", done, { once: true });
        });
      } finally {
        clearTimeout(watchdog);
        controller.signal.removeEventListener("abort", abortAttempt);
        attempt.abort();
        await reader?.cancel().catch(() => {});
      }
    }
  }
  void run();
  return {
    close() {
      controller.abort();
    },
  };
}
