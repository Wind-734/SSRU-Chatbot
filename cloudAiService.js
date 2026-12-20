// Public Cloud AI Provider Integration (Groq & OpenRouter OpenAI-Compatible APIs)
const axios = require('axios');

const DEFAULT_GROQ_MODEL = 'llama-3.3-70b-versatile';
const DEFAULT_OPENROUTER_MODEL = 'meta-llama/llama-3.3-70b-instruct:free';

function getAvailableCloudEngines() {
  const hasGemini = Boolean((process.env.GEMINI_API_KEY || '').trim());
  const hasGroq = Boolean((process.env.GROQ_API_KEY || '').trim());
  const hasOpenRouter = Boolean((process.env.OPENROUTER_API_KEY || '').trim());

  const groqModel = (process.env.GROQ_MODEL || DEFAULT_GROQ_MODEL).trim();
  const openrouterModel = (process.env.OPENROUTER_MODEL || DEFAULT_OPENROUTER_MODEL).trim();

  const models = [];
  if (hasGroq) {
    models.push({
      id: `groq:${groqModel}`,
      provider: 'groq',
      model: groqModel,
      label: `Groq (${groqModel})`,
      badgeTh: 'คลาวด์ · ตอบไวมาก',
      badgeEn: 'Cloud · Ultra Fast',
      descTh: 'ทำงานบนคลาวด์สาธารณะ (Groq) ทุกคนใช้งานได้โดยไม่ต้องติดตั้ง Ollama ตอบคำถามและสรุปข้อความได้รวดเร็ว',
      descEn: 'Public cloud AI powered by Groq — works for all visitors with ultra-fast responses.'
    });
  }
  if (hasOpenRouter) {
    models.push({
      id: `openrouter:${openrouterModel}`,
      provider: 'openrouter',
      model: openrouterModel,
      label: `OpenRouter (${openrouterModel.split('/').pop()})`,
      badgeTh: 'คลาวด์ · สาธารณะ',
      badgeEn: 'Cloud · Public',
      descTh: 'ทำงานบนคลาวด์สาธารณะผ่าน OpenRouter รองรับภาษาไทย/อังกฤษและใช้งานได้จากทุกอุปกรณ์',
      descEn: 'Public cloud AI via OpenRouter — works from any browser without local setup.'
    });
  }

  return {
    gemini: hasGemini,
    groq: hasGroq,
    openrouter: hasOpenRouter,
    anyConfigured: hasGemini || hasGroq || hasOpenRouter,
    groqModel,
    openrouterModel,
    models
  };
}

function isCloudVisionModel(modelName) {
  const lower = String(modelName || '').toLowerCase();
  return /(vision|vl|llama-4-scout|llama-4-maverick|gemma-3|gemini|gpt-4o|claude-3)/.test(lower);
}

async function chatWithCloudProvider({ provider, model, message, systemInstruction, history = [], imageDataUrl = '' }) {
  const isGroq = provider === 'groq';
  const apiKey = isGroq
    ? (process.env.GROQ_API_KEY || '').trim()
    : (process.env.OPENROUTER_API_KEY || '').trim();

  if (!apiKey) {
    throw new Error(`ยังไม่ได้ตั้งค่า ${isGroq ? 'GROQ_API_KEY' : 'OPENROUTER_API_KEY'} ในไฟล์ .env`);
  }

  const endpoint = isGroq
    ? 'https://api.groq.com/openai/v1/chat/completions'
    : 'https://openrouter.ai/api/v1/chat/completions';

  const targetModel = String(
    model || (isGroq ? (process.env.GROQ_MODEL || DEFAULT_GROQ_MODEL) : (process.env.OPENROUTER_MODEL || DEFAULT_OPENROUTER_MODEL))
  ).trim();

  const messages = [];
  if (systemInstruction) {
    messages.push({ role: 'system', content: systemInstruction });
  }

  if (Array.isArray(history)) {
    history.slice(-6).forEach(h => {
      if (h && h.text) {
        messages.push({
          role: h.sender === 'bot' ? 'assistant' : 'user',
          content: String(h.text).slice(0, 1500)
        });
      }
    });
  }

  if (imageDataUrl && isCloudVisionModel(targetModel)) {
    messages.push({
      role: 'user',
      content: [
        { type: 'text', text: String(message || '') },
        { type: 'image_url', image_url: { url: imageDataUrl } }
      ]
    });
  } else {
    messages.push({ role: 'user', content: String(message || '') });
  }

  const headers = {
    Authorization: `Bearer ${apiKey}`,
    'Content-Type': 'application/json'
  };
  if (!isGroq) {
    headers['HTTP-Referer'] = process.env.APP_URL || 'http://localhost:3000';
    headers['X-Title'] = 'SSRU Chatbot';
  }

  const res = await axios.post(
    endpoint,
    {
      model: targetModel,
      messages,
      temperature: 0.25
    },
    { headers, timeout: 45000 }
  );

  const choice = res.data && Array.isArray(res.data.choices) ? res.data.choices[0] : null;
  const replyText = choice && choice.message && choice.message.content
    ? String(choice.message.content).trim()
    : '';

  if (!replyText) {
    throw new Error(`${provider} ไม่ได้ส่งคำตอบกลับมา`);
  }

  return {
    reply: replyText,
    provider,
    model: targetModel
  };
}

module.exports = {
  getAvailableCloudEngines,
  isCloudVisionModel,
  chatWithCloudProvider
};
