import { config } from './config.js';

// Talk to the LOCAL model via Ollama. Nothing here ever calls the internet.
// If onToken is provided, stream tokens as they arrive; otherwise return full text.
export async function ollamaChat(messages, { onToken, model, numGpu } = {}) {
  // GPU/CPU split: num_gpu = how many layers on the GPU (rest on CPU).
  // A per-call numGpu (e.g. 0 for CPU-only tasks) overrides the global default.
  const options = {};
  const ng = numGpu !== undefined ? numGpu : config.ollamaNumGpu;
  if (ng !== undefined) options.num_gpu = ng;

  const res = await fetch(`${config.ollamaUrl}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: model || config.ollamaModel,
      messages,
      stream: Boolean(onToken),
      ...(Object.keys(options).length ? { options } : {}),
    }),
  });

  if (!res.ok) {
    throw new Error(`Local AI error ${res.status}: ${await res.text().catch(() => '')}`);
  }

  if (!onToken) {
    const data = await res.json();
    return data.message?.content ?? '';
  }

  // Ollama streams newline-delimited JSON objects.
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  let full = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      let obj;
      try { obj = JSON.parse(line); } catch { continue; }
      const tok = obj.message?.content || '';
      if (tok) { full += tok; onToken(tok); }
    }
  }
  return full;
}

// Is the local AI reachable?
export async function ollamaUp() {
  try {
    const r = await fetch(`${config.ollamaUrl}/api/tags`);
    return r.ok;
  } catch {
    return false;
  }
}

// List installed models (names) for the picker.
export async function ollamaModels() {
  try {
    const r = await fetch(`${config.ollamaUrl}/api/tags`);
    if (!r.ok) return [];
    const data = await r.json();
    return (data.models || []).map((m) => m.name);
  } catch {
    return [];
  }
}
