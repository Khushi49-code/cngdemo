// src/pages/api/photo-to-products.ts
import type { NextApiRequest, NextApiResponse } from 'next';

export const config = { api: { bodyParser: { sizeLimit: '10mb' } }, maxDuration: 60 };

const FIELDS = [
  'product_id',
  'product_name',
  'product_type',
  'manufacturer',
  'warranty_period_months',
  'default_service_cycle_days',
];

// Primary model. Override in .env.local:  GEMINI_MODEL=...
const PRIMARY_MODEL = process.env.GEMINI_MODEL || 'gemini-3.8-flash';
// Optional fixed fallbacks. If not set, fallbacks are discovered from your own key.
//   GEMINI_FALLBACK_MODELS=modelA,modelB
const ENV_FALLBACKS = (process.env.GEMINI_FALLBACK_MODELS || '')
  .split(',')
  .map(m => m.trim())
  .filter(Boolean);

const TOTAL_BUDGET_MS = 56000; // whole request
const PER_ATTEMPT_MS = 25000; // one Gemini call
const ROUNDS = 2; // go through all models up to 2 times for temporary "busy" errors
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

// ---------------------------------------------------------------
// Ask Google which text/vision "flash" models THIS key can really use
// (so we never guess wrong model names). Cached for 10 minutes.
// ---------------------------------------------------------------
let discoveredCache: { models: string[]; at: number } | null = null;

async function discoverFlashModels(apiKey: string): Promise<string[]> {
  if (discoveredCache && Date.now() - discoveredCache.at < 10 * 60 * 1000) {
    return discoveredCache.models;
  }
  try {
    const controller = new AbortController();
    const t = setTimeout(() => controller.abort(), 5000);
    const r = await fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=200', {
      headers: { 'x-goog-api-key': apiKey },
      signal: controller.signal,
    });
    clearTimeout(t);
    const json: any = await r.json();
    const models: string[] = (json.models || [])
      .filter((m: any) => (m.supportedGenerationMethods || []).includes('generateContent'))
      .map((m: any) => String(m.name).replace(/^models\//, ''))
      .filter((n: string) => /flash/i.test(n))
      .filter((n: string) => !/image|tts|audio|live|embed|imagen|veo|robotics|computer-use|learnlm|gemma/i.test(n))
      .sort()
      .reverse(); // newest version first
    discoveredCache = { models, at: Date.now() };
    console.log('[photo-to-products] available flash models:', models.join(', '));
    return models;
  } catch (e) {
    console.warn('[photo-to-products] could not list models:', e);
    return [];
  }
}

// Verifies the Firebase ID token (no firebase-admin needed)
async function isLoggedIn(req: NextApiRequest): Promise<boolean> {
  const token = req.headers.authorization?.replace('Bearer ', '');
  const firebaseKey = process.env.NEXT_PUBLIC_FIREBASE_API_KEY;
  if (!token || !firebaseKey) return false;

  try {
    const r = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${firebaseKey}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken: token }),
      }
    );
    return r.ok;
  } catch {
    return false;
  }
}

type Outcome =
  | { kind: 'ok'; rows: any[] }
  | { kind: 'busy' } // temporary (503 etc.) -> try again later
  | { kind: 'dead' } // 404 / quota / too slow / empty -> skip this model
  | { kind: 'fatal'; status: number; error: string } // bad key, bad request...
  | { kind: 'budget' }; // out of time

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  if (!(await isLoggedIn(req))) {
    return res.status(401).json({ error: 'Login required. Please log in again.' });
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return res.status(500).json({ error: 'GEMINI_API_KEY is not set (check .env.local)' });
  }

  const { images } = req.body as { images: { data: string; mediaType: string }[] };
  if (!images?.length) return res.status(400).json({ error: 'images required' });

  const prompt = `Extract product details from the photo(s) for an inventory sheet.
Return ONLY a JSON array, one object per distinct product, with exactly these keys:
${JSON.stringify(FIELDS)}

Rules:
- product_id: only if a model number / SKU / serial code is printed on the product, else "".
- product_name: product name with model as written on it.
- product_type: short category (e.g. "Water Pump", "CNG Cylinder").
- manufacturer: brand name if visible.
- warranty_period_months and default_service_cycle_days: numbers only if printed, else "".
- Never invent values. If unsure, use "".
- No markdown, no explanation, only JSON.`;

  // Low "thinking" makes label reading faster. If a model rejects it, we retry without.
  let useThinking = true;
  const makeBody = () =>
    JSON.stringify({
      contents: [
        {
          parts: [
            ...images.map(img => ({
              inline_data: { mime_type: img.mediaType, data: img.data },
            })),
            { text: prompt },
          ],
        },
      ],
      generationConfig: {
        temperature: 0,
        responseMimeType: 'application/json',
        ...(useThinking ? { thinkingConfig: { thinkingLevel: 'low' } } : {}),
      },
    });

  const deadline = Date.now() + TOTAL_BUDGET_MS;
  const tried: string[] = []; // shown on the page so we can see what happened

  // One try on one model
  const tryModel = async (model: string, allowThinkingRetry = true): Promise<Outcome> => {
    const remaining = deadline - Date.now();
    if (remaining < 3000) return { kind: 'budget' };

    const startedAt = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.min(PER_ATTEMPT_MS, remaining));

    let r: Response;
    try {
      r = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
        {
          method: 'POST',
          signal: controller.signal,
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
          body: makeBody(),
        }
      );
    } catch (e: any) {
      clearTimeout(timer);
      if (e?.name === 'AbortError') {
        tried.push(`${model}: no answer in ${Math.round((Date.now() - startedAt) / 1000)}s`);
        return { kind: 'dead' };
      }
      tried.push(`${model}: network error (${e?.cause?.code || e?.message || 'unknown'})`);
      return { kind: 'busy' };
    }

    let json: any = {};
    try {
      json = await r.json();
    } catch {
      /* ignore */
    } finally {
      clearTimeout(timer);
    }

    console.log(`[photo-to-products] model=${model} status=${r.status} time=${Date.now() - startedAt}ms`);

    if (r.ok) {
      const text = (json.candidates?.[0]?.content?.parts || []).map((p: any) => p.text || '').join('');
      if (!text) {
        tried.push(`${model}: empty answer`);
        return { kind: 'dead' };
      }
      try {
        let parsed = JSON.parse(text.replace(/```json|```/g, '').trim());
        if (!Array.isArray(parsed)) parsed = parsed.rows || parsed.products || [parsed];
        return { kind: 'ok', rows: parsed };
      } catch {
        tried.push(`${model}: unreadable answer`);
        return { kind: 'dead' };
      }
    }

    const msg: string = json?.error?.message || `Gemini error (${r.status})`;
    console.error(`[photo-to-products] ${model} error:`, JSON.stringify(json));
    tried.push(`${model}: ${r.status}`);

    // Model rejected the thinking setting -> retry same model without it
    if (r.status === 400 && useThinking && allowThinkingRetry && /thinking/i.test(msg)) {
      useThinking = false;
      return tryModel(model, false);
    }
    if (r.status === 404 || r.status === 429) return { kind: 'dead' };
    if ([500, 502, 503, 504].includes(r.status)) return { kind: 'busy' };
    return { kind: 'fatal', status: r.status, error: msg };
  };

  try {
    // Build the model list: primary + (env fallbacks OR models discovered from your key)
    const extra = ENV_FALLBACKS.length ? ENV_FALLBACKS : (await discoverFlashModels(apiKey)).slice(0, 5);
    const models = Array.from(new Set([PRIMARY_MODEL, ...extra]));

    const dead = new Set<string>();
    let sawBusy = false;

    for (let round = 1; round <= ROUNDS; round++) {
      for (const model of models) {
        if (dead.has(model)) continue;
        const out = await tryModel(model);

        if (out.kind === 'ok') return res.status(200).json({ rows: out.rows, model });
        if (out.kind === 'fatal') {
          return res
            .status(out.status >= 400 && out.status < 600 ? out.status : 500)
            .json({ error: out.error, details: tried });
        }
        if (out.kind === 'dead') dead.add(model);
        if (out.kind === 'busy') sawBusy = true;
        if (out.kind === 'budget') {
          return res.status(504).json({
            error: 'Gemini is responding too slowly right now. Please try again in a minute.',
            details: tried,
          });
        }
      }
      if (round < ROUNDS) await sleep(2500);
    }

    const candidates = `models tried: ${models.join(', ')}`;
    return res.status(sawBusy ? 503 : 502).json({
      error: sawBusy
        ? 'Gemini is very busy right now. Please wait a minute and try again.'
        : 'None of the Gemini models answered.',
      details: [...tried, candidates],
    });
  } catch (e: any) {
    console.error('[photo-to-products] failed:', e);
    return res.status(500).json({ error: e.message || 'Failed', details: tried });
  }
}