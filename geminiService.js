// Shared Google Gemini Vision/Text Helper with Model Fallback & Search Grounding
const axios = require('axios');

const { HarmCategory, HarmBlockThreshold } = require('@google/genai');

const GEMINI_CANDIDATE_MODELS = [
  'gemini-flash-latest',
  'gemini-3-flash-preview',
  'gemini-3.1-flash-lite'
];

const STRICT_SAFETY_SETTINGS = [
  { category: HarmCategory.HARM_CATEGORY_SEXUALLY_EXPLICIT, threshold: HarmBlockThreshold.BLOCK_MEDIUM_AND_ABOVE },
  { category: HarmCategory.HARM_CATEGORY_DANGEROUS_CONTENT, threshold: HarmBlockThreshold.BLOCK_MEDIUM_AND_ABOVE },
  { category: HarmCategory.HARM_CATEGORY_HARASSMENT, threshold: HarmBlockThreshold.BLOCK_MEDIUM_AND_ABOVE },
  { category: HarmCategory.HARM_CATEGORY_HATE_SPEECH, threshold: HarmBlockThreshold.BLOCK_MEDIUM_AND_ABOVE }
];

const SAFETY_FINISH_REASONS = new Set([
  'SAFETY',
  'PROHIBITED_CONTENT',
  'BLOCKLIST',
  'IMAGE_SAFETY',
  'SPII',
  'SEXUALLY_EXPLICIT',
  'DANGEROUS_CONTENT'
]);

function isSafetyBlockResponse(res) {
  if (!res) return false;
  const blockReason = res.promptFeedback && res.promptFeedback.blockReason
    ? String(res.promptFeedback.blockReason).toUpperCase()
    : '';
  if (blockReason && blockReason !== 'BLOCK_REASON_UNSPECIFIED') {
    return true;
  }
  const candidates = Array.isArray(res.candidates) ? res.candidates : [];
  return candidates.some(c => {
    const reason = c && c.finishReason ? String(c.finishReason).toUpperCase() : '';
    return SAFETY_FINISH_REASONS.has(reason);
  });
}

function isSafetyBlockError(err) {
  if (!err) return false;
  if (err.isSafetyBlocked) return true;
  const msg = String(err.message || err).toUpperCase();
  return /(SAFETY|PROHIBITED_CONTENT|IMAGE_SAFETY|SEXUALLY_EXPLICIT|HARM_CATEGORY|BLOCKED DUE TO)/.test(msg);
}

function createSafetyBlockedError() {
  const err = new Error('Response blocked by safety policy');
  err.isSafetyBlocked = true;
  return err;
}

async function generateGeminiWithFallback({ aiClient, contents, allowSearch = true, strictSafety = false }) {
  if (!aiClient || !process.env.GEMINI_API_KEY) {
    throw new Error('GEMINI_API_KEY is not configured');
  }

  let lastError = null;
  for (const modelName of GEMINI_CANDIDATE_MODELS) {
    if (allowSearch) {
      try {
        const searchConfig = { tools: [{ googleSearch: {} }] };
        if (strictSafety) searchConfig.safetySettings = STRICT_SAFETY_SETTINGS;
        const resWithSearch = await aiClient.models.generateContent({
          model: modelName,
          contents,
          config: searchConfig
        });
        if (isSafetyBlockResponse(resWithSearch)) {
          throw createSafetyBlockedError();
        }
        if (resWithSearch && resWithSearch.text) {
          return { text: resWithSearch.text.trim(), model: modelName, groundedWithSearch: true };
        }
      } catch (searchErr) {
        if (isSafetyBlockError(searchErr)) {
          searchErr.isSafetyBlocked = true;
          throw searchErr;
        }
        lastError = searchErr;
      }
    }

    try {
      const plainParams = {
        model: modelName,
        contents
      };
      if (strictSafety) {
        plainParams.config = { safetySettings: STRICT_SAFETY_SETTINGS };
      }
      const resPlain = await aiClient.models.generateContent(plainParams);
      if (isSafetyBlockResponse(resPlain)) {
        throw createSafetyBlockedError();
      }
      if (resPlain && resPlain.text) {
        return { text: resPlain.text.trim(), model: modelName, groundedWithSearch: false };
      }
    } catch (plainErr) {
      if (isSafetyBlockError(plainErr)) {
        plainErr.isSafetyBlocked = true;
        throw plainErr;
      }
      lastError = plainErr;
    }
  }

  throw lastError || new Error('All Gemini models failed');
}

async function searchWebSummary(topic, isEn = false) {
  const cleanTopic = String(topic || '').trim();
  if (!cleanTopic || cleanTopic.length < 2) return '';

  const langCode = isEn ? 'en' : 'th';
  try {
    const wikiSearchUrl = `https://${langCode}.wikipedia.org/w/api.php`;
    const searchRes = await axios.get(wikiSearchUrl, {
      params: {
        action: 'query',
        list: 'search',
        srsearch: cleanTopic,
        srlimit: 1,
        format: 'json'
      },
      timeout: 3000
    });
    const topTitle = searchRes.data && searchRes.data.query && searchRes.data.query.search && searchRes.data.query.search[0]
      ? searchRes.data.query.search[0].title
      : '';
    if (topTitle) {
      const sumRes = await axios.get(
        `https://${langCode}.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(topTitle)}`,
        { timeout: 3000 }
      );
      if (sumRes.data && sumRes.data.extract) {
        return `${sumRes.data.title}: ${String(sumRes.data.extract).slice(0, 320)}`;
      }
    }
  } catch (err) {
    // Silent fallback if Wikipedia unavailable
  }
  return '';
}

module.exports = {
  GEMINI_CANDIDATE_MODELS,
  generateGeminiWithFallback,
  searchWebSummary
};
