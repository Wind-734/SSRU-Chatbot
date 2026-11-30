// Image OCR & Multimodal Summarizer (Gemini Vision + Ollama Vision/LLM + Local Tesseract.js OCR Fallback)
const { createWorker } = require('tesseract.js');
const { retrieveRAGContext } = require('./ragKnowledge');
const { isOllamaVisionModel, chatWithOllama } = require('./ollamaService');

let ocrWorkerPromise = null;
let ocrWorkerLangs = 'tha+eng';

function parseImageDataUrl(imageDataUrl) {
  if (!imageDataUrl || typeof imageDataUrl !== 'string') return null;
  const match = imageDataUrl.trim().match(/^data:(image\/(?:png|jpeg|jpg|webp|gif|bmp));base64,([A-Za-z0-9+/=]+)$/i);
  if (!match) return null;
  const mimeType = match[1].toLowerCase() === 'image/jpg' ? 'image/jpeg' : match[1].toLowerCase();
  const base64 = match[2];
  const buffer = Buffer.from(base64, 'base64');
  return { mimeType, base64, buffer };
}

async function getOcrWorker() {
  if (!ocrWorkerPromise) {
    ocrWorkerPromise = (async () => {
      try {
        ocrWorkerLangs = 'tha+eng';
        return await createWorker(['tha', 'eng']);
      } catch (err) {
        console.warn('⚠️ Thai+Eng OCR init fallback to English only:', err.message);
        ocrWorkerLangs = 'eng';
        return await createWorker('eng');
      }
    })();
  }
  return ocrWorkerPromise;
}

function classifyAndSummarizeText(rawText, question, isEn) {
  const cleanText = String(rawText || '')
    .replace(/\r/g, '')
    .split('\n')
    .map(l => l.trim())
    .filter(l => l.length > 1)
    .join('\n');

  if (!cleanText) {
    return isEn
      ? `🖼️ **Image Analysis Result**\n\n• **Summary:** No readable text was detected in this image by local OCR.\n• **Tip:** If this is a photo without text (or handwriting), configure \`GEMINI_API_KEY\` in \`.env\` to enable full AI visual recognition.`
      : `🖼️ **ผลการอ่านและสรุปภาพ**\n\n• **สรุป:** ระบบ OCR ไม่พบข้อความที่อ่านได้ชัดเจนในภาพนี้\n• **คำแนะนำ:** หากเป็นภาพถ่ายทั่วไป ภาพลายมือ หรือข้อความไม่ชัด สามารถตั้งค่า \`GEMINI_API_KEY\` ในไฟล์ \`.env\` เพื่อเปิดใช้ AI Vision อ่านและอธิบายภาพได้เต็มรูปแบบค่ะ`;
  }

  const lower = cleanText.toLowerCase();
  const lines = cleanText.split('\n');

  // Detect document type
  let docTypeTh = 'เอกสาร / ข้อความทั่วไป';
  let docTypeEn = 'General Document / Text Image';
  let hintTh = '';
  let hintEn = '';

  if (/(invoice|promptpay|ชำระเงิน|ค่าเทอม|ค่าธรรมเนียม|โอนเงิน|จำนวนเงิน|ยอดชำระ|บาท|thb|scb|kbank|bangkok bank|krungthai)/.test(lower)) {
    docTypeTh = 'เอกสารการชำระเงิน / ใบแจ้งยอดค่าเทอม / สลิปโอนเงิน';
    docTypeEn = 'Payment Document / Tuition Invoice / Transfer Slip';
    hintTh = 'สามารถตรวจสอบใบแจ้งชำระเงินจริงหรือสถานะการชำระได้ที่ reg.ssru.ac.th ค่ะ';
    hintEn = 'You can verify your official invoice and payment status at reg.ssru.ac.th.';
  } else if (/(ตารางเรียน|ตารางสอบ|ห้องเรียน|รหัสวิชา|หน่วยกิต|section|sec\.|timetable|schedule|exam|midterm|final)/.test(lower)) {
    docTypeTh = 'ตารางเรียน / ตารางสอบ / ข้อมูลรายวิชา';
    docTypeEn = 'Class Schedule / Exam Timetable / Course Info';
    hintTh = 'กรุณาตรวจสอบวัน เวลา และอาคารเรียนให้ตรงกับระบบ e-Regis อีกครั้งค่ะ';
    hintEn = 'Please double-check dates, times, and room numbers in e-Regis.';
  } else if (/(ลงทะเบียน|เพิ่มถอน|ปฏิทิน|ประกาศ|ภาคเรียน|reg\.ssru|registration|enroll|add\/drop|calendar)/.test(lower)) {
    docTypeTh = 'ประกาศ / กำหนดการลงทะเบียนเรียน';
    docTypeEn = 'Course Registration Announcement / Schedule';
    hintTh = 'ติดตามประกาศฉบับเต็มได้ที่เว็บไซต์ฝ่ายทะเบียนและประมวลผล reg.ssru.ac.th ค่ะ';
    hintEn = 'Check full official details at reg.ssru.ac.th.';
  } else if (/(เกรด|gpa|gpax|transcript|ผลการเรียน|ใบรับรอง|คำร้อง|grade|certificate)/.test(lower)) {
    docTypeTh = 'เอกสารผลการเรียน / คำร้อง / ใบรับรอง';
    docTypeEn = 'Academic Record / Grade Report / Official Request';
    hintTh = 'สามารถขอเอกสารทางการศึกษาออนไลน์หรือยื่นคำร้องได้ที่ reg.ssru.ac.th ค่ะ';
    hintEn = 'Official academic documents can be requested via reg.ssru.ac.th.';
  } else if (/(function |const |let |import |require\(|console\.|http|error:|exception)/.test(lower)) {
    docTypeTh = 'ภาพหน้าจอโค้ดโปรแกรม / ข้อความระบบ (Log/Error)';
    docTypeEn = 'Source Code Screenshot / System Log';
  }

  // Extract highlights (dates, amounts, URLs, top lines)
  const highlights = [];
  const moneyMatches = cleanText.match(/(?:฿|THB)?\s?\d{1,3}(?:,\d{3})*(?:\.\d{2})?\s*(?:บาท|THB)/gi);
  if (moneyMatches && moneyMatches.length > 0) {
    highlights.push((isEn ? 'Amounts: ' : 'ยอดเงินที่พบ: ') + Array.from(new Set(moneyMatches)).slice(0, 3).join(', '));
  }
  const dateMatches = cleanText.match(/\d{1,2}\s*(?:\/|-|\s)\s*(?:\d{1,2}|ม\.ค\.|ก\.พ\.|มี\.ค\.|เม\.ย\.|พ\.ค\.|มิ\.ย\.|ก\.ค\.|ส\.ค\.|ก\.ย\.|ต\.ค\.|พ\.ย\.|ธ\.ค\.|Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[\w\s\/\.\-\d]{0,10}/gi);
  if (dateMatches && dateMatches.length > 0) {
    highlights.push((isEn ? 'Dates: ' : 'วันที่/ตัวเลขสำคัญ: ') + Array.from(new Set(dateMatches.map(s => s.trim()))).slice(0, 3).join(', '));
  }

  const keyLines = lines.slice(0, 4).join(' | ');
  const ragMatches = retrieveRAGContext(cleanText, 1);
  const ragNote = (ragMatches.length > 0 && ragMatches[0].score > 0)
    ? (isEn
      ? `Related SSRU Guide: ${ragMatches[0].titleEn || ragMatches[0].title} (${ragMatches[0].source})`
      : `คู่มือที่เกี่ยวข้อง: ${ragMatches[0].title} (${ragMatches[0].source})`)
    : '';

  const clippedOcr = cleanText.length > 900 ? cleanText.slice(0, 900) + '\n...' : cleanText;

  if (isEn) {
    return `🖼️ **Image Analysis & Summary**\n\n` +
      `• **What this image is:** ${docTypeEn}\n` +
      `• **Key Summary:** ${keyLines}${highlights.length ? `\n• **Detected Details:** ${highlights.join(' • ')}` : ''}` +
      `${hintEn ? `\n• **Note:** ${hintEn}` : ''}` +
      `${ragNote ? `\n• **${ragNote}**` : ''}` +
      `\n\n📄 **Extracted Text (OCR - ${ocrWorkerLangs}):**\n${clippedOcr}`;
  }

  return `🖼️ **ผลการอ่านและสรุปภาพ**\n\n` +
    `• **ภาพนี้คืออะไร:** ${docTypeTh}\n` +
    `• **สรุปใจความสำคัญ:** ${keyLines}${highlights.length ? `\n• **ข้อมูลสำคัญที่พบ:** ${highlights.join(' • ')}` : ''}` +
    `${hintTh ? `\n• **คำแนะนำ:** ${hintTh}` : ''}` +
    `${ragNote ? `\n• **${ragNote}**` : ''}` +
    `\n\n📄 **ข้อความที่อ่านได้จากภาพ (OCR):**\n${clippedOcr}`;
}

async function analyzeImageAndSummarize({ imageDataUrl, question, language, aiClient, provider, ollamaModel }) {
  const parsed = parseImageDataUrl(imageDataUrl);
  if (!parsed) {
    return {
      ok: false,
      status: 400,
      error: language === 'en' ? 'Invalid image format. Please upload PNG, JPG, or WEBP.' : 'รูปแบบรูปภาพไม่ถูกต้อง กรุณาอัปโหลดไฟล์ PNG, JPG หรือ WEBP'
    };
  }

  if (parsed.buffer.length > 4 * 1024 * 1024) {
    return {
      ok: false,
      status: 400,
      error: language === 'en' ? 'Image size exceeds 4MB limit.' : 'ขนาดรูปภาพเกิน 4MB กรุณาย่อขนาดภาพก่อนส่ง'
    };
  }

  const isEn = language === 'en';
  const cleanQuestion = String(question || '').trim();

  // 0. If user selected Ollama + Vision model, analyze image directly with Ollama
  if (provider === 'ollama' && ollamaModel && isOllamaVisionModel(ollamaModel)) {
    try {
      const visionPrompt = isEn
        ? `Describe what this image is, extract all visible text, and answer: "${cleanQuestion || 'Summarize this image'}". Reply in English.`
        : `กรุณาวิเคราะห์รูปภาพนี้: 1) สรุปว่าภาพนี้คืออะไร 2) อ่านข้อความสำคัญที่ปรากฏในภาพ 3) ${cleanQuestion || 'สรุปใจความสำคัญ'} ตอบเป็นภาษาไทยและขึ้นต้นด้วย "🖼️ **ผลการอ่านและสรุปภาพ**"`;
      const result = await chatWithOllama({
        model: ollamaModel,
        message: visionPrompt,
        images: [parsed.base64]
      });
      return {
        ok: true,
        reply: result.reply,
        source: 'ollama_vision',
        model: result.model
      };
    } catch (err) {
      console.warn(`Ollama Vision (${ollamaModel}) notice:`, err.message);
    }
  }

  // 1. Try Gemini Vision when GEMINI_API_KEY is available
  if (aiClient && process.env.GEMINI_API_KEY) {
    const promptText = isEn
      ? `You are SSRU Chatbot. Look at the attached image carefully.
1. State clearly what this image is (Summary).
2. Read and transcribe the important text visible in the image (OCR).
3. Answer the user's question if provided: "${cleanQuestion || 'Summarize what this image is and read its text'}".
Reply concisely in English.`
      : `คุณคือ SSRU Chatbot กรุณาวิเคราะห์รูปภาพที่แนบมานี้อย่างละเอียด:
1. **ภาพนี้คืออะไร (สรุป):** อธิบายสั้นๆ ชัดเจนว่าเป็นเอกสาร ภาพถ่าย หรือข้อมูลเกี่ยวกับเรื่องใด
2. **ข้อความที่อ่านได้จากภาพ:** ถอดข้อความสำคัญที่ปรากฏในภาพให้ครบถ้วน
3. **คำตอบ/คำแนะนำเพิ่มเติม:** ${cleanQuestion ? `ตอบคำถามของผู้ใช้: "${cleanQuestion}"` : 'สรุปสิ่งที่ควรดำเนินการต่อ (หากเป็นเอกสารของมหาวิทยาลัย)'}
ตอบเป็นภาษาไทยที่อ่านง่าย สุภาพ และขึ้นต้นด้วย "🖼️ **ผลการอ่านและสรุปภาพ**"`;

    const visionModels = ['gemini-2.5-flash', 'gemini-2.0-flash'];
    for (const modelName of visionModels) {
      try {
        const response = await aiClient.models.generateContent({
          model: modelName,
          contents: [
            {
              role: 'user',
              parts: [
                { text: promptText },
                { inlineData: { mimeType: parsed.mimeType, data: parsed.base64 } }
              ]
            }
          ]
        });
        if (response && response.text) {
          return {
            ok: true,
            reply: response.text.trim(),
            source: 'gemini_vision_ocr'
          };
        }
      } catch (err) {
        console.warn(`Gemini Vision (${modelName}) notice:`, err.message);
      }
    }
  }

  // 2. Local OCR Fallback using Tesseract.js
  try {
    const worker = await getOcrWorker();
    const result = await worker.recognize(parsed.buffer);
    const extractedText = (result && result.data && result.data.text) ? result.data.text : '';

    // If user selected a text-only Ollama model, ask Ollama to summarize the OCR text
    if (provider === 'ollama' && ollamaModel && extractedText.trim()) {
      try {
        const sumPrompt = isEn
          ? `Here is text extracted via OCR from an image:\n---\n${extractedText.trim()}\n---\nUser request: "${cleanQuestion || 'Summarize what this image is'}"\nState what document/image this is and summarize it clearly in English.`
          : `นี่คือข้อความที่อ่านได้จากรูปภาพ (OCR):\n---\n${extractedText.trim()}\n---\nคำถามผู้ใช้: "${cleanQuestion || 'สรุปว่าภาพนี้คืออะไร'}"\nกรุณาสรุปว่าภาพนี้คืออะไร อธิบายสาระสำคัญ และแนบข้อความสำคัญที่อ่านได้เป็นภาษาไทย โดยขึ้นต้นด้วย "🖼️ **ผลการอ่านและสรุปภาพ**"`;
        const ollamaSummary = await chatWithOllama({ model: ollamaModel, message: sumPrompt });
        return {
          ok: true,
          reply: ollamaSummary.reply,
          extractedText: extractedText.trim(),
          source: 'ollama_ocr_summary',
          model: ollamaSummary.model
        };
      } catch (err) {
        console.warn(`Ollama OCR summary (${ollamaModel}) fallback:`, err.message);
      }
    }

    const reply = classifyAndSummarizeText(extractedText, cleanQuestion, isEn);

    return {
      ok: true,
      reply,
      extractedText: extractedText.trim(),
      source: 'local_tesseract_ocr'
    };
  } catch (ocrErr) {
    console.error('Local OCR Error:', ocrErr.message);
    return {
      ok: true,
      reply: isEn
        ? '🖼️ Unable to extract text from this image locally right now. Please try a clearer image or configure GEMINI_API_KEY in .env.'
        : '🖼️ ขออภัย ขณะนี้ไม่สามารถอ่านข้อความจากภาพในโหมดออฟไลน์ได้ กรุณาลองภาพที่ชัดขึ้นหรือตั้งค่า `GEMINI_API_KEY` ในไฟล์ `.env` เพื่อใช้ระบบอ่านภาพอัจฉริยะค่ะ',
      source: 'ocr_error_fallback'
    };
  }
}

module.exports = {
  parseImageDataUrl,
  classifyAndSummarizeText,
  analyzeImageAndSummarize
};
