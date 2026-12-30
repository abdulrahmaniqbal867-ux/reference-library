// Supabase Edge Function: ai-categorize
// Called by the frontend after a media file is uploaded to storage.
// It reads the file, calls a vision model, and returns a JSON suggestion.
//
// ENV VARS (set in Supabase dashboard -> Edge Functions -> Secrets):
//   AI_PROVIDER   "anthropic" | "openai" | "google"
//   AI_API_KEY    your vision API key
//   AI_MODEL      model id (default per provider)
//
// If AI_API_KEY is missing, the function returns a structured error
// (NOT a fake result) so the frontend can show "AI unavailable, choose manually".
//
// NOTE: this file is a DENO edge function. To deploy:
//   supabase functions deploy ai-categorize

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return new Response('POST only', { status: 405, headers: CORS });

  try {
    const apiKey = Deno.env.get('AI_API_KEY');
    const provider = Deno.env.get('AI_PROVIDER') || 'anthropic';
    if (!apiKey) {
      return json({ ok: false, error: 'AI_API_KEY not configured. Add it in Supabase Secrets.' });
    }

    const { dataUrl, mime, type } = await req.json(); // dataUrl = base64 data URI of the uploaded file

    // ---- build provider-specific call ----
    let result: any;
    if (provider === 'anthropic') {
      result = await callAnthropic(apiKey, dataUrl, mime, type);
    } else if (provider === 'openai') {
      result = await callOpenAI(apiKey, dataUrl, mime, type);
    } else if (provider === 'google') {
      result = await callGoogle(apiKey, dataUrl, mime, type);
    } else {
      return json({ ok: false, error: `Unknown provider: ${provider}` });
    }

    return json({ ok: true, ...result });
  } catch (e: any) {
    return json({ ok: false, error: String(e?.message || e) });
  }
});

// Suggested output shape (all fields optional; confidence 0..1)
// {
//   category: "web",            // main category slug (one of the 8)
//   subcategory: "heroes",     // subcategory slug
//   tags: ["dark","minimal"],
//   visual_style: "editorial",
//   dominant_colors: ["#0c0c0d","#b84a29"],
//   use_cases: ["landing page"],
//   confidence: 0.86,
//   needs_review: false        // true when confidence < 0.6
// }

async function callAnthropic(apiKey: string, dataUrl: string, mime: string, type: string) {
  const model = Deno.env.get('AI_MODEL') || 'claude-sonnet-4-5';
  const resp = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      model,
      max_tokens: 1024,
      messages: [{
        role: 'user',
        content: [
          { type: 'image', source: { type: 'base64', media_type: mime, data: dataUrl.split(',')[1] } },
          { type: 'text', text: PROMPT(type) },
        ],
      }],
    }),
  });
  if (!resp.ok) throw new Error(`Anthropic ${resp.status}`);
  const j = await resp.json();
  return parseModelJson(j.content?.[0]?.text || j.content?.map((c: any) => c.text).join('') || '{}');
}

async function callOpenAI(apiKey: string, dataUrl: string, mime: string, type: string) {
  const model = Deno.env.get('AI_MODEL') || 'gpt-4o';
  const resp = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: { 'Authorization': `Bearer ${apiKey}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      model,
      messages: [{
        role: 'user',
        content: [
          { type: 'image_url', image_url: { url: dataUrl } },
          { type: 'text', text: PROMPT(type) },
        ],
      }],
    }),
  });
  if (!resp.ok) throw new Error(`OpenAI ${resp.status}`);
  const j = await resp.json();
  return parseModelJson(j.choices?.[0]?.message?.content || '{}');
}

async function callGoogle(apiKey: string, dataUrl: string, _mime: string, type: string) {
  const model = Deno.env.get('AI_MODEL') || 'gemini-1.5-pro';
  const b64 = dataUrl.split(',')[1];
  const resp = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      contents: [{ parts: [
        { inline_data: { mime_type: _mime, data: b64 } },
        { text: PROMPT(type) },
      ] }],
    }),
  });
  if (!resp.ok) throw new Error(`Google ${resp.status}`);
  const j = await resp.json();
  return parseModelJson(j.candidates?.[0]?.content?.parts?.map((p: any) => p.text).join('') || '{}');
}

function PROMPT(type: string) {
  return `You are analyzing a ${type} of a design reference for a web designer's library.
Return ONLY a JSON object with these keys:
{
  "category": one of [nature, architecture, web, ui, branding, people, motion, social],
  "subcategory": a short slug describing the specific kind,
  "tags": [5-10 lowercase keywords],
  "visual_style": "one word (editorial, minimal, bold, glassmorphism, dark, etc.)",
  "dominant_colors": [up to 5 hex colours, most prominent first],
  "use_cases": [2-4 short strings on where this design would be useful],
  ${type === 'video' ? '"motion_characteristics": "short description of movement/pacing",' : ''}
  "confidence": 0.0-1.0,
  "needs_review": boolean
}
Be conservative: if unsure, lower confidence and set needs_review true.`;
}

function parseModelJson(s: string) {
  const start = s.indexOf('{');
  const end = s.lastIndexOf('}');
  if (start === -1 || end === -1) return { category: null, needs_review: true, confidence: 0 };
  try {
    const o = JSON.parse(s.slice(start, end + 1));
    o.needs_review = o.confidence !== undefined && o.confidence < 0.6 ? true : o.needs_review ?? false;
    return o;
  } catch {
    return { category: null, needs_review: true, confidence: 0, raw: s };
  }
}

function json(obj: any, status = 200) {
  return new Response(JSON.stringify(obj), { status, headers: { ...CORS, 'content-type': 'application/json' } });
}
