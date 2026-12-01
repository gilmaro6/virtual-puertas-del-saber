const readerWrapper = document.getElementById('readerWrapper');
const readerBody = document.getElementById('readerBody');
const readerAlert = document.getElementById('readerAlert');
const watermarkLayer = document.getElementById('watermarkLayer');
const readerToolbar = document.getElementById('readerToolbar');
const chapterSelect = document.getElementById('chapterSelect');
const prevChapterBtn = document.getElementById('prevChapterBtn');
const nextChapterBtn = document.getElementById('nextChapterBtn');
const fontSizeLabel = document.getElementById('fontSizeLabel');
const progressPercentLabel = document.getElementById('progressPercentLabel');
const readingProgressBar = document.getElementById('readingProgressBar');
const saveProgressStatus = document.getElementById('saveProgressStatus');

const params = new URLSearchParams(window.location.search);
const bookId = params.get('bookId');

let readerBook = null;
let readerAccessBadge = '';
let readerMode = 'TEXT';
let chapters = [];
let pdfDoc = null;
let pdfScale = 1.25;
let pdfRenderTask = null;
let docxHtmlSections = [];
let readerState = {
  capitulo_actual: 0,
  porcentaje: 0,
  tema: 'DIA',
  tamano_fuente: 17
};
let saveProgressTimer = null;

function showSecurityWarning(msg) {
  readerAlert.innerHTML = `
    <div class="alert alert-warning alert-dismissible fade show py-2 small" role="alert">
      <i class="bi bi-shield-lock-fill"></i> ${msg}
      <button type="button" class="btn-close" data-bs-dismiss="alert"></button>
    </div>
  `;
}

function reportSecurityEvent(evento) {
  if (!bookId || !getToken()) return;
  apiRequest(`/orders/reader/${bookId}/security-event`, {
    method: 'POST',
    body: JSON.stringify({ evento })
  }).catch(() => {});
}

function enableContentProtection() {
  document.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    showSecurityWarning('El menu contextual esta deshabilitado en el visor protegido.');
    reportSecurityEvent('INTENTO_CLIC_DERECHO');
  });

  ['copy', 'cut', 'paste', 'selectstart', 'dragstart'].forEach((evt) => {
    document.addEventListener(evt, (e) => {
      e.preventDefault();
      if (evt === 'copy' || evt === 'cut') {
        showSecurityWarning('No esta permitido copiar contenido protegido.');
        reportSecurityEvent('INTENTO_COPIA');
      }
    });
  });

  document.addEventListener('keydown', (e) => {
    const key = e.key ? e.key.toLowerCase() : '';
    const blockedCombo =
      key === 'printscreen' ||
      key === 'f12' ||
      (e.metaKey && e.shiftKey) ||
      (e.ctrlKey && ['a', 'p', 's', 'u', 'c', 'x'].includes(key)) ||
      (e.ctrlKey && e.shiftKey && ['i', 'j', 'c', 's'].includes(key));

    if (blockedCombo) {
      e.preventDefault();
      readerWrapper.classList.add('reader-blurred');
      showSecurityWarning('Accion bloqueada: impresion, descarga o captura de pantalla no permitida.');
      reportSecurityEvent(`ATAJO_BLOQUEADO_${(key || 'CAPTURA').toUpperCase()}`);
    }
  });

  window.addEventListener('beforeprint', (e) => {
    e.preventDefault();
    readerWrapper.classList.add('reader-blurred');
    showSecurityWarning('La impresion de obras protegidas esta deshabilitada.');
    reportSecurityEvent('INTENTO_IMPRESION');
  });

  window.addEventListener('blur', () => {
    readerWrapper.classList.add('reader-blurred');
    reportSecurityEvent('PERDIDA_DE_FOCO');
  });

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      readerWrapper.classList.add('reader-blurred');
    }
  });

  document.getElementById('focusShield').addEventListener('click', () => {
    readerWrapper.classList.remove('reader-blurred');
  });
}

function renderWatermark(lector, libro) {
  const safeReader = escapeHtml(`${lector.nombre || ''} · ${lector.email || ''}`.replace(/^\s*·\s*|\s*·\s*$/g, ''));
  const owner = libro && libro.publicador_nombre ? ` · ${escapeHtml(libro.publicador_nombre)}` : '';
  const today = new Date().toLocaleDateString('es-CO');
  watermarkLayer.innerHTML = Array.from({ length: 12 })
    .map(() => `
      <div class="watermark-item">
        <div>Libreria Danzara -Documento protegido-</div>
        <div class="watermark-sub">${safeReader}${owner} · ${today}</div>
      </div>
    `)
    .join('');
}

function escapeHtml(text) {
  return String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function isIndexOrTocEntry(cleanText, match) {
  const line = match[0].trim();
  // Linea clasica de indice: termina en puntos suspensivos/guiones/espacios + numero de pagina
  if (/(?:\.{2,}|_{2,}|-{2,}|\s{3,})\s*\d+\s*$/.test(line)) {
    return true;
  }
  // Si el titulo en el indice ocupa 2 renglones, la linea siguiente termina en puntos + numero
  const afterMatch = cleanText.slice(match.index + match[0].length);
  const nextLineMatch = afterMatch.match(/^\r?\n([^\r\n]+)/);
  if (nextLineMatch && /\.{2,}\s*\d+\s*$/.test(nextLineMatch[1].trim())) {
    return true;
  }
  return false;
}

function parseChapters(rawText) {
  const clean = String(rawText || '').trim();
  if (!clean) return [{ title: 'Capitulo 1', content: 'Sin contenido disponible.' }];

  const headingRegex = /^(?:cap[ií]tulo|parte|secci[oó]n)\s+[^\n]+/gim;
  const rawMatches = [...clean.matchAll(headingRegex)].filter((m) => !isIndexOrTocEntry(clean, m));

  // Filtrar encabezados vacios (bloques con menos de 60 caracteres utiles)
  const validMatches = rawMatches.filter((m, idx) => {
    const start = m.index + m[0].length;
    const end = idx + 1 < rawMatches.length ? rawMatches[idx + 1].index : clean.length;
    const body = clean.slice(start, end).trim();
    return body.length >= 60;
  });

  if (validMatches.length >= 2) {
    const result = [];
    const intro = clean.slice(0, validMatches[0].index).trim();
    if (intro.length >= 40) {
      result.push({ title: 'Portada e Introduccion', content: intro });
    }

    validMatches.forEach((m, idx) => {
      const start = m.index;
      const end = idx + 1 < validMatches.length ? validMatches[idx + 1].index : clean.length;
      const block = clean.slice(start, end).trim();
      const firstLineEnd = block.indexOf('\n');
      const title = firstLineEnd > -1 ? block.slice(0, firstLineEnd).trim() : m[0].trim();
      const body = firstLineEnd > -1 ? block.slice(firstLineEnd + 1).trim() : '';
      result.push({ title, content: body || block });
    });

    return result;
  }

  const separatorParts = clean.split(/\n\s*(?:---+|\*\*\*+|===+)\s*\n/).map((s) => s.trim()).filter(Boolean);
  if (separatorParts.length >= 2) {
    return separatorParts.map((part, idx) => {
      const lines = part.split('\n');
      const title = lines[0].length <= 80 ? lines[0].trim() : `Seccion ${idx + 1}`;
      const body = lines[0].length <= 80 ? lines.slice(1).join('\n').trim() : part;
      return { title, content: body || part };
    });
  }

  if (clean.length > 2200) {
    const paragraphs = clean.split(/\n\n+/);
    const sections = [];
    let buffer = '';
    paragraphs.forEach((p) => {
      if ((buffer + '\n\n' + p).length > 2200 && buffer) {
        sections.push(buffer.trim());
        buffer = p;
      } else {
        buffer = buffer ? `${buffer}\n\n${p}` : p;
      }
    });
    if (buffer) sections.push(buffer.trim());
    if (sections.length >= 2) {
      return sections.map((sec, idx) => ({ title: `Seccion ${idx + 1}`, content: sec }));
    }
  }

  const lines = clean.split('\n');
  const firstLine = lines[0].trim();
  if (/^(?:cap[ií]tulo|parte|secci[oó]n)/i.test(firstLine) && lines.length > 1) {
    return [{ title: firstLine, content: lines.slice(1).join('\n').trim() }];
  }

  return [{ title: 'Lectura completa', content: clean }];
}

function applyTheme(tema, persist = false) {
  const safeTheme = ['DIA', 'SEPIA', 'NOCHE'].includes(tema) ? tema : 'DIA';
  readerState.tema = safeTheme;

  document.body.classList.remove('theme-dia', 'theme-sepia', 'theme-noche');
  document.body.classList.add(`theme-${safeTheme.toLowerCase()}`);

  document.querySelectorAll('.theme-btn').forEach((btn) => {
    const active = btn.dataset.theme === safeTheme;
    btn.classList.toggle('btn-pds', active);
    btn.classList.toggle('btn-outline-secondary', !active);
  });

  if (persist) scheduleProgressSave();
}

function applyFontSize(sizePx, persist = false) {
  if (readerMode === 'PDF') {
    const minScale = 0.75;
    const maxScale = 2.25;
    pdfScale = Math.min(Math.max(pdfScale, minScale), maxScale);
    fontSizeLabel.textContent = `${Math.round(pdfScale * 100)}%`;
    if (persist) {
      renderCurrentPdfPage(false, true);
    }
    return;
  }

  const safeSize = Math.min(Math.max(Math.floor(Number(sizePx) || 17), 14), 26);
  readerState.tamano_fuente = safeSize;
  fontSizeLabel.textContent = `${safeSize}px`;

  const contentEl = document.getElementById('readerChapterContent');
  if (contentEl) {
    contentEl.style.fontSize = `${safeSize}px`;
  }

  if (persist) scheduleProgressSave();
}

function updateProgressUI(percent) {
  const safePct = Math.min(Math.max(Math.round(Number(percent) || 0), 0), 100);
  readerState.porcentaje = safePct;
  progressPercentLabel.textContent = `${safePct}%`;
  readingProgressBar.style.width = `${safePct}%`;
}

function computeScrollPercent() {
  const total = readerMode === 'PDF'
    ? Math.max(pdfDoc ? pdfDoc.numPages : 1, 1)
    : Math.max(chapters.length, 1);
  const docHeight = document.documentElement.scrollHeight - window.innerHeight;
  const withinChapter = docHeight > 40
    ? Math.min(Math.max(window.scrollY / docHeight, 0), 1)
    : 1;

  const rawPct = ((readerState.capitulo_actual + withinChapter) / total) * 100;
  return Math.min(Math.max(Math.round(rawPct), readerState.porcentaje), 100);
}

function scheduleProgressSave(immediate = false) {
  if (!bookId || !getToken()) return;
  clearTimeout(saveProgressTimer);

  const persistFn = async () => {
    saveProgressStatus.textContent = 'Guardando...';
    try {
      await apiRequest(`/orders/reader/${bookId}/progress`, {
        method: 'PUT',
        body: JSON.stringify(readerState)
      });
      saveProgressStatus.textContent = 'Progreso guardado';
    } catch {
      saveProgressStatus.textContent = '';
    }
  };

  if (immediate) {
    persistFn();
  } else {
    saveProgressTimer = setTimeout(persistFn, 700);
  }
}

function buildDocxSections(rawHtml) {
  const wrapper = document.createElement('div');
  wrapper.innerHTML = rawHtml || '<p>Documento Word vacio.</p>';
  const blocks = [];
  let currentTitle = 'Documento completo';
  let currentParts = [];

  Array.from(wrapper.childNodes).forEach((node) => {
    const tag = node.nodeName ? node.nodeName.toUpperCase() : '';
    if ((tag === 'H1' || tag === 'H2') && currentParts.length > 0) {
      blocks.push({ title: currentTitle, html: currentParts.join('') });
      currentTitle = node.textContent.trim() || `Seccion ${blocks.length + 1}`;
      currentParts = [node.outerHTML];
    } else if (tag === 'H1' || tag === 'H2') {
      currentTitle = node.textContent.trim() || currentTitle;
      currentParts.push(node.outerHTML);
    } else if (node.outerHTML) {
      currentParts.push(node.outerHTML);
    } else if (node.textContent && node.textContent.trim()) {
      currentParts.push(`<p>${escapeHtml(node.textContent)}</p>`);
    }
  });

  if (currentParts.length > 0) {
    blocks.push({ title: currentTitle, html: currentParts.join('') });
  }

  return blocks.length > 0 ? blocks : [{ title: 'Documento Word', html: rawHtml || '<p>Sin contenido.</p>' }];
}

function renderHeaderAndNavSkeleton({ sectionTitle, idx, total, bodyHtml }) {
  const isLast = idx === total - 1;
  readerBody.innerHTML = `
    <div class="border-bottom pb-3 mb-4">
      <div class="d-flex flex-wrap justify-content-between align-items-center gap-2">
        <div>
          <h1 class="h3 fw-bold mb-1">${escapeHtml(readerBook.titulo)}</h1>
          <div class="small text-muted">${escapeHtml(readerBook.autor_nombre || 'Autor')} &middot; ${escapeHtml(readerBook.editorial_nombre || 'Danzara')}</div>
        </div>
        <span class="badge bg-primary">${escapeHtml(readerAccessBadge)}</span>
      </div>
    </div>

    <div class="d-flex justify-content-between align-items-center mb-3">
      <h2 class="h5 fw-bold mb-0">${escapeHtml(sectionTitle)}</h2>
      <span class="small text-muted">${readerMode === 'PDF' ? 'Pagina' : 'Seccion'} ${idx + 1} de ${total}</span>
    </div>

    ${bodyHtml}

    <div class="border-top mt-4 pt-3 d-flex flex-wrap justify-content-between align-items-center gap-2">
      <button type="button" class="btn btn-outline-secondary btn-sm" id="footerPrevBtn" ${idx <= 0 ? 'disabled' : ''}>
        <i class="bi bi-arrow-left"></i> Anterior
      </button>
      <div class="d-flex gap-2">
        ${isLast
          ? `<button type="button" class="btn btn-success btn-sm" id="finishBookBtn"><i class="bi bi-check2-circle"></i> Marcar lectura completada (100%)</button>`
          : `<button type="button" class="btn btn-pds btn-sm" id="footerNextBtn">Siguiente <i class="bi bi-arrow-right"></i></button>`
        }
      </div>
    </div>
  `;

  const footerPrev = document.getElementById('footerPrevBtn');
  if (footerPrev) footerPrev.addEventListener('click', () => goToChapter(idx - 1));
  const footerNext = document.getElementById('footerNextBtn');
  if (footerNext) footerNext.addEventListener('click', () => goToChapter(idx + 1));
  const finishBtn = document.getElementById('finishBookBtn');
  if (finishBtn) {
    finishBtn.addEventListener('click', () => {
      updateProgressUI(100);
      scheduleProgressSave(true);
    });
  }
}

async function renderCurrentPdfPage(shouldScrollTop = false, persist = false) {
  if (!pdfDoc) return;
  const total = pdfDoc.numPages;
  const idx = Math.min(Math.max(readerState.capitulo_actual, 0), total - 1);
  readerState.capitulo_actual = idx;

  chapterSelect.value = String(idx);
  prevChapterBtn.disabled = idx <= 0;
  nextChapterBtn.disabled = idx >= total - 1;
  fontSizeLabel.textContent = `${Math.round(pdfScale * 100)}%`;

  renderHeaderAndNavSkeleton({
    sectionTitle: `Documento PDF Protegido`,
    idx,
    total,
    bodyHtml: `
      <div class="pdf-canvas-stage">
        <canvas id="pdfRenderCanvas"></canvas>
      </div>
    `
  });

  const canvas = document.getElementById('pdfRenderCanvas');
  const ctx = canvas.getContext('2d');
  const page = await pdfDoc.getPage(idx + 1);
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const viewport = page.getViewport({ scale: pdfScale });

  canvas.width = Math.floor(viewport.width * dpr);
  canvas.height = Math.floor(viewport.height * dpr);
  canvas.style.width = `${Math.floor(viewport.width)}px`;
  canvas.style.height = `${Math.floor(viewport.height)}px`;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  if (pdfRenderTask && typeof pdfRenderTask.cancel === 'function') {
    try { pdfRenderTask.cancel(); } catch {}
  }
  pdfRenderTask = page.render({ canvasContext: ctx, viewport });
  try {
    await pdfRenderTask.promise;
  } catch (err) {
    if (err && err.name !== 'RenderingCancelledException') {
      showSecurityWarning('Error renderizando pagina PDF.');
    }
  }

  const basePercent = Math.round(((idx + 1) / total) * 100);
  const nextPercent = Math.max(readerState.porcentaje, basePercent);
  updateProgressUI(nextPercent);

  if (shouldScrollTop) window.scrollTo({ top: 0, behavior: 'smooth' });
  if (persist) scheduleProgressSave();
}

function renderCurrentChapter(shouldScrollTop = false, persist = false) {
  if (readerMode === 'PDF') {
    return renderCurrentPdfPage(shouldScrollTop, persist);
  }

  const list = readerMode === 'DOCX' ? docxHtmlSections : chapters;
  const total = list.length;
  const idx = Math.min(Math.max(readerState.capitulo_actual, 0), total - 1);
  readerState.capitulo_actual = idx;
  const section = list[idx];

  chapterSelect.value = String(idx);
  prevChapterBtn.disabled = idx <= 0;
  nextChapterBtn.disabled = idx >= total - 1;

  const isLastChapter = idx === total - 1;
  const basePercent = Math.round(((idx + 1) / total) * 100);
  const nextPercent = Math.max(readerState.porcentaje, total === 1 ? readerState.porcentaje : Math.round((idx / total) * 100));

  const bodyHtml = readerMode === 'DOCX'
    ? `<div class="docx-reader-content" id="readerChapterContent" style="font-size: ${readerState.tamano_fuente}px;">${section.html}</div>`
    : `<div class="reader-content" id="readerChapterContent" style="font-size: ${readerState.tamano_fuente}px;">${escapeHtml(section.content)}</div>`;

  renderHeaderAndNavSkeleton({
    sectionTitle: section.title,
    idx,
    total,
    bodyHtml
  });

  updateProgressUI(isLastChapter && basePercent === 100 && readerState.porcentaje === 0 ? 100 : nextPercent);

  if (shouldScrollTop) {
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }
  if (persist) {
    scheduleProgressSave();
  }
}

function goToChapter(idx) {
  const total = readerMode === 'PDF'
    ? (pdfDoc ? pdfDoc.numPages : 0)
    : readerMode === 'DOCX'
      ? docxHtmlSections.length
      : chapters.length;
  if (idx < 0 || idx >= total) return;
  readerState.capitulo_actual = idx;
  const pct = Math.round(((idx + 1) / total) * 100);
  if (pct > readerState.porcentaje) {
    readerState.porcentaje = idx === total - 1 ? Math.max(readerState.porcentaje, 90) : pct;
  }
  renderCurrentChapter(true, true);
}

function bindToolbarEvents() {
  chapterSelect.addEventListener('change', (e) => goToChapter(Number(e.target.value)));
  prevChapterBtn.addEventListener('click', () => goToChapter(readerState.capitulo_actual - 1));
  nextChapterBtn.addEventListener('click', () => goToChapter(readerState.capitulo_actual + 1));

  document.querySelectorAll('.theme-btn').forEach((btn) => {
    btn.addEventListener('click', () => applyTheme(btn.dataset.theme, true));
  });

  document.getElementById('fontDecBtn').addEventListener('click', () => {
    if (readerMode === 'PDF') {
      pdfScale = Math.max(0.75, Number((pdfScale - 0.15).toFixed(2)));
      applyFontSize(null, true);
    } else {
      applyFontSize(readerState.tamano_fuente - 1, true);
    }
  });
  document.getElementById('fontIncBtn').addEventListener('click', () => {
    if (readerMode === 'PDF') {
      pdfScale = Math.min(2.25, Number((pdfScale + 0.15).toFixed(2)));
      applyFontSize(null, true);
    } else {
      applyFontSize(readerState.tamano_fuente + 1, true);
    }
  });

  let scrollDebounce = null;
  window.addEventListener('scroll', () => {
    if (!readerBook) return;
    clearTimeout(scrollDebounce);
    scrollDebounce = setTimeout(() => {
      const nextPct = computeScrollPercent();
      if (nextPct > readerState.porcentaje) {
        updateProgressUI(nextPct);
        scheduleProgressSave();
      }
    }, 350);
  });
}

async function initReader() {
  if (!bookId || !getToken()) {
    readerBody.innerHTML = '<div class="alert alert-warning mb-0">Debes iniciar sesion y seleccionar un libro valido para leer.</div>';
    return;
  }

  try {
    const res = await apiRequest(`/orders/reader/${bookId}`);
    const { libro, acceso, lector, progreso } = res.data;

    readerBook = libro;
    readerMode = libro.document_mode || 'TEXT';
    document.title = `${libro.titulo} | Visor Danzara`;
    renderWatermark(lector, libro);
    enableContentProtection();

    readerAccessBadge = acceso.tipo === 'ALQUILER'
      ? `Alquiler vigente hasta ${formatDate(acceso.fecha_vencimiento)}`
      : acceso.tipo === 'COMPRA'
        ? 'Compra permanente'
        : acceso.tipo === 'PROPIETARIO'
          ? 'Tu publicacion protegida'
          : acceso.tipo === 'COMPARTIDO'
            ? 'Lectura compartida protegida'
            : 'Vista de administracion';

    let totalSections = 1;

    if (readerMode === 'PDF') {
      if (typeof pdfjsLib === 'undefined') {
        throw new Error('No se pudo inicializar el motor visual de PDF en el navegador.');
      }
      pdfjsLib.GlobalWorkerOptions.workerSrc = 'vendor/pdfjs/pdf.worker.min.js';
      readerBody.innerHTML = '<p class="text-center text-muted my-5"><i class="bi bi-hourglass-split"></i> Cargando documento PDF protegido...</p>';

      const docResp = await fetch(`${API_BASE_URL}/orders/reader/${bookId}/document`, {
        headers: { Authorization: `Bearer ${getToken()}` }
      });
      if (!docResp.ok) {
        let msg = 'No se pudo cargar el documento PDF protegido';
        try {
          const errJson = await docResp.json();
          if (errJson.message) msg = errJson.message;
        } catch {}
        throw new Error(msg);
      }

      const arrayBuffer = await docResp.arrayBuffer();
      pdfDoc = await pdfjsLib.getDocument({ data: arrayBuffer }).promise;
      totalSections = pdfDoc.numPages;
      chapterSelect.innerHTML = Array.from({ length: totalSections }, (_, i) => `<option value="${i}">Pagina ${i + 1} de ${totalSections}</option>`).join('');
    } else if (readerMode === 'DOCX') {
      readerBody.innerHTML = '<p class="text-center text-muted my-5"><i class="bi bi-hourglass-split"></i> Cargando documento Word protegido...</p>';
      const docRes = await apiRequest(`/orders/reader/${bookId}/document`);
      docxHtmlSections = buildDocxSections(docRes.data.html);
      totalSections = docxHtmlSections.length;
      chapterSelect.innerHTML = docxHtmlSections.map((ch, i) => `<option value="${i}">${i + 1}. ${escapeHtml(ch.title)}</option>`).join('');
    } else {
      chapters = parseChapters(libro.contenido_digital);
      totalSections = chapters.length;
      chapterSelect.innerHTML = chapters.map((ch, i) => `<option value="${i}">${i + 1}. ${escapeHtml(ch.title)}</option>`).join('');
    }

    if (progreso) {
      readerState = {
        capitulo_actual: Math.min(Math.max(Number(progreso.capitulo_actual) || 0, 0), totalSections - 1),
        porcentaje: Number(progreso.porcentaje) || 0,
        tema: progreso.tema || 'DIA',
        tamano_fuente: Number(progreso.tamano_fuente) || 17
      };
    }

    readerToolbar.classList.remove('d-none');
    bindToolbarEvents();
    applyTheme(readerState.tema, false);
    applyFontSize(readerState.tamano_fuente, false);
    await renderCurrentChapter(false, false);
  } catch (error) {
    readerBody.innerHTML = `<div class="alert alert-danger mb-0">${error.message}</div>`;
  }
}

initReader();
