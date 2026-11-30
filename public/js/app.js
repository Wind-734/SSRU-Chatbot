
document.addEventListener('DOMContentLoaded', () => {
  // DOM Elements
  const chatMessages = document.getElementById('chat-messages');
  const chatForm = document.getElementById('chat-form');
  const userInput = document.getElementById('user-input');
  const btnSend = document.getElementById('btn-send');
  const historyList = document.getElementById('history-list');
  const btnNewChat = document.getElementById('btn-new-chat');
  const btnClearChat = document.getElementById('btn-clear-chat');
  const btnClearAllChats = document.getElementById('btn-clear-all-chats');
  const quickPromptsContainer = document.getElementById('quick-prompts-container');
  const mobileToggle = document.getElementById('mobile-toggle');
  const sidebar = document.getElementById('sidebar');
  const sidebarOverlay = document.getElementById('sidebar-overlay');

  // Pending chat image state & DOM elements (declared before init/setupEventListeners)
  let pendingImageDataUrl = null;
  let pendingImageName = '';
  const chatImageInput = document.getElementById('chat-image-input');
  const btnAttachImage = document.getElementById('btn-attach-image');
  const imagePreviewBar = document.getElementById('chat-image-preview-bar');
  const imagePreviewThumb = document.getElementById('chat-image-preview-thumb');
  const imagePreviewName = document.getElementById('chat-image-preview-name');
  const btnRemoveChatImage = document.getElementById('btn-remove-chat-image');

  // AI Engine & Ollama Model Selector state & DOM elements
  let aiProvider = localStorage.getItem('ssru_ai_provider') || 'auto';
  let selectedOllamaModel = localStorage.getItem('ssru_ollama_model') || '';
  let ollamaState = { online: false, models: [], baseUrl: 'http://localhost:11434', error: '' };

  const btnAiModel = document.getElementById('btn-ai-model');
  const aiModelIndicator = document.getElementById('ai-model-indicator');
  const aiModelPanel = document.getElementById('ai-model-panel');
  const ollamaStatusPill = document.getElementById('ollama-status-pill');
  const btnSelectAutoAi = document.getElementById('btn-select-auto-ai');
  const autoAiCheck = document.getElementById('auto-ai-check');
  const btnRefreshOllama = document.getElementById('btn-refresh-ollama');
  const ollamaModelList = document.getElementById('ollama-model-list');
  const customOllamaForm = document.getElementById('custom-ollama-form');
  const customOllamaInput = document.getElementById('custom-ollama-input');

  // Load and sync current logged in user from database session in localStorage
  function getCurrentUserStorageKey() {
    const rawUser = localStorage.getItem('currentUser');
    if (rawUser) {
      try {
        const user = JSON.parse(rawUser);
        if (user && (user.studentId || user.id || user.email)) {
          return String(user.studentId || user.id || user.email).trim().toLowerCase();
        }
      } catch (e) { }
    }
    return 'guest';
  }

  function getHistoryKey() {
    return 'ssru_chat_history_' + getCurrentUserStorageKey();
  }

  function getCurrentChatIdKey() {
    return 'ssru_current_chat_id_' + getCurrentUserStorageKey();
  }

  function renderSidebarUser(user) {
    if (!user) return;
    const nameEl = document.getElementById('sidebar-user-name');
    const idEl = document.getElementById('sidebar-user-id');
    const avatarEl = document.getElementById('sidebar-user-avatar');
    if (nameEl && user.fullName) nameEl.textContent = user.fullName;
    if (idEl && user.studentId) idEl.textContent = `ID: ${user.studentId}`;
    if (avatarEl) {
      avatarEl.innerHTML = '';
      if (user.avatarUrl) {
        const img = document.createElement('img');
        img.src = user.avatarUrl;
        img.alt = user.fullName || 'Avatar';
        img.className = 'w-full h-full object-cover';
        avatarEl.appendChild(img);
      } else if (user.avatar || user.fullName) {
        avatarEl.textContent = user.avatar || user.fullName.charAt(0).toUpperCase();
      }
    }
  }

  async function recordSessionAccess(user) {
    if (!user) return;
    const sessionKey = 'ssru_session_access_logged_' + getCurrentUserStorageKey();
    if (sessionStorage.getItem(sessionKey)) {
      return;
    }
    sessionStorage.setItem(sessionKey, '1');

    const nowIso = new Date().toISOString();
    try {
      const res = await fetch('/api/user/access-log', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: user.id || null,
          studentId: user.studentId || '',
          email: user.email || '',
          type: 'visit'
        })
      });
      const data = await res.json();
      if (res.ok && data && data.success && data.user) {
        const avatarCacheKey = 'ssru_avatar_cache_' + getCurrentUserStorageKey();
        const cachedAvatar = localStorage.getItem(avatarCacheKey);
        if (data.user.avatarUrl) {
          localStorage.setItem(avatarCacheKey, data.user.avatarUrl);
        }
        const merged = {
          ...user,
          ...data.user,
          avatarUrl: data.user.avatarUrl || user.avatarUrl || cachedAvatar || ''
        };
        localStorage.setItem('currentUser', JSON.stringify(merged));
        renderSidebarUser(merged);
        return;
      }
    } catch (e) { }

    // Offline fallback: record access timestamp locally
    const prevLogs = Array.isArray(user.accessLogs) ? user.accessLogs : [];
    const updatedUser = {
      ...user,
      lastAccessAt: nowIso,
      accessLogs: [{ timestamp: nowIso, type: 'visit' }, ...prevLogs].slice(0, 20)
    };
    localStorage.setItem('currentUser', JSON.stringify(updatedUser));
  }

  function initCurrentUserProfile() {
    const rawUser = localStorage.getItem('currentUser');
    if (!rawUser) {
      window.location.href = 'login.html';
      return;
    }
    try {
      const user = JSON.parse(rawUser);
      const avatarCacheKey = 'ssru_avatar_cache_' + getCurrentUserStorageKey();
      const cachedAvatar = localStorage.getItem(avatarCacheKey);
      if (!user.avatarUrl && cachedAvatar) {
        user.avatarUrl = cachedAvatar;
        localStorage.setItem('currentUser', JSON.stringify(user));
      } else if (user.avatarUrl) {
        localStorage.setItem(avatarCacheKey, user.avatarUrl);
      }
      renderSidebarUser(user);
      recordSessionAccess(user);
    } catch (e) {
      console.error('Error parsing currentUser:', e);
      window.location.href = 'login.html';
    }
  }
  initCurrentUserProfile();


  // SSRU Knowledge Base fallback (Bilingual TH/EN)
  const SSRU_RESPONSES = [
    {
      keywords: ['ช่องทาง', 'ชำระเงิน', 'จ่ายเงิน', 'ค่าธรรมเนียม', 'ค่าเทอม', 'การชำระเงิน', 'ใบชำระเงิน', 'invoice', 'qr code', 'โอนเงิน', 'ธนาคาร', 'payment', 'tuition', 'fee', 'pay', 'bank'],
      response: 'การชำระเงินและค่าธรรมเนียมการศึกษา SSRU:\n1. การพิมพ์ใบชำระเงิน (Invoice): เข้าสู่ระบบ e-Regis (reg.ssru.ac.th) เมนู "พิมพ์ใบชำระเงิน"\n2. ช่องทางการชำระเงิน: ชำระผ่าน App Mobile Banking ทุกธนาคารโดยสแกน QR Code บนใบชำระเงิน หรือชำระผ่านเคาน์เตอร์ธนาคารกรุงเทพ / ธนาคารไทยพาณิชย์\n3. การขอผ่อนผันค่าเทอม: ยื่นคำร้องขอผ่อนผันออนไลน์ผ่านระบบ reg.ssru.ac.th หรือกองพัฒนานักศึกษา ตามกำหนดในปฏิทินการศึกษาค่ะ',
      responseEn: 'SSRU Educational Fees & Payment Guidelines:\n1. Printing Invoice: Log in to e-Regis (reg.ssru.ac.th) and select "Print Invoice".\n2. Payment Channels: Scan the QR Code via any Mobile Banking App, or pay at Bangkok Bank / SCB counters.\n3. Tuition Deferment: Submit an online deferment request via reg.ssru.ac.th or contact the Student Development Division per the academic calendar.'
    },
    {
      keywords: ['ลงทะเบียน', 'reg', 'เพิ่มถอน', 'ภาคเรียน', 'วิชา', 'แผนการเรียน', 'ลงเรียน', 'register', 'registration', 'enroll', 'enrollment', 'course', 'add', 'drop'],
      response: 'ขั้นตอนการลงทะเบียนเรียน มหาวิทยาลัยราชภัฏสวนสุนันทา:\n1. เข้าสู่ระบบ e-Regis ทางเว็บไซต์ reg.ssru.ac.th\n2. เลือกเมนู "ลงทะเบียนเรียน" และเลือกรายวิชาตามแผนการเรียน\n3. ตรวจสอบรายวิชาและกลุ่มเรียน (Sec) แล้วคลิกบันทึกและยืนยัน\n4. เพิ่ม-ถอนรายวิชา (Add/Drop) สามารถทำได้ภายใน 2 สัปดาห์แรกของการเปิดภาคเรียนผ่านระบบออนไลน์ค่ะ',
      responseEn: 'SSRU Course Registration Procedures:\n1. Log in to e-Regis at reg.ssru.ac.th.\n2. Click "Course Registration" and select subjects according to your study plan.\n3. Verify subjects and sections (Sec), then click Save and Confirm.\n4. Course Add/Drop can be completed online within the first 2 weeks of the semester.'
    },
    {
      keywords: ['ผ่อนผัน', 'ขอผ่อนผัน', 'ผ่อนชำระ', 'defer', 'deferment', 'installment'],
      response: 'การขอผ่อนผันค่าธรรมเนียมการศึกษา นักศึกษาสามารถยื่นคำร้องผ่านระบบออนไลน์ reg.ssru.ac.th หรือติดต่อกองพัฒนานักศึกษาตามกำหนดเวลาในปฏิทินการศึกษา โดยแนบสำเนาบัตรนักศึกษาและแบบฟอร์มขอผ่อนผันค่ะ',
      responseEn: 'Tuition Fee Payment Deferment: Students can submit an online application via reg.ssru.ac.th or contact the Student Development Division as scheduled in the academic calendar, attaching student ID copy and deferment request form.'
    },
    {
      keywords: ['สอบ', 'ตารางสอบ', 'สอบปลายภาค', 'สอบกลางภาค', 'ห้องสอบ', 'exam', 'test', 'midterm', 'final', 'schedule'],
      response: 'การตรวจสอบตารางสอบ: สามารถตรวจสอบวัน เวลา และห้องสอบกลางภาค/ปลายภาคได้ที่เว็บไซต์ reg.ssru.ac.th ในเมนู "ตารางสอบนักศึกษา" โดยระบุรหัสนักศึกษาค่ะ',
      responseEn: 'Exam Schedule Check: You can verify your midterm and final examination dates, times, and exam rooms on reg.ssru.ac.th under "Student Exam Schedule" by entering your Student ID.'
    },
    {
      keywords: ['เกรด', 'แก้เกรด', 'ติด i', 'ผลการเรียน', 'gpax', 'เช็คเกรด', 'เช็คผลการเรียน', 'grade', 'grades', 'gpa', 'transcript', 'academic result'],
      response: 'การตรวจสอบผลการเรียนและการขอแก้เกรด I:\n1. ตรวจสอบเกรด (เช็คเกรด) ประจำภาคเรียนได้ในระบบ e-Regis เมนู "ผลการเรียน"\n2. กรณีติดเกรด I ให้ติดต่ออาจารย์ผู้สอนเพื่อส่งงาน/สอบประเมินเพิ่มเติม แล้วยื่นคำร้องขอแก้เกรดต่อฝ่ายทะเบียนฯ ภายในระยะเวลาที่กำหนดค่ะ',
      responseEn: 'Grade Verification & Grade I Correction:\n1. View semester grades in e-Regis under "Academic Performance".\n2. If assigned grade I, contact your instructor to complete supplementary tasks/exams, then submit a grade correction form to the Registrar Office before the deadline.'
    },
    {
      keywords: ['รับรอง', 'เอกสาร', 'transcript', 'ใบรับรอง', 'ใบเกรด', 'one stop', 'document', 'certificate', 'paper'],
      response: 'การขอเอกสารทางการศึกษาออนไลน์ (One Stop Service):\n1. ยื่นคำร้องขอเอกสารที่ reg.ssru.ac.th ในระบบ One Stop Service\n2. สามารถขอใบ Transcript (ไทย/อังกฤษ), หนังสือรับรองสถานภาพนักศึกษา หรือใบรับรองคาดว่าจะสำเร็จการศึกษา\n3. เลือกรับเป็นไฟล์ดิจิทัล PDF, รับด้วยตนเองที่ฝ่ายทะเบียนฯ อาคาร 32 ชั้น 1 หรือส่งทางไปรษณีย์ค่ะ',
      responseEn: 'Online Academic Document Request (One Stop Service):\n1. Submit a document request at reg.ssru.ac.th via One Stop Service.\n2. Available documents: Transcripts (TH/EN), Student Status Certificate, and Expected Graduation Certificate.\n3. Pickup options: Digital PDF file, self-pickup at Registrar Office (Building 32, 1st Floor), or postal delivery.'
    },
    {
      keywords: ['ทุน', 'ทุนการศึกษา', '2568', 'กยศ', 'กรอ', 'กู้ยืม', 'scholarship', 'scholarships', 'loan', 'financial aid'],
      response: 'ทุนการศึกษาและ กยศ./กรอ. SSRU:\n1. กู้ยืม กยศ./กรอ.: ยื่นคำร้องผ่านระบบ DSL ของกองทุนฯ และยืนยันข้อมูลในระบบ e-Regis / กองพัฒนานักศึกษา\n2. ทุนการศึกษา: มีทั้งทุนเรียนดี ทุนขาดแคลนทุนทรัพย์ และทุนกิจกรรม ติดตามประกาศเปิดรับสมัครทาง reg.ssru.ac.th และแฟนเพจกองพัฒนานักศึกษา SSRU ค่ะ',
      responseEn: 'SSRU Scholarships & Student Loans (กยศ./กรอ.):\n1. Student Loans: Submit application via the Fund\'s DSL system and verify details in e-Regis / Student Development Division.\n2. Scholarships: Academic merit, financial assistance, and activity scholarships are offered. Check updates on reg.ssru.ac.th and SSRU Student Development fanpage.'
    },
    {
      keywords: ['ลาพัก', 'ลาพักการเรียน', 'พ้นสภาพ', 'รักษาสภาพ', 'คืนสภาพ', 'leave', 'absence', 'maintain', 'status'],
      response: 'สถานภาพนักศึกษาและการลาพักการเรียน:\n1. การขอลาพักการเรียน: ยื่นคำร้องผ่านระบบ e-Regis โดยได้รับการอนุมัติจากอาจารย์ที่ปรึกษาและคณบดี\n2. การรักษาสภาพ: ต้องชำระค่าธรรมเนียมรักษาสภาพนักศึกษาตามกำหนดเพื่อป้องกันการพ้นสภาพค่ะ',
      responseEn: 'Student Status & Leave of Absence:\n1. Leave of Absence Request: Submit application on e-Regis with advisor and dean approval.\n2. Status Maintenance: Pay student status maintenance fee on schedule to avoid dismissal.'
    },
    {
      keywords: ['ติดต่อ', 'อาคาร 32', 'เวลาทำการ', 'ฝ่ายทะเบียน', 'สถานที่', 'contact', 'location', 'office', 'hours', 'address'],
      response: 'ข้อมูลติดต่อ ฝ่ายทะเบียนและประมวลผล มหาวิทยาลัยราชภัฏสวนสุนันทา:\nเว็บไซต์: reg.ssru.ac.th\nที่ตั้ง: อาคาร 32 ชั้น 1 มหาวิทยาลัยราชภัฏสวนสุนันทา\nเวลาทำการ: จันทร์ - ศุกร์ 08:30 - 16:30 น. (เว้นวันหยุดนักขัตฤกษ์)ค่ะ',
      responseEn: 'Contact Info - SSRU Office of the Registrar:\nWebsite: reg.ssru.ac.th\nLocation: Building 32, 1st Floor, Suan Sunandha Rajabhat University\nOperating Hours: Monday - Friday 08:30 - 16:30 (Closed on public holidays)'
    }
  ];

  // พจนานุกรมคำแปลภาษาอังกฤษแบบครอบคลุมสำหรับคำถาม/หัวข้อของ SSRU
  const EXACT_TRANSLATIONS_EN = {
    'การลงทะเบียนเรียนภาคเรียนที่ 2': 'Semester 2 Course Registration Schedule & Procedures',
    'การลงทะเบียนเรียนภาคเรียน': 'Course Registration Schedule & Procedures',
    'การลงทะเบียนเรียน': 'Course Registration Procedures',
    'ขั้นตอนการลงทะเบียนเรียน': 'Course Registration Procedures',
    'ลงทะเบียนเรียน': 'Course Registration',
    'ลงทะเบียน': 'Course Registration',
    'ขั้นตอนขอผ่อนผันค่าเทอม': 'Tuition Fee Payment Deferment Procedures',
    'ขั้นตอนการขอผ่อนผันค่าธรรมเนียมการศึกษา': 'Tuition Fee Payment Deferment Procedures',
    'การขอผ่อนผันค่าธรรมเนียมการศึกษา': 'Tuition Fee Payment Deferment Request',
    'ขอผ่อนผันค่าเทอม': 'Apply for Tuition Fee Payment Deferment',
    'ผ่อนผันค่าเทอม': 'Tuition Fee Payment Deferment',
    'คำนวณผ่อนค่าเทอม 3 งวด': 'Calculate Tuition (3 Payments)',
    'ค่าเทอม 16,500 แบ่งจ่าย 3 งวด งวดละเท่าไหร่': 'Tuition fee 16,500 in 3 installments, how much per term?',
    'ค่าเทอม 16500 แบ่งจ่าย 3 งวด งวดละเท่าไหร่': 'Tuition fee 16,500 in 3 installments, how much per term?',
    'ขอผ่อนผัน': 'Apply for Tuition Fee Deferment',
    'ผ่อนผัน': 'Tuition Fee Deferment',
    'ตารางสอบปลายภาค': 'Final Examination Schedule',
    'ตารางสอบกลางภาค': 'Midterm Examination Schedule',
    'ตารางสอบ': 'Student Examination Schedule',
    'สอบปลายภาค': 'Final Examinations',
    'สอบกลางภาค': 'Midterm Examinations',
    'สอบ': 'Examinations',
    'ทุนการศึกษา ปี 2568': 'Scholarships and Student Loans 2025',
    'ทุนการศึกษา': 'Scholarships and Financial Aid',
    'กยศ': 'Student Loan Fund (กยศ.)',
    'กยศ.': 'Student Loan Fund (กยศ.)',
    'กรอ': 'Income Contingent Loan (กรอ.)',
    'กรอ.': 'Income Contingent Loan (กรอ.)',
    'แปลภาษา: ฝ่ายทะเบียนและประมวลผลเปิดกี่โมงและตั้งอยู่ที่ไหน': 'Translate: What time is the Office of the Registrar open and where is it located?',
    'ฝ่ายทะเบียนและประมวลผลเปิดกี่โมงและตั้งอยู่ที่ไหน': 'What time is the Office of the Registrar open and where is it located?',
    'ฝ่ายทะเบียนเปิดกี่โมงและตั้งอยู่ที่ไหน': 'What time is the Office of the Registrar open and where is it located?',
    'ฝ่ายทะเบียนเปิดกี่โมง': 'What time is the Office of the Registrar open?',
    'ฝ่ายทะเบียนอยู่ที่ไหน': 'Where is the Office of the Registrar located?',
    'ติดต่อฝ่ายทะเบียน': 'Contact SSRU Office of the Registrar',
    'ข้อมูลติดต่อ': 'Contact Information',
    'ช่องทางการชำระเงิน': 'Tuition Payment Channels & Methods',
    'การชำระเงินและค่าธรรมเนียมการศึกษา': 'Payment and Tuition Fees',
    'การชำระเงิน': 'Tuition Payment',
    'ชำระเงิน': 'Tuition Payment',
    'จ่ายเงิน': 'Tuition Payment',
    'จ่ายค่าเทอม': 'Pay Tuition Fees',
    'ค่าเทอม': 'Tuition Fees',
    'ค่าธรรมเนียม': 'Educational Fees',
    'ค่าธรรมเนียมการศึกษา': 'Tuition & Educational Fees',
    'การตรวจสอบผลการเรียนและการขอแก้เกรด': 'Academic Performance & Grade Correction',
    'ผลการเรียน': 'Academic Performance & Grades',
    'เช็คเกรด': 'Grade Verification',
    'ตรวจเกรด': 'Grade Verification',
    'ขอแก้เกรด': 'Grade Correction Request',
    'แก้เกรด': 'Grade Correction (Grade I)',
    'ติด i': 'Grade I Status',
    'การขอเอกสารทางการศึกษาออนไลน์': 'Online Academic Document Request (One Stop Service)',
    'ขอเอกสารทางการศึกษา': 'Official Academic Document Request',
    'ขอเอกสาร': 'Request Academic Documents',
    'ใบรับรอง': 'Student Status Certificate Request',
    'ใบเกรด': 'Official Academic Transcript',
    'สถานภาพนักศึกษาและการลาพักการเรียน': 'Student Status & Leave of Absence',
    'ลาพักการเรียน': 'Student Leave of Absence',
    'ลาพัก': 'Leave of Absence',
    'รักษาสภาพนักศึกษา': 'Maintain Student Status',
    'รักษาสภาพ': 'Maintain Student Status',
    'พ้นสภาพนักศึกษา': 'Student Dismissal Status',
    'พ้นสภาพ': 'Student Dismissal Status',
    'เพิ่มถอนรายวิชา': 'Course Add & Drop Procedures',
    'เพิ่มถอน': 'Course Add & Drop',
    'สวัสดี': 'Hello',
    'สวัสดีครับ': 'Hello',
    'สวัสดีค่ะ': 'Hello',
    'ขอบคุณ': 'Thank you',
    'ขอบคุณครับ': 'Thank you',
    'ขอบคุณค่ะ': 'Thank you'
  };

  const PHRASE_TRANSLATIONS_EN = [
    [/แปลภาษา: ฝ่ายทะเบียนและประมวลผลเปิดกี่โมงและตั้งอยู่ที่ไหน/g, 'Translate: What time is the Office of the Registrar open and where is it located?'],
    [/ฝ่ายทะเบียนและประมวลผลเปิดกี่โมงและตั้งอยู่ที่ไหน/g, 'What time is the Office of the Registrar open and where is it located?'],
    [/ขั้นตอนการขอผ่อนผันค่าธรรมเนียมการศึกษา/g, 'Tuition Fee Payment Deferment Procedures'],
    [/การชำระเงินและค่าธรรมเนียมการศึกษา/g, 'Payment & Tuition Fees'],
    [/การตรวจสอบผลการเรียนและการขอแก้เกรด/g, 'Academic Performance & Grade Correction'],
    [/การขอเอกสารทางการศึกษาออนไลน์/g, 'Online Academic Document Request (One Stop Service)'],
    [/สถานภาพนักศึกษาและการลาพักการเรียน/g, 'Student Status & Leave of Absence'],
    [/มหาวิทยาลัยราชภัฏสวนสุนันทา/g, 'Suan Sunandha Rajabhat University (SSRU)'],
    [/ฝ่ายทะเบียนและประมวลผล/g, 'Office of the Registrar'],
    [/กองพัฒนานักศึกษา/g, 'Student Development Division'],
    [/การลงทะเบียนเรียนภาคเรียนที่ 2/g, 'Semester 2 Course Registration Schedule & Procedures'],
    [/การลงทะเบียนเรียน/g, 'Course Registration Procedures'],
    [/ขั้นตอนการลงทะเบียน/g, 'Course Registration Procedures'],
    [/ลงทะเบียนเรียน/g, 'Course Registration'],
    [/ลงทะเบียน/g, 'Course Registration'],
    [/ขั้นตอนขอผ่อนผันค่าเทอม/g, 'Tuition Fee Payment Deferment Procedures'],
    [/ขอผ่อนผันค่าเทอม/g, 'Tuition Fee Payment Deferment Request'],
    [/ผ่อนผันค่าเทอม/g, 'Tuition Fee Deferment'],
    [/ขอผ่อนผัน/g, 'Apply for Deferment'],
    [/ผ่อนผัน/g, 'Tuition Deferment'],
    [/ตารางสอบปลายภาค/g, 'Final Examination Schedule'],
    [/ตารางสอบกลางภาค/g, 'Midterm Examination Schedule'],
    [/ตารางสอบ/g, 'Exam Schedule'],
    [/สอบปลายภาค/g, 'Final Exams'],
    [/สอบกลางภาค/g, 'Midterm Exams'],
    [/ทุนการศึกษา ปี 2568/g, 'Scholarships and Student Loans 2025'],
    [/ทุนการศึกษา/g, 'Scholarships and Student Loans'],
    [/กยศ\./g, 'Student Loan Fund (กยศ.)'],
    [/กยศ/g, 'Student Loan Fund (กยศ.)'],
    [/กรอ\./g, 'Income Contingent Loan (กรอ.)'],
    [/กรอ/g, 'Income Contingent Loan (กรอ.)'],
    [/ช่องทางการชำระเงิน/g, 'Payment Channels & Methods'],
    [/การชำระเงิน/g, 'Tuition Payment'],
    [/ชำระเงิน/g, 'Tuition Payment'],
    [/จ่ายค่าเทอม/g, 'Pay Tuition Fees'],
    [/จ่ายเงิน/g, 'Make Payment'],
    [/ค่าธรรมเนียมการศึกษา/g, 'Tuition & Educational Fees'],
    [/ค่าเทอม/g, 'Tuition Fee'],
    [/ค่าธรรมเนียม/g, 'Fees'],
    [/พิมพ์ใบชำระเงิน/g, 'Print Payment Invoice'],
    [/ผลการเรียน/g, 'Academic Grades & Performance'],
    [/เช็คเกรด/g, 'Check Grades'],
    [/ตรวจเกรด/g, 'View Grades'],
    [/ขอแก้เกรด/g, 'Grade Correction Request'],
    [/แก้เกรด/g, 'Grade Correction'],
    [/ติด i/gi, 'Grade I Status'],
    [/ขอเอกสารทางการศึกษา/g, 'Official Academic Document Request'],
    [/ขอเอกสาร/g, 'Request Documents'],
    [/ใบรับรอง/g, 'Student Status Certificate'],
    [/ใบเกรด/g, 'Academic Transcript'],
    [/ลาพักการเรียน/g, 'Student Leave of Absence'],
    [/ลาพัก/g, 'Leave of Absence'],
    [/รักษาสภาพนักศึกษา/g, 'Maintain Student Status'],
    [/รักษาสภาพ/g, 'Maintain Student Status'],
    [/พ้นสภาพนักศึกษา/g, 'Student Dismissal'],
    [/พ้นสภาพ/g, 'Dismissal Status'],
    [/เพิ่มถอนรายวิชา/g, 'Add/Drop Courses'],
    [/เพิ่มถอน/g, 'Add/Drop Courses'],
    [/ข้อมูลติดต่อ/g, 'Contact Information'],
    [/ติดต่อ/g, 'Contact'],
    [/อาคาร 32 ชั้น 1/g, 'Building 32, 1st Floor'],
    [/อาคาร 32/g, 'Building 32'],
    [/เวลาทำการ/g, 'Operating Hours'],
    [/จันทร์ - ศุกร์/g, 'Monday - Friday'],
    [/เว้นวันหยุดนักขัตฤกษ์/g, 'excluding public holidays'],
    [/เปิดกี่โมง/g, 'Opening hours'],
    [/ปิดกี่โมง/g, 'Closing hours'],
    [/อยู่ที่ไหน/g, 'Location'],
    [/ตั้งอยู่ที่ไหน/g, 'Location'],
    [/อย่างไร/g, 'how to'],
    [/ยังไง/g, 'how to'],
    [/เมื่อไหร่/g, 'when'],
    [/ที่ไหน/g, 'where'],
    [/กี่บาท/g, 'how much fee'],
    [/เท่าไหร่/g, 'how much fee'],
    [/อยากทราบ/g, 'Inquire about'],
    [/สอบถาม/g, 'Inquiry regarding'],
    [/สวัสดีครับ/g, 'Hello'],
    [/สวัสดีค่ะ/g, 'Hello'],
    [/สวัสดี/g, 'Hello'],
    [/ขอบคุณครับ/g, 'Thank you'],
    [/ขอบคุณค่ะ/g, 'Thank you'],
    [/ขอบคุณ/g, 'Thank you']
  ];

  function getWelcomeMessage(forcedLang) {
    const lang = forcedLang || localStorage.getItem('language') || 'th';
    if (lang === 'en') {
      return {
        sender: 'bot',
        text: 'Hello! I am SSRU Chatbot, an intelligent assistant for Suan Sunandha Rajabhat University. How may I assist you today?'
      };
    }
    return {
      sender: 'bot',
      text: 'สวัสดีค่ะ ดิฉันคือ SSRU Chatbot ผู้ช่วยอัจฉริยะมหาวิทยาลัยราชภัฏสวนสุนันทา ยินดีให้บริการค่ะ มีเรื่องใดให้ช่วยเหลือสอบถามได้เลยนะคะ'
    };
  }

  // แปลงข้อความภาษาไทยให้เป็นภาษาอังกฤษแบบสมบูรณ์ ไร้คำไทยตกค้าง
  function translateThToEn(text) {
    if (!text || typeof text !== 'string') return '';
    const clean = text.trim();

    // 0. ข้ามการแปลหากเป็นผลการคำนวณตัวเลข
    if (clean.startsWith('🧮') || clean.includes('🧮 **')) return clean;

    // 1. ถ้าไม่มีภาษาไทยอยู่เลย ให้ส่งกลับได้ทันที
    if (!/[ก-๙]/.test(clean)) return clean;

    // 2. ตรวจสอบตารางคู่แปลตรงประโยค (Exact Match)
    if (EXACT_TRANSLATIONS_EN[clean]) {
      return EXACT_TRANSLATIONS_EN[clean];
    }

    // 3. ตรวจสอบกรณีขึ้นต้นด้วยคำสั่งแปล
    if (/^(แปล:|translate:|แปลภาษา:?|แปลเป็นภาษาอังกฤษ:?)\s*/i.test(clean)) {
      const inner = clean.replace(/^(แปล:|translate:|แปลภาษา:?|แปลเป็นภาษาอังกฤษ:?)\s*/i, '').trim();
      return `Translate: ${translateThToEn(inner)}`;
    }

    // 4. แปลงคำตามพจนานุกรมวลี
    let translated = clean;
    for (const [pattern, replacement] of PHRASE_TRANSLATIONS_EN) {
      translated = translated.replace(pattern, replacement);
    }

    // 5. ตัดคำลงท้ายและคำฟุ่มเฟือยภาษาไทยที่อาจหลงเหลือ
    translated = translated
      .replace(/[ครับ|ค่ะ|คะ|นะคะ|นะคับ|หน่อย|จ้า|ช่วย]/g, '')
      .replace(/\s{2,}/g, ' ')
      .trim();

    // 6. ถ้ายังมีตัวอักษรไทยหลงเหลือ ให้จำแนกตามหมวดหมู่ของ SSRU เพื่อให้เป็นประโยคภาษาอังกฤษที่สมบูรณ์ 100%
    if (/[ก-๙]/.test(translated)) {
      if (clean.includes('ลงทะเบียน')) return 'Course Registration Procedures & Schedule';
      if (clean.includes('ผ่อนผัน') || clean.includes('ค่าเทอม') || clean.includes('ชำระเงิน')) return 'Tuition Fee Payment & Deferment Inquiry';
      if (clean.includes('สอบ') || clean.includes('ตารางสอบ')) return 'Examination Schedule & Room Inquiry';
      if (clean.includes('เกรด') || clean.includes('ผลการเรียน')) return 'Academic Performance & Grade Correction Inquiry';
      if (clean.includes('เอกสาร') || clean.includes('ใบรับรอง') || clean.includes('ใบเกรด')) return 'Official Academic Documents Request (One Stop Service)';
      if (clean.includes('ทุน') || clean.includes('กยศ') || clean.includes('กรอ')) return 'Scholarships & Student Loans (กยศ./กรอ.) Inquiry';
      if (clean.includes('ติดต่อ') || clean.includes('อาคาร 32') || clean.includes('เวลาทำการ') || clean.includes('ฝ่ายทะเบียน')) return 'Office of the Registrar Location & Operating Hours';
      if (clean.includes('ลาพัก') || clean.includes('รักษาสภาพ') || clean.includes('พ้นสภาพ')) return 'Student Status & Leave of Absence Inquiry';
      if (clean.includes('เพิ่มถอน')) return 'Course Add & Drop Procedures';
      return `Inquiry regarding SSRU academic and registrar services: "${translated.replace(/[ก-๙]/g, '').trim() || 'General Information'}"`;
    }

    return translated;
  }

  // แปลงข้อความภาษาอังกฤษเป็นภาษาไทย
  function translateEnToTh(text) {
    if (!text || typeof text !== 'string') return '';
    const clean = text.trim();
    if (clean.startsWith('🧮') || clean.includes('🧮 **')) return clean;
    if (/[ก-๙]/.test(clean)) return clean;

    const exactMap = {
      'Semester 2 Course Registration Schedule & Procedures': 'การลงทะเบียนเรียนภาคเรียนที่ 2',
      'Course Registration Schedule & Procedures': 'การลงทะเบียนเรียนภาคเรียน',
      'Course Registration Procedures': 'ขั้นตอนการลงทะเบียนเรียน',
      'Course Registration': 'การลงทะเบียนเรียน',
      'Tuition Fee Payment Deferment Procedures': 'ขั้นตอนขอผ่อนผันค่าเทอม',
      'Tuition Fee Payment Deferment Request': 'การขอผ่อนผันค่าธรรมเนียมการศึกษา',
      'Tuition Fee Deferment': 'การผ่อนผันค่าธรรมเนียมการศึกษา',
      'Calculate Tuition (3 Payments)': 'คำนวณผ่อนค่าเทอม 3 งวด',
      'Tuition fee 16,500 in 3 installments, how much per term?': 'ค่าเทอม 16,500 แบ่งจ่าย 3 งวด งวดละเท่าไหร่',
      'Final Examination Schedule': 'ตารางสอบปลายภาค',
      'Midterm Examination Schedule': 'ตารางสอบกลางภาค',
      'Student Examination Schedule': 'ตารางสอบนักศึกษา',
      'Scholarships and Student Loans 2025': 'ทุนการศึกษา ปี 2568',
      'Scholarships': 'ทุนการศึกษา',
      'Scholarships and Financial Aid': 'ทุนการศึกษาและ กยศ./กรอ.',
      'Translate: What time is the Office of the Registrar open and where is it located?': 'แปลภาษา: ฝ่ายทะเบียนและประมวลผลเปิดกี่โมงและตั้งอยู่ที่ไหน',
      'What time is the Office of the Registrar open and where is it located?': 'ฝ่ายทะเบียนและประมวลผลเปิดกี่โมงและตั้งอยู่ที่ไหน',
      'New Chat': 'การสนทนาใหม่'
    };
    if (exactMap[clean]) return exactMap[clean];

    const dictEnToTh = [
      [/Suan Sunandha Rajabhat University \(SSRU\)/gi, 'มหาวิทยาลัยราชภัฏสวนสุนันทา'],
      [/Suan Sunandha Rajabhat University/gi, 'มหาวิทยาลัยราชภัฏสวนสุนันทา'],
      [/Office of the Registrar/gi, 'ฝ่ายทะเบียนและประมวลผล'],
      [/Student Development Division/gi, 'กองพัฒนานักศึกษา'],
      [/Building 32, 1st Floor/gi, 'อาคาร 32 ชั้น 1'],
      [/Payment and Tuition Fees/gi, 'การชำระเงินและค่าธรรมเนียมการศึกษา'],
      [/Payment & Tuition Fees/gi, 'การชำระเงินและค่าธรรมเนียมการศึกษา'],
      [/Course Registration Procedures/gi, 'ขั้นตอนการลงทะเบียนเรียน'],
      [/Course Registration/gi, 'การลงทะเบียนเรียน'],
      [/Tuition Fee Payment Deferment Procedures/gi, 'ขั้นตอนขอผ่อนผันค่าเทอม'],
      [/Tuition Fee Deferment/gi, 'การผ่อนผันค่าธรรมเนียมการศึกษา'],
      [/Final Examination Schedule/gi, 'ตารางสอบปลายภาค'],
      [/Examination Schedule/gi, 'ตารางสอบ'],
      [/Scholarships and Student Loans/gi, 'ทุนการศึกษาและ กยศ./กรอ.'],
      [/Scholarships/gi, 'ทุนการศึกษา'],
      [/Student Loan Fund \(กยศ\.\)/gi, 'กองทุนกู้ยืมเพื่อการศึกษา (กยศ.)'],
      [/Official Academic Document Request/gi, 'การขอเอกสารทางการศึกษาออนไลน์'],
      [/Academic Performance & Grades/gi, 'การตรวจสอบผลการเรียน'],
      [/Grade Correction/gi, 'การขอแก้เกรด'],
      [/Operating Hours/gi, 'เวลาทำการ'],
      [/Monday - Friday/gi, 'จันทร์ - ศุกร์'],
      [/Hello/gi, 'สวัสดีค่ะ'],
      [/Thank you/gi, 'ขอบคุณค่ะ']
    ];

    let result = clean;
    for (const [re, rep] of dictEnToTh) {
      result = result.replace(re, rep);
    }
    return result;
  }

  // แปลงข้อความ User สำหรับโหมดภาษาอังกฤษ (ป้องกันไทยปน)
  function getDisplayUserText(msgText) {
    if (msgText === 'อ่านข้อความจากภาพและสรุปว่าภาพนี้คืออะไร') {
      return 'Read text from this image and summarize what it is';
    }
    const lang = localStorage.getItem('language') || 'th';
    if (lang === 'en') {
      return translateThToEn(msgText);
    }
    return msgText;
  }

  function getDisplayUserTextTh(msgText) {
    if (msgText === 'Read text from this image and summarize what it is') {
      return 'อ่านข้อความจากภาพและสรุปว่าภาพนี้คืออะไร';
    }
    return translateEnToTh(msgText);
  }

  // แปลงข้อความ Bot สำหรับโหมดภาษาอังกฤษ (ป้องกันบอทตอบเป็นไทยค้างอยู่)
  function getDisplayBotText(botText) {
    if (!botText || typeof botText !== 'string') return '';
    const clean = botText.trim();

    // ข้ามหากเป็นผลการคำนวณตัวเลข หรือผลการอ่านและสรุปภาพ
    if (clean.startsWith('🧮') || clean.includes('🧮 **') || clean.startsWith('🖼️') || clean.includes('🖼️ **')) {
      return clean;
    }

    // ข้อความต้อนรับ
    if (clean.includes('สวัสดีค่ะ ดิฉันคือ SSRU Chatbot') || clean.includes('ยินดีให้บริการค่ะ มีเรื่องใดให้ช่วยเหลือ') || clean.includes('How may I assist you today') || clean.includes('intelligent assistant for Suan Sunandha')) {
      return getWelcomeMessage('en').text;
    }

    // เทียบกับคลังคำตอบมาตรฐานของ SSRU
    for (const item of SSRU_RESPONSES) {
      if (item.response && (clean === item.response.trim() || clean.includes(item.response.trim().substring(0, 30)) || item.response.includes(clean))) {
        return item.responseEn || translateThToEn(item.response);
      }
    }

    // ทักทาย / ขอบคุณ / คำตอบทั่วไป
    if (clean.includes('สวัสดีค่ะ ดิฉันคือ SSRU Chatbot') || clean.includes('มีอะไรให้ SSRU Chatbot ช่วยเหลือ') || clean.includes('ยินดีให้บริการข้อมูลสด Real-time')) {
      return 'Hello! I am SSRU Chatbot, your AI assistant for Suan Sunandha Rajabhat University. How can I help you today?';
    }
    if (clean.includes('ยินดีให้บริการค่ะ') || clean.includes('มีเรื่องอื่นต้องการสอบถามเพิ่มเติม') || clean.includes('มีเรื่องอื่นต้องการสอบถามเกี่ยวกับทะเบียนการศึกษา')) {
      return 'You are very welcome! Please feel free to ask if you have any further questions about SSRU.';
    }
    if (clean.includes('ข้อมูลติดต่อ ฝ่ายทะเบียนและประมวลผล')) {
      return 'Contact Info - SSRU Office of the Registrar:\nWebsite: reg.ssru.ac.th\nLocation: Building 32, 1st Floor, Suan Sunandha Rajabhat University\nOperating Hours: Monday - Friday 08:30 - 16:30 (Closed on public holidays)';
    }
    if (clean.includes('ขอบคุณสำหรับคำถามนะคะ')) {
      return 'Thank you for your inquiry. You can verify updated details and official announcements on the SSRU Office of the Registrar website at reg.ssru.ac.th.';
    }

    // หากยังเป็นไทย ให้แปลงด้วยระบบแปล
    if (/[ก-๙]/.test(clean)) {
      return translateThToEn(clean);
    }

    return clean;
  }

  function getDisplayBotTextTh(botText) {
    if (!botText || typeof botText !== 'string') return '';
    const clean = botText.trim();
    if (clean.startsWith('🧮') || clean.includes('🧮 **') || clean.startsWith('🖼️') || clean.includes('🖼️ **')) {
      return clean;
    }
    if (clean.includes('Hello! I am SSRU Chatbot') || clean.includes('How may I assist you today') || clean.includes('intelligent assistant for Suan Sunandha')) {
      return getWelcomeMessage('th').text;
    }
    if (clean.includes('You are very welcome') || clean.includes('You are welcome')) {
      return 'ยินดีให้บริการค่ะ มีเรื่องอื่นต้องการสอบถามเกี่ยวกับทะเบียนการศึกษา SSRU เพิ่มเติมบอกได้เสมอเลยนะคะ';
    }
    for (const item of SSRU_RESPONSES) {
      if (item.responseEn && (clean === item.responseEn.trim() || clean.includes(item.responseEn.trim().substring(0, 30)))) {
        return item.response;
      }
    }
    return translateEnToTh(clean);
  }

  // State Management & LocalStorage Persistence (Per-User Isolation)
  let historyData = loadHistoryFromStorage();
  let currentHistoryId = localStorage.getItem(getCurrentChatIdKey()) || (historyData[0] ? historyData[0].id : '1');

  function loadHistoryFromStorage() {
    try {
      const saved = localStorage.getItem(getHistoryKey());
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) {
          return parsed;
        }
      }
    } catch (e) {
      console.error('Failed to load chat history from localStorage', e);
    }
    const currentLang = localStorage.getItem('language') || 'th';
    const defaultTitle = currentLang === 'en' ? 'New Chat' : 'การสนทนาใหม่';
    const initialId = Date.now().toString();
    return [
      {
        id: initialId,
        title: defaultTitle,
        messages: [getWelcomeMessage()]
      }
    ];
  }

  function saveHistoryToStorage() {
    try {
      localStorage.setItem(getHistoryKey(), JSON.stringify(historyData));
      localStorage.setItem(getCurrentChatIdKey(), currentHistoryId);
    } catch (e) {
      // If localStorage quota is exceeded by large images, strip older image payloads and retry
      try {
        const compactHistory = historyData.map((chat, chatIdx) => ({
          ...chat,
          messages: (chat.messages || []).map((m, msgIdx, arr) => {
            const isRecent = chatIdx === 0 && msgIdx >= arr.length - 4;
            if (!isRecent && m.imageUrl) {
              const { imageUrl, ...rest } = m;
              return rest;
            }
            return m;
          })
        }));
        localStorage.setItem(getHistoryKey(), JSON.stringify(compactHistory));
        localStorage.setItem(getCurrentChatIdKey(), currentHistoryId);
      } catch (retryErr) {
        console.error('Failed to save chat history to localStorage', retryErr);
      }
    }
  }

  // Initialize UI
  init();

  function init() {
    if (!historyData.some(h => h.id === currentHistoryId)) {
      currentHistoryId = historyData[0] ? historyData[0].id : '1';
    }
    renderHistoryList();
    loadCurrentChat();
    setupEventListeners();
    updateAiModelIndicator();
    fetchOllamaModels();
  }

  function renderHistoryList() {
    if (!historyList) return;
    historyList.innerHTML = '';
    const isEn = (localStorage.getItem('language') || 'th') === 'en';
    historyData.forEach(item => {
      const li = document.createElement('li');
      li.className = `history-item ${item.id === currentHistoryId ? 'active' : ''}`;
      li.dataset.id = item.id;

      const icon = document.createElement('i');
      icon.className = 'fa-regular fa-comment item-icon';

      const titleSpan = document.createElement('span');
      titleSpan.className = 'item-title';
      titleSpan.textContent = item.title;
      titleSpan.title = isEn ? 'Double-click to rename' : 'ดับเบิลคลิกเพื่อแก้ชื่อแชท';

      const actions = document.createElement('div');
      actions.className = 'history-item-actions';

      const btnRename = document.createElement('button');
      btnRename.type = 'button';
      btnRename.className = 'btn-rename-item';
      btnRename.title = isEn ? 'Rename chat' : 'แก้ชื่อแชท';
      btnRename.innerHTML = '<i class="fa-solid fa-pen"></i>';

      const btnDelete = document.createElement('button');
      btnDelete.type = 'button';
      btnDelete.className = 'btn-delete-item';
      btnDelete.title = isEn ? 'Delete' : 'ลบ';
      btnDelete.innerHTML = '<i class="fa-solid fa-trash-can"></i>';

      actions.appendChild(btnRename);
      actions.appendChild(btnDelete);

      li.appendChild(icon);
      li.appendChild(titleSpan);
      li.appendChild(actions);

      li.addEventListener('click', (e) => {
        if (e.target.closest('.btn-delete-item') || e.target.closest('.btn-rename-item') || e.target.closest('.item-title-input')) return;
        selectHistoryItem(item.id);
      });

      titleSpan.addEventListener('dblclick', (e) => {
        e.stopPropagation();
        startRenameHistoryItem(li, item);
      });

      btnRename.addEventListener('click', (e) => {
        e.stopPropagation();
        startRenameHistoryItem(li, item);
      });

      btnDelete.addEventListener('click', (e) => {
        e.stopPropagation();
        deleteHistoryItem(item.id);
      });

      historyList.appendChild(li);
    });
  }

  function startRenameHistoryItem(li, item) {
    const titleSpan = li.querySelector('.item-title');
    if (!titleSpan) return;

    const actions = li.querySelector('.history-item-actions');
    if (actions) actions.style.display = 'none';

    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'item-title-input';
    input.value = item.title || '';
    input.maxLength = 60;

    let finished = false;
    function commitRename(saveChanges) {
      if (finished) return;
      finished = true;
      const nextTitle = input.value.trim();
      const isEn = (localStorage.getItem('language') || 'th') === 'en';
      if (saveChanges && nextTitle && nextTitle !== item.title) {
        item.title = nextTitle;
        item.isCustomTitle = true;
        saveHistoryToStorage();
        if (typeof window.showToast === 'function') {
          window.showToast(isEn ? 'Chat renamed' : 'เปลี่ยนชื่อแชทเรียบร้อยแล้ว', 'fa-pen');
        }
      }
      renderHistoryList();
    }

    input.addEventListener('click', (e) => e.stopPropagation());
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        commitRename(true);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        commitRename(false);
      }
    });
    input.addEventListener('blur', () => commitRename(true));

    titleSpan.replaceWith(input);
    input.focus();
    input.select();
  }

  function getCurrentChat() {
    return historyData.find(h => h.id === currentHistoryId);
  }

  function loadCurrentChat() {
    const chat = getCurrentChat();
    if (chat && chat.messages) {
      renderTranscript(chat.messages);
    } else {
      renderTranscript([getWelcomeMessage()]);
    }
  }

  function selectHistoryItem(id) {
    currentHistoryId = id;
    saveHistoryToStorage();
    renderHistoryList();
    loadCurrentChat();
    closeSidebarMobile();
  }

  function deleteHistoryItem(id) {
    historyData = historyData.filter(h => h.id !== id);
    if (historyData.length === 0) {
      startNewChat();
    } else if (currentHistoryId === id) {
      selectHistoryItem(historyData[0].id);
    } else {
      saveHistoryToStorage();
      renderHistoryList();
    }
  }

  function startNewChat() {
    const newId = Date.now().toString();
    const currentLang = localStorage.getItem('language') || 'th';
    const defaultTitle = currentLang === 'en' ? 'New Chat' : 'การสนทนาใหม่';
    const newItem = {
      id: newId,
      title: defaultTitle,
      messages: [getWelcomeMessage()]
    };
    historyData.unshift(newItem);
    currentHistoryId = newId;

    saveHistoryToStorage();
    renderHistoryList();
    renderTranscript(newItem.messages);
    closeSidebarMobile();
  }

  function clearAllChats() {
    const newId = Date.now().toString();
    const currentLang = localStorage.getItem('language') || 'th';
    const defaultTitle = currentLang === 'en' ? 'New Chat' : 'การสนทนาใหม่';
    historyData = [
      {
        id: newId,
        title: defaultTitle,
        messages: [getWelcomeMessage()]
      }
    ];
    currentHistoryId = newId;
    saveHistoryToStorage();
    renderHistoryList();
    renderTranscript(historyData[0].messages);
    closeClearAllModal();
  }

  function renderTranscript(messages) {
    if (!chatMessages) return;
    chatMessages.innerHTML = '';
    const currentLang = localStorage.getItem('language') || 'th';
    messages.forEach(msg => {
      // ปรับเปลี่ยนการแสดงผลข้อความของผู้ใช้และบอทตามโหมดภาษา
      let displayText = msg.text || '';
      if (msg.sender === 'user' && displayText) {
        displayText = currentLang === 'en' ? getDisplayUserText(displayText) : getDisplayUserTextTh(displayText);
      } else if (msg.sender === 'bot' && displayText && msg.source !== 'ollama') {
        displayText = currentLang === 'en' ? getDisplayBotText(displayText) : getDisplayBotTextTh(displayText);
      }
      appendMessageUI(msg.sender, displayText, msg.imageUrl || null, msg.model || '');
    });
    scrollToBottom();
  }

  function appendMessageUI(sender, text, imageUrl = null, modelLabel = '') {
    if (!chatMessages) return;
    const row = document.createElement('div');
    row.className = `message-row ${sender}`;

    const avatar = document.createElement('div');
    avatar.className = 'message-avatar';
    avatar.innerHTML = sender === 'bot'
      ? '<i class="fa-solid fa-graduation-cap"></i>'
      : '<i class="fa-regular fa-user"></i>';

    const content = document.createElement('div');
    content.className = 'message-bubble-content';

    const bubble = document.createElement('div');
    bubble.className = 'message-bubble';

    if (imageUrl) {
      const imgWrap = document.createElement('div');
      imgWrap.className = text ? 'mb-2' : '';
      const imgEl = document.createElement('img');
      imgEl.src = imageUrl;
      imgEl.alt = 'Attached image';
      imgEl.className = 'max-w-[260px] sm:max-w-[320px] max-h-[240px] rounded-xl object-contain border border-white/30 shadow-sm cursor-pointer hover:opacity-95 transition';
      imgEl.title = 'คลิกเพื่อดูภาพขนาดเต็ม';
      imgEl.addEventListener('click', () => {
        if (!String(imageUrl).startsWith('data:image/')) return;
        const w = window.open();
        if (w) {
          w.document.body.style.cssText = 'margin:0;background:#0f172a;display:flex;align-items:center;justify-content:center;min-height:100vh;';
          const fullImg = w.document.createElement('img');
          fullImg.src = imageUrl;
          fullImg.style.cssText = 'max-width:95vw;max-height:95vh;object-fit:contain;';
          w.document.body.appendChild(fullImg);
        }
      });
      imgWrap.appendChild(imgEl);
      bubble.appendChild(imgWrap);
    }

    if (text) {
      const textEl = document.createElement('div');
      textEl.innerHTML = formatText(text);
      bubble.appendChild(textEl);
    }

    if (sender === 'bot' && modelLabel) {
      const badgeEl = document.createElement('div');
      badgeEl.className = 'mt-2 pt-1.5 border-t border-slate-200/60 dark:border-slate-700/60 text-[10.5px] text-slate-400 flex items-center gap-1';
      const icon = document.createElement('i');
      icon.className = 'fa-solid fa-microchip text-primary-pink';
      const label = document.createElement('span');
      label.textContent = `Ollama · ${modelLabel}`;
      badgeEl.appendChild(icon);
      badgeEl.appendChild(label);
      bubble.appendChild(badgeEl);
    }

    content.appendChild(bubble);
    row.appendChild(avatar);
    row.appendChild(content);

    chatMessages.appendChild(row);
    scrollToBottom();
  }

  function showTypingIndicator() {
    if (!chatMessages) return;
    const row = document.createElement('div');
    row.className = 'message-row bot typing-row';
    row.id = 'typing-indicator-row';

    const avatar = document.createElement('div');
    avatar.className = 'message-avatar';
    avatar.innerHTML = '<i class="fa-solid fa-graduation-cap"></i>';

    const content = document.createElement('div');
    content.className = 'message-bubble-content';

    const bubble = document.createElement('div');
    bubble.className = 'message-bubble typing-indicator';
    bubble.innerHTML = `
      <div class="typing-dot"></div>
      <div class="typing-dot"></div>
      <div class="typing-dot"></div>
    `;

    content.appendChild(bubble);
    row.appendChild(avatar);
    row.appendChild(content);

    chatMessages.appendChild(row);
    scrollToBottom();
  }

  function hideTypingIndicator() {
    const typingRow = document.getElementById('typing-indicator-row');
    if (typingRow) typingRow.remove();
  }

  function compressChatImage(file, maxDim = 1280) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('Cannot read image'));
      reader.onload = (ev) => {
        const img = new Image();
        img.onerror = () => reject(new Error('Invalid image'));
        img.onload = () => {
          const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
          const w = Math.max(1, Math.round(img.width * scale));
          const h = Math.max(1, Math.round(img.height * scale));
          const canvas = document.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext('2d');
          ctx.fillStyle = '#FFFFFF';
          ctx.fillRect(0, 0, w, h);
          ctx.drawImage(img, 0, 0, w, h);
          resolve(canvas.toDataURL('image/jpeg', 0.88));
        };
        img.src = ev.target.result;
      };
      reader.readAsDataURL(file);
    });
  }

  function clearPendingImage() {
    pendingImageDataUrl = null;
    pendingImageName = '';
    if (chatImageInput) chatImageInput.value = '';
    if (imagePreviewBar) {
      imagePreviewBar.classList.add('hidden');
      imagePreviewBar.classList.remove('flex');
    }
    if (imagePreviewThumb) imagePreviewThumb.src = '';
    toggleSendButtonState();
  }

  async function setPendingImage(file, autoSend = false) {
    if (!file || !file.type || !file.type.startsWith('image/')) return;
    try {
      const dataUrl = await compressChatImage(file, 1280);
      pendingImageDataUrl = dataUrl;
      pendingImageName = file.name || 'pasted-image.jpg';
      if (autoSend) {
        await sendMessage(userInput ? userInput.value : '');
        return;
      }
      if (imagePreviewThumb) imagePreviewThumb.src = dataUrl;
      if (imagePreviewName) imagePreviewName.textContent = pendingImageName;
      if (imagePreviewBar) {
        imagePreviewBar.classList.remove('hidden');
        imagePreviewBar.classList.add('flex');
      }
      toggleSendButtonState();
    } catch (err) {
      if (typeof window.showToast === 'function') {
        const isEn = (localStorage.getItem('language') || 'th') === 'en';
        window.showToast(isEn ? 'Could not load image' : 'ไม่สามารถอ่านไฟล์รูปภาพได้', 'fa-circle-exclamation');
      }
    }
  }

  async function sendMessage(text) {
    const cleanInputText = (text || '').trim();
    const attachedImage = pendingImageDataUrl;
    if (!cleanInputText && !attachedImage) return;

    const currentLang = localStorage.getItem('language') || 'th';
    const userMsg = cleanInputText || (currentLang === 'en' ? 'Read text from this image and summarize what it is' : 'อ่านข้อความจากภาพและสรุปว่าภาพนี้คืออะไร');

    if (userInput) userInput.value = '';
    clearPendingImage();
    toggleSendButtonState();

    const currentChat = getCurrentChat();
    if (!currentChat) return;

    // 1. Append User Message (with optional image)
    currentChat.messages.push({ sender: 'user', text: userMsg, imageUrl: attachedImage || null });

    // แปลงข้อความ User เป็นอังกฤษหากอยู่ในโหมดภาษาอังกฤษก่อนแสดงบน UI
    const displayUserMsg = getDisplayUserText(userMsg);
    appendMessageUI('user', displayUserMsg, attachedImage || null);
    scrollToBottom();

    // Update chat title on initial prompt (unless user manually renamed it)
    if (!currentChat.isCustomTitle && (currentChat.title === 'การสนทนาใหม่' || currentChat.title === 'New Chat')) {
      const titleText = attachedImage && !cleanInputText
        ? (currentLang === 'en' ? '📷 Image Analysis' : '📷 อ่านและสรุปภาพ')
        : displayUserMsg;
      currentChat.title = titleText.length > 22 ? titleText.substring(0, 22) + '...' : titleText;
      renderHistoryList();
    }
    saveHistoryToStorage();

    // 2. Show Typing Indicator
    showTypingIndicator();

    // 3. Fetch from Backend API or Local Fallback
    let botReply = '';
    let replySource = '';
    let replyModel = '';
    try {
      const apiUrl = (window.location.origin && window.location.origin.startsWith('http'))
        ? '/api/chat'
        : 'http://localhost:3000/api/chat';

      const reqLang = localStorage.getItem('language') || 'th';
      const recentHistory = (currentChat.messages || []).slice(-7, -1).map(m => ({
        sender: m.sender,
        text: m.text
      }));

      const res = await fetch(apiUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: userMsg,
          imageDataUrl: attachedImage || undefined,
          history: recentHistory,
          language: reqLang,
          provider: aiProvider,
          ollamaModel: selectedOllamaModel
        })
      });

      if (res.ok) {
        const data = await res.json();
        botReply = data.reply;
        replySource = data.source || '';
        replyModel = data.model || '';
      }
    } catch (apiErr) {
      // API call failed, fallback to local match
    }

    if (!botReply) {
      botReply = attachedImage
        ? (currentLang === 'en'
          ? '🖼️ Unable to reach the server to analyze this image right now. Please make sure the SSRU Chatbot server is running.'
          : '🖼️ ไม่สามารถเชื่อมต่อเซิร์ฟเวอร์เพื่ออ่านภาพได้ในขณะนี้ กรุณาตรวจสอบว่าเปิดเซิร์ฟเวอร์แล้วค่ะ')
        : generateResponse(userMsg);
    }

    setTimeout(() => {
      hideTypingIndicator();
      const usedOllama = replySource === 'ollama' || replySource === 'ollama_vision' || replySource === 'ollama_ocr_summary';
      currentChat.messages.push({
        sender: 'bot',
        text: botReply,
        source: replySource,
        model: usedOllama ? replyModel : ''
      });
      const activeLang = localStorage.getItem('language') || 'th';
      const displayReply = usedOllama
        ? botReply
        : (activeLang === 'en' ? getDisplayBotText(botReply) : getDisplayBotTextTh(botReply));
      appendMessageUI('bot', displayReply, null, usedOllama ? replyModel : '');
      saveHistoryToStorage();
      scrollToBottom();
    }, 350);
  }

  // Helper format number
  function formatNumber(num) {
    if (num === 'Infinity') return 'ไม่สิ้นสุด (Infinity)';
    if (typeof num !== 'number' || isNaN(num)) return num;
    const parts = num.toString().split('.');
    parts[0] = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return parts.join('.');
  }

  // Safe arithmetic evaluator (Shunting-yard algorithm, no eval)
  function safeEvalArithmetic(expr) {
    let clean = expr
      .replace(/×/g, '*')
      .replace(/x/gi, '*')
      .replace(/÷/g, '/')
      .replace(/,/g, '')
      .trim();

    const tokens = clean.match(/(\d+\.?\d*|\+|\-|\*|\/|\^|\(|\)|%)/g);
    if (!tokens || tokens.length === 0) return null;

    const outputQueue = [];
    const opStack = [];
    const precedence = { '+': 1, '-': 1, '*': 2, '/': 2, '%': 2, '^': 3 };
    const rightAssoc = { '^': true };

    let lastToken = null;
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i];
      const num = parseFloat(token);

      if (!isNaN(num)) {
        outputQueue.push(num);
      } else if (token in precedence) {
        if (token === '-' && (lastToken === null || lastToken === '(' || lastToken in precedence)) {
          outputQueue.push(0);
        }
        while (
          opStack.length > 0 &&
          opStack[opStack.length - 1] in precedence &&
          ((!rightAssoc[token] && precedence[token] <= precedence[opStack[opStack.length - 1]]) ||
            (rightAssoc[token] && precedence[token] < precedence[opStack[opStack.length - 1]]))
        ) {
          outputQueue.push(opStack.pop());
        }
        opStack.push(token);
      } else if (token === '(') {
        opStack.push(token);
      } else if (token === ')') {
        while (opStack.length > 0 && opStack[opStack.length - 1] !== '(') {
          outputQueue.push(opStack.pop());
        }
        if (opStack.length === 0) return null;
        opStack.pop();
      } else {
        return null;
      }
      lastToken = token;
    }

    while (opStack.length > 0) {
      const op = opStack.pop();
      if (op === '(' || op === ')') return null;
      outputQueue.push(op);
    }

    const evalStack = [];
    for (const token of outputQueue) {
      if (typeof token === 'number') {
        evalStack.push(token);
      } else {
        if (evalStack.length < 2) return null;
        const b = evalStack.pop();
        const a = evalStack.pop();
        let res;
        switch (token) {
          case '+': res = a + b; break;
          case '-': res = a - b; break;
          case '*': res = a * b; break;
          case '/':
            if (b === 0) return 'Infinity';
            res = a / b;
            break;
          case '%': res = a % b; break;
          case '^': res = Math.pow(a, b); break;
          default: return null;
        }
        evalStack.push(res);
      }
    }

    return evalStack.length === 1 ? evalStack[0] : null;
  }

  // Master Math & Tuition Calculator Function
  function evaluateMathAndTuition(query, lang = 'th') {
    if (!query || typeof query !== 'string') return null;
    const clean = query.trim();
    const isEn = lang === 'en';

    // 1. Tuition Installment / Deferment Breakdown
    const installmentRegexTh = /(?:ค่าเทอม|ค่าธรรมเนียม|ยอดเงิน|เงิน)?\s*([0-9,]+(?:\.[0-9]+)?)\s*(?:บาท)?\s*(?:แบ่ง|ผ่อน|จ่าย|ขอผ่อนผัน|แบ่งจ่าย|หาร)\s*([0-9]+)\s*งวด/i;
    const installmentRegexEn = /(?:tuition|fee|amount)?\s*([0-9,]+(?:\.[0-9]+)?)\s*(?:baht|thb)?\s*(?:in|into|for|divide by|over)?\s*([0-9]+)\s*(?:installments|terms|parts)/i;

    let match = clean.match(installmentRegexTh) || clean.match(installmentRegexEn);
    if (match) {
      const total = parseFloat(match[1].replace(/,/g, ''));
      const parts = parseInt(match[2], 10);
      if (!isNaN(total) && !isNaN(parts) && parts > 0) {
        const perPart = total / parts;
        if (isEn) {
          return `🧮 **Tuition Installment Calculation (SSRU Deferment Breakdown):**\n\n` +
            `• Total Tuition: **${formatNumber(total)} THB**\n` +
            `• Installments: **${parts} payments**\n` +
            `• Estimated Payment per Installment: **${formatNumber(perPart)} THB / installment**\n\n` +
            `📌 *Note:* According to the SSRU Office of the Registrar and Student Development Division, deferment is submitted via reg.ssru.ac.th during the academic calendar enrollment period. The 1st installment is typically paid at registration, followed by subsequent scheduled deadlines.`;
        }
        return `🧮 **การคำนวณแบ่งจ่ายค่าธรรมเนียมการศึกษา (Tuition Installment Breakdown):**\n\n` +
          `• ยอดค่าเทอมรวม: **${formatNumber(total)} บาท**\n` +
          `• จำนวนงวดที่ขอผ่อนผัน: **${parts} งวด**\n` +
          `• ค่างวดโดยประมาณ: **${formatNumber(perPart)} บาท / งวด**\n\n` +
          `📌 *คำแนะนำ:* นักศึกษาสามารถยื่นคำร้องขอผ่อนผันค่าเทอมออนไลน์ผ่านระบบ reg.ssru.ac.th ตามปฏิทินการศึกษา โดยงวดที่ 1 ชำระช่วงลงทะเบียนเรียน และงวดถัดไปชำระตามกำหนดที่มหาวิทยาลัยประกาศค่ะ`;
      }
    }

    // 2. Tuition Credit Calculation
    const creditRegexTh = /([0-9]+)\s*หน่วยกิต(?:\s*(?:หน่วยกิตละ|ละ)\s*([0-9,]+(?:\.[0-9]+)?)\s*(?:บาท)?)?(?:\s*(?:รวม|บวก|และ)?(?:\s*(?:ค่าบำรุง(?:การศึกษา)?|ค่าธรรมเนียม))?\s*([0-9,]+(?:\.[0-9]+)?))?/i;
    const creditRegexEn = /([0-9]+)\s*credits?(?:\s*(?:at|@)\s*([0-9,]+(?:\.[0-9]+)?)\s*(?:baht)?)?(?:\s*(?:\+|plus|fee|maintenance)\s*([0-9,]+(?:\.[0-9]+)?))?/i;

    match = clean.match(creditRegexTh) || clean.match(creditRegexEn);
    if (match) {
      const credits = parseInt(match[1], 10);
      const rate = match[2] ? parseFloat(match[2].replace(/,/g, '')) : 500;
      const fee = match[3] ? parseFloat(match[3].replace(/,/g, '')) : 0;
      const creditSubtotal = credits * rate;
      const grandTotal = creditSubtotal + fee;

      if (isEn) {
        return `🧮 **Tuition Credit Fee Calculation:**\n\n` +
          `• Registered Credits: **${credits} credits**\n` +
          `• Rate per Credit: **${formatNumber(rate)} THB / credit**\n` +
          `• Credits Subtotal: **${formatNumber(creditSubtotal)} THB**\n` +
          (fee > 0 ? `• University Maintenance / Fixed Fees: **${formatNumber(fee)} THB**\n` : '') +
          `• **Estimated Total Tuition: ${formatNumber(grandTotal)} THB**\n\n` +
          `📌 *Note:* Exact credit fees vary by program and faculty. You can print the official invoice from reg.ssru.ac.th.`;
      }
      return `🧮 **การคำนวณค่าเทอมตามหน่วยกิต (Credit Fee Calculation):**\n\n` +
        `• จำนวนหน่วยกิตที่ลงเรียน: **${credits} หน่วยกิต**\n` +
        `• ค่าหน่วยกิตละ: **${formatNumber(rate)} บาท / หน่วยกิต**\n` +
        `• ยอดรวมค่าหน่วยกิต: **${formatNumber(creditSubtotal)} บาท**\n` +
        (fee > 0 ? `• ค่าธรรมเนียมบำรุงการศึกษา: **${formatNumber(fee)} บาท**\n` : '') +
        `• **ยอดรวมค่าธรรมเนียมโดยประมาณ: ${formatNumber(grandTotal)} บาท**\n\n` +
        `📌 *คำแนะนำ:* อัตราค่าหน่วยกิตและค่าธรรมเนียมขึ้นอยู่กับหลักสูตรและคณะ สามารถตรวจสอบใบแจ้งชำระเงินจริง (Invoice) ได้ที่ระบบ e-Regis (reg.ssru.ac.th) ค่ะ`;
    }

    // 3. Discount / Scholarship Percentage Calculation
    const discountRegex = /(?:ค่าเทอม|ราคา|ยอดเงิน)?\s*([0-9,]+(?:\.[0-9]+)?)\s*(?:บาท)?\s*(?:ได้ทุน|ลด|ส่วนลด|หัก)?\s*([0-9,]+(?:\.[0-9]+)?)\s*%/i;
    const percentOfRegex = /([0-9,]+(?:\.[0-9]+)?)\s*%\s*(?:ของ|จาก|of)\s*([0-9,]+(?:\.[0-9]+)?)/i;

    let pMatch = clean.match(percentOfRegex);
    if (pMatch) {
      const pct = parseFloat(pMatch[1].replace(/,/g, ''));
      const base = parseFloat(pMatch[2].replace(/,/g, ''));
      if (!isNaN(pct) && !isNaN(base)) {
        const result = (pct / 100) * base;
        if (isEn) {
          return `🧮 **Percentage Calculation:**\n\n` +
            `• Formula: ${pct}% × ${formatNumber(base)}\n` +
            `• **Result: ${formatNumber(result)}**`;
        }
        return `🧮 **การคำนวณร้อยละ / เปอร์เซ็นต์:**\n\n` +
          `• วิธีคำนวณ: ${pct}% × ${formatNumber(base)}\n` +
          `• **ผลลัพธ์: ${formatNumber(result)}**`;
      }
    }

    let dMatch = clean.match(discountRegex);
    if (dMatch && clean.includes('%')) {
      const total = parseFloat(dMatch[1].replace(/,/g, ''));
      const pct = parseFloat(dMatch[2].replace(/,/g, ''));
      if (!isNaN(total) && !isNaN(pct)) {
        const discountAmount = (pct / 100) * total;
        const netPay = total - discountAmount;
        if (isEn) {
          return `🧮 **Scholarship / Discount Calculation:**\n\n` +
            `• Original Amount: **${formatNumber(total)} THB**\n` +
            `• Scholarship / Discount (${pct}%): **-${formatNumber(discountAmount)} THB**\n` +
            `• **Net Amount to Pay: ${formatNumber(netPay)} THB**`;
        }
        return `🧮 **การคำนวณส่วนลด / ทุนการศึกษา:**\n\n` +
          `• ยอดเดิม: **${formatNumber(total)} บาท**\n` +
          `• ส่วนลด / ทุนที่ได้รับ (${pct}%): **-${formatNumber(discountAmount)} บาท**\n` +
          `• **ยอดสุทธิที่ต้องชำระ: ${formatNumber(netPay)} บาท**`;
      }
    }

    // 4. Rate per unit x Quantity / Daily / Monthly Multiplier
    // e.g. "วันละ 120 บาท 30 วัน", "30 วัน วันละ 120 บาท", "เดือนละ 3500 บาท 12 เดือน"
    const ratePatternTh1 = /(?:ละ|วันละ|คนละ|เดือนละ|ปีละ|ชิ้นละ|ตัวละ|ข้อละ|หน่วยละ|รายการละ)\s*([0-9,]+(?:\.[0-9]+)?)\s*(?:บาท)?\s*(?:จำนวน|ทั้งหมด)?\s*([0-9,]+(?:\.[0-9]+)?)\s*(?:วัน|คน|เดือน|ปี|ชิ้น|ตัว|ชุด|อัน|ครั้ง|รอบ|หน่วย)/i;
    const ratePatternTh2 = /([0-9,]+(?:\.[0-9]+)?)\s*(?:วัน|คน|เดือน|ปี|ชิ้น|ตัว|ชุด|อัน|ครั้ง|รอบ|หน่วย)\s*(?:ละ|วันละ|คนละ|เดือนละ|ปีละ|ชิ้นละ|ตัวละ|ข้อละ|หน่วยละ|รายการละ)\s*([0-9,]+(?:\.[0-9]+)?)\s*(?:บาท)?/i;
    const ratePatternEn1 = /(?:at|@)?\s*([0-9,]+(?:\.[0-9]+)?)\s*(?:baht|thb|\$)?\s*(?:per day|per month|per person|each|per unit)\s*(?:for)?\s*([0-9,]+(?:\.[0-9]+)?)\s*(?:days|months|people|units|items)/i;
    const ratePatternEn2 = /([0-9,]+(?:\.[0-9]+)?)\s*(?:days|months|people|units|items)\s*(?:at|@)\s*([0-9,]+(?:\.[0-9]+)?)\s*(?:baht|thb|\$)?\s*(?:each|per day|per month|per person|per unit)?/i;

    let rMatch = clean.match(ratePatternTh1) || clean.match(ratePatternEn1);
    let rateVal, countVal;
    if (rMatch) {
      rateVal = parseFloat(rMatch[1].replace(/,/g, ''));
      countVal = parseFloat(rMatch[2].replace(/,/g, ''));
    } else {
      rMatch = clean.match(ratePatternTh2) || clean.match(ratePatternEn2);
      if (rMatch) {
        countVal = parseFloat(rMatch[1].replace(/,/g, ''));
        rateVal = parseFloat(rMatch[2].replace(/,/g, ''));
      }
    }

    if (rMatch && !isNaN(rateVal) && !isNaN(countVal)) {
      const totalMultiplier = rateVal * countVal;
      if (isEn) {
        return `🧮 **Quantity & Unit Rate Calculation:**\n\n` +
          `• Rate per Unit: **${formatNumber(rateVal)}**\n` +
          `• Quantity / Duration: **${formatNumber(countVal)}**\n` +
          `• Formula: ${formatNumber(rateVal)} × ${formatNumber(countVal)}\n` +
          `• **Total: ${formatNumber(totalMultiplier)}**`;
      }
      return `🧮 **การคำนวณอัตราต่อหน่วยและจำนวน (Unit Rate & Total):**\n\n` +
        `• อัตราต่อหน่วย: **${formatNumber(rateVal)}**\n` +
        `• จำนวน / ระยะเวลา: **${formatNumber(countVal)}**\n` +
        `• วิธีคิด: ${formatNumber(rateVal)} × ${formatNumber(countVal)}\n` +
        `• **ยอดรวมทั้งหมด: ${formatNumber(totalMultiplier)}**`;
    }

    // 5. Natural Thai / English Arithmetic Words
    let expr = clean
      .replace(/(?:คำนวณ|หาค่า|ช่วยคิดเลข|ช่วยคิดหน่อย|คิดเลข|เลข|what is|calculate|solve)\s*:?/gi, '')
      .replace(/(?:ได้เท่าไหร่|เท่ากับเท่าไหร่|ได้เท่าไร|เท่ากับอะไร|คือเท่าไหร่|เหลือเท่าไหร่|จะเป็นเงินกี่บาท|เป็นเงินกี่บาท|กี่บาท|\?)/gi, '')
      .trim();

    expr = expr
      .replace(/\s*(?:บวก|plus|add)\s*/gi, ' + ')
      .replace(/\s*(?:ลบ|minus|subtract)\s*/gi, ' - ')
      .replace(/\s*(?:คูณ|times|multiplied by)\s*/gi, ' * ')
      .replace(/\s*(?:หารด้วย|หาร|divided by|divide)\s*/gi, ' / ')
      .replace(/\s*(?:ยกกำลัง|power|pow)\s*/gi, ' ^ ')
      .replace(/×/g, '*')
      .replace(/÷/g, '/');

    if (/[\+\-\*\/\^\%]/.test(expr) && /\d/.test(expr)) {
      const sanitized = expr.replace(/[^\d\+\-\*\/\^\%\(\)\.\,\s]/g, '').trim();
      if (sanitized && /[\+\-\*\/\^]/.test(sanitized)) {
        const res = safeEvalArithmetic(sanitized);
        if (res !== null) {
          const formattedRes = formatNumber(res);
          if (isEn) {
            return `🧮 **Calculation Result:**\n\n` +
              `• Expression: \`${sanitized.replace(/\s+/g, ' ')}\`\n` +
              `• **Answer: ${formattedRes}**`;
          }
          return `🧮 **ผลการคำนวณ:**\n\n` +
            `• โจทย์: \`${sanitized.replace(/\s+/g, ' ')}\`\n` +
            `• **คำตอบ: ${formattedRes}**`;
        }
      }
    }

    return null;
  }

  function generateResponse(msg) {
    const lower = msg.toLowerCase();
    const lang = localStorage.getItem('language') || 'th';
    const isEn = lang === 'en' || /^[A-Za-z0-9\s\.,\?!'-]+$/.test(msg.trim());

    // 0. Check Math and Tuition Calculation
    const mathResult = evaluateMathAndTuition(msg, isEn ? 'en' : 'th');
    if (mathResult) {
      return mathResult;
    }

    for (const item of SSRU_RESPONSES) {
      if (item.keywords.some(kw => lower.includes(kw))) {
        return isEn ? (item.responseEn || item.response) : item.response;
      }
    }

    if (lower.includes('สวัสดี') || lower.includes('หวัดดี') || lower.includes('hi') || lower.includes('hello')) {
      return isEn
        ? 'Hello! I am SSRU Chatbot, your AI assistant for Suan Sunandha Rajabhat University. How can I help you today?'
        : 'สวัสดีค่ะ มีอะไรให้ SSRU Chatbot ช่วยเหลือเกี่ยวกับการเรียนการสอนหรือเรื่องในมหาวิทยาลัยวันนี้ไหมคะ?';
    }

    if (lower.includes('ขอบคุณ') || lower.includes('ขอบใจ') || lower.includes('thanks') || lower.includes('thank')) {
      return isEn
        ? 'You are very welcome! Please feel free to ask if you have any further questions about SSRU.'
        : 'ยินดีให้บริการค่ะ มีเรื่องอื่นต้องการสอบถามเพิ่มเติมบอกได้เสมอเลยนะคะ';
    }

    if (isEn) {
      return `Thank you for your inquiry. Regarding "${msg}", you can find further details and official announcements on the Registrar website reg.ssru.ac.th.`;
    }

    return `ขอบคุณสำหรับคำถามนะคะ สำหรับเรื่อง "${msg}" นักศึกษาสามารถติดตามรายละเอียดเพิ่มเติมได้ที่หน่วยงานที่เกี่ยวข้อง หรือค้นหาในเว็บไซต์หลักของมหาวิทยาลัย www.ssru.ac.th ค่ะ`;
  }

  function scrollToBottom() {
    if (chatMessages) {
      chatMessages.scrollTop = chatMessages.scrollHeight;
    }
  }

  function toggleSendButtonState() {
    if (!userInput || !btnSend) return;
    if (userInput.value.trim() !== '' || Boolean(pendingImageDataUrl)) {
      btnSend.classList.add('active');
    } else {
      btnSend.classList.remove('active');
    }
  }

  function setAiPanelOpen(isOpen) {
    if (!aiModelPanel || !btnAiModel) return;
    aiModelPanel.classList.toggle('hidden', !isOpen);
    aiModelPanel.classList.toggle('flex', isOpen);
    btnAiModel.setAttribute('aria-expanded', String(isOpen));
  }

  function updateAiModelIndicator() {
    const isEn = (localStorage.getItem('language') || 'th') === 'en';
    if (aiModelIndicator) {
      if (aiProvider === 'ollama' && selectedOllamaModel) {
        aiModelIndicator.textContent = `Ollama: ${selectedOllamaModel}`;
      } else {
        aiModelIndicator.textContent = 'SSRU Auto';
      }
    }
    if (autoAiCheck) {
      autoAiCheck.classList.toggle('hidden', aiProvider === 'ollama' && Boolean(selectedOllamaModel));
    }
    if (btnSelectAutoAi) {
      const isAuto = aiProvider !== 'ollama' || !selectedOllamaModel;
      btnSelectAutoAi.classList.toggle('border-primary-pink', isAuto);
      btnSelectAutoAi.classList.toggle('bg-pink-50/50', isAuto);
    }

    const panelTitle = document.getElementById('ai-panel-title');
    const autoTitle = document.getElementById('auto-ai-title');
    const autoDesc = document.getElementById('auto-ai-desc');
    const secLabel = document.getElementById('ollama-section-label');
    if (panelTitle) panelTitle.textContent = isEn ? 'Select AI Engine (AI / Ollama)' : 'เลือกตัวช่วยตอบ (AI / Ollama)';
    if (autoTitle) autoTitle.textContent = 'SSRU Auto (RAG + Gemini)';
    if (autoDesc) autoDesc.textContent = isEn ? 'Live SSRU registrar search & math calculator' : 'ค้นหาข้อมูลทะเบียน SSRU สดและคำนวณอัตโนมัติ';
    if (secLabel) secLabel.textContent = isEn ? 'Local Ollama Models' : 'โมเดล Ollama ในเครื่อง';
    if (customOllamaInput) customOllamaInput.placeholder = isEn ? 'Model tag e.g. qwen2.5:7b' : 'ระบุชื่อโมเดล เช่น qwen2.5:7b';
  }

  function selectAiEngine(provider, modelName = '') {
    aiProvider = provider === 'ollama' ? 'ollama' : 'auto';
    selectedOllamaModel = aiProvider === 'ollama' ? String(modelName || '').trim() : '';
    localStorage.setItem('ssru_ai_provider', aiProvider);
    localStorage.setItem('ssru_ollama_model', selectedOllamaModel);
    updateAiModelIndicator();
    renderOllamaModels();
    setAiPanelOpen(false);
    if (typeof window.showToast === 'function') {
      const isEn = (localStorage.getItem('language') || 'th') === 'en';
      const msg = aiProvider === 'ollama' && selectedOllamaModel
        ? (isEn ? `Switched to Ollama: ${selectedOllamaModel}` : `เปลี่ยนตัวช่วยตอบเป็น Ollama (${selectedOllamaModel})`)
        : (isEn ? 'Switched to SSRU Auto' : 'เปลี่ยนเป็นโหมดอัตโนมัติ (SSRU Auto)');
      window.showToast(msg, 'fa-microchip');
    }
  }

  function renderOllamaModels() {
    if (!ollamaModelList) return;
    const isEn = (localStorage.getItem('language') || 'th') === 'en';

    if (ollamaStatusPill) {
      ollamaStatusPill.textContent = ollamaState.online
        ? (isEn ? 'Online' : 'ออนไลน์')
        : (isEn ? 'Offline' : 'ออฟไลน์');
      ollamaStatusPill.className = ollamaState.online
        ? 'text-[11px] font-medium px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200'
        : 'text-[11px] font-medium px-2 py-0.5 rounded-full bg-slate-100 text-slate-500 border border-slate-200';
    }

    ollamaModelList.innerHTML = '';

    if (!ollamaState.online) {
      const msgBox = document.createElement('div');
      msgBox.className = 'p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 text-[11px] text-slate-500 dark:text-slate-300 leading-relaxed';
      msgBox.textContent = isEn
        ? `Ollama is not running at ${ollamaState.baseUrl}. Start Ollama and click refresh.`
        : `ยังไม่พบ Ollama ที่ ${ollamaState.baseUrl} — กรุณาเปิดโปรแกรม Ollama แล้วกดรีเฟรช (หรือพิมพ์ชื่อโมเดลด้านล่างไว้ก่อนได้)`;
      ollamaModelList.appendChild(msgBox);
      return;
    }

    if (!Array.isArray(ollamaState.models) || ollamaState.models.length === 0) {
      const emptyEl = document.createElement('div');
      emptyEl.className = 'p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 text-[11px] text-slate-500 text-center';
      emptyEl.textContent = isEn
        ? 'No models installed yet. Run: ollama pull llama3.2'
        : 'ยังไม่มีโมเดลใน Ollama (รันคำสั่ง: ollama pull llama3.2)';
      ollamaModelList.appendChild(emptyEl);
      return;
    }

    ollamaState.models.forEach(m => {
      const isActive = aiProvider === 'ollama' && selectedOllamaModel === m.name;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = isActive
        ? 'w-full text-left p-2.5 rounded-xl border border-primary-pink bg-pink-50/60 dark:bg-pink-950/30 flex items-center justify-between gap-2 cursor-pointer transition-all'
        : 'w-full text-left p-2.5 rounded-xl border border-slate-200 dark:border-slate-700 hover:border-primary-pink flex items-center justify-between gap-2 cursor-pointer transition-all';

      const infoWrap = document.createElement('div');
      infoWrap.className = 'min-w-0';

      const nameRow = document.createElement('div');
      nameRow.className = 'text-xs font-semibold text-slate-800 dark:text-white truncate flex items-center gap-1.5';
      const nameSpan = document.createElement('span');
      nameSpan.textContent = m.name;
      nameRow.appendChild(nameSpan);

      if (m.isVision) {
        const vBadge = document.createElement('span');
        vBadge.className = 'text-[9.5px] px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-700 font-semibold';
        vBadge.textContent = 'Vision';
        nameRow.appendChild(vBadge);
      }

      const meta = document.createElement('div');
      meta.className = 'text-[10.5px] text-slate-400 truncate';
      meta.textContent = [m.parameterSize, m.sizeLabel, m.family].filter(Boolean).join(' · ') || 'Ollama Model';

      infoWrap.appendChild(nameRow);
      infoWrap.appendChild(meta);
      btn.appendChild(infoWrap);

      if (isActive) {
        const check = document.createElement('i');
        check.className = 'fa-solid fa-circle-check text-primary-pink text-sm flex-shrink-0';
        btn.appendChild(check);
      }

      btn.addEventListener('click', () => selectAiEngine('ollama', m.name));
      ollamaModelList.appendChild(btn);
    });
  }

  async function fetchOllamaModels(showFeedback = false) {
    try {
      const apiUrl = (window.location.origin && window.location.origin.startsWith('http'))
        ? '/api/ollama/models'
        : 'http://localhost:3000/api/ollama/models';
      const res = await fetch(apiUrl);
      const data = await res.json();
      ollamaState = {
        online: Boolean(data && data.online),
        models: (data && Array.isArray(data.models)) ? data.models : [],
        baseUrl: (data && data.baseUrl) || 'http://localhost:11434',
        error: (data && data.error) || ''
      };
    } catch (err) {
      ollamaState = { online: false, models: [], baseUrl: 'http://localhost:11434', error: err.message };
    }
    renderOllamaModels();
    if (showFeedback && typeof window.showToast === 'function') {
      const isEn = (localStorage.getItem('language') || 'th') === 'en';
      window.showToast(
        ollamaState.online
          ? (isEn ? `Found ${ollamaState.models.length} Ollama model(s)` : `พบโมเดล Ollama ${ollamaState.models.length} รายการ`)
          : (isEn ? 'Ollama is offline' : 'ยังไม่สามารถเชื่อมต่อ Ollama ได้'),
        ollamaState.online ? 'fa-circle-check' : 'fa-triangle-exclamation'
      );
    }
  }

  function setupEventListeners() {
    if (btnAiModel && aiModelPanel) {
      btnAiModel.addEventListener('click', (e) => {
        e.stopPropagation();
        const willOpen = aiModelPanel.classList.contains('hidden');
        setAiPanelOpen(willOpen);
        if (willOpen) fetchOllamaModels(false);
      });
      document.addEventListener('click', (e) => {
        if (!aiModelPanel.classList.contains('hidden') && !aiModelPanel.contains(e.target) && !btnAiModel.contains(e.target)) {
          setAiPanelOpen(false);
        }
      });
    }

    if (btnSelectAutoAi) {
      btnSelectAutoAi.addEventListener('click', () => selectAiEngine('auto', ''));
    }

    if (btnRefreshOllama) {
      btnRefreshOllama.addEventListener('click', () => fetchOllamaModels(true));
    }

    if (customOllamaForm && customOllamaInput) {
      customOllamaForm.addEventListener('submit', (e) => {
        e.preventDefault();
        const modelName = customOllamaInput.value.trim();
        if (!modelName) return;
        customOllamaInput.value = '';
        selectAiEngine('ollama', modelName);
      });
    }

    if (userInput) {
      userInput.addEventListener('input', toggleSendButtonState);
      userInput.addEventListener('paste', (e) => {
        const items = e.clipboardData && e.clipboardData.items;
        if (!items) return;
        for (const item of items) {
          if (item.type && item.type.startsWith('image/')) {
            const file = item.getAsFile();
            if (file) {
              e.preventDefault();
              setPendingImage(file);
              break;
            }
          }
        }
      });
    }

    if (btnAttachImage && chatImageInput) {
      btnAttachImage.addEventListener('click', () => chatImageInput.click());
      chatImageInput.addEventListener('change', async (e) => {
        const file = e.target.files && e.target.files[0];
        chatImageInput.value = '';
        if (file) {
          await setPendingImage(file, false);
          if (userInput) userInput.focus();
        }
      });
    }

    if (btnRemoveChatImage) {
      btnRemoveChatImage.addEventListener('click', clearPendingImage);
    }

    if (chatMessages) {
      chatMessages.addEventListener('dragover', (e) => {
        if (e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files')) {
          e.preventDefault();
        }
      });
      chatMessages.addEventListener('drop', (e) => {
        const files = e.dataTransfer && e.dataTransfer.files;
        if (files && files[0] && files[0].type && files[0].type.startsWith('image/')) {
          e.preventDefault();
          setPendingImage(files[0]);
        }
      });
    }

    if (chatForm) {
      chatForm.addEventListener('submit', (e) => {
        e.preventDefault();
        if (userInput) sendMessage(userInput.value);
      });
    }

    if (btnNewChat) {
      btnNewChat.addEventListener('click', startNewChat);
    }

    if (btnClearChat) {
      btnClearChat.addEventListener('click', () => {
        const currentChat = getCurrentChat();
        if (currentChat) {
          currentChat.messages = [getWelcomeMessage()];
          saveHistoryToStorage();
          renderTranscript(currentChat.messages);
        }
      });
    }

    if (btnClearAllChats) {
      btnClearAllChats.addEventListener('click', openClearAllModal);
    }

    if (quickPromptsContainer) {
      quickPromptsContainer.addEventListener('click', (e) => {
        const chip = e.target.closest('.prompt-chip');
        if (chip) {
          const currentLang = localStorage.getItem('language') || 'th';
          const promptText = (currentLang === 'en' && chip.dataset.promptEn)
            ? chip.dataset.promptEn
            : (chip.dataset.prompt || chip.dataset.promptEn);
          if (promptText) {
            sendMessage(promptText);
          }
        }
      });
    }

    const btnLangToggle = document.getElementById('btn-lang-toggle');
    if (btnLangToggle) {
      btnLangToggle.addEventListener('click', () => {
        const current = localStorage.getItem('language') || 'th';
        const nextLang = current === 'en' ? 'th' : 'en';
        localStorage.setItem('language', nextLang);
        if (typeof window.applyAppLanguage === 'function') {
          window.applyAppLanguage(nextLang);
        } else {
          onLanguageChanged(nextLang);
        }
      });
    }

    if (mobileToggle) {
      mobileToggle.addEventListener('click', () => {
        if (sidebar) sidebar.classList.add('open');
        if (sidebarOverlay) sidebarOverlay.classList.add('active');
      });
    }

    if (sidebarOverlay) {
      sidebarOverlay.addEventListener('click', closeSidebarMobile);
    }

    const btnLogout = document.getElementById('btn-logout');
    const logoutModal = document.getElementById('logout-modal');
    const btnCancelLogout = document.getElementById('btn-cancel-logout');
    const btnConfirmLogout = document.getElementById('btn-confirm-logout');

    const clearAllModal = document.getElementById('clear-all-modal');
    const btnCancelClearAll = document.getElementById('btn-cancel-clear-all');
    const btnConfirmClearAll = document.getElementById('btn-confirm-clear-all');

    if (btnLogout) {
      btnLogout.addEventListener('click', (e) => {
        e.preventDefault();
        openLogoutModal();
      });
    }

    if (btnCancelLogout) {
      btnCancelLogout.addEventListener('click', closeLogoutModal);
    }

    if (logoutModal) {
      logoutModal.addEventListener('click', (e) => {
        if (e.target === logoutModal) closeLogoutModal();
      });
    }

    if (btnConfirmLogout) {
      btnConfirmLogout.addEventListener('click', () => {
        localStorage.removeItem('currentUser');
        window.location.href = 'login.html';
      });
    }

    if (btnCancelClearAll) {
      btnCancelClearAll.addEventListener('click', closeClearAllModal);
    }

    if (clearAllModal) {
      clearAllModal.addEventListener('click', (e) => {
        if (e.target === clearAllModal) closeClearAllModal();
      });
    }

    if (btnConfirmClearAll) {
      btnConfirmClearAll.addEventListener('click', clearAllChats);
    }

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        closeLogoutModal();
        closeClearAllModal();
      }
    });
  }

  function openLogoutModal() {
    const logoutModal = document.getElementById('logout-modal');
    const logoutModalCard = document.getElementById('logout-modal-card');
    if (logoutModal && logoutModalCard) {
      logoutModal.classList.remove('opacity-0', 'pointer-events-none');
      logoutModal.classList.add('opacity-100', 'pointer-events-auto');
      logoutModalCard.classList.remove('scale-95');
      logoutModalCard.classList.add('scale-100');
    }
  }

  function closeLogoutModal() {
    const logoutModal = document.getElementById('logout-modal');
    const logoutModalCard = document.getElementById('logout-modal-card');
    if (logoutModal && logoutModalCard) {
      logoutModal.classList.remove('opacity-100', 'pointer-events-auto');
      logoutModal.classList.add('opacity-0', 'pointer-events-none');
      logoutModalCard.classList.remove('scale-100');
      logoutModalCard.classList.add('scale-95');
    }
  }

  function openClearAllModal() {
    const clearAllModal = document.getElementById('clear-all-modal');
    const clearAllModalCard = document.getElementById('clear-all-modal-card');
    if (clearAllModal && clearAllModalCard) {
      clearAllModal.classList.remove('opacity-0', 'pointer-events-none');
      clearAllModal.classList.add('opacity-100', 'pointer-events-auto');
      clearAllModalCard.classList.remove('scale-95');
      clearAllModalCard.classList.add('scale-100');
    }
  }

  function closeClearAllModal() {
    const clearAllModal = document.getElementById('clear-all-modal');
    const clearAllModalCard = document.getElementById('clear-all-modal-card');
    if (clearAllModal && clearAllModalCard) {
      clearAllModal.classList.remove('opacity-100', 'pointer-events-auto');
      clearAllModal.classList.add('opacity-0', 'pointer-events-none');
      clearAllModalCard.classList.remove('scale-100');
      clearAllModalCard.classList.add('scale-95');
    }
  }

  function closeSidebarMobile() {
    if (sidebar) sidebar.classList.remove('open');
    if (sidebarOverlay) sidebarOverlay.classList.remove('active');
  }

  function formatText(str) {
    if (!str) return '';
    let formatted = escapeHtml(str);
    return formatted.replace(/\n/g, '<br>');
  }

  function escapeHtml(str) {
    return str
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#039;");
  }

  // Comprehensive language change handler
  function onLanguageChanged(newLang) {
    const lang = newLang || localStorage.getItem('language') || 'th';

    // 1. Update Lang indicator button in header if present
    const langIndicator = document.getElementById('lang-indicator');
    if (langIndicator) {
      langIndicator.textContent = lang.toUpperCase();
    }

    // 2. Update default titles of chats in history
    if (Array.isArray(historyData)) {
      let changed = false;
      historyData.forEach(h => {
        if (h.isCustomTitle) return;
        if (h.title === 'การสนทนาใหม่' && lang === 'en') {
          h.title = 'New Chat';
          changed = true;
        } else if (h.title === 'New Chat' && lang === 'th') {
          h.title = 'การสนทนาใหม่';
          changed = true;
        }
      });
      if (changed) {
        saveHistoryToStorage();
      }
      renderHistoryList();
    }

    // 3. Re-render transcript of current chat with active language
    const currentChat = getCurrentChat();
    if (currentChat && currentChat.messages) {
      renderTranscript(currentChat.messages);
    }
    updateAiModelIndicator();
    renderOllamaModels();
  }

  // Window Event Listeners
  window.addEventListener('languageChange', (e) => {
    onLanguageChanged(e.detail && e.detail.language);
  });

  window.addEventListener('storage', (e) => {
    if (e.key === 'language') {
      onLanguageChanged(e.newValue);
    }
    if (e.key === 'currentUser' && e.newValue) {
      try {
        renderSidebarUser(JSON.parse(e.newValue));
      } catch (err) { }
    }
  });

  window.addEventListener('chatHistoryCleared', () => {
    startNewChat();
  });

  window.addEventListener('sendChatPrompt', (e) => {
    const promptText = e.detail && e.detail.prompt;
    if (promptText) {
      sendMessage(promptText);
    }
  });

  // Initial sync of language indicator on page load
  const initialLang = localStorage.getItem('language') || 'th';
  const initialLangIndicator = document.getElementById('lang-indicator');
  if (initialLangIndicator) {
    initialLangIndicator.textContent = initialLang.toUpperCase();
  }
});