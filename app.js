const STORAGE_KEY_API = 'chon_qua_ngon_api_key';
const STORAGE_KEY_MODEL = 'chon_qua_ngon_model';
const DEFAULT_API_KEY = '';
const DEFAULT_MODEL = 'gemini-2.5-flash';

const RESPONSE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    produce_type: {
      type: 'STRING',
      description: 'Tên loại rau củ quả chính trong ảnh bằng tiếng Việt (ví dụ: Cà chua, Đu đủ xanh, Cam sành)',
    },
    summary: {
      type: 'STRING',
      description: 'Nhận xét ngắn gọn 1-2 câu tiếng Việt thân thiện, dễ hiểu cho người đi chợ về quả nên chọn nhất',
    },
    hand_check_tips: {
      type: 'ARRAY',
      items: { type: 'STRING' },
      description: '1-3 mẹo kiểm tra nhanh bằng tay/mũi/tai mà camera không thấy được (độ nặng, độ chắc, mùi thơm...)',
    },
    items: {
      type: 'ARRAY',
      description: 'Danh sách từng quả/củ nhìn rõ trong ảnh (tối đa 12 quả rõ nhất)',
      items: {
        type: 'OBJECT',
        properties: {
          label: { type: 'STRING', description: 'Tên ngắn của quả (ví dụ: Cà chua)' },
          score: { type: 'INTEGER', description: 'Điểm độ tươi ngon nhìn bề ngoài từ 0 đến 100' },
          is_best: { type: 'BOOLEAN', description: 'true cho 1 quả (hoặc tối đa 2 quả) đẹp nhất nên chọn' },
          reason: { type: 'STRING', description: 'Lý do ngắn gọn bằng tiếng Việt (màu sắc, da căng, vết dập, cuống...)' },
          box_2d: {
            type: 'ARRAY',
            items: { type: 'INTEGER' },
            description: 'Tọa độ [ymin, xmin, ymax, xmax] chuẩn hóa từ 0 đến 1000',
          },
        },
        required: ['label', 'score', 'is_best', 'reason', 'box_2d'],
      },
    },
  },
  required: ['produce_type', 'summary', 'hand_check_tips', 'items'],
};

const PROMPT = `Bạn là trợ lý đi chợ thông minh cho người Việt.
Hãy nhìn ảnh rau củ quả này và:
1. Nhận diện từng quả/củ nhìn rõ (tối đa 12 quả rõ nhất, bỏ qua quả quá mờ ở xa).
2. Trả về tọa độ box_2d dạng [ymin, xmin, ymax, xmax] theo thang 0-1000 chính xác ôm sát từng quả.
3. Chấm điểm score (0-100) CHỈ dựa trên dấu hiệu nhìn thấy được (màu sắc độ chín, da căng bóng hay nhăn, vết thâm/dập/sâu/nấm, hình dáng đều, cuống tươi). Không bịa thông số bên trong.
4. Đánh dấu is_best = true cho quả ngon nhất nên mua.
5. Viết nhận xét ngắn gọn, dễ hiểu bằng tiếng Việt tự nhiên (xưng hô thân thiện), kèm 1-2 mẹo kiểm tra thêm bằng tay (cầm nặng tay, ấn nhẹ...).
Nếu ảnh không có rau củ quả nào, trả về items: [] và giải thích ngắn trong summary.`;

/** Chuẩn hóa tọa độ [ymin, xmin, ymax, xmax] (0..1000) thành phần trăm {top, left, width, height} */
export function normalizeBbox(box) {
  if (!Array.isArray(box) || box.length !== 4) return null;
  const nums = box.map((n) => Math.max(0, Math.min(1000, Number(n))));
  if (nums.some((n) => Number.isNaN(n))) return null;
  const [ymin, xmin, ymax, xmax] = nums;
  const top = Math.min(ymin, ymax) / 10;
  const left = Math.min(xmin, xmax) / 10;
  const height = Math.abs(ymax - ymin) / 10;
  const width = Math.abs(xmax - xmin) / 10;
  if (width < 1 || height < 1) return null;
  return { top, left, width, height };
}

/** Tách và làm sạch JSON kết quả từ Gemini API */
export function parseGeminiResponse(rawText) {
  if (!rawText || typeof rawText !== 'string') {
    throw new Error('AI không trả về dữ liệu.');
  }
  const cleaned = rawText
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '');
  const data = JSON.parse(cleaned);
  const rawItems = Array.isArray(data.items) ? data.items : [];

  const items = rawItems
    .map((item, idx) => {
      const rect = normalizeBbox(item?.box_2d);
      if (!rect) return null;
      const score = Math.max(0, Math.min(100, Math.round(Number(item.score) || 0)));
      return {
        index: idx + 1,
        label: String(item.label || data.produce_type || 'Quả'),
        score,
        is_best: Boolean(item.is_best),
        reason: String(item.reason || ''),
        rect,
      };
    })
    .filter(Boolean)
    .sort((a, b) => b.score - a.score)
    .map((item, idx) => ({ ...item, index: idx + 1 }));

  // Đảm bảo luôn có ít nhất 1 quả được đánh dấu tốt nhất nếu có kết quả
  if (items.length > 0 && !items.some((i) => i.is_best)) {
    items[0].is_best = true;
  }

  return {
    produce_type: String(data.produce_type || 'Rau củ quả'),
    summary: String(data.summary || ''),
    hand_check_tips: Array.isArray(data.hand_check_tips)
      ? data.hand_check_tips.map((t) => String(t)).filter(Boolean)
      : [],
    items,
  };
}

/** Lấy API key từ URL hash (#key=...) để con gửi link cài sẵn cho mẹ */
export function extractKeyFromHash(hashStr) {
  if (!hashStr || !hashStr.startsWith('#')) return null;
  const params = new URLSearchParams(hashStr.slice(1));
  const key = params.get('key')?.trim();
  return key || null;
}

export function buildRequestPayload(base64Jpeg) {
  return {
    contents: [
      {
        parts: [
          { text: PROMPT },
          { inlineData: { mimeType: 'image/jpeg', data: base64Jpeg } },
        ],
      },
    ],
    generationConfig: {
      temperature: 0.2,
      responseMimeType: 'application/json',
      responseSchema: RESPONSE_SCHEMA,
    },
  };
}

// --- Khởi chạy giao diện trình duyệt ---
if (typeof document !== 'undefined') {
  initApp();
}

function initApp() {
  const els = {
    video: document.getElementById('video'),
    capturedImg: document.getElementById('capturedImg'),
    overlay: document.getElementById('overlay'),
    stage: document.getElementById('stage'),
    cameraPlaceholder: document.getElementById('cameraPlaceholder'),
    cameraMessage: document.getElementById('cameraMessage'),
    btnRetryCamera: document.getElementById('btnRetryCamera'),
    scanLoading: document.getElementById('scanLoading'),
    btnScan: document.getElementById('btnScan'),
    btnRescan: document.getElementById('btnRescan'),
    fileInput: document.getElementById('fileInput'),
    alertBox: document.getElementById('alertBox'),
    emptyState: document.getElementById('emptyState'),
    resultPanel: document.getElementById('resultPanel'),
    produceType: document.getElementById('produceType'),
    scannedCount: document.getElementById('scannedCount'),
    bestHeadline: document.getElementById('bestHeadline'),
    bestSummary: document.getElementById('bestSummary'),
    handTipsBox: document.getElementById('handTipsBox'),
    handTipsList: document.getElementById('handTipsList'),
    itemsList: document.getElementById('itemsList'),
    btnSettings: document.getElementById('btnSettings'),
    settingsModal: document.getElementById('settingsModal'),
    btnCloseSettings: document.getElementById('btnCloseSettings'),
    settingsForm: document.getElementById('settingsForm'),
    apiKeyInput: document.getElementById('apiKeyInput'),
    modelSelect: document.getElementById('modelSelect'),
    btnCopyShareLink: document.getElementById('btnCopyShareLink'),
    shareHint: document.getElementById('shareHint'),
  };

  let stream = null;
  let lastResult = null;
  let selectedIndex = null;

  // Tự động nhận key nếu mở từ link cài sẵn (#key=...) và xóa khỏi thanh địa chỉ
  const hashKey = extractKeyFromHash(window.location.hash);
  if (hashKey) {
    localStorage.setItem(STORAGE_KEY_API, hashKey);
    history.replaceState(null, '', window.location.pathname + window.location.search);
  }

  function getApiKey() {
    return (localStorage.getItem(STORAGE_KEY_API) || DEFAULT_API_KEY).trim();
  }

  function getModel() {
    return localStorage.getItem(STORAGE_KEY_MODEL) || DEFAULT_MODEL;
  }

  function showAlert(msg) {
    els.alertBox.textContent = msg;
    els.alertBox.hidden = !msg;
  }

  async function startCamera() {
    showAlert('');
    els.capturedImg.hidden = true;
    els.overlay.innerHTML = '';
    els.btnScan.hidden = false;
    els.btnRescan.hidden = true;
    els.cameraPlaceholder.hidden = false;
    els.btnRetryCamera.hidden = true;
    els.cameraMessage.textContent = 'Đang mở camera sau...';

    if (!navigator.mediaDevices?.getUserMedia) {
      els.cameraMessage.textContent = 'Trình duyệt không mở được camera trực tiếp. Mẹ bấm nút “🖼️ Chọn ảnh” bên dưới để chụp nhé!';
      return;
    }

    try {
      stopCamera();
      stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 960 } },
        audio: false,
      });
      els.video.srcObject = stream;
      els.video.hidden = false;
      els.cameraPlaceholder.hidden = true;
    } catch {
      els.cameraMessage.textContent = 'Chưa có quyền mở camera (hoặc cần mở qua HTTPS). Mẹ vẫn có thể bấm “🖼️ Chọn ảnh” để chụp trực tiếp!';
      els.btnRetryCamera.hidden = false;
    }
  }

  function stopCamera() {
    if (stream) {
      stream.getTracks().forEach((t) => t.stop());
      stream = null;
    }
  }

  /** Nén ảnh tối đa 1024px để gửi nhanh trên 4G ngoài chợ */
  function drawToCompressedJpeg(source, srcW, srcH) {
    const maxEdge = 1024;
    const scale = Math.min(1, maxEdge / Math.max(srcW, srcH));
    const w = Math.round(srcW * scale);
    const h = Math.round(srcH * scale);
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(source, 0, 0, w, h);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.84);
    return { dataUrl, base64: dataUrl.split(',')[1] };
  }

  async function analyzeImage(dataUrl, base64) {
    const apiKey = getApiKey();
    if (!apiKey) {
      openSettings();
      showAlert('Cần dán Gemini API key miễn phí trong Cài đặt trước khi quét.');
      return;
    }

    showAlert('');
    els.video.hidden = true;
    els.cameraPlaceholder.hidden = true;
    els.capturedImg.src = dataUrl;
    els.capturedImg.hidden = false;
    els.overlay.innerHTML = '';
    els.scanLoading.hidden = false;
    els.btnScan.disabled = true;

    try {
      const model = getModel();
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey,
        },
        body: JSON.stringify(buildRequestPayload(base64)),
      });

      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (res.status === 400 || res.status === 401 || res.status === 403) {
          throw new Error('API key không hợp lệ hoặc bị từ chối. Kiểm tra lại trong ⚙️ Cài đặt.');
        }
        if (res.status === 429) {
          throw new Error('Đã chạm giới hạn lượt miễn phí/phút. Đợi khoảng 30–60 giây rồi quét lại nhé.');
        }
        throw new Error(body?.error?.message || `Lỗi kết nối AI (mã ${res.status}).`);
      }

      const text = body?.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('');
      lastResult = parseGeminiResponse(text);
      selectedIndex = lastResult.items[0]?.index ?? null;
      renderResult(lastResult);
      els.btnScan.hidden = true;
      els.btnRescan.hidden = false;
    } catch (err) {
      showAlert(err.message || 'Không phân tích được ảnh, thử chụp rõ hơn nhé.');
      els.btnScan.hidden = true;
      els.btnRescan.hidden = false;
    } finally {
      els.scanLoading.hidden = true;
      els.btnScan.disabled = false;
    }
  }

  /** Tính khung hiển thị thực tế của ảnh (object-fit: contain) để khoanh chuẩn tọa độ */
  function getRenderedImageBox() {
    const stageRect = els.stage.getBoundingClientRect();
    const imgW = els.capturedImg.naturalWidth || 1;
    const imgH = els.capturedImg.naturalHeight || 1;
    const stageRatio = stageRect.width / stageRect.height;
    const imgRatio = imgW / imgH;

    let renderW, renderH, offsetX, offsetY;
    if (imgRatio > stageRatio) {
      renderW = stageRect.width;
      renderH = stageRect.width / imgRatio;
      offsetX = 0;
      offsetY = (stageRect.height - renderH) / 2;
    } else {
      renderH = stageRect.height;
      renderW = stageRect.height * imgRatio;
      offsetX = (stageRect.width - renderW) / 2;
      offsetY = 0;
    }
    return { renderW, renderH, offsetX, offsetY };
  }

  function renderOverlay() {
    els.overlay.innerHTML = '';
    if (!lastResult || els.capturedImg.hidden) return;
    const { renderW, renderH, offsetX, offsetY } = getRenderedImageBox();

    lastResult.items.forEach((item) => {
      const box = document.createElement('div');
      const tierClass = item.is_best ? 'is-best' : item.score >= 70 ? 'is-mid' : 'is-low';
      box.className = `bbox ${tierClass}${selectedIndex === item.index ? ' is-selected' : ''}`;
      box.style.left = `${offsetX + (item.rect.left / 100) * renderW}px`;
      box.style.top = `${offsetY + (item.rect.top / 100) * renderH}px`;
      box.style.width = `${(item.rect.width / 100) * renderW}px`;
      box.style.height = `${(item.rect.height / 100) * renderH}px`;

      const tag = document.createElement('span');
      tag.className = 'bbox-tag';
      tag.textContent = item.is_best
        ? `★ #${item.index} · ${item.score}%`
        : `#${item.index} · ${item.score}%`;
      box.appendChild(tag);

      box.addEventListener('click', () => selectItem(item.index));
      els.overlay.appendChild(box);
    });
  }

  function renderResult(result) {
    els.emptyState.hidden = true;
    els.resultPanel.hidden = false;

    els.produceType.textContent = result.produce_type;
    els.scannedCount.textContent = `Đã soi ${result.items.length} quả`;

    const bestItems = result.items.filter((i) => i.is_best);
    if (bestItems.length > 0) {
      const labels = bestItems.map((b) => `#${b.index} (${b.score}%)`).join(', ');
      els.bestHeadline.textContent = `Nên chọn quả ${labels}`;
    } else {
      els.bestHeadline.textContent = 'Không thấy rõ rau củ trong ảnh';
    }
    els.bestSummary.textContent = result.summary;

    els.handTipsList.innerHTML = '';
    if (result.hand_check_tips.length > 0) {
      result.hand_check_tips.forEach((tip) => {
        const li = document.createElement('li');
        li.textContent = tip;
        els.handTipsList.appendChild(li);
      });
      els.handTipsBox.hidden = false;
    } else {
      els.handTipsBox.hidden = true;
    }

    els.itemsList.innerHTML = '';
    result.items.forEach((item) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `item-row${item.is_best ? ' is-best' : ''}${selectedIndex === item.index ? ' is-selected' : ''}`;
      btn.dataset.index = String(item.index);

      const left = document.createElement('div');
      const title = document.createElement('div');
      title.className = 'item-title';
      title.textContent = item.is_best
        ? `★ Quả #${item.index} · ${item.label} (Tốt nhất)`
        : `Quả #${item.index} · ${item.label}`;
      const reason = document.createElement('div');
      reason.className = 'item-reason';
      reason.textContent = item.reason;
      left.append(title, reason);

      const badge = document.createElement('span');
      badge.className = `score-badge${item.is_best ? ' is-best' : item.score < 60 ? ' is-low' : ''}`;
      badge.textContent = `${item.score}%`;

      btn.append(left, badge);
      btn.addEventListener('click', () => selectItem(item.index));
      els.itemsList.appendChild(btn);
    });

    // Vẽ khung khoanh sau khi ảnh load xong kích thước
    if (els.capturedImg.complete) {
      renderOverlay();
    } else {
      els.capturedImg.onload = () => renderOverlay();
    }
  }

  function selectItem(idx) {
    selectedIndex = idx;
    renderOverlay();
    els.itemsList.querySelectorAll('.item-row').forEach((row) => {
      row.classList.toggle('is-selected', Number(row.dataset.index) === idx);
    });
  }

  function openSettings() {
    els.apiKeyInput.value = getApiKey();
    els.modelSelect.value = getModel();
    els.shareHint.hidden = true;
    els.settingsModal.hidden = false;
  }

  function closeSettings() {
    els.settingsModal.hidden = true;
  }

  // Sự kiện nút bấm
  els.btnScan.addEventListener('click', () => {
    if (!stream || els.video.videoWidth === 0) {
      els.fileInput.click();
      return;
    }
    const { dataUrl, base64 } = drawToCompressedJpeg(
      els.video,
      els.video.videoWidth,
      els.video.videoHeight
    );
    analyzeImage(dataUrl, base64);
  });

  els.btnRescan.addEventListener('click', () => {
    lastResult = null;
    startCamera();
  });

  els.btnRetryCamera.addEventListener('click', startCamera);

  els.fileInput.addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const { dataUrl, base64 } = drawToCompressedJpeg(img, img.naturalWidth, img.naturalHeight);
        analyzeImage(dataUrl, base64);
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  });

  els.btnSettings.addEventListener('click', openSettings);
  els.btnCloseSettings.addEventListener('click', closeSettings);
  els.settingsModal.addEventListener('click', (e) => {
    if (e.target === els.settingsModal) closeSettings();
  });

  els.settingsForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const key = els.apiKeyInput.value.trim();
    if (key) {
      localStorage.setItem(STORAGE_KEY_API, key);
    } else {
      localStorage.removeItem(STORAGE_KEY_API);
    }
    localStorage.setItem(STORAGE_KEY_MODEL, els.modelSelect.value);
    closeSettings();
    showAlert('');
  });

  els.btnCopyShareLink.addEventListener('click', async () => {
    const key = els.apiKeyInput.value.trim() || getApiKey();
    if (!key) {
      els.shareHint.textContent = 'Nhập API key trước rồi bấm tạo link nhé.';
      els.shareHint.hidden = false;
      return;
    }
    const shareUrl = `${window.location.origin}${window.location.pathname}#key=${encodeURIComponent(key)}`;
    try {
      await navigator.clipboard.writeText(shareUrl);
      els.shareHint.textContent = 'Đã chép link! Gửi riêng cho mẹ mở 1 lần là tự lưu key (không chia sẻ công khai link này).';
    } catch {
      els.shareHint.textContent = `Copy link này gửi riêng cho mẹ: ${shareUrl}`;
    }
    els.shareHint.hidden = false;
  });

  // Cập nhật lại vị trí khung AR khi xoay ngang/dọc điện thoại hoặc resize tablet
  window.addEventListener('resize', () => {
    if (lastResult && !els.capturedImg.hidden) {
      renderOverlay();
    }
  });

  startCamera();
}
