// Forgot Password Modal with Email OTP Verification & Security Alert
(function () {
  document.addEventListener('DOMContentLoaded', () => {
    const openBtn = document.getElementById('btn-forgot-password');
    const modal = document.getElementById('forgot-password-modal');
    const closeBtn = document.getElementById('fp-btn-close');

    const step1El = document.getElementById('fp-step-1');
    const step2El = document.getElementById('fp-step-2');
    const step3El = document.getElementById('fp-step-3');

    const formStep1 = document.getElementById('fp-form-step1');
    const formStep2 = document.getElementById('fp-form-step2');
    const formStep3 = document.getElementById('fp-form-step3');

    const identifierInput = document.getElementById('fp-identifier');
    const emailInput = document.getElementById('fp-email');
    const otpInput = document.getElementById('fp-otp');
    const newPassInput = document.getElementById('fp-new-password');
    const confirmPassInput = document.getElementById('fp-confirm-password');

    const sendOtpBtn = document.getElementById('fp-btn-send-otp');
    const verifyOtpBtn = document.getElementById('fp-btn-verify-otp');
    const resendOtpBtn = document.getElementById('fp-btn-resend-otp');
    const backToStep1Btn = document.getElementById('fp-btn-back-step1');
    const resetSubmitBtn = document.getElementById('fp-btn-reset-submit');

    const maskedEmailText = document.getElementById('fp-masked-email');
    const statusBox = document.getElementById('fp-status-msg');
    const loginIdentifierField = document.getElementById('email');

    if (!openBtn || !modal) return;

    let activeIdentifier = '';
    let activeEmail = '';
    let verifiedOtp = '';
    let resendTimer = null;
    let resendSecondsLeft = 0;

    function getLang() {
      return localStorage.getItem('language') || 'th';
    }

    function showStatus(message, type = 'info') {
      if (!statusBox) return;
      statusBox.textContent = message;
      statusBox.classList.remove('hidden');
      if (type === 'error') {
        statusBox.className = 'rounded-lg p-3 text-xs leading-relaxed bg-rose-50 text-rose-700 border border-rose-200';
      } else if (type === 'success') {
        statusBox.className = 'rounded-lg p-3 text-xs leading-relaxed bg-emerald-50 text-emerald-800 border border-emerald-200 font-medium';
      } else {
        statusBox.className = 'rounded-lg p-3 text-xs leading-relaxed bg-blue-50 text-blue-700 border border-blue-200';
      }
    }

    function hideStatus() {
      if (!statusBox) return;
      statusBox.classList.add('hidden');
    }

    function setStep(stepNumber) {
      [step1El, step2El, step3El].forEach((el, idx) => {
        if (!el) return;
        el.classList.toggle('hidden', idx + 1 !== stepNumber);
      });
    }

    function clearResendTimer() {
      if (resendTimer) {
        clearInterval(resendTimer);
        resendTimer = null;
      }
    }

    function startResendCooldown(seconds = 60) {
      clearResendTimer();
      resendSecondsLeft = seconds;
      const updateLabel = () => {
        const isEn = getLang() === 'en';
        if (!resendOtpBtn) return;
        if (resendSecondsLeft > 0) {
          resendOtpBtn.disabled = true;
          resendOtpBtn.textContent = isEn ? `Resend (${resendSecondsLeft}s)` : `ส่งรหัสใหม่ (${resendSecondsLeft} วิ)`;
        } else {
          resendOtpBtn.disabled = false;
          resendOtpBtn.textContent = isEn ? 'Resend OTP' : 'ขอรหัสยืนยันใหม่';
          clearResendTimer();
        }
      };
      updateLabel();
      resendTimer = setInterval(() => {
        resendSecondsLeft -= 1;
        updateLabel();
      }, 1000);
    }

    function openModal() {
      hideStatus();
      setStep(1);
      verifiedOtp = '';
      if (otpInput) otpInput.value = '';
      if (newPassInput) newPassInput.value = '';
      if (confirmPassInput) confirmPassInput.value = '';

      // Pre-fill from login input if user already typed ID or email
      const prefill = loginIdentifierField ? loginIdentifierField.value.trim() : '';
      if (prefill) {
        if (prefill.includes('@') && emailInput) {
          emailInput.value = prefill;
        } else if (identifierInput) {
          identifierInput.value = prefill;
        }
      }

      modal.classList.remove('hidden');
      modal.classList.add('flex');
      if (identifierInput) identifierInput.focus();
    }

    function closeModal() {
      clearResendTimer();
      modal.classList.add('hidden');
      modal.classList.remove('flex');
    }

    async function requestOtp() {
      const isEn = getLang() === 'en';
      activeIdentifier = (identifierInput ? identifierInput.value : '').trim();
      activeEmail = (emailInput ? emailInput.value : '').trim().toLowerCase();

      if (!activeEmail) {
        showStatus(isEn ? 'Please enter your registered email.' : 'กรุณากรอกอีเมลที่ใช้สมัครสมาชิก', 'error');
        return;
      }

      if (sendOtpBtn) sendOtpBtn.disabled = true;
      if (resendOtpBtn) resendOtpBtn.disabled = true;
      showStatus(isEn ? 'Verifying account & sending OTP...' : 'กำลังตรวจสอบเจ้าของบัญชีและส่งรหัสยืนยัน...', 'info');

      try {
        const res = await fetch('/api/auth/forgot-password', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            identifier: activeIdentifier,
            email: activeEmail
          })
        });
        const data = await res.json();

        if (!res.ok || !data.success) {
          showStatus(data.error || (isEn ? 'Cannot send verification code.' : 'ไม่สามารถส่งรหัสยืนยันได้'), 'error');
          return;
        }

        if (maskedEmailText) maskedEmailText.textContent = data.maskedEmail || activeEmail;

        setStep(2);
        startResendCooldown(60);
        showStatus(
          data.message || (isEn ? 'Verification code sent to your email.' : 'ส่งรหัสยืนยัน 6 หลักไปยังอีเมลของคุณแล้ว'),
          'success'
        );
        if (otpInput) otpInput.focus();
      } catch (err) {
        showStatus(isEn ? 'Cannot connect to server.' : 'ไม่สามารถเชื่อมต่อเซิร์ฟเวอร์ได้', 'error');
      } finally {
        if (sendOtpBtn) sendOtpBtn.disabled = false;
      }
    }

    openBtn.addEventListener('click', (e) => {
      e.preventDefault();
      openModal();
    });

    if (closeBtn) closeBtn.addEventListener('click', closeModal);
    modal.addEventListener('click', (e) => {
      if (e.target === modal) closeModal();
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !modal.classList.contains('hidden')) {
        closeModal();
      }
    });

    if (formStep1) {
      formStep1.addEventListener('submit', (e) => {
        e.preventDefault();
        requestOtp();
      });
    }

    if (resendOtpBtn) {
      resendOtpBtn.addEventListener('click', () => {
        if (resendSecondsLeft <= 0) {
          requestOtp();
        }
      });
    }

    if (backToStep1Btn) {
      backToStep1Btn.addEventListener('click', () => {
        hideStatus();
        setStep(1);
      });
    }

    if (formStep2) {
      formStep2.addEventListener('submit', async (e) => {
        e.preventDefault();
        const isEn = getLang() === 'en';
        const otpVal = (otpInput ? otpInput.value : '').trim();

        if (!/^\d{6}$/.test(otpVal)) {
          showStatus(isEn ? 'Please enter the 6-digit OTP.' : 'กรุณากรอกรหัสยืนยันตัวเลข 6 หลัก', 'error');
          return;
        }

        if (verifyOtpBtn) verifyOtpBtn.disabled = true;
        showStatus(isEn ? 'Checking OTP...' : 'กำลังตรวจสอบรหัสยืนยัน...', 'info');

        try {
          const res = await fetch('/api/auth/verify-reset-otp', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              identifier: activeIdentifier,
              email: activeEmail,
              otp: otpVal
            })
          });
          const data = await res.json();

          if (!res.ok || !data.success) {
            showStatus(data.error || (isEn ? 'Invalid OTP.' : 'รหัสยืนยันไม่ถูกต้อง'), 'error');
            return;
          }

          verifiedOtp = otpVal;
          setStep(3);
          showStatus(isEn ? 'OTP verified! Please set your new password.' : 'ยืนยันรหัส OTP สำเร็จ กรุณาตั้งรหัสผ่านใหม่', 'success');
          if (newPassInput) newPassInput.focus();
        } catch (err) {
          showStatus(isEn ? 'Cannot connect to server.' : 'ไม่สามารถเชื่อมต่อเซิร์ฟเวอร์ได้', 'error');
        } finally {
          if (verifyOtpBtn) verifyOtpBtn.disabled = false;
        }
      });
    }

    if (formStep3) {
      formStep3.addEventListener('submit', async (e) => {
        e.preventDefault();
        const isEn = getLang() === 'en';
        const newPass = newPassInput ? newPassInput.value : '';
        const confirmPass = confirmPassInput ? confirmPassInput.value : '';

        if (newPass.length < 6) {
          showStatus(isEn ? 'Password must be at least 6 characters.' : 'รหัสผ่านใหม่ต้องยาวอย่างน้อย 6 ตัวอักษร', 'error');
          return;
        }
        if (newPass !== confirmPass) {
          showStatus(isEn ? 'Passwords do not match.' : 'รหัสผ่านใหม่ทั้งสองช่องไม่ตรงกัน', 'error');
          return;
        }

        if (resetSubmitBtn) resetSubmitBtn.disabled = true;
        showStatus(isEn ? 'Updating password & sending confirmation email...' : 'กำลังเปลี่ยนรหัสผ่านและส่งอีเมลแจ้งเตือน...', 'info');

        try {
          const res = await fetch('/api/auth/reset-password', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              identifier: activeIdentifier,
              email: activeEmail,
              otp: verifiedOtp,
              newPassword: newPass
            })
          });
          const data = await res.json();

          if (!res.ok || !data.success) {
            showStatus(data.error || (isEn ? 'Failed to reset password.' : 'ไม่สามารถเปลี่ยนรหัสผ่านได้'), 'error');
            return;
          }

          showStatus(
            data.message || (isEn ? 'Password changed and security alert email sent!' : 'เปลี่ยนรหัสผ่านสำเร็จ และส่งอีเมลแจ้งเตือนเรียบร้อยแล้ว'),
            'success'
          );

          if (loginIdentifierField) {
            loginIdentifierField.value = activeIdentifier || activeEmail;
          }

          setTimeout(() => {
            closeModal();
          }, 1800);
        } catch (err) {
          showStatus(isEn ? 'Cannot connect to server.' : 'ไม่สามารถเชื่อมต่อเซิร์ฟเวอร์ได้', 'error');
        } finally {
          if (resetSubmitBtn) resetSubmitBtn.disabled = false;
        }
      });
    }
  });
})();
