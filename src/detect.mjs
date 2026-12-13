export function detect(events, { windowSeconds, threshold }) {
  const ordered = [...events].sort((a, b) => a.t - b.t || a.line - b.line);

  const histories = new Map();
  const alerts = [];

  for (const e of ordered) {
    const key = JSON.stringify([e.user, e.ip]);
    let h = histories.get(key);
    if (!h) {
      h = { user: e.user, ip: e.ip, items: [], head: 0 };
      histories.set(key, h);
    }

    if (e.result === 'success') {      // успех сбрасывает накопление
      h.items.length = 0;
      h.head = 0;
      continue;
    }

    const left = e.t - windowSeconds;
    while (h.head < h.items.length && h.items[h.head].t < left) h.head++;

    const before = h.items.length - h.head;   // сколько было в окне до этого события
    h.items.push({ t: e.t, line: e.line });
    const after = before + 1;

    if (before < threshold && after >= threshold) {
      alerts.push({ time: e. t, key: { user: e.user, ip: e.ip },
        failureCount: after,
        events: h.items.slice(h.head).map((x) => x.line),
      });
    }
  }

  const finalHistory = [...histories.values()].map((h) => ({
    key: { user: h.user, ip: h.ip },
    failures: h.items.length - h.head,
  }));
  return { alerts, finalHistory };
}
