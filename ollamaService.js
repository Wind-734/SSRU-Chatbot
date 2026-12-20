// Ollama Local AI Integration (Model Discovery & Chat/Vision Inference)
const axios = require('axios');

function getOllamaBaseUrl() {
  const raw = (process.env.OLLAMA_BASE_URL || 'http://localhost:11434').trim();
  return raw.replace(/\/+$/, '');
}

function isOllamaVisionModel(modelName) {
  const lower = String(modelName || '').toLowerCase();
  return /(llava|vision|minicpm-v|qwen2\.5vl|qwen2-vl|gemma3|bakllava|moondream|llama3\.2-vision)/.test(lower);
}

function formatBytes(bytes) {
  if (!bytes || typeof bytes !== 'number') return '';
  const gb = bytes / (1024 * 1024 * 1024);
  if (gb >= 1) return `${gb.toFixed(1)} GB`;
  const mb = bytes / (1024 * 1024);
  return `${Math.round(mb)} MB`;
}

async function listOllamaModels() {
  const baseUrl = getOllamaBaseUrl();
  try {
    const res = await axios.get(`${baseUrl}/api/tags`, { timeout: 3000 });
    const rawModels = (res.data && Array.isArray(res.data.models)) ? res.data.models : [];
    const models = rawModels.map(m => ({
      name: m.name || m.model,
      sizeLabel: formatBytes(m.size),
      family: (m.details && m.details.family) || '',
      parameterSize: (m.details && m.details.parameter_size) || '',
      isVision: isOllamaVisionModel(m.name || m.model)
    }));

    return {
      online: true,
      baseUrl,
      defaultModel: (process.env.OLLAMA_DEFAULT_MODEL || '').trim() || (models[0] ? models[0].name : ''),
      models
    };
  } catch (err) {
    return {
      online: false,
      baseUrl,
      defaultModel: (process.env.OLLAMA_DEFAULT_MODEL || '').trim(),
      models: [],
      error: err.code === 'ECONNREFUSED'
        ? `ไม่สามารถเชื่อมต่อ Ollama ที่ ${baseUrl} (กรุณาเปิดโปรแกรม Ollama)`
        : err.message
    };
  }
}

async function chatWithOllama({ model, message, systemInstruction, history = [], images = [] }) {
  const baseUrl = getOllamaBaseUrl();
  const targetModel = String(model || process.env.OLLAMA_DEFAULT_MODEL || '').trim();
  if (!targetModel) {
    throw new Error('กรุณาเลือกโมเดล Ollama ก่อนใช้งาน');
  }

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

  const userMsgObj = { role: 'user', content: String(message || '') };
  if (Array.isArray(images) && images.length > 0) {
    userMsgObj.images = images;
  }
  messages.push(userMsgObj);

  const res = await axios.post(
    `${baseUrl}/api/chat`,
    {
      model: targetModel,
      messages,
      stream: false,
      options: {
        temperature: 0.25
      }
    },
    { timeout: 180000 }
  );

  const replyText = res.data && res.data.message && res.data.message.content
    ? String(res.data.message.content).trim()
    : '';

  if (!replyText) {
    throw new Error('Ollama ไม่ได้ส่งคำตอบกลับมา');
  }

  return {
    reply: replyText,
    model: targetModel
  };
}

module.exports = {
  getOllamaBaseUrl,
  isOllamaVisionModel,
  listOllamaModels,
  chatWithOllama
};
