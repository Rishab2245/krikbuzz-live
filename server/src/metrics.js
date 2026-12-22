/**
 * Tiny Prometheus-format metrics registry (no dependency). Exposed at GET /api/metrics so the
 * fan-out latency, socket count, AI fallback rate and moderation outcomes can be scraped and
 * alerted on. One registry per process; counters are labelled, histograms use fixed buckets.
 */

function key(labels) {
  return Object.entries(labels).sort().map(([k, v]) => `${k}="${String(v).replace(/"/g, '\\"')}"`).join(',');
}

export function createMetrics() {
  const counters = new Map(); // name -> { help, values: Map(labelKey -> n) }
  const histograms = new Map(); // name -> { help, buckets, counts: number[], sum, count }
  const gauges = new Map(); // name -> { help, fn }

  function counter(name, help) {
    if (!counters.has(name)) counters.set(name, { help, values: new Map() });
    return {
      inc(labels = {}, by = 1) {
        const c = counters.get(name);
        const k = key(labels);
        c.values.set(k, (c.values.get(k) || 0) + by);
      },
    };
  }

  function histogram(name, help, buckets) {
    if (!histograms.has(name)) histograms.set(name, { help, buckets, counts: buckets.map(() => 0), sum: 0, count: 0 });
    return {
      observe(v) {
        const h = histograms.get(name);
        h.buckets.forEach((b, i) => { if (v <= b) h.counts[i] += 1; });
        h.sum += v;
        h.count += 1;
      },
    };
  }

  function gauge(name, help, fn) {
    gauges.set(name, { help, fn });
  }

  function render() {
    const out = [];
    for (const [name, c] of counters) {
      out.push(`# HELP ${name} ${c.help}`, `# TYPE ${name} counter`);
      if (!c.values.size) out.push(`${name} 0`);
      for (const [k, v] of c.values) out.push(k ? `${name}{${k}} ${v}` : `${name} ${v}`);
    }
    for (const [name, h] of histograms) {
      out.push(`# HELP ${name} ${h.help}`, `# TYPE ${name} histogram`);
      h.buckets.forEach((b, i) => out.push(`${name}_bucket{le="${b}"} ${h.counts[i]}`));
      out.push(`${name}_bucket{le="+Inf"} ${h.count}`, `${name}_sum ${h.sum}`, `${name}_count ${h.count}`);
    }
    for (const [name, g] of gauges) {
      let v;
      try { v = Number(g.fn()) || 0; } catch { v = 0; }
      out.push(`# HELP ${name} ${g.help}`, `# TYPE ${name} gauge`, `${name} ${v}`);
    }
    return `${out.join('\n')}\n`;
  }

  return { counter, histogram, gauge, render };
}
