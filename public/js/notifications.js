// Registration Notification System for SSRU Chatbot
document.addEventListener('DOMContentLoaded', () => {
  const bellBtn = document.getElementById('btn-notif-bell');
  const badgeEl = document.getElementById('notif-badge');
  const panelEl = document.getElementById('notif-panel');
  const listEl = document.getElementById('notif-list');
  const statusPill = document.getElementById('notif-status-pill');

  const testBtn = document.getElementById('btn-test-reg-notif');
  const refreshBtn = document.getElementById('btn-refresh-notifs');
  const markAllBtn = document.getElementById('btn-mark-all-read');
  const browserNotifBtn = document.getElementById('btn-enable-browser-notif');

  const reminderForm = document.getElementById('custom-reminder-form');
  const reminderTitleInput = document.getElementById('reminder-title-input');
  const reminderTimeInput = document.getElementById('reminder-time-input');

  const bannerEl = document.getElementById('reg-alert-banner');
  const bannerTitleEl = document.getElementById('reg-banner-title');
  const bannerDescEl = document.getElementById('reg-banner-desc');
  const bannerAskBtn = document.getElementById('btn-banner-ask');
  const bannerCloseBtn = document.getElementById('btn-close-reg-banner');

  if (!bellBtn || !panelEl || !listEl) return;

  let serverNotifications = [];
  let activeBannerPrompt = {
    th: 'ขั้นตอนการลงทะเบียนเรียนและปฏิทินวิชาการ',
    en: 'Course Registration Procedures & Academic Calendar'
  };

  function getUserKey() {
    try {
      const raw = localStorage.getItem('currentUser');
      if (raw) {
        const u = JSON.parse(raw);
        if (u && (u.studentId || u.id || u.email)) {
          return String(u.studentId || u.id || u.email).trim().toLowerCase();
        }
      }
    } catch (e) { }
    return 'guest';
  }

  function getReadIdsKey() {
    return 'ssru_reg_read_ids_' + getUserKey();
  }

  function getRemindersKey() {
    return 'ssru_reg_reminders_' + getUserKey();
  }

  function getLang() {
    return localStorage.getItem('language') || 'th';
  }

  function isNotifEnabled() {
    return localStorage.getItem('notification') !== 'false';
  }

  function getReadIds() {
    try {
      const parsed = JSON.parse(localStorage.getItem(getReadIdsKey()) || '[]');
      return Array.isArray(parsed) ? parsed : [];
    } catch (e) {
      return [];
    }
  }

  function saveReadIds(ids) {
    localStorage.setItem(getReadIdsKey(), JSON.stringify(Array.from(new Set(ids))));
  }

  function getReminders() {
    try {
      const parsed = JSON.parse(localStorage.getItem(getRemindersKey()) || '[]');
      return Array.isArray(parsed) ? parsed : [];
    } catch (e) {
      return [];
    }
  }

  function saveReminders(items) {
    localStorage.setItem(getRemindersKey(), JSON.stringify(items));
  }

  function notifyToast(message, icon = 'fa-bell') {
    if (typeof window.showToast === 'function') {
      window.showToast(message, icon);
    }
  }

  const emailToggle = document.getElementById('email-notif-toggle');
  const emailInput = document.getElementById('email-notif-input');
  const saveEmailBtn = document.getElementById('btn-save-email');
  const testEmailBtn = document.getElementById('btn-test-email');

  function getEmailSettings() {
    try {
      return JSON.parse(localStorage.getItem('ssru_email_notif_' + getUserKey()) || '{}');
    } catch (e) { return {}; }
  }

  function getCurrentUserEmail() {
    try {
      const raw = localStorage.getItem('currentUser');
      if (raw) {
        const u = JSON.parse(raw);
        if (u && u.email && /^\S+@\S+\.\S+$/.test(String(u.email).trim())) {
          return String(u.email).trim();
        }
      }
    } catch (e) { }
    return '';
  }

  async function loadEmailSettings() {
    const s = getEmailSettings();
    if (emailToggle) emailToggle.checked = !!s.enabled;
    if (emailInput) emailInput.value = s.email || getCurrentUserEmail();

    try {
      const res = await fetch('/api/notifications/email-settings/' + encodeURIComponent(getUserKey()));
      if (!res.ok) return;
      const data = await res.json();
      if (data && data.ok && data.email) {
        if (emailToggle) emailToggle.checked = !!data.enabled;
        if (emailInput) emailInput.value = data.email;
        localStorage.setItem('ssru_email_notif_' + getUserKey(), JSON.stringify({
          email: data.email,
          enabled: !!data.enabled
        }));
      }
    } catch (e) { }
  }

  async function postJSON(url, body, method = 'POST') {
    const res = await fetch(url, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    if (!res.ok) {
      let msg = 'HTTP ' + res.status;
      try {
        const errData = await res.json();
        if (errData && errData.error) msg = errData.error;
      } catch (e) { }
      throw new Error(msg);
    }
    return res.json();
  }

  async function saveEmailSettings(options = {}) {
    const { quietWhenInvalid = false } = options;
    const isEn = getLang() === 'en';
    const email = emailInput ? emailInput.value.trim() : '';
    if (!/^\S+@\S+\.\S+$/.test(email)) {
      if (!quietWhenInvalid) {
        notifyToast(isEn ? 'Invalid email' : 'รูปแบบอีเมลไม่ถูกต้อง', 'fa-circle-exclamation');
      }
      return;
    }
    const enabled = emailToggle ? emailToggle.checked : false;
    try {
      await postJSON('/api/notifications/email-settings',
        { userKey: getUserKey(), email, enabled }, 'PUT');
      localStorage.setItem('ssru_email_notif_' + getUserKey(), JSON.stringify({ email, enabled }));
      notifyToast(
        isEn
          ? (enabled ? 'Email notifications enabled' : 'Email settings saved')
          : (enabled ? 'เปิดรับการแจ้งเตือนทุกอย่างทางอีเมลแล้ว' : 'บันทึกการตั้งค่าอีเมลแล้ว'),
        'fa-circle-check'
      );
      if (enabled) getReminders().filter(r => !r.triggered).forEach(syncReminderToServer);
    } catch (e) {
      notifyToast(isEn ? 'Could not save email settings' : 'บันทึกไม่สำเร็จ ลองใหม่อีกครั้ง', 'fa-triangle-exclamation');
    }
  }

  async function sendTestEmail() {
    const isEn = getLang() === 'en';
    const email = emailInput ? emailInput.value.trim() : '';
    if (!/^\S+@\S+\.\S+$/.test(email)) {
      notifyToast(isEn ? 'Please enter a valid email first' : 'กรุณากรอกอีเมลให้ถูกต้องก่อนทดสอบ', 'fa-circle-exclamation');
      return;
    }
    if (testEmailBtn) testEmailBtn.disabled = true;
    try {
      await postJSON('/api/notifications/email-test', { userKey: getUserKey(), email });
      notifyToast(
        isEn ? `Test email sent to ${email}` : `ส่งอีเมลทดสอบไปที่ ${email} แล้ว`,
        'fa-envelope-circle-check'
      );
    } catch (e) {
      notifyToast(
        (isEn ? 'Failed to send test email: ' : 'ส่งอีเมลทดสอบไม่สำเร็จ: ') + e.message,
        'fa-triangle-exclamation'
      );
    } finally {
      if (testEmailBtn) testEmailBtn.disabled = false;
    }
  }

  function sendEmailNotification(title, message, sourceUrl = 'https://reg.ssru.ac.th') {
    const s = getEmailSettings();
    if (!s.enabled || !s.email) return;
    postJSON('/api/notifications/send-email', {
      userKey: getUserKey(),
      title,
      message,
      sourceUrl
    }).catch(() => { });
  }

  function syncReminderToServer(r) {
    if (!getEmailSettings().enabled) return;
    postJSON('/api/notifications/email-reminders', {
      userKey: getUserKey(), clientId: r.id, title: r.title, dueAt: r.dueAt
    }).catch(() => { });
  }

  function deleteReminderOnServer(id) {
    fetch('/api/notifications/email-reminders/' + encodeURIComponent(getUserKey()) + '/' + encodeURIComponent(id),
      { method: 'DELETE' }).catch(() => { });
  }

  if (saveEmailBtn) saveEmailBtn.addEventListener('click', () => saveEmailSettings());
  if (testEmailBtn) testEmailBtn.addEventListener('click', sendTestEmail);
  if (emailToggle) emailToggle.addEventListener('change', () => saveEmailSettings({ quietWhenInvalid: true }));
  loadEmailSettings();


  function sendBrowserNotification(title, body) {
    if (!isNotifEnabled()) return;
    if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
      try {
        new Notification(title, { body });
      } catch (e) { }
    }
  }

  function updateStatusPill() {
    if (!statusPill) return;
    const enabled = isNotifEnabled();
    const isEn = getLang() === 'en';
    statusPill.textContent = enabled
      ? (isEn ? 'Enabled' : 'เปิดแจ้งเตือน')
      : (isEn ? 'Muted' : 'ปิดแจ้งเตือน');
    statusPill.className = enabled
      ? 'text-[11px] font-medium px-2.5 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 cursor-pointer'
      : 'text-[11px] font-medium px-2.5 py-0.5 rounded-full bg-slate-100 text-slate-600 border border-slate-300 cursor-pointer';
  }

  function getCombinedItems() {
    const reminders = getReminders().map(r => ({
      id: r.id,
      type: 'custom_reminder',
      priority: r.triggered ? 'high' : 'normal',
      badge: r.triggered ? 'ถึงเวลาเตือนแล้ว' : 'ตั้งเตือนไว้',
      badgeEn: r.triggered ? 'DUE NOW' : 'REMINDER',
      title: r.title,
      titleEn: r.title,
      message: `กำหนดแจ้งเตือน: ${new Date(r.dueAt).toLocaleString('th-TH')}`,
      messageEn: `Scheduled: ${new Date(r.dueAt).toLocaleString('en-US')}`,
      prompt: `สอบถามเรื่องการลงทะเบียนเรียน: ${r.title}`,
      promptEn: `Inquire about course registration: ${r.title}`,
      sourceUrl: 'https://reg.ssru.ac.th',
      timestamp: r.dueAt,
      isCustom: true,
      triggered: Boolean(r.triggered)
    }));

    return [...reminders, ...serverNotifications];
  }

  function updateUnreadBadge(items) {
    if (!badgeEl) return;
    const readIds = new Set(getReadIds());
    const unreadCount = items.filter(item => {
      if (item.isCustom && !item.triggered) return false;
      return !readIds.has(item.id);
    }).length;

    if (unreadCount > 0 && isNotifEnabled()) {
      badgeEl.textContent = unreadCount > 9 ? '9+' : String(unreadCount);
      badgeEl.classList.remove('hidden');
      badgeEl.classList.add('flex');
    } else {
      badgeEl.classList.add('hidden');
      badgeEl.classList.remove('flex');
    }
  }

  function showRegistrationBanner(title, desc, promptTh, promptEn) {
    if (!bannerEl || !bannerTitleEl || !bannerDescEl) return;
    bannerTitleEl.textContent = title;
    bannerDescEl.textContent = desc;
    activeBannerPrompt = {
      th: promptTh || 'ขั้นตอนการลงทะเบียนเรียนและปฏิทินวิชาการ',
      en: promptEn || 'Course Registration Procedures & Academic Calendar'
    };
    bannerEl.classList.remove('hidden');
    bannerEl.classList.add('flex');
  }

  function setPanelOpen(isOpen) {
    panelEl.classList.toggle('hidden', !isOpen);
    panelEl.classList.toggle('flex', isOpen);
    bellBtn.setAttribute('aria-expanded', String(isOpen));
  }

  function hideBanner() {
    if (!bannerEl) return;
    bannerEl.classList.add('hidden');
    bannerEl.classList.remove('flex');
  }

  function createActionBtn(label, className, onClick) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = className;
    btn.textContent = label;
    btn.addEventListener('click', onClick);
    return btn;
  }

  function renderNotifications() {
    const items = getCombinedItems();
    const readIds = new Set(getReadIds());
    const isEn = getLang() === 'en';

    updateStatusPill();
    updateUnreadBadge(items);
    listEl.innerHTML = '';

    if (items.length === 0) {
      const emptyEl = document.createElement('div');
      emptyEl.className = 'text-center py-6 text-xs text-slate-400';
      emptyEl.textContent = isEn ? 'No registration notifications yet' : 'ยังไม่มีรายการแจ้งเตือนลงทะเบียน';
      listEl.appendChild(emptyEl);
      return;
    }

    items.forEach(item => {
      const isRead = readIds.has(item.id);
      const isHighlight = item.priority === 'high' && !isRead;

      const card = document.createElement('div');
      card.className = isHighlight
        ? 'p-3 rounded-xl border border-pink-300 bg-pink-50/70 dark:bg-pink-950/30 dark:border-pink-700 flex flex-col gap-1.5'
        : `p-3 rounded-xl border ${isRead ? 'border-slate-200 dark:border-slate-700 opacity-75' : 'border-slate-200 dark:border-slate-700 bg-slate-50/60 dark:bg-slate-800/40'} flex flex-col gap-1.5`;

      const topRow = document.createElement('div');
      topRow.className = 'flex items-center justify-between gap-2';

      const badge = document.createElement('span');
      badge.className = item.priority === 'high'
        ? 'text-[10px] font-semibold px-2 py-0.5 rounded-full bg-primary-pink text-white'
        : (item.isLive
          ? 'text-[10px] font-semibold px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-700'
          : 'text-[10px] font-semibold px-2 py-0.5 rounded-full bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-200');
      badge.textContent = isEn ? (item.badgeEn || item.badge) : item.badge;
      topRow.appendChild(badge);

      const rightControls = document.createElement('div');
      rightControls.className = 'flex items-center gap-2';

      if (!isRead && (!item.isCustom || item.triggered)) {
        const dot = document.createElement('span');
        dot.className = 'w-2 h-2 rounded-full bg-primary-pink';
        rightControls.appendChild(dot);
      }

      if (item.isCustom) {
        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'w-5 h-5 inline-flex items-center justify-center rounded-md opacity-60 hover:opacity-100 hover:bg-rose-50 dark:hover:bg-rose-950/40 cursor-pointer transition-all';
        delBtn.setAttribute('aria-label', isEn ? 'Delete reminder' : 'ลบการแจ้งเตือน');
        const closeImg = document.createElement('img');
        closeImg.src = 'public/images/close-icon.png';
        closeImg.alt = '×';
        closeImg.className = 'w-2.5 h-2.5 object-contain dark:invert';
        delBtn.appendChild(closeImg);
        delBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          saveReminders(getReminders().filter(r => r.id !== item.id));
          deleteReminderOnServer(item.id);
          renderNotifications();
        });
        rightControls.appendChild(delBtn);
      }
      topRow.appendChild(rightControls);

      const titleEl = document.createElement('div');
      titleEl.className = 'text-xs font-semibold text-slate-800 dark:text-white';
      titleEl.textContent = isEn ? (item.titleEn || item.title) : item.title;

      const msgEl = document.createElement('p');
      msgEl.className = 'text-[11.5px] text-slate-600 dark:text-slate-300 leading-relaxed';
      msgEl.textContent = isEn ? (item.messageEn || item.message) : item.message;

      const actionsRow = document.createElement('div');
      actionsRow.className = 'flex items-center gap-2 pt-1';

      const askBtn = createActionBtn(
        isEn ? 'Ask Chatbot' : 'ถามแชทบอท',
        'text-[11px] font-medium text-primary-pink hover:underline cursor-pointer',
        () => {
          markRead(item.id);
          setPanelOpen(false);
          const promptText = isEn ? (item.promptEn || item.prompt) : item.prompt;
          window.dispatchEvent(new CustomEvent('sendChatPrompt', { detail: { prompt: promptText } }));
        }
      );
      actionsRow.appendChild(askBtn);

      if (item.sourceUrl) {
        const link = document.createElement('a');
        link.href = item.sourceUrl;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.className = 'text-[11px] text-slate-500 dark:text-slate-400 hover:text-primary-pink hover:underline ml-auto';
        link.textContent = 'reg.ssru.ac.th ↗';
        actionsRow.appendChild(link);
      }

      card.addEventListener('click', () => {
        if (!isRead) {
          markRead(item.id);
        }
      });

      card.appendChild(topRow);
      card.appendChild(titleEl);
      card.appendChild(msgEl);
      card.appendChild(actionsRow);
      listEl.appendChild(card);
    });
  }

  function markRead(id) {
    const ids = getReadIds();
    if (!ids.includes(id)) {
      ids.push(id);
      saveReadIds(ids);
      renderNotifications();
    }
  }

  function markAllRead() {
    const allIds = getCombinedItems().map(i => i.id);
    saveReadIds([...getReadIds(), ...allIds]);
    renderNotifications();
  }

  function buildFallbackOpenAlert() {
    return {
      id: 'sim-reg-open-' + Date.now(),
      type: 'registration_open',
      priority: 'high',
      badge: 'เปิดลงทะเบียนแล้ว',
      badgeEn: 'OPEN NOW',
      title: 'เปิดระบบลงทะเบียนเรียนแล้ว!',
      titleEn: 'Course Registration Is Now Open!',
      message: 'ระบบ e-Regis (reg.ssru.ac.th) เปิดให้ลงทะเบียนเรียนแล้ว กรุณาตรวจสอบแผนการเรียนและยืนยันรายวิชาภายในกำหนด',
      messageEn: 'e-Regis (reg.ssru.ac.th) is now open for course registration. Please verify your study plan and confirm courses before the deadline.',
      prompt: 'ขั้นตอนการลงทะเบียนเรียนและปฏิทินวิชาการ',
      promptEn: 'Course Registration Procedures & Academic Calendar',
      sourceUrl: 'https://reg.ssru.ac.th',
      timestamp: new Date().toISOString(),
      isSimulated: true
    };
  }

  async function fetchNotifications(options = {}) {
    const { refresh = false, simulateOpen = false } = options;
    const params = new URLSearchParams();
    if (refresh) params.set('refresh', '1');
    if (simulateOpen) {
      params.set('simulate', 'open');
      params.set('userKey', getUserKey());
    }

    try {
      const res = await fetch('/api/notifications/registration?' + params.toString());
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const data = await res.json();
      if (data && Array.isArray(data.notifications)) {
        serverNotifications = data.notifications;
      }
    } catch (err) {
      if (simulateOpen) {
        serverNotifications = [buildFallbackOpenAlert(), ...serverNotifications.filter(n => !n.isSimulated)];
      }
    }

    renderNotifications();

    if (simulateOpen) {
      const simItem = serverNotifications.find(n => n.type === 'registration_open') || buildFallbackOpenAlert();
      const isEn = getLang() === 'en';
      const title = isEn ? simItem.titleEn : simItem.title;
      const msg = isEn ? simItem.messageEn : simItem.message;

      if (isNotifEnabled()) {
        showRegistrationBanner(title, msg, simItem.prompt, simItem.promptEn);
        notifyToast(title, 'fa-bullhorn');
        sendBrowserNotification(title, msg);
        if (simItem.isSimulated) {
          sendEmailNotification(title, msg, simItem.sourceUrl);
        }
      } else {
        notifyToast(
          isEn ? 'Notifications are muted (enable in Settings or pill above)' : 'การแจ้งเตือนปิดอยู่ (กดเปิดได้ที่ปุ่มมุมขวาบนหรือหน้าตั้งค่า)',
          'fa-bell-slash'
        );
      }
    }
  }

  function checkDueReminders() {
    const reminders = getReminders();
    const now = Date.now();
    let changed = false;
    const isEn = getLang() === 'en';

    reminders.forEach(r => {
      const dueMs = new Date(r.dueAt).getTime();
      if (!r.triggered && !Number.isNaN(dueMs) && dueMs <= now) {
        r.triggered = true;
        changed = true;

        if (isNotifEnabled()) {
          const title = isEn ? `Registration Reminder: ${r.title}` : `ถึงเวลาเตือนลงทะเบียน: ${r.title}`;
          const desc = isEn ? 'Please proceed to reg.ssru.ac.th' : 'กรุณาตรวจสอบการลงทะเบียนที่ reg.ssru.ac.th';
          showRegistrationBanner(title, desc, `ขั้นตอนการลงทะเบียนเรียน: ${r.title}`, `Course registration: ${r.title}`);
          notifyToast(title, 'fa-bell');
          sendBrowserNotification(title, desc);
        }
      }
    });

    if (changed) {
      saveReminders(reminders);
      renderNotifications();
    }
  }

  // Set default datetime-local value to +1 minute for convenient testing
  function setDefaultReminderTime() {
    if (!reminderTimeInput || reminderTimeInput.value) return;
    const d = new Date(Date.now() + 60 * 1000);
    const pad = n => String(n).padStart(2, '0');
    reminderTimeInput.value = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }
  setDefaultReminderTime();

  // Event Listeners
  bellBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    const willOpen = panelEl.classList.contains('hidden');
    setPanelOpen(willOpen);
    if (willOpen) {
      setDefaultReminderTime();
      renderNotifications();
    }
  });

  document.addEventListener('click', (e) => {
    if (!panelEl.classList.contains('hidden') && !panelEl.contains(e.target) && !bellBtn.contains(e.target)) {
      setPanelOpen(false);
    }
  });

  if (statusPill) {
    statusPill.addEventListener('click', () => {
      const next = !isNotifEnabled();
      localStorage.setItem('notification', String(next));
      updateStatusPill();
      renderNotifications();
      const isEn = getLang() === 'en';
      notifyToast(
        next ? (isEn ? 'Notifications enabled' : 'เปิดการแจ้งเตือนแล้ว') : (isEn ? 'Notifications disabled' : 'ปิดการแจ้งเตือนแล้ว'),
        next ? 'fa-bell' : 'fa-bell-slash'
      );
    });
  }

  if (testBtn) {
    testBtn.addEventListener('click', () => {
      fetchNotifications({ simulateOpen: true });
    });
  }

  if (refreshBtn) {
    refreshBtn.addEventListener('click', async () => {
      const isEn = getLang() === 'en';
      await fetchNotifications({ refresh: true });
      notifyToast(isEn ? 'Synced latest registrar news' : 'อัปเดตประกาศล่าสุดจากฝ่ายทะเบียนแล้ว', 'fa-circle-check');
    });
  }

  if (markAllBtn) {
    markAllBtn.addEventListener('click', markAllRead);
  }

  if (browserNotifBtn) {
    browserNotifBtn.addEventListener('click', async () => {
      const isEn = getLang() === 'en';
      if (typeof Notification === 'undefined') {
        notifyToast(isEn ? 'Browser does not support notifications' : 'เบราว์เซอร์นี้ไม่รองรับการแจ้งเตือน', 'fa-circle-exclamation');
        return;
      }
      const perm = await Notification.requestPermission();
      if (perm === 'granted') {
        notifyToast(isEn ? 'Browser notifications enabled' : 'เปิดแจ้งเตือนบนเบราว์เซอร์เรียบร้อยแล้ว', 'fa-circle-check');
        sendBrowserNotification('SSRU Chatbot', isEn ? 'Registration notifications are active!' : 'เปิดรับการแจ้งเตือนลงทะเบียนเรียนสำเร็จแล้ว');
        sendEmailNotification(
          isEn ? 'Browser Notifications Enabled' : 'เปิดแจ้งเตือนบนเบราว์เซอร์แล้ว',
          isEn ? 'Registration notifications are active!' : 'เปิดรับการแจ้งเตือนลงทะเบียนเรียนสำเร็จแล้ว'
        );
      } else {
        notifyToast(isEn ? 'Browser notification permission denied' : 'ไม่ได้รับอนุญาตแจ้งเตือนบนเบราว์เซอร์ (ใช้แจ้งเตือนในเว็บแทน)', 'fa-triangle-exclamation');
      }
    });
  }

  if (reminderForm) {
    reminderForm.addEventListener('submit', (e) => {
      e.preventDefault();
      const title = (reminderTitleInput && reminderTitleInput.value.trim()) || '';
      const dueVal = reminderTimeInput ? reminderTimeInput.value : '';
      if (!title || !dueVal) return;

      const dueDate = new Date(dueVal);
      if (Number.isNaN(dueDate.getTime())) return;

      const reminders = getReminders();
      const newReminder = {
        id: 'rem-' + Date.now(),
        title,
        dueAt: dueDate.toISOString(),
        triggered: dueDate.getTime() <= Date.now()
      };
      reminders.unshift(newReminder);
      saveReminders(reminders);
      //จัดการ submit
      syncReminderToServer(newReminder);

      if (reminderTitleInput) reminderTitleInput.value = '';
      setDefaultReminderTime();
      renderNotifications();
      checkDueReminders();

      const isEn = getLang() === 'en';
      notifyToast(isEn ? `Reminder set: ${title}` : `ตั้งเตือน "${title}" เรียบร้อยแล้ว`, 'fa-calendar-check');
    });
  }

  if (bannerCloseBtn && bannerEl) {
    bannerCloseBtn.addEventListener('click', hideBanner);
  }

  if (bannerAskBtn && bannerEl) {
    bannerAskBtn.addEventListener('click', () => {
      hideBanner();
      const isEn = getLang() === 'en';
      const promptText = isEn ? activeBannerPrompt.en : activeBannerPrompt.th;
      window.dispatchEvent(new CustomEvent('sendChatPrompt', { detail: { prompt: promptText } }));
    });
  }

  window.addEventListener('languageChange', () => {
    renderNotifications();
  });

  window.addEventListener('storage', (e) => {
    if (e.key === 'notification' || e.key === 'language') {
      renderNotifications();
    }
  });

  // Initial load & periodic reminder check
  fetchNotifications();
  setInterval(checkDueReminders, 15000);
});
