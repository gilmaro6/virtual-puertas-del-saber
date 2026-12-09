const booksGrid = document.getElementById('booksGrid');
const resultsCount = document.getElementById('resultsCount');
const alertContainer = document.getElementById('alertContainer');
const categoryFilter = document.getElementById('categoryFilter');
const formatFilter = document.getElementById('formatFilter');
const sortFilter = document.getElementById('sortFilter');
const searchInput = document.getElementById('searchInput');
const categoryPills = document.getElementById('categoryPills');
const booksPagination = document.getElementById('booksPagination');

let currentPage = 1;
const PAGE_LIMIT = 8;
let favoriteBookIds = new Set();
let searchDebounceTimer = null;
let currentCartSubtotal = 0;
let currentCartItems = [];
let appliedCoupon = null;

function showAlert(message, type = 'info', target = alertContainer) {
  if (target !== alertContainer) {
    target.innerHTML = `
      <div class="alert alert-${type} alert-dismissible fade show" role="alert">
        ${message}
        <button type="button" class="btn-close" data-bs-dismiss="alert"></button>
      </div>
    `;
    return;
  }

  const toastEl = document.getElementById('liveToast');
  const toastBody = document.getElementById('liveToastBody');
  const bgMap = {
    success: 'text-bg-success',
    danger: 'text-bg-danger',
    warning: 'text-bg-warning',
    info: 'text-bg-dark'
  };

  toastEl.className = `toast align-items-center border-0 shadow ${bgMap[type] || 'text-bg-dark'}`;
  toastBody.innerHTML = message;
  bootstrap.Toast.getOrCreateInstance(toastEl, { delay: 4000 }).show();
}

function hasUserPerm(permCode) {
  const user = getStoredUser();
  if (!user) return false;
  return (user.permisos || []).includes(permCode);
}

function canUseCustomerActions() {
  const user = getStoredUser();
  if (!user) return true;
  return hasUserPerm('COMPRAR_LIBROS') || hasUserPerm('ALQUILAR_LIBROS');
}

function updateAuthUI() {
  const user = getStoredUser();
  const authButtons = document.getElementById('authButtons');
  const userMenu = document.getElementById('userMenu');
  const userNameBtn = document.getElementById('userNameBtn');
  const adminLink = document.getElementById('adminLink');
  const cartBtn = document.getElementById('cartBtn');
  const myPubBtn = document.getElementById('openMyPublicationsBtn');
  const heroPubBtn = document.getElementById('heroPublishBtn');
  const favBtn = document.getElementById('openFavoritesBtn');
  const libBtn = document.getElementById('openLibraryBtn');
  const accBtn = document.getElementById('openAccountBtn');

  if (user) {
    authButtons.classList.add('d-none');
    userMenu.classList.remove('d-none');
    userNameBtn.textContent = `${user.nombre} (${user.rol})`;

    const isAdminPanel = hasUserPerm('PANEL_ADMIN_ACCESO');
    const canBuyOrRent = hasUserPerm('COMPRAR_LIBROS') || hasUserPerm('ALQUILAR_LIBROS');
    const canReadDigital = hasUserPerm('LEER_LIBROS_DIGITALES');
    const canPublish = hasUserPerm('PUBLICAR_LIBROS_PROPIOS');
    const canFav = canBuyOrRent || canReadDigital;

    adminLink.classList.toggle('d-none', !isAdminPanel);
    if (cartBtn) cartBtn.classList.toggle('d-none', !canBuyOrRent);
    if (myPubBtn) myPubBtn.classList.toggle('d-none', !canPublish);
    if (heroPubBtn) heroPubBtn.classList.toggle('d-none', !canPublish);
    if (favBtn) favBtn.classList.toggle('d-none', !canFav);
    if (libBtn) libBtn.classList.toggle('d-none', !canReadDigital && !canPublish);
    if (accBtn) accBtn.classList.toggle('d-none', !canBuyOrRent);
  } else {
    authButtons.classList.remove('d-none');
    userMenu.classList.add('d-none');
    adminLink.classList.add('d-none');
    if (cartBtn) cartBtn.classList.remove('d-none');
    if (myPubBtn) myPubBtn.classList.add('d-none');
    if (heroPubBtn) heroPubBtn.classList.add('d-none');
    if (favBtn) favBtn.classList.add('d-none');
    if (libBtn) libBtn.classList.add('d-none');
    if (accBtn) accBtn.classList.add('d-none');
  }
}

function syncCategoryPills() {
  const selected = String(categoryFilter.value || '');
  categoryPills.querySelectorAll('.category-pill').forEach((btn) => {
    btn.classList.toggle('active', String(btn.dataset.cat) === selected);
  });
}

function selectCategoryPill(catId) {
  categoryFilter.value = catId;
  syncCategoryPills();
  currentPage = 1;
  loadBooks();
}

let catalogMeta = { categorias: [], autores: [], editoriales: [], formatos: [] };

async function loadMetadata() {
  try {
    const res = await apiRequest('/books/meta');
    catalogMeta = res.data || { categorias: [], autores: [], editoriales: [], formatos: [] };
    const categories = catalogMeta.categorias || [];
    const formats = catalogMeta.formatos || [];
    const authors = catalogMeta.autores || [];
    const publishers = catalogMeta.editoriales || [];

    const prevCatFilter = categoryFilter.value;
    const prevFmtFilter = formatFilter.value;
    categoryFilter.innerHTML = '<option value="">Todas las categorias</option>';
    formatFilter.innerHTML = '<option value="">Todos los formatos</option>';

    categories.forEach((cat) => {
      const opt = document.createElement('option');
      opt.value = cat.id;
      opt.textContent = cat.nombre;
      categoryFilter.appendChild(opt);
    });
    categoryFilter.value = prevCatFilter;

    formats.forEach((fmt) => {
      const opt = document.createElement('option');
      opt.value = fmt.id;
      opt.textContent = fmt.nombre;
      formatFilter.appendChild(opt);
    });
    formatFilter.value = prevFmtFilter;

    const fillPubSelect = (id, list, placeholder) => {
      const el = document.getElementById(id);
      if (!el) return;
      const prevVal = el.value;
      el.innerHTML = placeholder ? `<option value="">${placeholder}</option>` : '';
      list.forEach((item) => {
        const opt = document.createElement('option');
        opt.value = item.id;
        opt.textContent = item.nombre;
        el.appendChild(opt);
      });
      if (prevVal && list.some((item) => String(item.id) === String(prevVal))) {
        el.value = prevVal;
      }
    };
    fillPubSelect('pubCategoria', categories, 'Seleccionar categoria...');
    fillPubSelect('pubAutor', authors, 'Autor o publicador propio...');
    fillPubSelect('pubEditorial', publishers, 'Editorial o sello propio...');
    fillPubSelect('pubFormato', formats, null);

    categoryPills.innerHTML = [
      `<button type="button" class="category-pill active" data-cat="" onclick="selectCategoryPill('')"><i class="bi bi-grid"></i> Todas</button>`,
      ...categories.map((cat) => `
        <button type="button" class="category-pill" data-cat="${cat.id}" onclick="selectCategoryPill('${cat.id}')">
          ${cat.nombre}
        </button>
      `)
    ].join('');
  } catch (error) {
    showAlert(error.message, 'warning');
  }
}

async function loadFavoritesIds() {
  const badge = document.getElementById('favCountBadge');
  const canFav = hasUserPerm('COMPRAR_LIBROS') || hasUserPerm('ALQUILAR_LIBROS') || hasUserPerm('LEER_LIBROS_DIGITALES');
  if (!getToken() || !canFav) {
    favoriteBookIds = new Set();
    if (badge) badge.textContent = '0';
    return;
  }

  try {
    const res = await apiRequest('/books/favorites/my');
    const items = res.data || [];
    favoriteBookIds = new Set(items.map((item) => item.id));
    if (badge) badge.textContent = String(favoriteBookIds.size);
  } catch {
    favoriteBookIds = new Set();
    if (badge) badge.textContent = '0';
  }
}

async function toggleFavorite(bookId) {
  if (!getToken()) {
    new bootstrap.Modal(document.getElementById('authModal')).show();
    return;
  }

  try {
    const res = await apiRequest(`/books/${bookId}/favorite`, { method: 'POST' });
    const isFav = Boolean(res.data.isFavorite);

    if (isFav) {
      favoriteBookIds.add(bookId);
      showAlert('Libro agregado a tus favoritos.', 'success');
    } else {
      favoriteBookIds.delete(bookId);
      showAlert('Libro eliminado de tus favoritos.', 'info');
    }

    const badge = document.getElementById('favCountBadge');
    if (badge) badge.textContent = String(favoriteBookIds.size);

    document.querySelectorAll(`.fav-btn[data-book-id="${bookId}"]`).forEach((btn) => {
      btn.classList.toggle('is-fav', isFav);
      btn.title = isFav ? 'Quitar de favoritos' : 'Guardar en favoritos';
      const icon = btn.querySelector('i');
      if (icon) icon.className = `bi bi-heart${isFav ? '-fill' : ''}`;
    });
  } catch (error) {
    showAlert(error.message, 'danger');
  }
}

function renderBooksSkeleton() {
  booksGrid.innerHTML = Array.from({ length: 4 }).map(() => `
    <div class="col-12 col-sm-6 col-md-4 col-xl-3">
      <div class="card h-100 book-card p-3">
        <div class="skeleton-box mb-3" style="height: 165px;"></div>
        <div class="skeleton-box mb-2" style="height: 14px; width: 45%;"></div>
        <div class="skeleton-box mb-2" style="height: 18px; width: 90%;"></div>
        <div class="skeleton-box mb-3" style="height: 14px; width: 65%;"></div>
        <div class="skeleton-box mt-auto" style="height: 34px; width: 100%;"></div>
      </div>
    </div>
  `).join('');
}

function renderPagination(pagination) {
  if (!pagination || pagination.totalPages <= 1) {
    booksPagination.innerHTML = '';
    return;
  }

  const { page, totalPages } = pagination;
  const items = [];

  items.push(`
    <li class="page-item ${page <= 1 ? 'disabled' : ''}">
      <button class="page-link" type="button" onclick="goToPage(${page - 1})">Anterior</button>
    </li>
  `);

  for (let p = 1; p <= totalPages; p += 1) {
    items.push(`
      <li class="page-item ${p === page ? 'active' : ''}">
        <button class="page-link" type="button" onclick="goToPage(${p})">${p}</button>
      </li>
    `);
  }

  items.push(`
    <li class="page-item ${page >= totalPages ? 'disabled' : ''}">
      <button class="page-link" type="button" onclick="goToPage(${page + 1})">Siguiente</button>
    </li>
  `);

  booksPagination.innerHTML = items.join('');
}

function goToPage(page) {
  if (page < 1) return;
  currentPage = page;
  loadBooks();
  window.scrollTo({ top: 180, behavior: 'smooth' });
}

function openSharedReader(bookId) {
  if (!getToken()) {
    showAlert('Inicia sesion para abrir este libro en el Visor Seguro.', 'info');
    new bootstrap.Modal(document.getElementById('authModal')).show();
    return;
  }
  window.location.href = `visor.html?bookId=${bookId}`;
}

async function shareBook(bookId, bookTitle) {
  const shareUrl = `${window.location.origin}${window.location.pathname}?bookId=${bookId}`;
  try {
    await navigator.clipboard.writeText(shareUrl);
    showAlert(`Enlace de <strong>${bookTitle}</strong> copiado para compartir.`, 'success');
  } catch {
    showAlert(`Enlace para compartir: ${shareUrl}`, 'info');
  }
}

function getBookOfferPriceHtml(book) {
  const mod = book.modalidad_oferta || 'VENTA_ALQUILER';
  if (mod === 'COMPARTIDO') {
    return '<div class="small mb-2"><span class="badge bg-success-subtle text-success border"><i class="bi bi-shield-check"></i> Lectura compartida gratis</span></div>';
  }
  if (mod === 'ALQUILER') {
    return `<div class="d-flex justify-content-between small mb-2"><span>Alquiler: <strong class="price-tag">${formatCurrency(book.precio_alquiler)}</strong></span><span class="badge bg-info-subtle text-dark">Solo Alquiler</span></div>`;
  }
  if (mod === 'VENTA') {
    return `<div class="d-flex justify-content-between small mb-2"><span>Compra: <strong class="price-tag">${formatCurrency(book.precio_venta)}</strong></span><span class="badge bg-primary-subtle text-primary">Solo Venta</span></div>`;
  }
  return `
    <div class="d-flex justify-content-between small mb-2">
      <span>Compra: <strong class="price-tag">${formatCurrency(book.precio_venta)}</strong></span>
      <span>Alquiler: <strong>${formatCurrency(book.precio_alquiler)}</strong></span>
    </div>
  `;
}

function getBookActionButtonsHtml(book) {
  const mod = book.modalidad_oferta || 'VENTA_ALQUILER';
  const safeTitle = String(book.titulo || '').replace(/'/g, "\\'");
  const user = getStoredUser();
  const canBuy = !user || hasUserPerm('COMPRAR_LIBROS');
  const canRent = !user || hasUserPerm('ALQUILAR_LIBROS');
  const canRead = !user || hasUserPerm('LEER_LIBROS_DIGITALES') || (user && book.publicado_por === user.id);

  if (user && !canBuy && !canRent && mod !== 'COMPARTIDO') {
    return `
      <span class="badge bg-light text-muted border d-flex align-items-center flex-grow-1 justify-content-center py-2">
        Solo consulta (${user.rol})
      </span>
      <button class="btn btn-outline-primary btn-sm" onclick="shareBook('${book.id}', '${safeTitle}')" title="Copiar enlace para compartir">
        <i class="bi bi-share"></i>
      </button>
      <button class="btn btn-outline-secondary btn-sm" onclick="openBookDetail('${book.id}')" title="Ver detalle">
        <i class="bi bi-eye"></i>
      </button>
    `;
  }

  if (mod === 'COMPARTIDO') {
    return `
      ${canRead ? `
        <button class="btn btn-success btn-sm flex-grow-1" onclick="openSharedReader('${book.id}')">
          <i class="bi bi-book-half"></i> Leer gratis
        </button>
      ` : `
        <span class="badge bg-light text-muted border d-flex align-items-center flex-grow-1 justify-content-center py-2">
          Solo consulta (${user.rol})
        </span>
      `}
      <button class="btn btn-outline-primary btn-sm" onclick="shareBook('${book.id}', '${safeTitle}')" title="Copiar enlace para compartir">
        <i class="bi bi-share"></i>
      </button>
      <button class="btn btn-outline-secondary btn-sm" onclick="openBookDetail('${book.id}')" title="Ver detalle">
        <i class="bi bi-eye"></i>
      </button>
    `;
  }

  if (mod === 'ALQUILER') {
    return `
      ${canRent ? `
        <button class="btn btn-pds btn-sm flex-grow-1" onclick="addToCart('${book.id}', 'ALQUILER', true)">
          <i class="bi bi-journal-check"></i> Alquilar
        </button>
        <button class="btn btn-gold btn-sm" onclick="addToCart('${book.id}', 'ALQUILER', false)" title="Agregar alquiler al carrito">
          <i class="bi bi-cart-plus"></i>
        </button>
      ` : ''}
      <button class="btn btn-outline-primary btn-sm" onclick="shareBook('${book.id}', '${safeTitle}')" title="Compartir">
        <i class="bi bi-share"></i>
      </button>
      <button class="btn btn-outline-secondary btn-sm" onclick="openBookDetail('${book.id}')" title="Ver detalle">
        <i class="bi bi-eye"></i>
      </button>
    `;
  }

  if (mod === 'VENTA') {
    return `
      ${canBuy ? `
        <button class="btn btn-pds btn-sm flex-grow-1" onclick="addToCart('${book.id}', 'COMPRA', true)">
          <i class="bi bi-bag-check"></i> Comprar
        </button>
        <button class="btn btn-gold btn-sm" onclick="addToCart('${book.id}', 'COMPRA', false)" title="Agregar al carrito">
          <i class="bi bi-cart-plus"></i>
        </button>
      ` : ''}
      <button class="btn btn-outline-primary btn-sm" onclick="shareBook('${book.id}', '${safeTitle}')" title="Compartir">
        <i class="bi bi-share"></i>
      </button>
      <button class="btn btn-outline-secondary btn-sm" onclick="openBookDetail('${book.id}')" title="Ver detalle">
        <i class="bi bi-eye"></i>
      </button>
    `;
  }

  return `
    ${canBuy ? `
      <button class="btn btn-pds btn-sm flex-grow-1" onclick="addToCart('${book.id}', 'COMPRA', true)">
        <i class="bi bi-bag-check"></i> Comprar
      </button>
    ` : ''}
    ${canRent ? `
      <button class="btn btn-outline-primary btn-sm" onclick="addToCart('${book.id}', 'ALQUILER', true)">
        Alquilar
      </button>
    ` : ''}
    ${(canBuy || canRent) ? `
      <button class="btn btn-gold btn-sm" onclick="addToCart('${book.id}', '${canBuy ? 'COMPRA' : 'ALQUILER'}', false)" title="Agregar al carrito y seguir viendo">
        <i class="bi bi-cart-plus"></i>
      </button>
    ` : ''}
    <button class="btn btn-outline-primary btn-sm" onclick="shareBook('${book.id}', '${safeTitle}')" title="Compartir">
      <i class="bi bi-share"></i>
    </button>
    <button class="btn btn-outline-secondary btn-sm" onclick="openBookDetail('${book.id}')" title="Ver detalle">
      <i class="bi bi-eye"></i>
    </button>
  `;
}

async function loadBooks() {
  const params = new URLSearchParams();
  if (searchInput.value.trim()) params.append('q', searchInput.value.trim());
  if (categoryFilter.value) params.append('categoria', categoryFilter.value);
  if (formatFilter.value) params.append('formato', formatFilter.value);
  if (sortFilter.value) params.append('sort', sortFilter.value);
  params.append('page', String(currentPage));
  params.append('limit', String(PAGE_LIMIT));

  renderBooksSkeleton();

  try {
    const res = await apiRequest(`/books?${params.toString()}`);
    const items = res.data.items || [];
    const pagination = res.data.pagination || { total: items.length, page: 1, totalPages: 1 };

    resultsCount.textContent = pagination.total > 0
      ? `Mostrando ${items.length} de ${pagination.total} libro(s)`
      : '0 libros encontrados';

    renderPagination(pagination);

    if (items.length === 0) {
      booksGrid.innerHTML = '<div class="col-12"><div class="alert alert-light border text-center">No se encontraron libros con los filtros seleccionados.</div></div>';
      return;
    }

    const canShowFavBtn = !getStoredUser() || hasUserPerm('COMPRAR_LIBROS') || hasUserPerm('ALQUILAR_LIBROS') || hasUserPerm('LEER_LIBROS_DIGITALES');
    booksGrid.innerHTML = items.map((book) => {
      const isFav = favoriteBookIds.has(book.id);
      return `
        <div class="col-12 col-sm-6 col-md-4 col-xl-3">
          <div class="card h-100 book-card">
            <div class="book-cover-wrapper">
              ${book.portada_url
                ? `<img src="${resolveAssetUrl(book.portada_url)}" alt="${book.titulo}" class="book-cover-img" onerror="this.outerHTML='<div class=\\'book-cover-placeholder\\'><i class=\\'bi bi-journal-bookmark fs-1 mb-2\\'></i><span class=\\'small\\'>Sin portada</span></div>'">`
                : `<div class="book-cover-placeholder"><i class="bi bi-journal-bookmark fs-1 mb-2"></i><span class="small fw-medium">${book.categoria_nombre || 'Danzara'}</span></div>`
              }
              ${canShowFavBtn ? `
                <button type="button" class="fav-btn ${isFav ? 'is-fav' : ''}" data-book-id="${book.id}" onclick="toggleFavorite('${book.id}')" title="${isFav ? 'Quitar de favoritos' : 'Guardar en favoritos'}">
                  <i class="bi bi-heart${isFav ? '-fill' : ''}"></i>
                </button>
              ` : ''}
              <span class="badge badge-formato">${book.formato}</span>
            </div>
            <div class="card-body p-3 d-flex flex-column">
              <div class="d-flex justify-content-between align-items-start mb-1">
                <span class="badge bg-secondary-subtle text-dark">${book.categoria_nombre || 'General'}</span>
                <span class="small text-warning fw-semibold"><i class="bi bi-star-fill"></i> ${book.calificacion_promedio}</span>
              </div>
              <h6 class="card-title book-title fw-bold mb-1">${book.titulo}</h6>
              <p class="text-muted small mb-1">${book.autor_nombre || (book.publicado_por ? book.publicador_nombre : 'Autor por definir')}</p>
              ${book.publicado_por ? `<div class="small text-primary fw-medium mb-1"><i class="bi bi-person-badge"></i> Ofrecido por: ${book.publicador_nombre}</div>` : ''}
              <p class="card-text small text-secondary flex-grow-1 mb-2">${book.sinopsis ? book.sinopsis.slice(0, 70) + '...' : ''}</p>
              <div class="border-top pt-2 mt-auto">
                ${getBookOfferPriceHtml(book)}
                <div class="d-flex gap-1">${getBookActionButtonsHtml(book)}</div>
              </div>
            </div>
          </div>
        </div>
      `;
    }).join('');
  } catch (error) {
    booksGrid.innerHTML = '';
    booksPagination.innerHTML = '';
    showAlert(error.message, 'danger');
  }
}

function getCurrentNetTotal() {
  const desc = appliedCoupon && currentCartSubtotal > 0
    ? Math.min(Number(appliedCoupon.descuento) || 0, currentCartSubtotal)
    : 0;
  return { desc, netTotal: Math.max(currentCartSubtotal - desc, 0) };
}

function updateInstallmentHint() {
  const hintEl = document.getElementById('installmentHint');
  const cuotasEl = document.getElementById('cardCuotas');
  if (!hintEl || !cuotasEl) return;
  const { netTotal } = getCurrentNetTotal();
  const cuotas = Math.max(Number(cuotasEl.value) || 1, 1);
  if (netTotal <= 0) {
    hintEl.textContent = '';
    return;
  }
  const perMonth = Math.round(netTotal / cuotas);
  hintEl.textContent = cuotas === 1
    ? `Pago unico de ${formatCurrency(netTotal)} sin intereses.`
    : `${cuotas} cuotas estimadas de ${formatCurrency(perMonth)} / mes.`;
}

function updateCartTotalsUI() {
  const subtotalEl = document.getElementById('cartSubtotal');
  const discountRow = document.getElementById('cartDiscountRow');
  const discountVal = document.getElementById('cartDiscountValue');
  const totalEl = document.getElementById('cartTotal');
  const removeBtn = document.getElementById('removeCouponBtn');

  const coSubtotal = document.getElementById('coSubtotal');
  const coDiscountRow = document.getElementById('coDiscountRow');
  const coDiscountVal = document.getElementById('coDiscountValue');
  const coTotal = document.getElementById('coTotal');
  const checkoutBtnAmount = document.getElementById('checkoutBtnAmount');
  const openCheckoutBtn = document.getElementById('openCheckoutModalBtn');

  const { desc, netTotal } = getCurrentNetTotal();

  subtotalEl.textContent = formatCurrency(currentCartSubtotal);
  if (coSubtotal) coSubtotal.textContent = formatCurrency(currentCartSubtotal);

  if (desc > 0) {
    discountRow.classList.remove('d-none');
    discountVal.textContent = `- ${formatCurrency(desc)}`;
    removeBtn.classList.remove('d-none');
    if (coDiscountRow) coDiscountRow.classList.remove('d-none');
    if (coDiscountVal) coDiscountVal.textContent = `- ${formatCurrency(desc)}`;
  } else {
    discountRow.classList.add('d-none');
    removeBtn.classList.add('d-none');
    if (coDiscountRow) coDiscountRow.classList.add('d-none');
  }

  totalEl.textContent = formatCurrency(netTotal);
  if (coTotal) coTotal.textContent = formatCurrency(netTotal);
  if (checkoutBtnAmount) checkoutBtnAmount.textContent = formatCurrency(netTotal);
  if (openCheckoutBtn) openCheckoutBtn.disabled = currentCartItems.length === 0;

  updateInstallmentHint();
}

function clearAppliedCoupon() {
  appliedCoupon = null;
  document.getElementById('couponInput').value = '';
  document.getElementById('couponFeedback').innerHTML = '';
  updateCartTotalsUI();
}

async function loadCart() {
  const badge = document.getElementById('cartBadge');
  const container = document.getElementById('cartItemsContainer');

  if (!getToken() || !canUseCustomerActions()) {
    badge.textContent = '0';
    container.innerHTML = getToken()
      ? '<p class="text-muted">Tu rol actual no incluye compras ni alquileres de libros.</p>'
      : '<p class="text-muted">Inicia sesion para gestionar tu carrito.</p>';
    currentCartSubtotal = 0;
    currentCartItems = [];
    clearAppliedCoupon();
    return;
  }

  try {
    const res = await apiRequest('/cart');
    const { items, total } = res.data;
    badge.textContent = items.reduce((acc, item) => acc + item.cantidad, 0);
    currentCartSubtotal = Number(total) || 0;
    currentCartItems = items || [];

    if (items.length === 0) {
      container.innerHTML = '<p class="text-muted text-center my-4">Tu carrito esta vacio.</p>';
      clearAppliedCoupon();
      return;
    }

    if (appliedCoupon) {
      try {
        const valRes = await apiRequest('/coupons/validate', {
          method: 'POST',
          body: JSON.stringify({ codigo: appliedCoupon.codigo, subtotal: currentCartSubtotal })
        });
        appliedCoupon = valRes.data;
        document.getElementById('couponFeedback').innerHTML = `<span class="text-success"><i class="bi bi-check-circle"></i> Cupon <strong>${appliedCoupon.codigo}</strong> activo (-${formatCurrency(appliedCoupon.descuento)}).</span>`;
      } catch (err) {
        appliedCoupon = null;
        document.getElementById('couponFeedback').innerHTML = `<span class="text-warning">${err.message}</span>`;
      }
    }
    updateCartTotalsUI();

    container.innerHTML = items.map((item) => `
      <div class="card mb-2 border">
        <div class="card-body p-2">
          <div class="d-flex justify-content-between align-items-start">
            <div>
              <div class="fw-semibold small">${item.titulo}</div>
              <span class="badge bg-info-subtle text-dark">${item.tipo_operacion}</span>
              <span class="small text-muted ms-1">${formatCurrency(item.precio_unitario)} c/u</span>
            </div>
            <button class="btn btn-sm btn-link text-danger p-0" onclick="removeCartItem('${item.id}')">
              <i class="bi bi-trash"></i>
            </button>
          </div>
          <div class="d-flex justify-content-between align-items-center mt-2">
            <div class="input-group input-group-sm" style="width: 100px;">
              <button class="btn btn-outline-secondary" onclick="changeCartQty('${item.id}', ${item.cantidad - 1})">-</button>
              <input type="text" class="form-control text-center" value="${item.cantidad}" readonly>
              <button class="btn btn-outline-secondary" onclick="changeCartQty('${item.id}', ${item.cantidad + 1})">+</button>
            </div>
            <strong class="small">${formatCurrency(item.subtotal)}</strong>
          </div>
        </div>
      </div>
    `).join('');
  } catch (error) {
    container.innerHTML = `<div class="alert alert-danger">${error.message}</div>`;
  }
}

async function addToCart(bookId, tipo, openCart = false) {
  if (!getToken()) {
    const modal = new bootstrap.Modal(document.getElementById('authModal'));
    modal.show();
    return;
  }

  try {
    await apiRequest('/cart', {
      method: 'POST',
      body: JSON.stringify({ libro_id: bookId, tipo_operacion: tipo, cantidad: 1 })
    });
    await loadCart();
    if (openCart) {
      bootstrap.Offcanvas.getOrCreateInstance(document.getElementById('cartOffcanvas')).show();
    } else {
      showAlert('Libro agregado al carrito.', 'success');
    }
  } catch (error) {
    showAlert(error.message, 'danger');
  }
}

async function changeCartQty(itemId, qty) {
  if (qty < 1) return removeCartItem(itemId);
  try {
    await apiRequest(`/cart/${itemId}`, {
      method: 'PUT',
      body: JSON.stringify({ cantidad: qty })
    });
    await loadCart();
  } catch (error) {
    showAlert(error.message, 'danger');
  }
}

async function removeCartItem(itemId) {
  try {
    await apiRequest(`/cart/${itemId}`, { method: 'DELETE' });
    await loadCart();
  } catch (error) {
    showAlert(error.message, 'danger');
  }
}

async function openBookDetail(bookId) {
  const body = document.getElementById('bookDetailBody');
  const titleEl = document.getElementById('detailTitle');
  const modal = new bootstrap.Modal(document.getElementById('bookDetailModal'));

  body.innerHTML = '<p class="text-muted">Cargando informacion...</p>';
  modal.show();

  try {
    const res = await apiRequest(`/books/${bookId}`);
    const book = res.data;
    titleEl.textContent = book.titulo;

    const reviewsHtml = (book.resenas || []).length > 0
      ? book.resenas.map((r) => `
          <div class="border rounded p-2 mb-2">
            <div class="d-flex justify-content-between small fw-semibold">
              <span>${r.nombre} ${r.apellido}</span>
              <span class="text-warning">${'★'.repeat(r.calificacion)}</span>
            </div>
            <p class="small mb-0 text-muted">${r.comentario || ''}</p>
          </div>
        `).join('')
      : '<p class="small text-muted">Aun no hay resenas para este libro.</p>';

    body.innerHTML = `
      <div class="row g-3 mb-3">
        ${book.portada_url ? `<div class="col-md-4"><img src="${resolveAssetUrl(book.portada_url)}" alt="${book.titulo}" class="img-fluid rounded border"></div>` : ''}
        <div class="${book.portada_url ? 'col-md-8' : 'col-12'}">
          ${book.publicado_por ? `<span class="badge bg-primary-subtle text-primary border mb-2"><i class="bi bi-person-badge"></i> Publicado y protegido por ${book.publicador_nombre}</span>` : ''}
          <p class="mb-1"><strong>Autor:</strong> ${book.autor_nombre || book.publicador_nombre || 'N/A'} | <strong>Editorial:</strong> ${book.editorial_nombre || 'Independiente / Danzara'}</p>
          <p class="mb-1"><strong>Origen / Proveedor:</strong> ${book.proveedor_nombre || 'Libreria Danzara'} ${book.documento_ingreso ? `<span class="text-muted small">(Doc: ${book.documento_ingreso})</span>` : ''}</p>
          <p class="mb-2"><strong>ISBN:</strong> ${book.isbn || 'N/A'} | <strong>Formato:</strong> ${book.formato} | <strong>Stock fisico:</strong> ${book.stock_fisico}</p>
          <p>${book.sinopsis || 'Sin descripcion disponible.'}</p>
          <div class="d-flex flex-wrap gap-2 mt-2">
            ${getBookActionButtonsHtml(book)}
          </div>
        </div>
      </div>
      <hr>
      <h6 class="fw-bold">Resenas (${book.total_resenas})</h6>
      <div class="mb-3">${reviewsHtml}</div>
      ${getToken() && hasUserPerm('ESCRIBIR_RESENAS') ? `
        <form onsubmit="submitReview(event, '${book.id}')" class="border-top pt-3">
          <div class="row g-2">
            <div class="col-md-3">
              <select class="form-select form-select-sm" id="reviewScore" required>
                <option value="5">5 Estrellas</option>
                <option value="4">4 Estrellas</option>
                <option value="3">3 Estrellas</option>
                <option value="2">2 Estrellas</option>
                <option value="1">1 Estrella</option>
              </select>
            </div>
            <div class="col-md-7">
              <input type="text" class="form-control form-control-sm" id="reviewComment" placeholder="Escribe tu comentario...">
            </div>
            <div class="col-md-2">
              <button type="submit" class="btn btn-pds btn-sm w-100">Enviar</button>
            </div>
          </div>
        </form>
      ` : `<p class="small text-muted">${getToken() ? 'Solo los usuarios con permiso de resenas pueden comentar libros.' : 'Inicia sesion para dejar una resena.'}</p>`}
    `;
  } catch (error) {
    body.innerHTML = `<div class="alert alert-danger">${error.message}</div>`;
  }
}

async function submitReview(event, bookId) {
  event.preventDefault();
  try {
    await apiRequest(`/books/${bookId}/reviews`, {
      method: 'POST',
      body: JSON.stringify({
        calificacion: Number(document.getElementById('reviewScore').value),
        comentario: document.getElementById('reviewComment').value
      })
    });
    bootstrap.Modal.getInstance(document.getElementById('bookDetailModal')).hide();
    await loadBooks();
    showAlert('Resena registrada correctamente.', 'success');
  } catch (error) {
    showAlert(error.message, 'danger');
  }
}

let currentLoginCaptchaToken = '';
let currentRegCaptchaToken = '';
let currentRecoverCaptchaToken = '';

async function loadAuthCaptcha(mode = 'both') {
  try {
    if (mode === 'login' || mode === 'both') {
      const res = await apiRequest('/auth/captcha');
      currentLoginCaptchaToken = res.data.captchaToken;
      document.getElementById('loginCaptchaQuestion').textContent = res.data.question;
      document.getElementById('loginCaptchaAnswer').value = '';
    }
    if (mode === 'register' || mode === 'both') {
      const res = await apiRequest('/auth/captcha');
      currentRegCaptchaToken = res.data.captchaToken;
      document.getElementById('regCaptchaQuestion').textContent = res.data.question;
      document.getElementById('regCaptchaAnswer').value = '';
    }
    if (mode === 'recover' || mode === 'both') {
      const res = await apiRequest('/auth/captcha');
      currentRecoverCaptchaToken = res.data.captchaToken;
      document.getElementById('recoverCaptchaQuestion').textContent = res.data.question;
      document.getElementById('recoverCaptchaAnswer').value = '';
    }
  } catch {
    // Silenciar si falla al abrir inicialmente
  }
}

document.getElementById('authModal').addEventListener('show.bs.modal', () => {
  document.getElementById('authAlert').innerHTML = '';
  document.getElementById('resetPasswordForm').classList.add('d-none');
  loadAuthCaptcha('both');
});
document.getElementById('refreshLoginCaptcha').addEventListener('click', () => loadAuthCaptcha('login'));
document.getElementById('refreshRegCaptcha').addEventListener('click', () => loadAuthCaptcha('register'));
document.getElementById('refreshRecoverCaptcha').addEventListener('click', () => loadAuthCaptcha('recover'));
document.getElementById('openRecoverLink').addEventListener('click', (e) => {
  e.preventDefault();
  bootstrap.Tab.getOrCreateInstance(document.getElementById('recoverTabBtn')).show();
});

document.getElementById('forgotPasswordForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const authAlert = document.getElementById('authAlert');
  try {
    const res = await apiRequest('/auth/forgot-password', {
      method: 'POST',
      body: JSON.stringify({
        email: document.getElementById('recoverEmail').value,
        captchaToken: currentRecoverCaptchaToken,
        captchaAnswer: document.getElementById('recoverCaptchaAnswer').value
      })
    });
    document.getElementById('resetPasswordForm').classList.remove('d-none');
    showAlert(
      `Si el correo esta registrado y activo, se genero un codigo temporal valido por ${res.data?.expira_minutos || 15} min. En entorno local puedes consultarlo en el log seguro del servidor backend.`,
      'info',
      authAlert
    );
  } catch (error) {
    showAlert(error.message, 'danger', authAlert);
    loadAuthCaptcha('recover');
  }
});

document.getElementById('resetPasswordForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const authAlert = document.getElementById('authAlert');
  try {
    await apiRequest('/auth/reset-password', {
      method: 'POST',
      body: JSON.stringify({
        email: document.getElementById('recoverEmail').value,
        codigo: document.getElementById('resetCodeInput').value,
        nuevaContrasena: document.getElementById('resetNewPassInput').value
      })
    });
    e.target.reset();
    document.getElementById('resetPasswordForm').classList.add('d-none');
    bootstrap.Tab.getOrCreateInstance(document.getElementById('loginTabBtn')).show();
    loadAuthCaptcha('login');
    showAlert('Contrasena actualizada correctamente. Ahora puedes iniciar sesion.', 'success', authAlert);
  } catch (error) {
    showAlert(error.message, 'danger', authAlert);
  }
});

document.getElementById('loginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const authAlert = document.getElementById('authAlert');
  try {
    const res = await apiRequest('/auth/login', {
      method: 'POST',
      body: JSON.stringify({
        email: document.getElementById('loginEmail').value,
        password: document.getElementById('loginPassword').value,
        captchaToken: currentLoginCaptchaToken,
        captchaAnswer: document.getElementById('loginCaptchaAnswer').value
      })
    });
    saveSession(res.data.token, res.data.user);
    bootstrap.Modal.getInstance(document.getElementById('authModal')).hide();
    updateAuthUI();
    await Promise.all([loadCart(), loadFavoritesIds()]);
    await loadBooks();
    showAlert(`Bienvenido, ${res.data.user.nombre}.`, 'success');
  } catch (error) {
    showAlert(error.message, 'danger', authAlert);
    loadAuthCaptcha('login');
  }
});

document.getElementById('registerForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const authAlert = document.getElementById('authAlert');
  try {
    const res = await apiRequest('/auth/register', {
      method: 'POST',
      body: JSON.stringify({
        nombre: document.getElementById('regNombre').value,
        apellido: document.getElementById('regApellido').value,
        email: document.getElementById('regEmail').value,
        telefono: document.getElementById('regTelefono').value,
        password: document.getElementById('regPassword').value,
        captchaToken: currentRegCaptchaToken,
        captchaAnswer: document.getElementById('regCaptchaAnswer').value
      })
    });
    saveSession(res.data.token, res.data.user);
    bootstrap.Modal.getInstance(document.getElementById('authModal')).hide();
    updateAuthUI();
    await Promise.all([loadCart(), loadFavoritesIds()]);
    await loadBooks();
    showAlert('Cuenta creada correctamente.', 'success');
  } catch (error) {
    showAlert(error.message, 'danger', authAlert);
    loadAuthCaptcha('register');
  }
});

document.getElementById('logoutBtn').addEventListener('click', async (e) => {
  e.preventDefault();
  try {
    await apiRequest('/auth/logout', { method: 'POST' });
  } catch {
    // Continuar cierre de sesion local
  }
  clearSession();
  updateAuthUI();
  await Promise.all([loadCart(), loadFavoritesIds()]);
  await loadBooks();
  showAlert('Sesion cerrada.', 'info');
});

// --- Mi Perfil ---

document.getElementById('openProfileBtn').addEventListener('click', async (e) => {
  e.preventDefault();
  document.getElementById('profileAlert').innerHTML = '';
  document.getElementById('profilePassCurrent').value = '';
  document.getElementById('profilePassNew').value = '';

  const modal = new bootstrap.Modal(document.getElementById('profileModal'));
  modal.show();

  try {
    const res = await apiRequest('/auth/profile');
    const p = res.data;
    document.getElementById('profileEmail').textContent = p.email;
    document.getElementById('profileRole').textContent = p.rol;
    document.getElementById('profileDoc').textContent = p.documento_identidad || 'No registrado';
    document.getElementById('profileNombre').value = p.nombre || '';
    document.getElementById('profileApellido').value = p.apellido || '';
    document.getElementById('profileTelefono').value = p.telefono || '';
  } catch (error) {
    showAlert(error.message, 'danger', document.getElementById('profileAlert'));
  }
});

document.getElementById('profileForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const profileAlert = document.getElementById('profileAlert');
  const payload = {
    nombre: document.getElementById('profileNombre').value,
    apellido: document.getElementById('profileApellido').value,
    telefono: document.getElementById('profileTelefono').value
  };

  const passNew = document.getElementById('profilePassNew').value;
  if (passNew) {
    payload.passwordActual = document.getElementById('profilePassCurrent').value;
    payload.passwordNueva = passNew;
  }

  try {
    const res = await apiRequest('/auth/profile', {
      method: 'PUT',
      body: JSON.stringify(payload)
    });
    const updated = res.data;
    const stored = getStoredUser();
    if (stored) {
      stored.nombre = updated.nombre;
      stored.apellido = updated.apellido;
      saveSession(getToken(), stored);
      updateAuthUI();
    }
    bootstrap.Modal.getInstance(document.getElementById('profileModal')).hide();
    showAlert('Perfil actualizado correctamente.', 'success');
  } catch (error) {
    showAlert(error.message, 'danger', profileAlert);
  }
});

// --- Mis Favoritos ---

async function openFavoritesModal() {
  const body = document.getElementById('accountModalBody');
  const modal = bootstrap.Modal.getOrCreateInstance(document.getElementById('accountModal'));
  document.querySelector('#accountModal .modal-title').textContent = 'Mis Libros Favoritos';
  body.innerHTML = '<p class="text-muted">Cargando favoritos...</p>';
  modal.show();

  try {
    const res = await apiRequest('/books/favorites/my');
    const items = res.data || [];
    favoriteBookIds = new Set(items.map((item) => item.id));
    document.getElementById('favCountBadge').textContent = String(favoriteBookIds.size);

    if (items.length === 0) {
      body.innerHTML = '<div class="alert alert-light border text-center mb-0">Aun no has guardado libros en tu lista de favoritos.</div>';
      return;
    }

    body.innerHTML = `
      <div class="row g-3">
        ${items.map((book) => `
          <div class="col-md-6">
            <div class="card border h-100">
              <div class="card-body p-2 d-flex gap-2 align-items-center">
                ${book.portada_url
                  ? `<img src="${resolveAssetUrl(book.portada_url)}" alt="${book.titulo}" class="book-thumb">`
                  : '<div class="book-thumb d-flex align-items-center justify-content-center bg-light text-muted"><i class="bi bi-book"></i></div>'
                }
                <div class="flex-grow-1 min-w-0">
                  <div class="fw-bold small text-truncate">${book.titulo}</div>
                  <div class="text-muted small text-truncate">${book.autor_nombre || 'Autor por definir'}</div>
                  <div class="small mt-1">
                    <strong class="price-tag">${formatCurrency(book.precio_venta)}</strong>
                    <span class="text-muted ms-1">| Alq: ${formatCurrency(book.precio_alquiler)}</span>
                  </div>
                </div>
                <div class="d-flex flex-column gap-1">
                  <button class="btn btn-pds btn-sm" onclick="addToCart('${book.id}', 'COMPRA', true)" title="Comprar"><i class="bi bi-cart-plus"></i></button>
                  <button class="btn btn-outline-danger btn-sm" onclick="removeFavoriteFromModal('${book.id}')" title="Quitar"><i class="bi bi-heartbreak"></i></button>
                </div>
              </div>
            </div>
          </div>
        `).join('')}
      </div>
    `;
  } catch (error) {
    body.innerHTML = `<div class="alert alert-danger">${error.message}</div>`;
  }
}

async function removeFavoriteFromModal(bookId) {
  await toggleFavorite(bookId);
  await openFavoritesModal();
}

document.getElementById('openFavoritesBtn').addEventListener('click', (e) => {
  e.preventDefault();
  openFavoritesModal();
});

// --- Pasarela de Pagos Organizada ---

function requiresPhysicalShipping() {
  return (currentCartItems || []).some(
    (item) => item.formato === 'FISICO' || (item.formato === 'AMBOS' && item.tipo_operacion === 'COMPRA')
  );
}

function updateCheckoutDeliveryUI() {
  const needsPhysical = requiresPhysicalShipping();
  const digitalNotice = document.getElementById('digitalDeliveryNotice');
  const physicalBox = document.getElementById('physicalShippingBox');
  const cashBtn = document.getElementById('payMethodCashBtn');
  const cashSub = document.getElementById('cashMethodSubtitle');
  const addrInput = document.getElementById('shippingAddress');
  const cityInput = document.getElementById('shippingCity');

  if (digitalNotice) digitalNotice.classList.toggle('d-none', needsPhysical);
  if (physicalBox) physicalBox.classList.toggle('d-none', !needsPhysical);
  if (addrInput) addrInput.required = needsPhysical;
  if (cityInput) cityInput.required = needsPhysical;

  if (cashBtn) {
    cashBtn.disabled = !needsPhysical;
    cashBtn.style.opacity = needsPhysical ? '1' : '0.55';
    if (cashSub) {
      cashSub.textContent = needsPhysical ? 'Efectivo al recibir' : 'Solo envios fisicos';
    }
    if (!needsPhysical && document.getElementById('paymentMethod').value === 'EFECTIVO') {
      selectPaymentMethod('MERCADOPAGO');
    }
  }
}

function selectPaymentMethod(method) {
  if (method === 'EFECTIVO' && !requiresPhysicalShipping()) {
    method = 'MERCADOPAGO';
  }
  document.getElementById('paymentMethod').value = method;

  document.querySelectorAll('.pay-slide-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.method === method);
  });

  const mpPanel = document.getElementById('paymentFieldsMercadoPago');
  if (mpPanel) mpPanel.classList.toggle('d-none', method !== 'MERCADOPAGO');
  document.getElementById('paymentFieldsCard').classList.toggle('d-none', method !== 'TARJETA');
  document.getElementById('paymentFieldsPse').classList.toggle('d-none', method !== 'PSE');
  document.getElementById('paymentFieldsTransfer').classList.toggle('d-none', method !== 'TRANSFERENCIA');
  document.getElementById('paymentFieldsCash').classList.toggle('d-none', method !== 'EFECTIVO');
}

function renderCheckoutSummary() {
  const container = document.getElementById('checkoutSummaryItems');
  if (!container) return;

  container.innerHTML = currentCartItems.map((item) => `
    <div class="d-flex justify-content-between align-items-center gap-2 py-2 border-bottom small">
      <div class="min-w-0">
        <div class="fw-semibold text-truncate">${item.titulo}</div>
        <div class="text-muted">${item.tipo_operacion} &middot; Cant: ${item.cantidad}</div>
      </div>
      <strong class="text-nowrap">${formatCurrency(item.subtotal)}</strong>
    </div>
  `).join('');
  updateCheckoutDeliveryUI();
  updateCartTotalsUI();
}

document.getElementById('openCheckoutModalBtn').addEventListener('click', () => {
  if (!getToken()) {
    bootstrap.Offcanvas.getOrCreateInstance(document.getElementById('cartOffcanvas')).hide();
    new bootstrap.Modal(document.getElementById('authModal')).show();
    return;
  }
  if (currentCartItems.length === 0) {
    showAlert('Agrega al menos un libro antes de ir al pago.', 'warning');
    return;
  }

  document.getElementById('checkoutAlert').innerHTML = '';
  const user = getStoredUser();
  if (user) {
    const holderEl = document.getElementById('cardHolder');
    const pseEmailEl = document.getElementById('pseEmail');
    if (holderEl && !holderEl.value.trim()) {
      holderEl.value = `${user.nombre || ''} ${user.apellido || ''}`.trim().toUpperCase();
      document.getElementById('ccPreviewHolder').textContent = holderEl.value || 'NOMBRE DEL TITULAR';
    }
    if (pseEmailEl && !pseEmailEl.value.trim()) {
      pseEmailEl.value = user.email || '';
    }
  }

  renderCheckoutSummary();
  const offcanvas = bootstrap.Offcanvas.getInstance(document.getElementById('cartOffcanvas'));
  if (offcanvas) offcanvas.hide();
  bootstrap.Modal.getOrCreateInstance(document.getElementById('checkoutModal')).show();
});

document.getElementById('backToCartBtn').addEventListener('click', () => {
  bootstrap.Modal.getOrCreateInstance(document.getElementById('checkoutModal')).hide();
  bootstrap.Offcanvas.getOrCreateInstance(document.getElementById('cartOffcanvas')).show();
});

document.querySelectorAll('.pay-slide-btn').forEach((btn) => {
  btn.addEventListener('click', () => selectPaymentMethod(btn.dataset.method));
});

// Interactividad en vivo de la tarjeta bancaria 3D
document.getElementById('cardNumber').addEventListener('input', (e) => {
  const digits = e.target.value.replace(/\D/g, '').slice(0, 16);
  const formatted = digits.replace(/(\d{4})(?=\d)/g, '$1 ');
  e.target.value = formatted;

  const padded = digits.padEnd(16, '•').replace(/(.{4})(?=.)/g, '$1 ');
  document.getElementById('ccPreviewNumber').textContent = padded;

  const brandBadge = document.getElementById('ccBrandBadge');
  if (digits.startsWith('4')) {
    brandBadge.textContent = 'VISA';
  } else if (digits.startsWith('5')) {
    brandBadge.textContent = 'MASTERCARD';
  } else if (digits.startsWith('3')) {
    brandBadge.textContent = 'AMEX';
  } else {
    brandBadge.textContent = 'TARJETA';
  }
});

document.getElementById('cardHolder').addEventListener('input', (e) => {
  const val = e.target.value.trim().toUpperCase();
  document.getElementById('ccPreviewHolder').textContent = val || 'NOMBRE DEL TITULAR';
});

document.getElementById('cardExp').addEventListener('input', (e) => {
  const digits = e.target.value.replace(/\D/g, '').slice(0, 4);
  const formatted = digits.length >= 3 ? `${digits.slice(0, 2)}/${digits.slice(2)}` : digits;
  e.target.value = formatted;
  document.getElementById('ccPreviewExp').textContent = formatted || 'MM/AA';
});

document.getElementById('cardCuotas').addEventListener('change', updateInstallmentHint);

function fillTestCard(number, holder, exp, cvv) {
  const numInput = document.getElementById('cardNumber');
  const holderInput = document.getElementById('cardHolder');
  const expInput = document.getElementById('cardExp');
  const cvvInput = document.getElementById('cardCvv');

  numInput.value = number;
  holderInput.value = holder;
  expInput.value = exp;
  cvvInput.value = cvv;

  numInput.dispatchEvent(new Event('input'));
  holderInput.dispatchEvent(new Event('input'));
  expInput.dispatchEvent(new Event('input'));
}

document.getElementById('fillVisaTestBtn').addEventListener('click', () => {
  const user = getStoredUser();
  const name = user ? `${user.nombre} ${user.apellido}`.trim().toUpperCase() : 'CLIENTE PRUEBA VISA';
  fillTestCard('4111111111114242', name, '1229', '123');
});

document.getElementById('fillMasterTestBtn').addEventListener('click', () => {
  const user = getStoredUser();
  const name = user ? `${user.nombre} ${user.apellido}`.trim().toUpperCase() : 'CLIENTE PRUEBA MASTER';
  fillTestCard('5500000000005555', name, '1028', '456');
});

document.getElementById('copyBankAccountBtn').addEventListener('click', async () => {
  const text = document.getElementById('bankAccountText').textContent.trim();
  const btn = document.getElementById('copyBankAccountBtn');
  try {
    await navigator.clipboard.writeText(text);
    btn.innerHTML = '<i class="bi bi-check-lg"></i> Copiado';
    setTimeout(() => {
      btn.innerHTML = '<i class="bi bi-clipboard"></i> Copiar cuenta';
    }, 2000);
  } catch {
    showAlert(`Cuenta bancaria: ${text}`, 'info');
  }
});

document.getElementById('applyCouponBtn').addEventListener('click', async () => {
  const code = document.getElementById('couponInput').value.trim();
  const feedback = document.getElementById('couponFeedback');
  if (!getToken()) {
    feedback.innerHTML = '<span class="text-warning">Inicia sesion para aplicar un cupon.</span>';
    return;
  }
  if (!code) {
    feedback.innerHTML = '<span class="text-warning">Ingresa un codigo de cupon.</span>';
    return;
  }
  if (currentCartSubtotal <= 0) {
    feedback.innerHTML = '<span class="text-warning">Agrega al menos un libro al carrito primero.</span>';
    return;
  }

  try {
    const res = await apiRequest('/coupons/validate', {
      method: 'POST',
      body: JSON.stringify({ codigo: code, subtotal: currentCartSubtotal })
    });
    appliedCoupon = res.data;
    feedback.innerHTML = `<span class="text-success"><i class="bi bi-check-circle"></i> Cupon <strong>${appliedCoupon.codigo}</strong> aplicado (-${formatCurrency(appliedCoupon.descuento)}).</span>`;
    updateCartTotalsUI();
  } catch (error) {
    appliedCoupon = null;
    feedback.innerHTML = `<span class="text-danger">${error.message}</span>`;
    updateCartTotalsUI();
  }
});

document.getElementById('removeCouponBtn').addEventListener('click', clearAppliedCoupon);

let pendingCardPayload = null;
let currentThreeDsOtp = '';

async function finalizeOrderSubmission(payload) {
  const checkoutAlert = document.getElementById('checkoutAlert');
  const overlay = document.getElementById('checkoutProcessingOverlay');
  const procTitle = document.getElementById('processingTitle');
  const procSub = document.getElementById('processingSubtitle');

  overlay.classList.remove('d-none');
  procTitle.textContent = 'Aprobando transaccion...';
  procSub.textContent = 'Registrando pedido, descontando inventario y generando factura FV-XXXX...';

  try {
    await new Promise((r) => setTimeout(r, 750));
    const res = await apiRequest('/orders', {
      method: 'POST',
      body: JSON.stringify(payload)
    });

    overlay.classList.add('d-none');
    clearAppliedCoupon();
    document.getElementById('checkoutForm').reset();
    document.getElementById('ccPreviewNumber').textContent = '•••• •••• •••• ••••';
    document.getElementById('ccPreviewHolder').textContent = 'NOMBRE DEL TITULAR';
    document.getElementById('ccPreviewExp').textContent = 'MM/AA';
    document.getElementById('ccBrandBadge').textContent = 'TARJETA';
    selectPaymentMethod('MERCADOPAGO');

    bootstrap.Modal.getOrCreateInstance(document.getElementById('checkoutModal')).hide();
    await loadCart();
    await loadBooks();

    const refInfo = res.data.pago && res.data.pago.referencia_transaccion
      ? `<br><span class="small text-muted">Referencia: <strong>${res.data.pago.referencia_transaccion}</strong> · Metodo: <strong>${res.data.pago.metodo_pago}</strong></span>`
      : '';
    document.getElementById('orderSuccessMessage').innerHTML =
      `Tu pedido <strong>${res.data.numero_orden}</strong> fue aprobado por <strong>${formatCurrency(res.data.total)}</strong>.${refInfo}`;
    document.getElementById('orderSuccessInvoiceLink').href = `factura.html?orderId=${res.data.id}`;
    new bootstrap.Modal(document.getElementById('orderSuccessModal')).show();
  } catch (error) {
    overlay.classList.add('d-none');
    showAlert(error.message, 'danger', checkoutAlert);
  }
}

function openThreeDsChallenge(payload) {
  pendingCardPayload = payload;
  currentThreeDsOtp = String(Math.floor(100000 + Math.random() * 900000));

  const rawNum = String(payload.datos_pago.numero_tarjeta || '').replace(/\D/g, '');
  const brand = rawNum.startsWith('4')
    ? 'Verified by VISA · 3D Secure'
    : rawNum.startsWith('5')
      ? 'Mastercard ID Check · 3D Secure'
      : 'Verificacion Bancaria 3D Secure';

  const { netTotal } = getCurrentNetTotal();
  document.getElementById('threeDsBrandTitle').innerHTML = `<i class="bi bi-shield-lock-fill text-warning"></i> ${brand}`;
  document.getElementById('threeDsMaskedCard').textContent = `•••• •••• •••• ${rawNum.slice(-4)}`;
  document.getElementById('threeDsAmount').textContent = formatCurrency(netTotal);
  document.getElementById('threeDsDemoOtp').textContent = currentThreeDsOtp;
  document.getElementById('threeDsOtpInput').value = '';
  document.getElementById('threeDsAlert').innerHTML = '';

  bootstrap.Modal.getOrCreateInstance(document.getElementById('threeDsModal')).show();
}

document.getElementById('autofillThreeDsBtn').addEventListener('click', () => {
  document.getElementById('threeDsOtpInput').value = currentThreeDsOtp;
});

document.getElementById('confirmThreeDsBtn').addEventListener('click', async () => {
  const entered = document.getElementById('threeDsOtpInput').value.trim();
  if (entered !== currentThreeDsOtp) {
    showAlert('Codigo 3D Secure incorrecto. Ingresa los 6 digitos de prueba.', 'danger', document.getElementById('threeDsAlert'));
    return;
  }
  bootstrap.Modal.getOrCreateInstance(document.getElementById('threeDsModal')).hide();
  if (pendingCardPayload) {
    const toSend = pendingCardPayload;
    pendingCardPayload = null;
    await finalizeOrderSubmission(toSend);
  }
});

document.getElementById('rejectThreeDsBtn').addEventListener('click', () => {
  pendingCardPayload = null;
  bootstrap.Modal.getOrCreateInstance(document.getElementById('threeDsModal')).hide();
  showAlert(
    'Transaccion rechazada en verificacion 3D Secure por el banco emisor (simulacion). Puedes intentar con otra tarjeta o metodo de pago.',
    'danger',
    document.getElementById('checkoutAlert')
  );
});

document.getElementById('checkoutForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const checkoutAlert = document.getElementById('checkoutAlert');
  checkoutAlert.innerHTML = '';

  if (!getToken()) {
    showAlert('Debes iniciar sesion para confirmar un pedido.', 'warning', checkoutAlert);
    return;
  }

  const metodo_pago = document.getElementById('paymentMethod').value;
  const needsPhysical = requiresPhysicalShipping();
  const direccion_envio = needsPhysical ? document.getElementById('shippingAddress').value.trim() : 'Entrega digital en plataforma';
  const ciudad = needsPhysical ? document.getElementById('shippingCity').value.trim() : 'Digital';
  const codigo_cupon = appliedCoupon ? appliedCoupon.codigo : null;

  if (needsPhysical && (!direccion_envio || !ciudad)) {
    showAlert('Ingresa la direccion y ciudad de envio para los libros fisicos de tu pedido.', 'warning', checkoutAlert);
    return;
  }

  if (metodo_pago === 'MERCADOPAGO') {
    const overlay = document.getElementById('checkoutProcessingOverlay');
    const procTitle = document.getElementById('processingTitle');
    const procSub = document.getElementById('processingSubtitle');
    overlay.classList.remove('d-none');
    procTitle.textContent = 'Conectando con Mercado Pago Sandbox...';
    procSub.textContent = 'Creando orden pendiente y preferencia oficial de Checkout Pro en COP...';

    try {
      const returnPageUrl = `${window.location.origin}${window.location.pathname}`;
      const res = await apiRequest('/orders/checkout/mercadopago', {
        method: 'POST',
        body: JSON.stringify({
          metodo_pago: 'MERCADOPAGO',
          codigo_cupon,
          direccion_envio,
          ciudad,
          return_page_url: returnPageUrl
        })
      });

      clearAppliedCoupon();
      procTitle.textContent = 'Redirigiendo a Mercado Pago Sandbox...';
      procSub.textContent = `Orden ${res.data.numero_orden} creada. Abriendo pasarela oficial...`;
      window.location.href = res.data.checkout_url;
    } catch (error) {
      overlay.classList.add('d-none');
      showAlert(error.message, 'danger', checkoutAlert);
    }
    return;
  }

  if (metodo_pago === 'PSE') {
    const banco = document.getElementById('pseBank').value;
    const tipo_persona = document.getElementById('psePersonType').value;
    const tipo_documento = document.getElementById('pseDocType').value;
    const numero_documento = document.getElementById('pseDocNumber').value.trim();
    const email_pse = document.getElementById('pseEmail').value.trim();

    if (!banco || !numero_documento || !email_pse) {
      showAlert('Selecciona tu entidad bancaria e ingresa documento y correo registrado en PSE.', 'warning', checkoutAlert);
      return;
    }

    const bankUrls = {
      Bancolombia: 'https://sucursalpersonas.transaccionesbancolombia.com/bancolombia/jump.jsp?cerrarSesion=true',
      Davivienda: 'https://personas.davivienda.com/',
      'Banco de Bogota': 'https://virtual.bancodebogota.co/',
      'BBVA Colombia': 'https://personas.bbvanet.com.co/',
      'Banco de Occidente': 'https://www.bancodeoccidente.com.co/',
      Nequi: 'https://www.nequi.com.co/',
      Daviplata: 'https://www.daviplata.com/'
    };
    const officialUrl = bankUrls[banco] || 'https://www.pse.com.co/persona';

    const { netTotal } = getCurrentNetTotal();
    sessionStorage.setItem('pds_pending_pse', JSON.stringify({
      metodo_pago: 'PSE',
      datos_pago: { banco, tipo_persona, tipo_documento, numero_documento, email_pse },
      codigo_cupon,
      direccion_envio,
      ciudad,
      net_total: netTotal,
      items_count: currentCartItems.reduce((acc, it) => acc + it.cantidad, 0),
      cus_preview: `CUS-${Math.floor(10000000 + Math.random() * 90000000)}`
    }));

    // Abrir la pagina oficial de ingreso de la entidad bancaria en una nueva pestana
    window.open(officialUrl, '_blank', 'noopener,noreferrer');

    const overlay = document.getElementById('checkoutProcessingOverlay');
    document.getElementById('processingTitle').textContent = `Abriendo portal oficial de ${banco}...`;
    document.getElementById('processingSubtitle').textContent = 'Redirigiendo a pantalla de confirmacion de retorno PSE';
    overlay.classList.remove('d-none');

    setTimeout(() => {
      window.location.href = 'pasarela-banco.html';
    }, 600);
    return;
  }

  if (metodo_pago === 'TARJETA') {
    const rawNum = document.getElementById('cardNumber').value.replace(/\s+/g, '');
    const titular = document.getElementById('cardHolder').value.trim();
    const expiracion = document.getElementById('cardExp').value.trim();
    const cvv = document.getElementById('cardCvv').value.trim();
    const cuotas = document.getElementById('cardCuotas').value;

    if (!/^\d{13,19}$/.test(rawNum)) {
      showAlert('Numero de tarjeta invalido (debe tener entre 13 y 19 digitos).', 'warning', checkoutAlert);
      return;
    }
    if (!titular) {
      showAlert('Ingresa el nombre del titular de la tarjeta.', 'warning', checkoutAlert);
      return;
    }
    if (!/^(0[1-9]|1[0-2])\/\d{2}$/.test(expiracion)) {
      showAlert('Fecha de expiracion invalida (usa formato MM/AA).', 'warning', checkoutAlert);
      return;
    }
    if (!/^\d{3,4}$/.test(cvv)) {
      showAlert('Codigo CVV invalido (3 o 4 digitos).', 'warning', checkoutAlert);
      return;
    }

    openThreeDsChallenge({
      metodo_pago: 'TARJETA',
      datos_pago: { numero_tarjeta: rawNum, titular, expiracion, cvv, cuotas },
      codigo_cupon,
      direccion_envio,
      ciudad
    });
    return;
  }

  let datos_pago = {};
  if (metodo_pago === 'TRANSFERENCIA') {
    datos_pago = {
      banco_origen: document.getElementById('transferBank').value,
      numero_comprobante: document.getElementById('transferRef').value
    };
  }

  await finalizeOrderSubmission({
    metodo_pago,
    datos_pago,
    codigo_cupon,
    direccion_envio,
    ciudad
  });
});

async function handleReturnedPayment() {
  const params = new URLSearchParams(window.location.search);
  const mpOutcome = params.get('mp_outcome');
  const mpOrderId = params.get('order_id');
  const mpPaymentId = params.get('payment_id') || params.get('collection_id');
  const mpStatus = params.get('status') || params.get('collection_status');

  if ((mpOutcome || mpPaymentId) && getToken()) {
    window.history.replaceState({}, document.title, window.location.pathname);
    try {
      const verifyRes = await apiRequest('/orders/checkout/mercadopago/verify', {
        method: 'POST',
        body: JSON.stringify({
          order_id: mpOrderId || null,
          payment_id: mpPaymentId && mpPaymentId !== 'null' ? mpPaymentId : null,
          outcome: mpOutcome || mpStatus || null
        })
      });
      await Promise.all([loadCart(), loadBooks()]);
      const verified = verifyRes.data || {};
      const ord = verified.order;

      if (verified.gateway_status === 'approved' && ord) {
        document.getElementById('orderSuccessMessage').innerHTML =
          `Pago verificado con <strong>Mercado Pago Sandbox</strong>.<br>Pedido <strong>${ord.numero_orden}</strong> aprobado por <strong>${formatCurrency(ord.total)}</strong>${ord.pago?.referencia_transaccion ? `<br><span class="small text-muted">Transaccion: <strong>${ord.pago.referencia_transaccion}</strong></span>` : ''}`;
        document.getElementById('orderSuccessInvoiceLink').href = `factura.html?orderId=${ord.id}`;
        new bootstrap.Modal(document.getElementById('orderSuccessModal')).show();
      } else if (['rejected', 'cancelled', 'refunded', 'charged_back'].includes(verified.gateway_status)) {
        showAlert(
          `<strong>Pago rechazado/cancelado en Mercado Pago Sandbox:</strong> estado <code>${verified.gateway_status}</code>${verified.status_detail ? ` (${verified.status_detail})` : ''}. Tu carrito permanece disponible para reintentar.`,
          'danger'
        );
      } else {
        showAlert(
          `Tu pago en Mercado Pago se encuentra pendiente de confirmacion (${verified.gateway_status || 'pending'}).`,
          'warning'
        );
      }
    } catch (error) {
      showAlert(`No se pudo verificar el retorno de Mercado Pago: ${error.message}`, 'danger');
    }
    return;
  }

  const raw = sessionStorage.getItem('pds_payment_result');
  if (!raw) return;
  sessionStorage.removeItem('pds_payment_result');

  if (window.location.search.includes('payment=')) {
    window.history.replaceState({}, document.title, window.location.pathname);
  }

  try {
    const result = JSON.parse(raw);
    if (result.status === 'APPROVED' && result.order) {
      const ord = result.order;
      const cus = ord.pago && ord.pago.detalle_pago
        ? (() => {
            try {
              const d = typeof ord.pago.detalle_pago === 'string' ? JSON.parse(ord.pago.detalle_pago) : ord.pago.detalle_pago;
              return d.cus_simulado || '';
            } catch {
              return '';
            }
          })()
        : '';
      document.getElementById('orderSuccessMessage').innerHTML =
        `Pago PSE aprobado por <strong>${result.bank || 'tu entidad bancaria'}</strong>.<br>Pedido <strong>${ord.numero_orden}</strong> por <strong>${formatCurrency(ord.total)}</strong>${cus ? `<br><span class="small text-muted">Comprobante PSE: <strong>${cus}</strong></span>` : ''}`;
      document.getElementById('orderSuccessInvoiceLink').href = `factura.html?orderId=${ord.id}`;
      new bootstrap.Modal(document.getElementById('orderSuccessModal')).show();
    } else if (result.status === 'REJECTED') {
      showAlert(`<strong>Pago rechazado (${result.bank || 'PSE'}):</strong> ${result.reason || 'Transaccion no aprobada.'}`, 'danger');
    } else if (result.status === 'CANCELLED') {
      showAlert(result.reason || 'Operacion cancelada en el portal bancario.', 'warning');
    }
  } catch {
    // Ignorar formato invalido
  }
}

// --- Biblioteca e Historial ---

document.getElementById('openLibraryBtn').addEventListener('click', async (e) => {
  e.preventDefault();
  const body = document.getElementById('accountModalBody');
  const modal = bootstrap.Modal.getOrCreateInstance(document.getElementById('accountModal'));
  document.querySelector('#accountModal .modal-title').textContent = 'Mi Biblioteca Digital';
  body.innerHTML = '<p class="text-muted">Cargando biblioteca...</p>';
  modal.show();

  try {
    const res = await apiRequest('/orders/library/my');
    const items = res.data || [];
    if (items.length === 0) {
      body.innerHTML = '<div class="alert alert-light border text-center mb-0">Aun no tienes libros comprados o alquilados.</div>';
      return;
    }

    body.innerHTML = `
      <div class="row g-3">
        ${items.map((item) => {
          const pct = Math.min(Math.max(Math.round(Number(item.progreso_porcentaje) || 0), 0), 100);
          return `
          <div class="col-md-6">
            <div class="card border h-100">
              <div class="card-body d-flex flex-column justify-content-between gap-2">
                <div class="d-flex justify-content-between align-items-start gap-2">
                  <div>
                    <h6 class="fw-bold mb-1">${item.titulo}</h6>
                    <span class="badge bg-${item.tipo_acceso === 'COMPRA' ? 'primary' : item.tipo_acceso === 'PROPIO' ? 'dark' : 'info text-dark'}">${item.tipo_acceso}</span>
                    <span class="badge bg-${item.estado_acceso === 'ACTIVO' ? 'success' : 'secondary'}">${item.estado_acceso}</span>
                    ${item.fecha_vencimiento ? `<div class="small text-muted mt-1">Vence: ${formatDate(item.fecha_vencimiento)}</div>` : ''}
                  </div>
                  ${item.estado_acceso === 'ACTIVO' && item.tiene_contenido_digital
                    ? `<a href="visor.html?bookId=${item.libro_id}" class="btn btn-pds btn-sm text-nowrap"><i class="bi bi-book-half"></i> ${pct > 0 ? 'Continuar' : 'Leer'}</a>`
                    : '<span class="small text-muted">No disponible</span>'
                  }
                </div>
                ${item.tiene_contenido_digital ? `
                  <div>
                    <div class="d-flex justify-content-between small text-muted mb-1">
                      <span>Progreso de lectura</span>
                      <span class="fw-semibold">${pct}%</span>
                    </div>
                    <div class="progress" style="height: 6px;">
                      <div class="progress-bar" role="progressbar" style="width: ${pct}%; background-color: var(--pds-secondary);"></div>
                    </div>
                  </div>
                ` : ''}
              </div>
            </div>
          </div>
        `;
        }).join('')}
      </div>
    `;
  } catch (error) {
    body.innerHTML = `<div class="alert alert-danger">${error.message}</div>`;
  }
});

document.getElementById('openAccountBtn').addEventListener('click', async (e) => {
  e.preventDefault();
  const body = document.getElementById('accountModalBody');
  const modal = bootstrap.Modal.getOrCreateInstance(document.getElementById('accountModal'));
  document.querySelector('#accountModal .modal-title').textContent = 'Mi Historial de Pedidos y Alquileres';
  body.innerHTML = '<p class="text-muted">Cargando historial...</p>';
  modal.show();

  try {
    const [ordersRes, rentalsRes] = await Promise.all([
      apiRequest('/orders/my'),
      apiRequest('/orders/rentals/my')
    ]);

    const ordersHtml = ordersRes.data.length > 0
      ? ordersRes.data.map((o) => `
          <tr>
            <td><strong>${o.numero_orden}</strong></td>
            <td>${formatDate(o.creado_en)}</td>
            <td><span class="badge bg-primary">${o.estado}</span></td>
            <td>${o.metodo_pago || '-'}</td>
            <td>${formatCurrency(o.total)}</td>
            <td>
              <div class="d-flex gap-1">
                <a href="factura.html?orderId=${o.id}" target="_blank" class="btn btn-sm btn-outline-primary" title="Ver factura">
                  <i class="bi bi-receipt"></i> ${o.numero_factura || 'Ver'}
                </a>
                <button type="button" class="btn btn-sm btn-outline-secondary" onclick="openClientOrderTimeline('${o.id}')" title="Seguimiento">
                  <i class="bi bi-clock-history"></i>
                </button>
              </div>
            </td>
          </tr>
        `).join('')
      : '<tr><td colspan="6" class="text-center text-muted">No tienes pedidos registrados.</td></tr>';

    const rentalsHtml = rentalsRes.data.length > 0
      ? rentalsRes.data.map((r) => `
          <tr>
            <td>${r.titulo}</td>
            <td>${formatDate(r.fecha_inicio)}</td>
            <td>${formatDate(r.fecha_vencimiento)}</td>
            <td><span class="badge bg-${r.estado === 'ACTIVO' ? 'success' : 'secondary'}">${r.estado}</span></td>
            <td>
              ${r.estado === 'ACTIVO'
                ? `<a href="visor.html?bookId=${r.libro_id}" class="btn btn-sm btn-outline-primary"><i class="bi bi-book-half"></i> Leer</a>`
                : '-'
              }
            </td>
          </tr>
        `).join('')
      : '<tr><td colspan="5" class="text-center text-muted">No tienes alquileres activos.</td></tr>';

    body.innerHTML = `
      <h6 class="fw-bold">Mis Pedidos</h6>
      <div class="table-responsive mb-4">
        <table class="table table-sm table-bordered">
          <thead><tr><th>Orden</th><th>Fecha</th><th>Estado</th><th>Pago</th><th>Total</th><th>Factura</th></tr></thead>
          <tbody>${ordersHtml}</tbody>
        </table>
      </div>
      <h6 class="fw-bold">Mis Alquileres y Prestamos</h6>
      <div class="table-responsive">
        <table class="table table-sm table-bordered">
          <thead><tr><th>Libro</th><th>Inicio</th><th>Vencimiento</th><th>Estado</th><th>Lectura</th></tr></thead>
          <tbody>${rentalsHtml}</tbody>
        </table>
      </div>
    `;
  } catch (error) {
    body.innerHTML = `<div class="alert alert-danger">${error.message}</div>`;
  }
});

async function openClientOrderTimeline(orderId) {
  const body = document.getElementById('clientOrderTimelineBody');
  const modal = bootstrap.Modal.getOrCreateInstance(document.getElementById('clientOrderTimelineModal'));
  body.innerHTML = '<p class="text-muted">Cargando seguimiento...</p>';
  modal.show();
  try {
    const res = await apiRequest(`/orders/${orderId}`);
    body.innerHTML = renderOrderTimelineHtml(res.data);
  } catch (error) {
    body.innerHTML = `<div class="alert alert-danger mb-0">${error.message}</div>`;
  }
}

// --- Mis Publicaciones (Clientes Autorizados) ---

function updatePubFormFields() {
  const mod = document.getElementById('pubModalidad').value;
  const ventaGroup = document.getElementById('pubVentaGroup');
  const alqGroup = document.getElementById('pubAlquilerGroup');
  const diasGroup = document.getElementById('pubDiasGroup');
  const stockGroup = document.getElementById('pubStockGroup');

  const ventaInput = document.getElementById('pubPrecioVenta');
  const alqInput = document.getElementById('pubPrecioAlquiler');

  if (mod === 'COMPARTIDO') {
    ventaGroup.classList.add('d-none');
    alqGroup.classList.add('d-none');
    diasGroup.classList.add('d-none');
    ventaInput.value = 0;
    alqInput.value = 0;
  } else if (mod === 'ALQUILER') {
    ventaGroup.classList.add('d-none');
    alqGroup.classList.remove('d-none');
    diasGroup.classList.remove('d-none');
    ventaInput.value = 0;
  } else if (mod === 'VENTA') {
    ventaGroup.classList.remove('d-none');
    alqGroup.classList.add('d-none');
    diasGroup.classList.add('d-none');
    alqInput.value = 0;
  } else {
    ventaGroup.classList.remove('d-none');
    alqGroup.classList.remove('d-none');
    diasGroup.classList.remove('d-none');
  }

  const fmtId = document.getElementById('pubFormato').value;
  const fmt = (catalogMeta.formatos || []).find((f) => String(f.id) === String(fmtId));
  const requiresStock = fmt ? Boolean(fmt.requiere_stock) : false;
  stockGroup.classList.toggle('d-none', !requiresStock);
}

function updatePubCoverPreview(url) {
  const box = document.getElementById('pubCoverPreviewBox');
  const img = document.getElementById('pubCoverPreview');
  if (url && url.trim()) {
    img.src = resolveAssetUrl(url.trim());
    box.classList.remove('d-none');
  } else {
    img.src = '';
    box.classList.add('d-none');
  }
}

function updatePubDocBadge(docRef, labelText = null) {
  const hiddenInput = document.getElementById('pubArchivoUrl');
  const box = document.getElementById('pubDocBadgeBox');
  const label = document.getElementById('pubDocBadgeLabel');
  if (hiddenInput) hiddenInput.value = docRef || '';
  if (!box || !label) return;
  if (docRef) {
    const extLabel = docRef.toLowerCase().endsWith('.pdf') ? 'PDF' : docRef.toLowerCase().endsWith('.docx') ? 'Word (.docx)' : 'Documento';
    label.innerHTML = `<i class="bi bi-shield-lock-fill"></i> ${labelText || `${extLabel} protegido adjunto en servidor (sin descarga)`}`;
    box.classList.remove('d-none');
    box.classList.add('d-flex');
  } else {
    label.innerHTML = '';
    box.classList.add('d-none');
    box.classList.remove('d-flex');
  }
}

function resetPublicationForm() {
  document.getElementById('myPublicationForm').reset();
  document.getElementById('pubBookId').value = '';
  document.getElementById('pubFormTitle').textContent = 'Publicar Nuevo Libro';
  document.getElementById('pubSubmitBtn').innerHTML = '<i class="bi bi-cloud-upload"></i> Publicar Libro en Danzara';
  document.getElementById('pubCancelEditBtn').classList.add('d-none');
  document.getElementById('pubDiasAlquiler').value = 15;
  document.getElementById('pubPrecioAlquiler').value = 10000;
  document.getElementById('pubStock').value = 5;
  document.getElementById('pubCoverStatus').textContent = 'JPG, PNG o WEBP (max. 2 MB).';
  const docStatus = document.getElementById('pubDocStatus');
  if (docStatus) {
    docStatus.textContent = 'Sube el archivo PDF (.pdf) o Word (.docx) de hasta 15 MB. Se almacena protegido y se visualiza sin descarga ni capturas.';
  }
  updatePubDocBadge(null);
  updatePubCoverPreview('');
  updatePubFormFields();
}

async function loadMyPublications() {
  const listEl = document.getElementById('myPublicationsList');
  listEl.innerHTML = '<p class="text-muted small">Cargando tus publicaciones...</p>';
  try {
    const res = await apiRequest('/books/my-publications');
    const items = res.data || [];

    const traceSelect = document.getElementById('traceBookSelect');
    if (traceSelect) {
      const prevVal = traceSelect.value;
      traceSelect.innerHTML = '<option value="">Selecciona un libro...</option>' +
        items.map((b) => `<option value="${b.id}">${b.titulo} (${b.estado_aprobacion})</option>`).join('');
      if (prevVal && items.some((b) => b.id === prevVal)) traceSelect.value = prevVal;
    }

    if (items.length === 0) {
      listEl.innerHTML = '<div class="alert alert-light border text-center small mb-0">Aun no has publicado libros propios. Usa el formulario para subir tu primera obra protegida.</div>';
      return;
    }

    const modLabels = {
      COMPARTIDO: 'Compartido Gratis',
      ALQUILER: 'Solo Alquiler',
      VENTA_ALQUILER: 'Venta y Alquiler',
      VENTA: 'Solo Venta'
    };

    listEl.innerHTML = items.map((b) => {
      const safeTitle = String(b.titulo || '').replace(/'/g, "\\'");
      const approvalBadge = b.estado_aprobacion === 'APROBADO'
        ? '<span class="badge bg-success">APROBADO</span>'
        : b.estado_aprobacion === 'RECHAZADO'
          ? '<span class="badge bg-danger">RECHAZADO</span>'
          : '<span class="badge bg-warning text-dark">PENDIENTE REVISION</span>';
      return `
        <div class="card border">
          <div class="card-body p-2 d-flex gap-2 align-items-start">
            ${b.portada_url
              ? `<img src="${resolveAssetUrl(b.portada_url)}" alt="${b.titulo}" class="book-thumb">`
              : '<div class="book-thumb d-flex align-items-center justify-content-center bg-light text-muted"><i class="bi bi-journal-bookmark"></i></div>'
            }
            <div class="flex-grow-1 min-w-0">
              <div class="d-flex justify-content-between align-items-start gap-2">
                <strong class="small text-truncate">${b.titulo}</strong>
                <div class="d-flex gap-1">${approvalBadge}<span class="badge bg-${b.estado === 'DISPONIBLE' ? 'success' : 'warning'}">${b.estado}</span></div>
              </div>
              <div class="small text-muted mb-1">
                <span class="badge bg-light text-dark border">${b.formato}</span>
                <span class="badge bg-primary-subtle text-primary">${modLabels[b.modalidad_oferta] || b.modalidad_oferta}</span>
                ${b.modalidad_oferta !== 'COMPARTIDO'
                  ? `<span class="ms-1">Alq: ${formatCurrency(b.precio_alquiler)} · Vta: ${formatCurrency(b.precio_venta)}</span>`
                  : ''
                }
              </div>
              <div class="small text-muted mb-1">
                <i class="bi bi-truck"></i> Proveedor: <strong>${b.proveedor_nombre || 'Tu cuenta'}</strong>
                ${b.documento_ingreso ? `· Doc: ${b.documento_ingreso}` : ''}
                ${b.aprobado_por_nombre ? `· Revisor: ${b.aprobado_por_nombre}` : ''}
              </div>
              ${b.observacion_revision ? `<div class="small text-${b.estado_aprobacion === 'RECHAZADO' ? 'danger' : 'muted'} mb-1"><strong>Observacion:</strong> ${b.observacion_revision}</div>` : ''}
              <div class="small text-secondary mb-2">
                <span class="me-2"><i class="bi bi-bag-check"></i> ${b.veces_adquirido || 0} adquir.</span>
                <span class="me-2"><i class="bi bi-book-half"></i> ${b.total_lecturas || 0} lecturas</span>
                <span class="text-${Number(b.alertas_seguridad) > 0 ? 'danger fw-semibold' : 'success'}">
                  <i class="bi bi-shield-lock"></i> ${b.alertas_seguridad || 0} bloqueos captura
                </span>
              </div>
              <div class="d-flex flex-wrap gap-1">
                <a href="visor.html?bookId=${b.id}" target="_blank" class="btn btn-outline-secondary btn-sm py-0 px-2" title="Probar en Visor Seguro">
                  <i class="bi bi-book-half"></i> Visor
                </a>
                <button type="button" class="btn btn-outline-success btn-sm py-0 px-2" onclick="openPublicationTraceability('${b.id}')" title="Ver trazabilidad completa">
                  <i class="bi bi-diagram-3"></i> Trazabilidad
                </button>
                <button type="button" class="btn btn-outline-primary btn-sm py-0 px-2" onclick="shareBook('${b.id}', '${safeTitle}')" title="Compartir enlace">
                  <i class="bi bi-share"></i> Compartir
                </button>
                <button type="button" class="btn btn-outline-dark btn-sm py-0 px-2" onclick="editMyPublication('${b.id}')" title="Editar">
                  <i class="bi bi-pencil"></i>
                </button>
                <button type="button" class="btn btn-outline-danger btn-sm py-0 px-2" onclick="deleteMyPublication('${b.id}')" title="Retirar">
                  <i class="bi bi-trash"></i>
                </button>
              </div>
            </div>
          </div>
        </div>
      `;
    }).join('');
  } catch (error) {
    listEl.innerHTML = `<div class="alert alert-danger small mb-0">${error.message}</div>`;
  }
}

async function editMyPublication(bookId) {
  const pubAlert = document.getElementById('pubAlert');
  pubAlert.innerHTML = '';
  try {
    const res = await apiRequest(`/books/my-publications/${bookId}`);
    const b = res.data;
    document.getElementById('pubBookId').value = b.id;
    document.getElementById('pubFormTitle').textContent = 'Editar Publicacion Propia';
    document.getElementById('pubSubmitBtn').innerHTML = '<i class="bi bi-save"></i> Guardar Cambios';
    document.getElementById('pubCancelEditBtn').classList.remove('d-none');

    document.getElementById('pubTitulo').value = b.titulo || '';
    document.getElementById('pubCategoria').value = b.categoria_id || '';
    document.getElementById('pubAutor').value = b.autor_id || '';
    document.getElementById('pubEditorial').value = b.editorial_id || '';
    document.getElementById('pubFormato').value = b.formato_id || '';
    document.getElementById('pubModalidad').value = b.modalidad_oferta || 'ALQUILER';
    document.getElementById('pubPrecioVenta').value = Number(b.precio_venta) || 0;
    document.getElementById('pubPrecioAlquiler').value = Number(b.precio_alquiler) || 0;
    document.getElementById('pubDiasAlquiler').value = Number(b.dias_alquiler) || 15;
    document.getElementById('pubStock').value = Number(b.stock_fisico) || 0;
    document.getElementById('pubPortadaUrl').value = b.portada_url || '';
    document.getElementById('pubSinopsis').value = b.sinopsis || '';
    document.getElementById('pubContenidoDigital').value = b.contenido_digital || '';
    updatePubDocBadge(b.archivo_digital_url || null);
    updatePubCoverPreview(b.portada_url || '');
    updatePubFormFields();
  } catch (error) {
    showAlert(error.message, 'danger', pubAlert);
  }
}

async function deleteMyPublication(bookId) {
  const pubAlert = document.getElementById('pubAlert');
  try {
    await apiRequest(`/books/my-publications/${bookId}`, { method: 'DELETE' });
    showAlert('Publicacion retirada del catalogo.', 'info', pubAlert);
    await loadMyPublications();
    await loadBooks();
  } catch (error) {
    showAlert(error.message, 'danger', pubAlert);
  }
}

async function loadPublicationTraceability(bookId) {
  const container = document.getElementById('pubTraceContainer');
  if (!container) return;
  if (!bookId) {
    container.innerHTML = '<div class="alert alert-light border text-center small mb-0">Selecciona una obra arriba para ver su trazabilidad completa.</div>';
    return;
  }

  container.innerHTML = '<p class="text-muted small">Consultando trazabilidad de la obra...</p>';
  try {
    const res = await apiRequest(`/royalties/publications/${bookId}/traceability`);
    const { libro, operaciones, inventario, eventos_auditoria } = res.data;

    const approvalClass = libro.estado_aprobacion === 'APROBADO'
      ? 'success'
      : libro.estado_aprobacion === 'RECHAZADO' ? 'danger' : 'warning text-dark';

    container.innerHTML = `
      <div class="card border mb-3">
        <div class="card-body py-2 px-3 small">
          <div class="d-flex flex-wrap justify-content-between align-items-center gap-2 mb-2">
            <strong>${libro.titulo}</strong>
            <span class="badge bg-${approvalClass}">${libro.estado_aprobacion}</span>
          </div>
          <div class="row g-2 text-muted">
            <div class="col-md-4"><strong>Doc. Radicacion:</strong> ${libro.documento_ingreso || 'N/A'}</div>
            <div class="col-md-4"><strong>Proveedor:</strong> ${libro.proveedor_nombre || '-'}</div>
            <div class="col-md-4"><strong>Ingresado por:</strong> ${libro.ingresado_por_nombre || '-'}</div>
            <div class="col-md-4"><strong>Revisor Editorial:</strong> ${libro.aprobado_por_nombre || 'Pendiente'}</div>
            <div class="col-md-4"><strong>Fecha Aprobacion:</strong> ${libro.fecha_aprobacion ? formatDate(libro.fecha_aprobacion) : 'Pendiente'}</div>
            <div class="col-md-4"><strong>Modalidad / Formato:</strong> ${libro.modalidad_oferta} · ${libro.formato}</div>
          </div>
          ${libro.observacion_revision ? `<div class="mt-2 p-2 rounded bg-light border"><strong>Observacion editorial:</strong> ${libro.observacion_revision}</div>` : ''}
        </div>
      </div>

      <div class="row g-3">
        <div class="col-lg-7">
          <div class="card border h-100">
            <div class="card-body p-2">
              <h6 class="fw-bold small mb-2 px-1">Compras y Alquileres Generados</h6>
              ${operaciones.length === 0
                ? '<div class="text-muted small p-2">Aun no registra compras ni alquileres.</div>'
                : `<div class="table-responsive" style="max-height: 220px;">
                    <table class="table table-sm align-middle mb-0 small">
                      <thead><tr><th>Orden / Fecha</th><th>Tipo</th><th>Bruto</th><th>Tu Regalia</th><th>Estado</th></tr></thead>
                      <tbody>
                        ${operaciones.map((op) => `
                          <tr>
                            <td><strong>${op.numero_orden}</strong><br><span class="text-muted">${formatDate(op.fecha_operacion)} · ${op.cliente_referencia}</span></td>
                            <td>
                              <span class="badge bg-primary-subtle text-primary">${op.tipo_operacion}</span>
                              ${op.fecha_vencimiento ? `<br><span class="text-muted">${op.estado_alquiler}</span>` : ''}
                            </td>
                            <td>${formatCurrency(op.subtotal)}</td>
                            <td class="fw-semibold text-success">${op.monto_proveedor !== null ? formatCurrency(op.monto_proveedor) : '-'}</td>
                            <td><span class="badge bg-${op.estado_regalia === 'LIQUIDADA' ? 'success' : op.estado_regalia === 'ANULADA' ? 'danger' : 'warning text-dark'}">${op.estado_regalia || op.pedido_estado}</span></td>
                          </tr>
                        `).join('')}
                      </tbody>
                    </table>
                  </div>`
              }
            </div>
          </div>
        </div>
        <div class="col-lg-5">
          <div class="card border h-100">
            <div class="card-body p-2">
              <h6 class="fw-bold small mb-2 px-1">Bitacora de Revision, Inventario y Seguridad</h6>
              <div style="max-height: 220px; overflow-y: auto;" class="small">
                ${eventos_auditoria.map((ev) => `
                  <div class="border-bottom py-1 px-1">
                    <span class="badge bg-${ev.accion === 'ALERTA_SEGURIDAD_LECTOR' ? 'danger' : 'secondary'}">${ev.accion}</span>
                    <span class="text-muted ms-1">${formatDate(ev.creado_en)}</span>
                  </div>
                `).join('') || '<div class="text-muted p-2">Sin eventos registrados.</div>'}
                ${inventario.map((inv) => `
                  <div class="border-bottom py-1 px-1 text-muted">
                    <strong>Kardex ${inv.tipo_movimiento}:</strong> ${inv.cantidad} und. (${inv.motivo || '-'}) · ${formatDate(inv.creado_en)}
                  </div>
                `).join('')}
              </div>
            </div>
          </div>
        </div>
      </div>
    `;
  } catch (error) {
    container.innerHTML = `<div class="alert alert-danger small mb-0">${error.message}</div>`;
  }
}

function openPublicationTraceability(bookId) {
  const select = document.getElementById('traceBookSelect');
  if (select) select.value = bookId;
  const tabBtn = document.getElementById('pubTabTraceBtn');
  if (tabBtn) bootstrap.Tab.getOrCreateInstance(tabBtn).show();
  loadPublicationTraceability(bookId);
}

async function loadMySupplierDashboard() {
  const kpiEl = document.getElementById('providerEarningsKpis');
  const royaltiesBody = document.getElementById('providerRoyaltiesTable');
  const settlementsBody = document.getElementById('providerSettlementsTable');
  if (!kpiEl || !royaltiesBody || !settlementsBody) return;

  try {
    const res = await apiRequest('/royalties/my');
    const { proveedor, resumen, regalias, liquidaciones } = res.data;

    document.getElementById('payoutBanco').value = proveedor.banco_billetera || '';
    document.getElementById('payoutTipoCuenta').value = proveedor.tipo_cuenta || 'BILLETERA_DIGITAL';
    document.getElementById('payoutNumeroCuenta').value = proveedor.numero_cuenta || '';

    kpiEl.innerHTML = `
      <div class="col-6 col-md-3">
        <div class="p-2 border rounded bg-light h-100">
          <div class="small text-muted">Saldo Pendiente</div>
          <div class="fs-5 fw-bold text-warning">${formatCurrency(resumen.saldo_pendiente)}</div>
          <div class="text-muted" style="font-size: 0.72rem;">Participacion: ${proveedor.porcentaje_participacion}%</div>
        </div>
      </div>
      <div class="col-6 col-md-3">
        <div class="p-2 border rounded bg-light h-100">
          <div class="small text-muted">Total Pagado</div>
          <div class="fs-5 fw-bold text-success">${formatCurrency(resumen.saldo_liquidado)}</div>
          <div class="text-muted" style="font-size: 0.72rem;">Liquidaciones recibidas</div>
        </div>
      </div>
      <div class="col-6 col-md-3">
        <div class="p-2 border rounded bg-light h-100">
          <div class="small text-muted">Total Generado</div>
          <div class="fs-5 fw-bold text-primary">${formatCurrency(resumen.total_ganado)}</div>
          <div class="text-muted" style="font-size: 0.72rem;">Comision libreria: ${formatCurrency(resumen.total_comision_libreria)}</div>
        </div>
      </div>
      <div class="col-6 col-md-3">
        <div class="p-2 border rounded bg-light h-100">
          <div class="small text-muted">Operaciones</div>
          <div class="fs-5 fw-bold">${resumen.total_ventas + resumen.total_alquileres}</div>
          <div class="text-muted" style="font-size: 0.72rem;">${resumen.total_ventas} ventas · ${resumen.total_alquileres} alq.</div>
        </div>
      </div>
    `;

    royaltiesBody.innerHTML = regalias.length === 0
      ? '<tr><td colspan="5" class="text-center text-muted py-3">Aun no hay ventas o alquileres de tus obras.</td></tr>'
      : regalias.map((r) => `
          <tr>
            <td><strong>${r.libro_titulo}</strong><br><span class="text-muted">${r.numero_orden} · ${formatDate(r.creado_en)}</span></td>
            <td><span class="badge bg-info-subtle text-dark">${r.tipo_operacion}</span></td>
            <td>${formatCurrency(r.valor_bruto)}</td>
            <td class="fw-bold text-success">${formatCurrency(r.monto_proveedor)}</td>
            <td>
              <span class="badge bg-${r.estado === 'LIQUIDADA' ? 'success' : r.estado === 'ANULADA' ? 'danger' : 'warning text-dark'}">${r.estado}</span>
              ${r.numero_comprobante ? `<br><span class="text-muted">${r.numero_comprobante}</span>` : ''}
            </td>
          </tr>
        `).join('');

    settlementsBody.innerHTML = liquidaciones.length === 0
      ? '<tr><td colspan="4" class="text-center text-muted py-3">Aun no has recibido liquidaciones.</td></tr>'
      : liquidaciones.map((l) => `
          <tr>
            <td><strong>${l.numero_comprobante}</strong>${l.referencia_pago ? `<br><span class="text-muted">Ref: ${l.referencia_pago}</span>` : ''}</td>
            <td>${formatDate(l.fecha_pago)}</td>
            <td>${l.metodo_desembolso}</td>
            <td class="fw-bold text-success">${formatCurrency(l.monto_total)}</td>
          </tr>
        `).join('');
  } catch (error) {
    kpiEl.innerHTML = `<div class="col-12"><div class="alert alert-danger small mb-0">${error.message}</div></div>`;
  }
}

function openMyPublicationsModal() {
  document.getElementById('pubAlert').innerHTML = '';
  resetPublicationForm();
  const firstTab = document.getElementById('pubTabCatalogBtn');
  if (firstTab) bootstrap.Tab.getOrCreateInstance(firstTab).show();
  loadMyPublications();
  loadMySupplierDashboard();
  bootstrap.Modal.getOrCreateInstance(document.getElementById('myPublicationsModal')).show();
}

const traceBookSelect = document.getElementById('traceBookSelect');
if (traceBookSelect) {
  traceBookSelect.addEventListener('change', (e) => loadPublicationTraceability(e.target.value));
}
const refreshTraceBtn = document.getElementById('refreshTraceBtn');
if (refreshTraceBtn) {
  refreshTraceBtn.addEventListener('click', () => {
    const val = document.getElementById('traceBookSelect')?.value;
    loadPublicationTraceability(val);
  });
}
const payoutAccountForm = document.getElementById('payoutAccountForm');
if (payoutAccountForm) {
  payoutAccountForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const pubAlert = document.getElementById('pubAlert');
    try {
      await apiRequest('/royalties/my/payout-account', {
        method: 'PUT',
        body: JSON.stringify({
          banco_billetera: document.getElementById('payoutBanco').value.trim(),
          tipo_cuenta: document.getElementById('payoutTipoCuenta').value,
          numero_cuenta: document.getElementById('payoutNumeroCuenta').value.trim()
        })
      });
      showAlert('Cuenta bancaria o billetera guardada correctamente para recibir pagos.', 'success', pubAlert);
      await loadMySupplierDashboard();
    } catch (error) {
      showAlert(error.message, 'danger', pubAlert);
    }
  });
}

document.getElementById('openMyPublicationsBtn').addEventListener('click', (e) => {
  e.preventDefault();
  openMyPublicationsModal();
});
document.getElementById('heroPublishBtn').addEventListener('click', openMyPublicationsModal);
document.getElementById('pubCancelEditBtn').addEventListener('click', resetPublicationForm);
document.getElementById('pubModalidad').addEventListener('change', updatePubFormFields);
document.getElementById('pubFormato').addEventListener('change', updatePubFormFields);
document.getElementById('pubPortadaUrl').addEventListener('input', (e) => updatePubCoverPreview(e.target.value));

document.getElementById('pubPortadaFile').addEventListener('change', (e) => {
  const file = e.target.files[0];
  if (!file) return;
  const statusEl = document.getElementById('pubCoverStatus');
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
    statusEl.innerHTML = '<span class="text-danger">Solo se permiten imagenes JPG, PNG o WEBP.</span>';
    e.target.value = '';
    return;
  }
  if (file.size > 2 * 1024 * 1024) {
    statusEl.innerHTML = '<span class="text-danger">La imagen supera el limite de 2 MB.</span>';
    e.target.value = '';
    return;
  }
  statusEl.innerHTML = '<span class="text-primary">Subiendo portada...</span>';
  const reader = new FileReader();
  reader.onload = async () => {
    try {
      const res = await apiRequest('/books/upload-cover', {
        method: 'POST',
        body: JSON.stringify({ dataUrl: reader.result })
      });
      document.getElementById('pubPortadaUrl').value = res.data.url;
      updatePubCoverPreview(res.data.url);
      statusEl.innerHTML = '<span class="text-success"><i class="bi bi-check-circle"></i> Portada subida correctamente.</span>';
    } catch (error) {
      statusEl.innerHTML = `<span class="text-danger">${error.message}</span>`;
    }
  };
  reader.readAsDataURL(file);
});

const pubDocRemoveBtn = document.getElementById('pubDocRemoveBtn');
if (pubDocRemoveBtn) {
  pubDocRemoveBtn.addEventListener('click', () => {
    updatePubDocBadge(null);
    document.getElementById('pubDocStatus').textContent = 'Documento retirado. Sube un nuevo PDF/Word o usa texto opcional.';
  });
}

document.getElementById('pubTextFileInput').addEventListener('change', (e) => {
  const file = e.target.files[0];
  if (!file) return;

  const docStatus = document.getElementById('pubDocStatus');
  const pubAlert = document.getElementById('pubAlert');
  const ext = file.name.includes('.') ? '.' + file.name.split('.').pop().toLowerCase() : '';

  if (ext === '.doc') {
    docStatus.innerHTML = '<span class="text-danger">El formato .doc antiguo no esta soportado. Guardalo como .docx o .pdf.</span>';
    e.target.value = '';
    return;
  }
  if (!['.pdf', '.docx', '.txt', '.md'].includes(ext)) {
    docStatus.innerHTML = '<span class="text-danger">Solo se permiten archivos .pdf, .docx, .txt o .md.</span>';
    e.target.value = '';
    return;
  }
  if (file.size > 15 * 1024 * 1024) {
    docStatus.innerHTML = '<span class="text-danger">El documento supera el limite de 15 MB.</span>';
    e.target.value = '';
    return;
  }

  docStatus.innerHTML = `<span class="text-primary"><i class="bi bi-hourglass-split"></i> Subiendo "${file.name}" al almacenamiento protegido...</span>`;
  const reader = new FileReader();
  reader.onload = async () => {
    try {
      if (ext === '.pdf' || ext === '.docx') {
        const res = await apiRequest('/books/upload-document', {
          method: 'POST',
          body: JSON.stringify({ dataUrl: reader.result, fileName: file.name })
        });
        const pagesLabel = res.data.pages ? ` · ${res.data.pages} pagina(s)` : '';
        updatePubDocBadge(res.data.docRef, `"${res.data.fileName}"${pagesLabel} — Listo para Visor Seguro`);
        docStatus.innerHTML = `<span class="text-success"><i class="bi bi-check-circle"></i> "${res.data.fileName}" cargado de forma privada sin descarga.</span>`;
        showAlert('Documento PDF/Word adjuntado en almacenamiento seguro. Haz clic en Publicar/Guardar para aplicarlo.', 'info', pubAlert);
      } else {
        const res = await apiRequest('/books/extract-document', {
          method: 'POST',
          body: JSON.stringify({ dataUrl: reader.result, fileName: file.name })
        });
        document.getElementById('pubContenidoDigital').value = res.data.text;
        docStatus.innerHTML = `<span class="text-success"><i class="bi bi-check-circle"></i> Texto "${res.data.fileName}" cargado (${res.data.characters} caracteres).</span>`;
      }
    } catch (error) {
      docStatus.innerHTML = `<span class="text-danger">${error.message}</span>`;
      showAlert(error.message, 'danger', pubAlert);
    } finally {
      e.target.value = '';
    }
  };
  reader.readAsDataURL(file);
});

const PUB_QUICK_PARAM_MAP = {
  category: {
    title: 'Crear nueva categoria',
    endpoint: '/books/categories',
    selectId: 'pubCategoria',
    extraLabel: 'Descripcion (opcional)',
    buildBody: (name, extra) => ({ nombre: name, descripcion: extra || null })
  },
  author: {
    title: 'Crear nuevo autor',
    endpoint: '/books/authors',
    selectId: 'pubAutor',
    extraLabel: 'Nacionalidad (opcional)',
    buildBody: (name, extra) => ({ nombre: name, nacionalidad: extra || null })
  },
  publisher: {
    title: 'Crear nueva editorial',
    endpoint: '/books/publishers',
    selectId: 'pubEditorial',
    extraLabel: 'Pais (opcional)',
    buildBody: (name, extra) => ({ nombre: name, pais: extra || null })
  },
  format: {
    title: 'Crear nuevo formato',
    endpoint: '/books/formats',
    selectId: 'pubFormato',
    needsCode: true,
    needsStockFlag: true,
    extraLabel: 'Descripcion (opcional)',
    buildBody: (name, extra, code, requiresStock) => ({
      codigo: code,
      nombre: name,
      descripcion: extra || null,
      requiere_stock: requiresStock ? 1 : 0
    })
  }
};

function openPubQuickParam(type) {
  const cfg = PUB_QUICK_PARAM_MAP[type];
  if (!cfg) return;
  document.getElementById('pubQuickParamType').value = type;
  document.getElementById('pubQuickParamTitle').textContent = cfg.title;
  document.getElementById('pubQuickExtraLabel').textContent = cfg.extraLabel;
  document.getElementById('pubQuickCodeGroup').classList.toggle('d-none', !cfg.needsCode);
  document.getElementById('pubQuickStockGroup').classList.toggle('d-none', !cfg.needsStockFlag);
  document.getElementById('pubQuickCode').value = '';
  document.getElementById('pubQuickName').value = '';
  document.getElementById('pubQuickExtra').value = '';
  document.getElementById('pubQuickRequiresStock').checked = false;
  document.getElementById('pubQuickParamBox').classList.remove('d-none');
}

function closePubQuickParam() {
  document.getElementById('pubQuickParamBox').classList.add('d-none');
}

async function savePubQuickParam() {
  const type = document.getElementById('pubQuickParamType').value;
  const cfg = PUB_QUICK_PARAM_MAP[type];
  const pubAlert = document.getElementById('pubAlert');
  if (!cfg) return;

  const name = document.getElementById('pubQuickName').value.trim();
  const extra = document.getElementById('pubQuickExtra').value.trim();
  const code = document.getElementById('pubQuickCode').value.trim();
  const requiresStock = document.getElementById('pubQuickRequiresStock').checked;

  if (!name || (cfg.needsCode && !code)) {
    showAlert('Completa los campos obligatorios para crear el parametro.', 'warning', pubAlert);
    return;
  }

  try {
    const res = await apiRequest(cfg.endpoint, {
      method: 'POST',
      body: JSON.stringify(cfg.buildBody(name, extra, code, requiresStock))
    });
    const createdId = res.data?.id;
    await loadMetadata();
    if (createdId) {
      document.getElementById(cfg.selectId).value = String(createdId);
      if (cfg.selectId === 'pubFormato') updatePubFormFields();
    }
    closePubQuickParam();
    showAlert(`${cfg.title}: "${name}" creado y seleccionado correctamente.`, 'success', pubAlert);
  } catch (error) {
    showAlert(error.message, 'danger', pubAlert);
  }
}

document.getElementById('myPublicationForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const pubAlert = document.getElementById('pubAlert');
  pubAlert.innerHTML = '';

  const id = document.getElementById('pubBookId').value;
  const payload = {
    titulo: document.getElementById('pubTitulo').value,
    categoria_id: document.getElementById('pubCategoria').value || null,
    autor_id: document.getElementById('pubAutor').value || null,
    editorial_id: document.getElementById('pubEditorial').value || null,
    formato_id: document.getElementById('pubFormato').value,
    modalidad_oferta: document.getElementById('pubModalidad').value,
    precio_venta: Number(document.getElementById('pubPrecioVenta').value) || 0,
    precio_alquiler: Number(document.getElementById('pubPrecioAlquiler').value) || 0,
    dias_alquiler: Number(document.getElementById('pubDiasAlquiler').value) || 15,
    stock_fisico: Number(document.getElementById('pubStock').value) || 0,
    portada_url: document.getElementById('pubPortadaUrl').value.trim() || null,
    archivo_digital_url: document.getElementById('pubArchivoUrl').value.trim() || null,
    sinopsis: document.getElementById('pubSinopsis').value,
    contenido_digital: document.getElementById('pubContenidoDigital').value
  };

  try {
    if (id) {
      await apiRequest(`/books/my-publications/${id}`, { method: 'PUT', body: JSON.stringify(payload) });
      showAlert('Tu libro fue actualizado directamente y ya esta visible en el catalogo.', 'success', pubAlert);
    } else {
      await apiRequest('/books/my-publications', { method: 'POST', body: JSON.stringify(payload) });
      showAlert('Tu libro fue publicado directamente y ya esta disponible en el catalogo.', 'success', pubAlert);
    }
    resetPublicationForm();
    await loadMyPublications();
    await loadMySupplierDashboard();
    await loadBooks();
  } catch (error) {
    showAlert(error.message, 'danger', pubAlert);
  }
});

// --- Eventos de busqueda y filtros ---

document.getElementById('searchForm').addEventListener('submit', (e) => {
  e.preventDefault();
  currentPage = 1;
  loadBooks();
});

searchInput.addEventListener('input', () => {
  clearTimeout(searchDebounceTimer);
  searchDebounceTimer = setTimeout(() => {
    currentPage = 1;
    loadBooks();
  }, 350);
});

categoryFilter.addEventListener('change', () => {
  syncCategoryPills();
  currentPage = 1;
  loadBooks();
});

formatFilter.addEventListener('change', () => {
  currentPage = 1;
  loadBooks();
});

sortFilter.addEventListener('change', () => {
  currentPage = 1;
  loadBooks();
});

document.getElementById('applyFiltersBtn').addEventListener('click', () => {
  currentPage = 1;
  loadBooks();
});

document.getElementById('clearFiltersBtn').addEventListener('click', () => {
  searchInput.value = '';
  categoryFilter.value = '';
  formatFilter.value = '';
  sortFilter.value = 'recent';
  syncCategoryPills();
  currentPage = 1;
  loadBooks();
});

async function syncSessionPermissions() {
  if (!getToken()) return;
  try {
    const res = await apiRequest('/auth/profile');
    const p = res.data;
    const stored = getStoredUser() || {};
    saveSession(getToken(), {
      ...stored,
      id: p.id || stored.id,
      nombre: p.nombre || stored.nombre,
      apellido: p.apellido || stored.apellido,
      email: p.email || stored.email,
      rol: p.rol || stored.rol,
      permisos: Array.isArray(p.permisos) ? p.permisos : (stored.permisos || [])
    });
    updateAuthUI();
  } catch {
    // Mantener sesion local si falla temporalmente
  }
}

async function initStore() {
  updateAuthUI();
  await syncSessionPermissions();
  await Promise.all([loadMetadata(), loadFavoritesIds(), loadCart()]);
  await loadBooks();
  await handleReturnedPayment();

  const sharedBookId = new URLSearchParams(window.location.search).get('bookId');
  if (sharedBookId) {
    openBookDetail(sharedBookId);
  }
}

initStore();
