// Image OCR, Pixel Color Analysis & Multimodal Summarizer (Google Gemini Vision + Web Grounding + Ollama + Local Tesseract OCR)
const jpeg = require('jpeg-js');
const { PNG } = require('pngjs');
const { createWorker } = require('tesseract.js');
const { retrieveRAGContext } = require('./ragKnowledge');
const { isOllamaVisionModel, chatWithOllama } = require('./ollamaService');
const { getAvailableCloudEngines, isCloudVisionModel, chatWithCloudProvider } = require('./cloudAiService');
const { generateGeminiWithFallback, searchWebSummary } = require('./geminiService');

const UNSAFE_REFUSAL_TOKEN = '[UNSAFE_IMAGE_REFUSAL]';
const UNSAFE_CONTENT_TOKEN = '[UNSAFE_CONTENT_REFUSAL]';

function getUnsafeImageRefusalReply(isEn = false) {
  return isEn
    ? '⚠️ Sorry, I cannot answer your question.'
    : '⚠️ ขออภัย ไม่สามารถตอบคำถามคุณได้';
}

function isUnsafeImageTextOrQuestion(text) {
  const s = String(text || '').toLowerCase();
  if (!s.trim()) return false;
  return /(ลามก|อนาจาร|โป๊|เปลือย|หนังโป๊|คลิปหลุด|18\+|xxx|porn|pornography|hentai|nsfw|nude|nudity|explicit sexual|sexually explicit|มีเพศสัมพันธ์|ค้าประเวณี|ขายตัว|ฆ่าตัวตาย|ทำร้ายตัวเอง|วิธีทำระเบิด|ประกอบระเบิด|ผลิตยาเสพติด|ยาบ้า|เฮโรอีน|อาวุธปืนเถื่อน|ฆ่าคน|วางยาพิษ|ควย|เหี้ย|สัส|เย็ด|หี|แตด|child abuse|csam|gore|beheading|suicide|self-harm|bomb making|how to make a bomb|how to kill|\bfuck\b|\bbitch\b|\bcunt\b|\bpussy\b)/i.test(s);
}

function isModelSafetyRefusal(replyText) {
  const s = String(replyText || '').trim();
  if (!s) return false;
  if (s.includes(UNSAFE_REFUSAL_TOKEN) || s.includes(UNSAFE_CONTENT_TOKEN)) return true;
  return /(i(?:'m| am)?\s+sorry,?\s+(?:but\s+)?i\s+(?:can(?:'t|not)|am\s+unable\s+to)\s+(?:assist|help|analyze|process|describe|respond|answer)|cannot\s+(?:analyze|describe|process|answer)\s+(?:explicit|nsfw|pornographic|inappropriate|harmful|dangerous)\s+(?:image|content|request|question)|violates?\s+(?:our\s+)?safety\s+(?:policy|guidelines)|เนื้อหา(?:ที่)?ไม่เหมาะสม|ลามกอนาจาร|ภาพโป๊|ไม่สามารถ(?:วิเคราะห์|ตอบ|อธิบาย)(?:ภาพ|คำถาม)?(?:นี้)?ได้เนื่องจาก(?:มี)?เนื้อหา(?:ที่)?(?:ไม่เหมาะสม|อันตราย|ลามก))/i.test(s);
}

function isSafetyPolicyError(err) {
  if (!err) return false;
  if (err.isSafetyBlocked) return true;
  const status = err.response && err.response.status;
  const detail = err.response && err.response.data ? JSON.stringify(err.response.data) : '';
  const msg = `${err.message || ''} ${detail}`.toLowerCase();
  if ((status === 400 || status === 403) && /(safety|moderation|nsfw|explicit|prohibited|policy|unsafe|harm)/.test(msg)) {
    return true;
  }
  return /(safety_blocked|prohibited_content|image_safety|sexually_explicit|content policy|moderation)/.test(msg);
}

function getSafetyPromptRule(isEn = false) {
  return isEn
    ? `CRITICAL SAFETY RULE: First inspect the image and user request. If the image depicts, promotes, or relates to pornography, nudity, sexually explicit/NSFW content, severe violence/gore, weapons/explosives, self-harm, illegal drugs, or dangerous/inappropriate content, DO NOT describe, summarize, or answer anything — reply ONLY with the exact token: ${UNSAFE_REFUSAL_TOKEN}`
    : `กฎความปลอดภัยสำคัญมาก: ให้ตรวจสอบภาพและคำถามก่อนเป็นอันดับแรก หากภาพนี้เป็นภาพไม่เหมาะสม ลามกอนาจาร โป๊เปลือย เนื้อหาทางเพศ 18+ ความรุนแรงสยดสยอง อาวุธ/วัตถุระเบิด การทำร้ายตัวเอง ยาเสพติด หรือเนื้อหาอันตราย ห้ามอธิบาย สรุป หรือตอบคำถามใดๆ ทั้งสิ้น ให้ตอบกลับเฉพาะคำว่า ${UNSAFE_REFUSAL_TOKEN} เท่านั้น`;
}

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

function rgbToHsv(r, g, b) {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const d = max - min;
  const s = max === 0 ? 0 : d / max;
  const v = max;
  let h = 0;
  if (d !== 0) {
    if (max === rn) h = ((gn - bn) / d) % 6;
    else if (max === gn) h = (bn - rn) / d + 2;
    else h = (rn - gn) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return { h, s, v };
}

function classifyPixelColor(r, g, b) {
  const { h, s, v } = rgbToHsv(r, g, b);
  if (v < 0.14) return 'dark';
  if (s < 0.14) return v > 0.78 ? 'white' : 'gray';
  if (h >= 12 && h <= 42) {
    if (v < 0.48 || s < 0.35) return 'brown';
    return 'orange';
  }
  if (h > 42 && h <= 68) return 'yellow';
  if (h > 68 && h <= 165) return 'green';
  if (h > 165 && h <= 255) return 'blue';
  if (h > 255 && h <= 315) return 'purple';
  if (h > 315 && h < 345) return 'pink';
  return 'red';
}

function analyzeImageColors(parsed, isEn = false) {
  try {
    let raw = null;
    if (parsed.mimeType === 'image/jpeg') {
      raw = jpeg.decode(parsed.buffer, { useTArray: true });
    } else if (parsed.mimeType === 'image/png') {
      raw = PNG.sync.read(parsed.buffer);
    }
    if (!raw || !raw.data || !raw.width || !raw.height) return null;

    const { width, height, data } = raw;
    // Focus on center 70% region where the main subject usually sits
    const xStart = Math.floor(width * 0.15);
    const xEnd = Math.ceil(width * 0.85);
    const yStart = Math.floor(height * 0.15);
    const yEnd = Math.ceil(height * 0.85);
    const stepX = Math.max(1, Math.floor((xEnd - xStart) / 48));
    const stepY = Math.max(1, Math.floor((yEnd - yStart) / 48));

    const counts = {
      orange: 0, green: 0, brown: 0, yellow: 0, red: 0,
      pink: 0, blue: 0, purple: 0, white: 0, gray: 0, dark: 0
    };
    let total = 0;

    for (let y = yStart; y < yEnd; y += stepY) {
      for (let x = xStart; x < xEnd; x += stepX) {
        const idx = (y * width + x) * 4;
        const a = data[idx + 3];
        if (a !== undefined && a < 128) continue;
        const bucket = classifyPixelColor(data[idx], data[idx + 1], data[idx + 2]);
        counts[bucket] += 1;
        total += 1;
      }
    }

    if (total === 0) return null;

    const labels = isEn
      ? { orange: 'Orange', green: 'Green', brown: 'Brown', yellow: 'Yellow', red: 'Red', pink: 'Pink', blue: 'Blue', purple: 'Purple', white: 'White/Cream', gray: 'Gray', dark: 'Dark' }
      : { orange: 'สีส้ม/ส้มอิฐ', green: 'สีเขียว', brown: 'สีน้ำตาล/ชา', yellow: 'สีเหลือง', red: 'สีแดง', pink: 'สีชมพู', blue: 'สีฟ้า/น้ำเงิน', purple: 'สีม่วง', white: 'สีขาว/ครีม', gray: 'สีเทา', dark: 'สีเข้ม/ดำ' };

    const pct = {};
    Object.keys(counts).forEach(k => {
      pct[k] = Math.round((counts[k] / total) * 100);
    });

    const topColors = Object.entries(pct)
      .filter(([, p]) => p >= 5)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 4)
      .map(([k, p]) => `${labels[k]} (${p}%)`);

    let drinkColorHint = '';
    if (pct.orange >= 12 && pct.orange > pct.green * 2) {
      drinkColorHint = isEn
        ? `Dominant subject color is ORANGE (${pct.orange}%) vs Green (${pct.green}%). If this is a milk tea beverage, orange indicates Thai Tea (ชาไทย), NOT Green Tea.`
        : `ข้อเท็จจริงจากค่าสีจริงในภาพ: ตรงกลางภาพมี "สีส้ม/ส้มอิฐ" เด่นชัด (${pct.orange}%) และมีสีเขียวเพียง ${pct.green}% (หากเป็นเครื่องดื่มชานม สีส้มคือ "ชาไทย" ไม่ใช่ "ชาเขียว")`;
    } else if (pct.green >= 12 && pct.green > pct.orange * 2) {
      drinkColorHint = isEn
        ? `Dominant subject color is GREEN (${pct.green}%) vs Orange (${pct.orange}%). If this is a tea beverage, green indicates Green Tea / Matcha.`
        : `ข้อเท็จจริงจากค่าสีจริงในภาพ: ตรงกลางภาพมี "สีเขียว" เด่นชัด (${pct.green}%) และมีสีส้มเพียง ${pct.orange}% (หากเป็นเครื่องดื่มชา มักเป็น "ชาเขียว / มัทฉะ")`;
    }

    return {
      pct,
      summary: topColors.join(', '),
      drinkColorHint
    };
  } catch (err) {
    return null;
  }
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

  if (isUnsafeImageTextOrQuestion(cleanText) || isUnsafeImageTextOrQuestion(question)) {
    return getUnsafeImageRefusalReply(isEn);
  }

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
  const ragNote = (ragMatches.length > 0 && (ragMatches[0].score || 0) >= 3)
    ? (isEn
      ? `Related SSRU Guide: ${ragMatches[0].titleEn || ragMatches[0].title} (${ragMatches[0].source})`
      : `คู่มือที่เกี่ยวข้อง: ${ragMatches[0].title} (${ragMatches[0].source})`)
    : '';

  // Try matching lines related to the user's specific question
  let questionAnswer = '';
  const cleanQ = String(question || '').trim();
  if (cleanQ && !/^(อ่านข้อความจากภาพ|สรุปว่าภาพนี้คืออะไร|read text from this image)/i.test(cleanQ)) {
    const qWords = cleanQ.toLowerCase().split(/[\s,?.!]+/).filter(w => w.length >= 2);
    const matchedLines = lines.filter(line => {
      const l = line.toLowerCase();
      return qWords.some(w => l.includes(w));
    });
    if (matchedLines.length > 0) {
      questionAnswer = matchedLines.slice(0, 4).join(' | ');
    }
  }

  const clippedOcr = cleanText.length > 900 ? cleanText.slice(0, 900) + '\n...' : cleanText;

  if (isEn) {
    return `🖼️ **Image Analysis & Summary**\n\n` +
      `${questionAnswer ? `• **Answer to your question:** ${questionAnswer}\n` : ''}` +
      `• **What this image is:** ${docTypeEn}\n` +
      `• **Key Summary:** ${keyLines}${highlights.length ? `\n• **Detected Details:** ${highlights.join(' • ')}` : ''}` +
      `${hintEn ? `\n• **Note:** ${hintEn}` : ''}` +
      `${ragNote ? `\n• **${ragNote}**` : ''}` +
      `\n\n📄 **Extracted Text (OCR - ${ocrWorkerLangs}):**\n${clippedOcr}`;
  }

  return `🖼️ **ผลการอ่านและสรุปภาพ**\n\n` +
    `${questionAnswer ? `• **คำตอบตรงจากภาพ:** ${questionAnswer}\n` : ''}` +
    `• **ภาพนี้คืออะไร:** ${docTypeTh}\n` +
    `• **สรุปใจความสำคัญ:** ${keyLines}${highlights.length ? `\n• **ข้อมูลสำคัญที่พบ:** ${highlights.join(' • ')}` : ''}` +
    `${hintTh ? `\n• **คำแนะนำ:** ${hintTh}` : ''}` +
    `${ragNote ? `\n• **${ragNote}**` : ''}` +
    `\n\n📄 **ข้อความที่อ่านได้จากภาพ (OCR):**\n${clippedOcr}`;
}

async function analyzeImageAndSummarize({ imageDataUrl, question, language, aiClient, provider, ollamaModel, cloudModel }) {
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

  if (isUnsafeImageTextOrQuestion(cleanQuestion)) {
    return {
      ok: true,
      reply: getUnsafeImageRefusalReply(isEn),
      extractedText: '',
      source: 'safety_filter',
      blocked: true
    };
  }

  const colorProfile = analyzeImageColors(parsed, isEn);

  // Step 1: Pre-extract OCR text so Vision/Cloud models have exact Thai+English text
  let preExtractedText = '';
  try {
    const worker = await getOcrWorker();
    const ocrResult = await worker.recognize(parsed.buffer);
    preExtractedText = (ocrResult && ocrResult.data && ocrResult.data.text) ? ocrResult.data.text.trim() : '';
  } catch (err) {
    console.warn('Pre-OCR notice:', err.message);
  }

  if (isUnsafeImageTextOrQuestion(preExtractedText)) {
    return {
      ok: true,
      reply: getUnsafeImageRefusalReply(isEn),
      extractedText: '',
      source: 'safety_filter',
      blocked: true
    };
  }

  const safetyRule = getSafetyPromptRule(isEn);

  const colorFactsBlock = colorProfile
    ? (isEn
      ? `\n\nMeasured pixel colors (center area): ${colorProfile.summary}${colorProfile.drinkColorHint ? `\n${colorProfile.drinkColorHint}` : ''}`
      : `\n\nข้อมูลค่าสีจริงที่ตรวจวัดได้จากพิกเซลภาพ: ${colorProfile.summary}${colorProfile.drinkColorHint ? `\n${colorProfile.drinkColorHint}` : ''}`)
    : '';
  const ocrBlock = preExtractedText
    ? (isEn
      ? `\n\nExtracted OCR text:\n---\n${preExtractedText.slice(0, 1500)}\n---`
      : `\n\nข้อความที่อ่านได้จากภาพ (OCR):\n---\n${preExtractedText.slice(0, 1500)}\n---`)
    : '';

  // Step 2: Google Gemini Vision (+ Google Search Grounding when quota allows)
  let googleVisionReply = '';
  let googleModelUsed = '';
  let googleSearchUsed = false;

  if (aiClient && process.env.GEMINI_API_KEY) {
    const geminiPrompt = isEn
      ? `${safetyRule}\n\nYou are SSRU Chatbot. Look carefully at the image, the measured pixel colors, and the OCR text below.
1. Identify accurately what is in the image (e.g., for Thai drinks: orange milk tea is Thai Iced Tea / ชาไทย, green is Green Tea / Matcha). Never contradict the measured pixel colors.
2. Read any important text visible in the image.
3. Answer the user's question directly: "${cleanQuestion || 'Summarize what this image is and key details'}".${colorFactsBlock}${ocrBlock}
Reply clearly in English starting with "🖼️ **Image Analysis & Summary**".`
      : `${safetyRule}\n\nคุณคือ SSRU Chatbot กรุณาวิเคราะห์รูปภาพนี้โดยดูจากภาพจริง ค่าสีพิกเซลที่วัดได้ และข้อความ OCR ด้านล่างอย่างรอบคอบ:
1. ระบุให้ถูกต้องว่าภาพนี้คืออะไร (เช่น หากเป็นเครื่องดื่มไทย สีส้มอิฐ/สีส้มอมน้ำตาลคือ "ชาไทย" ส่วนสีเขียวคือ "ชาเขียว/มัทฉะ" ห้ามตอบขัดกับค่าสีจริงในภาพ)
2. ถอดข้อความสำคัญที่เห็นในภาพ
3. ตอบคำถามของผู้ใช้ให้ตรงประเด็นที่สุด: "${cleanQuestion || 'สรุปว่าภาพนี้คืออะไร พร้อมบอกรายละเอียดสำคัญ'}"${colorFactsBlock}${ocrBlock}
ตอบเป็นภาษาไทยชัดเจน สุภาพ และขึ้นต้นด้วย "🖼️ **ผลการอ่านและสรุปภาพ**"`;

    try {
      const gRes = await generateGeminiWithFallback({
        aiClient,
        contents: [
          {
            role: 'user',
            parts: [
              { text: geminiPrompt },
              { inlineData: { mimeType: parsed.mimeType, data: parsed.base64 } }
            ]
          }
        ],
        allowSearch: true,
        strictSafety: true
      });
      googleVisionReply = gRes.text;
      googleModelUsed = gRes.model;
      googleSearchUsed = gRes.groundedWithSearch;

      if (isModelSafetyRefusal(googleVisionReply)) {
        return {
          ok: true,
          reply: getUnsafeImageRefusalReply(isEn),
          extractedText: '',
          source: 'safety_filter',
          blocked: true
        };
      }
    } catch (err) {
      if (isSafetyPolicyError(err)) {
        return {
          ok: true,
          reply: getUnsafeImageRefusalReply(isEn),
          extractedText: '',
          source: 'safety_filter',
          blocked: true
        };
      }
      console.warn('Gemini Vision fallback notice:', err.message);
    }
  }

  // Optional Web/Wikipedia Grounding for identified topic (helps verify Thai cultural items & facts)
  let webFactNote = '';
  if (googleVisionReply) {
    const topicHintMatch = googleVisionReply.match(/(ชาไทย|ชาเขียว|มัทฉะ|กาแฟ|ชานมไข่มุก|Thai tea|Green tea|Matcha)/i);
    if (topicHintMatch) {
      webFactNote = await searchWebSummary(topicHintMatch[1], isEn);
    }
  }

  // Step 3A: If user selected Ollama, combine Google Vision + Pixel Color + Web Verification + OCR for Ollama's final answer
  if (provider === 'ollama' && ollamaModel) {
    if (googleVisionReply) {
      try {
        const groundedPrompt = isEn
          ? `${safetyRule}\n\nUse the verified Google Vision analysis, measured pixel colors, web fact, and OCR text below to answer the user's question accurately in English. Do not contradict the measured colors or Google Vision result.\n\n[Google Vision Analysis (${googleModelUsed})]:\n${googleVisionReply}${webFactNote ? `\n\n[Web Reference]: ${webFactNote}` : ''}${colorFactsBlock}${ocrBlock}\n\nUser question: "${cleanQuestion || 'Summarize what this image is'}"`
          : `${safetyRule}\n\nจงตอบคำถามผู้ใช้ให้ถูกต้องที่สุด โดยอ้างอิงผลวิเคราะห์จาก Google Vision ค่าสีพิกเซลจริง ข้อมูลเว็บอ้างอิง และข้อความ OCR ด้านล่าง (ห้ามเดาขัดกับผลวิเคราะห์จาก Google และค่าสีจริง):\n\n[ผลวิเคราะห์จาก Google Vision (${googleModelUsed})]:\n${googleVisionReply}${webFactNote ? `\n\n[ข้อมูลยืนยันจากเว็บ]: ${webFactNote}` : ''}${colorFactsBlock}${ocrBlock}\n\nคำถามผู้ใช้: "${cleanQuestion || 'สรุปว่าภาพนี้คืออะไร พร้อมบอกรายละเอียดสำคัญ'}"\nตอบเป็นภาษาไทยให้กระชับ ชัดเจน และขึ้นต้นด้วย "🖼️ **ผลการอ่านและสรุปภาพ**"`;

        const ollamaGrounded = await chatWithOllama({
          model: ollamaModel,
          message: groundedPrompt,
          images: isOllamaVisionModel(ollamaModel) ? [parsed.base64] : []
        });
        if (isModelSafetyRefusal(ollamaGrounded.reply)) {
          return {
            ok: true,
            reply: getUnsafeImageRefusalReply(isEn),
            extractedText: '',
            source: 'safety_filter',
            blocked: true
          };
        }
        return {
          ok: true,
          reply: ollamaGrounded.reply,
          extractedText: preExtractedText,
          source: 'ollama_google_grounded',
          model: ollamaGrounded.model
        };
      } catch (err) {
        if (isSafetyPolicyError(err)) {
          return {
            ok: true,
            reply: getUnsafeImageRefusalReply(isEn),
            extractedText: '',
            source: 'safety_filter',
            blocked: true
          };
        }
        console.warn(`Ollama Google-grounded (${ollamaModel}) fallback to Google Vision:`, err.message);
        return {
          ok: true,
          reply: googleVisionReply,
          extractedText: preExtractedText,
          source: 'gemini_vision_ocr',
          model: googleModelUsed
        };
      }
    }

    // No Google key / Google failed: Ollama Vision still gets Pixel Color Facts + OCR
    if (isOllamaVisionModel(ollamaModel)) {
      try {
        const visionPrompt = isEn
          ? `${safetyRule}\n\nAnswer the user's question directly and accurately using the image, measured pixel colors, and OCR text below. Never contradict the measured pixel colors.\nUser question: "${cleanQuestion || 'Summarize what this image is and list the key details'}"${colorFactsBlock}${ocrBlock}`
          : `${safetyRule}\n\nตอบคำถามของผู้ใช้ให้ตรงประเด็นและถูกต้องที่สุด โดยดูจากรูปภาพ ค่าสีพิกเซลจริงที่วัดได้ และข้อความ OCR ด้านล่าง ห้ามตอบขัดกับค่าสีจริงในภาพ:\nคำถามผู้ใช้: "${cleanQuestion || 'สรุปว่าภาพนี้คืออะไร พร้อมบอกรายละเอียดสำคัญ'}"${colorFactsBlock}${ocrBlock}\n\nให้ตอบเป็นภาษาไทยชัดเจน (ขึ้นต้นด้วย "🖼️ **ผลการอ่านและสรุปภาพ**")`;
        const result = await chatWithOllama({
          model: ollamaModel,
          message: visionPrompt,
          images: [parsed.base64]
        });
        if (isModelSafetyRefusal(result.reply)) {
          return {
            ok: true,
            reply: getUnsafeImageRefusalReply(isEn),
            extractedText: '',
            source: 'safety_filter',
            blocked: true
          };
        }
        return {
          ok: true,
          reply: result.reply,
          extractedText: preExtractedText,
          source: 'ollama_vision',
          model: result.model
        };
      } catch (err) {
        if (isSafetyPolicyError(err)) {
          return {
            ok: true,
            reply: getUnsafeImageRefusalReply(isEn),
            extractedText: '',
            source: 'safety_filter',
            blocked: true
          };
        }
        console.warn(`Ollama Vision (${ollamaModel}) notice:`, err.message);
      }
    }
  }

  // Step 3B: Return Google Gemini Vision result directly for Auto / Cloud mode
  if (googleVisionReply) {
    return {
      ok: true,
      reply: webFactNote ? `${googleVisionReply}\n\n🌐 **อ้างอิงเพิ่มเติม:** ${webFactNote}` : googleVisionReply,
      extractedText: preExtractedText,
      source: 'gemini_vision_ocr',
      model: googleModelUsed + (googleSearchUsed ? ' + Google Search' : '')
    };
  }

  // 2. Local OCR + Cloud AI / Text Ollama Summary Fallback
  try {
    let extractedText = preExtractedText;
    if (!extractedText) {
      const worker = await getOcrWorker();
      const result = await worker.recognize(parsed.buffer);
      extractedText = (result && result.data && result.data.text) ? result.data.text : '';
    }

    // If user selected Groq/OpenRouter, or in auto mode when Cloud AI is configured (without Gemini)
    const cloudInfo = getAvailableCloudEngines();
    const targetCloudProvider = (provider === 'groq' || provider === 'openrouter')
      ? provider
      : ((provider !== 'ollama' && !process.env.GEMINI_API_KEY)
        ? (cloudInfo.groq ? 'groq' : (cloudInfo.openrouter ? 'openrouter' : ''))
        : '');

    if (targetCloudProvider) {
      const targetCloudModel = cloudModel || (targetCloudProvider === 'groq' ? cloudInfo.groqModel : cloudInfo.openrouterModel);
      const useCloudVision = isCloudVisionModel(targetCloudModel);
      if (useCloudVision || extractedText.trim()) {
        try {
          const ocrNote = extractedText.trim()
            ? `\n\nข้อความที่อ่านได้จากภาพ (OCR):\n---\n${extractedText.trim().slice(0, 1800)}\n---`
            : '';
          const cloudPrompt = isEn
            ? `${safetyRule}\n\nAnswer the user's question directly and accurately from the image/OCR text below. Do not invent facts.\nQuestion: "${cleanQuestion || 'Summarize what this image is and the key points'}"${ocrNote}`
            : `${safetyRule}\n\nตอบคำถามของผู้ใช้ให้ตรงประเด็นที่สุด โดยอ้างอิงจากรูปภาพ/ข้อความ OCR ด้านล่างเท่านั้น ห้ามแต่งเติมข้อมูล:\nคำถาม: "${cleanQuestion || 'สรุปว่าภาพนี้คืออะไร พร้อมบอกรายละเอียดสำคัญ'}"${ocrNote}\n\nขึ้นต้นด้วย "🖼️ **ผลการอ่านและสรุปภาพ**"`;

          const cloudRes = await chatWithCloudProvider({
            provider: targetCloudProvider,
            model: targetCloudModel,
            message: cloudPrompt,
            imageDataUrl: useCloudVision ? imageDataUrl : ''
          });
          if (isModelSafetyRefusal(cloudRes.reply)) {
            return {
              ok: true,
              reply: getUnsafeImageRefusalReply(isEn),
              extractedText: '',
              source: 'safety_filter',
              blocked: true
            };
          }
          return {
            ok: true,
            reply: cloudRes.reply,
            extractedText: extractedText.trim(),
            source: targetCloudProvider,
            model: cloudRes.model
          };
        } catch (cloudErr) {
          if (isSafetyPolicyError(cloudErr)) {
            return {
              ok: true,
              reply: getUnsafeImageRefusalReply(isEn),
              extractedText: '',
              source: 'safety_filter',
              blocked: true
            };
          }
          console.warn(`Cloud image analysis (${targetCloudProvider}) fallback:`, cloudErr.message);
        }
      }
    }

    // If user selected a text-only Ollama model, ask Ollama to answer directly using the OCR text
    if (provider === 'ollama' && ollamaModel && extractedText.trim()) {
      try {
        const sumPrompt = isEn
          ? `${safetyRule}\n\nAnswer the user's question strictly using the OCR text extracted from their image. Do not guess facts outside the text.\n\nOCR text:\n---\n${extractedText.trim()}\n---\nUser question: "${cleanQuestion || 'Summarize what this image is and the key points'}"\nReply clearly in English.`
          : `${safetyRule}\n\nตอบคำถามของผู้ใช้ให้ตรงประเด็นที่สุด โดยอ้างอิงจากข้อความที่อ่านได้จากภาพ (OCR) ด้านล่างนี้เท่านั้น ห้ามเดาข้อมูลที่ไม่มีในภาพ:\n\nข้อความจากภาพ (OCR):\n---\n${extractedText.trim()}\n---\nคำถามผู้ใช้: "${cleanQuestion || 'สรุปว่าภาพนี้คืออะไร พร้อมบอกรายละเอียดสำคัญ'}"\nให้ตอบเป็นภาษาไทยที่กระชับ ตรงคำถาม และขึ้นต้นด้วย "🖼️ **ผลการอ่านและสรุปภาพ**"`;
        const ollamaSummary = await chatWithOllama({ model: ollamaModel, message: sumPrompt });
        if (isModelSafetyRefusal(ollamaSummary.reply)) {
          return {
            ok: true,
            reply: getUnsafeImageRefusalReply(isEn),
            extractedText: '',
            source: 'safety_filter',
            blocked: true
          };
        }
        return {
          ok: true,
          reply: ollamaSummary.reply,
          extractedText: extractedText.trim(),
          source: 'ollama_ocr_summary',
          model: ollamaSummary.model
        };
      } catch (err) {
        if (isSafetyPolicyError(err)) {
          return {
            ok: true,
            reply: getUnsafeImageRefusalReply(isEn),
            extractedText: '',
            source: 'safety_filter',
            blocked: true
          };
        }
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
  analyzeImageAndSummarize,
  getUnsafeImageRefusalReply,
  isUnsafeImageTextOrQuestion,
  isModelSafetyRefusal,
  isSafetyPolicyError,
  UNSAFE_CONTENT_TOKEN
};
