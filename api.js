/**
 * AI Provider Adapter: Gemini API (free tier) + OpenAI-compatible (Groq / OpenRouter / Ollama)
 */

export function isApiConfigured(apiConfig) {
  if (!apiConfig || apiConfig.provider === 'manual') return false;
  if (apiConfig.provider === 'gemini') {
    return Boolean(apiConfig.geminiKey && apiConfig.geminiKey.trim().length > 10);
  }
  if (apiConfig.provider === 'openai') {
    return Boolean(apiConfig.openaiBaseUrl && apiConfig.openaiModel);
  }
  return false;
}

export async function generateText(apiConfig, { systemPrompt, userPrompt, temperature = 0.85, jsonMode = false }) {
  if (!isApiConfigured(apiConfig)) {
    throw new Error('API-ключ не настроен. Откройте «API / Режим промтов» сверху или скопируйте готовый промт вручную.');
  }

  if (apiConfig.provider === 'gemini') {
    return callGemini(apiConfig, { systemPrompt, userPrompt, temperature, jsonMode });
  }
  if (apiConfig.provider === 'openai') {
    return callOpenAICompat(apiConfig, { systemPrompt, userPrompt, temperature, jsonMode });
  }
  throw new Error('Неизвестный провайдер API.');
}

async function callGemini(apiConfig, { systemPrompt, userPrompt, temperature, jsonMode }) {
  const model = (apiConfig.geminiModel || 'gemini-2.5-flash').trim();
  const key = apiConfig.geminiKey.trim();
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(key)}`;

  const body = {
    contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
    generationConfig: {
      temperature,
      maxOutputTokens: 4096,
    },
  };

  if (systemPrompt) {
    body.systemInstruction = { parts: [{ text: systemPrompt }] };
  }
  if (jsonMode) {
    body.generationConfig.responseMimeType = 'application/json';
  }

  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch (err) {
    throw new Error(`Сетевая ошибка при обращении к Gemini API: ${err.message}`);
  }

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = data?.error?.message || `HTTP ${res.status}`;
    if (res.status === 400 || res.status === 403) {
      throw new Error(`Ошибка ключа/доступа Gemini: ${msg}`);
    }
    if (res.status === 429) {
      throw new Error(`Лимит запросов Gemini исчерпан (подождите минуту или смените модель): ${msg}`);
    }
    throw new Error(`Ошибка Gemini API: ${msg}`);
  }

  const text = data?.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('').trim();
  if (!text) {
    const reason = data?.candidates?.[0]?.finishReason || 'пустой ответ';
    throw new Error(`Gemini вернул пустой ответ (${reason}). Попробуйте смягчить жёсткость или изменить формулировку.`);
  }
  return text;
}

async function callOpenAICompat(apiConfig, { systemPrompt, userPrompt, temperature, jsonMode }) {
  const baseUrl = apiConfig.openaiBaseUrl.trim().replace(/\/+$/, '');
  const url = `${baseUrl}/chat/completions`;
  const headers = { 'Content-Type': 'application/json' };
  if (apiConfig.openaiKey && apiConfig.openaiKey.trim()) {
    headers.Authorization = `Bearer ${apiConfig.openaiKey.trim()}`;
  }

  const messages = [];
  if (systemPrompt) messages.push({ role: 'system', content: systemPrompt });
  messages.push({ role: 'user', content: userPrompt });

  const body = {
    model: apiConfig.openaiModel.trim(),
    messages,
    temperature,
  };
  if (jsonMode) {
    body.response_format = { type: 'json_object' };
  }

  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    });
  } catch (err) {
    throw new Error(`Сетевая ошибка при обращении к API (${baseUrl}): ${err.message}`);
  }

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = data?.error?.message || `HTTP ${res.status}`;
    throw new Error(`Ошибка API: ${msg}`);
  }

  const text = data?.choices?.[0]?.message?.content?.trim();
  if (!text) {
    throw new Error('Модель вернула пустой ответ.');
  }
  return text;
}

export function extractJson(raw) {
  if (!raw) throw new Error('Пустой JSON-ответ.');
  const cleaned = raw
    .trim()
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  try {
    return JSON.parse(cleaned);
  } catch {
    // Fallback: grab first [...] or {...} block
    const arrStart = cleaned.indexOf('[');
    const objStart = cleaned.indexOf('{');
    let start = -1;
    let end = -1;
    if (arrStart !== -1 && (objStart === -1 || arrStart < objStart)) {
      start = arrStart;
      end = cleaned.lastIndexOf(']');
    } else if (objStart !== -1) {
      start = objStart;
      end = cleaned.lastIndexOf('}');
    }
    if (start !== -1 && end > start) {
      return JSON.parse(cleaned.slice(start, end + 1));
    }
    throw new Error('Не удалось разобрать JSON из ответа модели.');
  }
}
