// Interactive Avatar Image Cropper (Pan, Zoom, Rotate 90°) for SSRU Chatbot
(function () {
  const VIEW_SIZE = 280;
  const CROP_PADDING = 8;
  const CROP_DIAMETER = VIEW_SIZE - CROP_PADDING * 2;
  const OUT_SIZE = 256;

  function clamp(val, min, max) {
    return Math.min(max, Math.max(min, val));
  }

  function initAvatarCropper() {
    const modal = document.getElementById('avatar-crop-modal');
    const canvas = document.getElementById('crop-canvas');
    const zoomSlider = document.getElementById('crop-zoom-slider');
    const zoomLabel = document.getElementById('crop-zoom-label');
    const btnRotate = document.getElementById('btn-crop-rotate');
    const btnReset = document.getElementById('btn-crop-reset');
    const btnCancel = document.getElementById('btn-cancel-crop');
    const btnClose = document.getElementById('btn-close-crop-modal');
    const btnConfirm = document.getElementById('btn-confirm-crop');
    const titleEl = document.getElementById('crop-modal-title');
    const hintEl = document.getElementById('crop-modal-hint');

    if (!modal || !canvas || !zoomSlider || !btnConfirm) return;
    const ctx = canvas.getContext('2d');

    let activeImg = null;
    let zoom = 1;
    let rotationDeg = 0;
    let offsetX = 0;
    let offsetY = 0;
    let isDragging = false;
    let dragStartX = 0;
    let dragStartY = 0;
    let onConfirmCallback = null;

    function getRotatedDimensions() {
      if (!activeImg) return { w: 1, h: 1 };
      const isQuarterTurn = Math.abs(rotationDeg % 180) === 90;
      return isQuarterTurn
        ? { w: activeImg.height, h: activeImg.width }
        : { w: activeImg.width, h: activeImg.height };
    }

    function getBaseScale() {
      const { w, h } = getRotatedDimensions();
      return Math.max(VIEW_SIZE / w, VIEW_SIZE / h);
    }

    function clampOffsets() {
      if (!activeImg) return;
      const { w, h } = getRotatedDimensions();
      const totalScale = getBaseScale() * zoom;
      const drawnW = w * totalScale;
      const drawnH = h * totalScale;
      const maxX = Math.max(0, (drawnW - CROP_DIAMETER) / 2);
      const maxY = Math.max(0, (drawnH - CROP_DIAMETER) / 2);
      offsetX = clamp(offsetX, -maxX, maxX);
      offsetY = clamp(offsetY, -maxY, maxY);
    }

    function updateTexts() {
      const isEn = (localStorage.getItem('language') || 'th') === 'en';
      if (titleEl) titleEl.textContent = isEn ? 'Crop Profile Photo' : 'ปรับแต่งและตัดรูปโปรไฟล์';
      if (hintEl) hintEl.textContent = isEn ? 'Drag to move, scroll or slide to zoom' : 'ลากเพื่อเลื่อนตำแหน่ง หรือเลื่อนแถบเพื่อซูม';
      if (btnRotate) btnRotate.querySelector('span').textContent = isEn ? 'Rotate' : 'หมุน 90°';
      if (btnReset) btnReset.querySelector('span').textContent = isEn ? 'Reset' : 'รีเซ็ต';
      if (btnCancel) btnCancel.textContent = isEn ? 'Cancel' : 'ยกเลิก';
      if (btnConfirm) btnConfirm.textContent = isEn ? 'Crop & Save' : 'ตัดรูปและบันทึก';
    }

    function renderPreview() {
      if (!activeImg) return;
      clampOffsets();

      ctx.clearRect(0, 0, VIEW_SIZE, VIEW_SIZE);
      ctx.fillStyle = '#0F172A';
      ctx.fillRect(0, 0, VIEW_SIZE, VIEW_SIZE);

      const totalScale = getBaseScale() * zoom;
      ctx.save();
      ctx.translate(VIEW_SIZE / 2 + offsetX, VIEW_SIZE / 2 + offsetY);
      ctx.rotate((rotationDeg * Math.PI) / 180);
      ctx.scale(totalScale, totalScale);
      ctx.drawImage(activeImg, -activeImg.width / 2, -activeImg.height / 2);
      ctx.restore();

      // Circular crop overlay mask
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, VIEW_SIZE, VIEW_SIZE);
      ctx.arc(VIEW_SIZE / 2, VIEW_SIZE / 2, CROP_DIAMETER / 2, 0, Math.PI * 2, true);
      ctx.fillStyle = 'rgba(15, 23, 42, 0.58)';
      ctx.fill('evenodd');

      ctx.beginPath();
      ctx.arc(VIEW_SIZE / 2, VIEW_SIZE / 2, CROP_DIAMETER / 2, 0, Math.PI * 2);
      ctx.lineWidth = 2;
      ctx.strokeStyle = '#FF4B8B';
      ctx.stroke();
      ctx.restore();

      if (zoomLabel) {
        zoomLabel.textContent = Math.round(zoom * 100) + '%';
      }
    }

    function exportCroppedDataUrl() {
      if (!activeImg) return '';
      const outCanvas = document.createElement('canvas');
      outCanvas.width = OUT_SIZE;
      outCanvas.height = OUT_SIZE;
      const outCtx = outCanvas.getContext('2d');

      const ratio = OUT_SIZE / CROP_DIAMETER;
      const totalScale = getBaseScale() * zoom * ratio;

      outCtx.fillStyle = '#FFFFFF';
      outCtx.fillRect(0, 0, OUT_SIZE, OUT_SIZE);

      outCtx.save();
      outCtx.translate(OUT_SIZE / 2 + offsetX * ratio, OUT_SIZE / 2 + offsetY * ratio);
      outCtx.rotate((rotationDeg * Math.PI) / 180);
      outCtx.scale(totalScale, totalScale);
      outCtx.drawImage(activeImg, -activeImg.width / 2, -activeImg.height / 2);
      outCtx.restore();

      return outCanvas.toDataURL('image/jpeg', 0.88);
    }

    function resetTransform() {
      zoom = 1;
      rotationDeg = 0;
      offsetX = 0;
      offsetY = 0;
      zoomSlider.value = '1';
      renderPreview();
    }

    function closeModal() {
      modal.classList.add('hidden');
      modal.classList.remove('flex');
      activeImg = null;
      onConfirmCallback = null;
    }

    function openModalWithFile(file, onConfirm) {
      updateTexts();
      onConfirmCallback = onConfirm;

      const reader = new FileReader();
      reader.onload = (ev) => {
        const img = new Image();
        img.onload = () => {
          activeImg = img;
          modal.classList.remove('hidden');
          modal.classList.add('flex');
          resetTransform();
        };
        img.src = ev.target.result;
      };
      reader.readAsDataURL(file);
    }

    // Pointer drag to pan
    canvas.addEventListener('pointerdown', (e) => {
      if (!activeImg) return;
      isDragging = true;
      dragStartX = e.clientX - offsetX;
      dragStartY = e.clientY - offsetY;
      canvas.setPointerCapture(e.pointerId);
    });

    canvas.addEventListener('pointermove', (e) => {
      if (!isDragging || !activeImg) return;
      offsetX = e.clientX - dragStartX;
      offsetY = e.clientY - dragStartY;
      renderPreview();
    });

    canvas.addEventListener('pointerup', (e) => {
      isDragging = false;
      try { canvas.releasePointerCapture(e.pointerId); } catch (err) { }
    });

    canvas.addEventListener('pointercancel', () => {
      isDragging = false;
    });

    // Mouse wheel zoom
    canvas.addEventListener('wheel', (e) => {
      if (!activeImg) return;
      e.preventDefault();
      const delta = e.deltaY < 0 ? 0.1 : -0.1;
      zoom = clamp(zoom + delta, 1, 3);
      zoomSlider.value = zoom.toFixed(2);
      renderPreview();
    }, { passive: false });

    zoomSlider.addEventListener('input', () => {
      zoom = parseFloat(zoomSlider.value) || 1;
      renderPreview();
    });

    if (btnRotate) {
      btnRotate.addEventListener('click', () => {
        rotationDeg = (rotationDeg + 90) % 360;
        offsetX = 0;
        offsetY = 0;
        renderPreview();
      });
    }

    if (btnReset) {
      btnReset.addEventListener('click', resetTransform);
    }

    if (btnCancel) btnCancel.addEventListener('click', closeModal);
    if (btnClose) btnClose.addEventListener('click', closeModal);

    modal.addEventListener('click', (e) => {
      if (e.target === modal) closeModal();
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !modal.classList.contains('hidden')) {
        closeModal();
      }
    });

    btnConfirm.addEventListener('click', () => {
      if (!activeImg) return;
      const croppedUrl = exportCroppedDataUrl();
      const cb = onConfirmCallback;
      closeModal();
      if (typeof cb === 'function' && croppedUrl) {
        cb(croppedUrl);
      }
    });

    window.openAvatarCropModal = openAvatarCropModalWithFallback;

    function openAvatarCropModalWithFallback(file, onConfirm) {
      openModalWithFile(file, onConfirm);
    }
  }

  document.addEventListener('DOMContentLoaded', initAvatarCropper);
})();
