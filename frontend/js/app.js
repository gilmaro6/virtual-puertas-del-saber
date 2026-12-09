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

const PROVIDER_PORTAL_PERMS = [
  'PUBLICAR_LIBROS_PROPIOS',
  'PROVEEDOR_PEDIDOS_GESTIONAR',
  'PROVEEDOR_TRAZABILIDAD_VER',
  'PROVEEDOR_GANANCIAS_VER',
  'CUPONES_PROVEEDOR_GESTIONAR'
];

function hasAnyProviderPerm() {
  return PROVIDER_PORTAL_PERMS.some((p) => hasUserPerm(p));
}

function updateAuthUI() {
  const user = getStoredUser();
  const authButtons = document.getElementById('authButtons');
  const userMenu = document.getElementById('userMenu');
  const userNameBtn = document.getElementById('userNameBtn');
  const adminLink = document.getElementById('adminLink');
  const providerPortalNavBtn = document.getElementById('providerPortalNavBtn');
  const libraryNavBtn = document.getElementById('libraryNavBtn');
  const heroLibraryBtn = document.getElementById('heroLibraryBtn');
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
    const canProviderPortal = hasAnyProviderPerm();
    const canPublish = hasUserPerm('PUBLICAR_LIBROS_PROPIOS');
    const canProviderOrders = hasUserPerm('PROVEEDOR_PEDIDOS_GESTIONAR');
    const canFav = canBuyOrRent || canReadDigital;

    adminLink.classList.toggle('d-none', !isAdminPanel);
    if (providerPortalNavBtn) providerPortalNavBtn.classList.toggle('d-none', !canProviderPortal);
    if (libraryNavBtn) libraryNavBtn.classList.toggle('d-none', !canReadDigital);
    if (heroLibraryBtn) heroLibraryBtn.classList.toggle('d-none', !canReadDigital);
    if (cartBtn) cartBtn.classList.toggle('d-none', !canBuyOrRent);
    if (myPubBtn) myPubBtn.classList.toggle('d-none', !canProviderPortal);
    if (heroPubBtn) heroPubBtn.classList.toggle('d-none', !canPublish);
    if (favBtn) favBtn.classList.toggle('d-none', !canFav);
    if (libBtn) libBtn.classList.toggle('d-none', !canReadDigital && !canPublish);
    if (accBtn) accBtn.classList.toggle('d-none', !canBuyOrRent);
    if (canProviderPortal) {
      applyProviderSidebarPermissions();
      if (canProviderOrders) {
        refreshProviderOrdersBadge();
      }
    } else {
      closeProviderPortal(false);
    }
    if (canReadDigital) {
      refreshClientLibraryBadge();
    } else {
      closeClientLibrary(false);
    }
  } else {
    authButtons.classList.remove('d-none');
    userMenu.classList.add('d-none');
    adminLink.classList.add('d-none');
    if (providerPortalNavBtn) providerPortalNavBtn.classList.add('d-none');
    if (libraryNavBtn) libraryNavBtn.classList.add('d-none');
    if (heroLibraryBtn) heroLibraryBtn.classList.add('d-none');
    if (cartBtn) cartBtn.classList.remove('d-none');
    if (myPubBtn) myPubBtn.classList.add('d-none');
    if (heroPubBtn) heroPubBtn.classList.add('d-none');
    if (favBtn) favBtn.classList.add('d-none');
    if (libBtn) libBtn.classList.add('d-none');
    if (accBtn) accBtn.classList.add('d-none');
    closeProviderPortal(false);
    closeClientLibrary(false);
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
    return `<div class="d-flex justify-content-between small mb-2"><span>Alquiler: <strong class="price-tag">${formatCurrency(book.precio_alquiler)}/día</strong></span><span class="badge bg-info-subtle text-dark">Hasta ${book.dias_alquiler || 30} días</span></div>`;
  }
  if (mod === 'VENTA') {
    return `<div class="d-flex justify-content-between small mb-2"><span>Compra: <strong class="price-tag">${formatCurrency(book.precio_venta)}</strong></span><span class="badge bg-primary-subtle text-primary">Solo Venta</span></div>`;
  }
  return `
    <div class="d-flex justify-content-between small mb-2">
      <span>Compra: <strong class="price-tag">${formatCurrency(book.precio_venta)}</strong></span>
      <span>Alquiler: <strong>${formatCurrency(book.precio_alquiler)}/día</strong></span>
    </div>
  `;
}

const booksCacheById = new Map();

function formatChosenBadgeHtml(fmt) {
  if (fmt === 'FISICO') {
    return '<span class="badge bg-warning-subtle text-dark border ms-1"><i class="bi bi-box-seam"></i> Físico</span>';
  }
  return '<span class="badge bg-primary-subtle text-primary border ms-1"><i class="bi bi-cloud-check"></i> Digital</span>';
}

function getBookActionButtonsHtml(book, { inlineDetail = false } = {}) {
  const mod = book.modalidad_oferta || 'VENTA_ALQUILER';
  const safeTitle = String(book.titulo || '').replace(/'/g, "\\'");
  const user = getStoredUser();
  const canBuy = !user || hasUserPerm('COMPRAR_LIBROS');
  const canRent = !user || hasUserPerm('ALQUILAR_LIBROS');
  const canRead = !user || hasUserPerm('LEER_LIBROS_DIGITALES') || (user && book.publicado_por === user.id);
  const actionFn = inlineDetail ? 'handleDetailBookAction' : 'handleBookAction';

  if (user && !canBuy && !canRent && mod !== 'COMPARTIDO') {
    return `
      <span class="badge bg-light text-muted border d-flex align-items-center flex-grow-1 justify-content-center py-2">
        Solo consulta (${user.rol})
      </span>
      <button class="btn btn-outline-primary btn-sm" onclick="shareBook('${book.id}', '${safeTitle}')" title="Copiar enlace para compartir">
        <i class="bi bi-share"></i>
      </button>
      ${inlineDetail ? '' : `<button class="btn btn-outline-secondary btn-sm" onclick="openBookDetail('${book.id}')" title="Ver detalle"><i class="bi bi-eye"></i></button>`}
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
      ${inlineDetail ? '' : `<button class="btn btn-outline-secondary btn-sm" onclick="openBookDetail('${book.id}')" title="Ver detalle"><i class="bi bi-eye"></i></button>`}
    `;
  }

  if (mod === 'ALQUILER') {
    return `
      ${canRent ? `
        <button class="btn btn-pds btn-sm flex-grow-1" onclick="${actionFn}('${book.id}', 'ALQUILER', true)">
          <i class="bi bi-journal-check"></i> Alquilar
        </button>
        <button class="btn btn-gold btn-sm" onclick="${actionFn}('${book.id}', 'ALQUILER', false)" title="Agregar alquiler al carrito">
          <i class="bi bi-cart-plus"></i>
        </button>
      ` : ''}
      <button class="btn btn-outline-primary btn-sm" onclick="shareBook('${book.id}', '${safeTitle}')" title="Compartir">
        <i class="bi bi-share"></i>
      </button>
      ${inlineDetail ? '' : `<button class="btn btn-outline-secondary btn-sm" onclick="openBookDetail('${book.id}')" title="Ver detalle"><i class="bi bi-eye"></i></button>`}
    `;
  }

  if (mod === 'VENTA') {
    return `
      ${canBuy ? `
        <button class="btn btn-pds btn-sm flex-grow-1" onclick="${actionFn}('${book.id}', 'COMPRA', true)">
          <i class="bi bi-bag-check"></i> Comprar
        </button>
        <button class="btn btn-gold btn-sm" onclick="${actionFn}('${book.id}', 'COMPRA', false)" title="Agregar al carrito">
          <i class="bi bi-cart-plus"></i>
        </button>
      ` : ''}
      <button class="btn btn-outline-primary btn-sm" onclick="shareBook('${book.id}', '${safeTitle}')" title="Compartir">
        <i class="bi bi-share"></i>
      </button>
      ${inlineDetail ? '' : `<button class="btn btn-outline-secondary btn-sm" onclick="openBookDetail('${book.id}')" title="Ver detalle"><i class="bi bi-eye"></i></button>`}
    `;
  }

  return `
    ${canBuy ? `
      <button class="btn btn-pds btn-sm flex-grow-1" onclick="${actionFn}('${book.id}', 'COMPRA', true)">
        <i class="bi bi-bag-check"></i> Comprar
      </button>
    ` : ''}
    ${canRent ? `
      <button class="btn btn-outline-primary btn-sm" onclick="${actionFn}('${book.id}', 'ALQUILER', true)">
        Alquilar
      </button>
    ` : ''}
    ${(canBuy || canRent) ? `
      <button class="btn btn-gold btn-sm" onclick="${actionFn}('${book.id}', '${canBuy ? 'COMPRA' : 'ALQUILER'}', false)" title="Agregar al carrito y seguir viendo">
        <i class="bi bi-cart-plus"></i>
      </button>
    ` : ''}
    <button class="btn btn-outline-primary btn-sm" onclick="shareBook('${book.id}', '${safeTitle}')" title="Compartir">
      <i class="bi bi-share"></i>
    </button>
    ${inlineDetail ? '' : `<button class="btn btn-outline-secondary btn-sm" onclick="openBookDetail('${book.id}')" title="Ver detalle"><i class="bi bi-eye"></i></button>`}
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
    items.forEach((b) => booksCacheById.set(b.id, b));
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

    container.innerHTML = items.map((item) => {
      const isRental = item.tipo_operacion === 'ALQUILER';
      const isDigital = item.formato_elegido === 'DIGITAL';
      const rentalDetail = isRental
        ? `<div class="small text-primary mt-1"><i class="bi bi-calendar2-week"></i> ${item.dias_alquiler_elegidos || 7} día(s) &times; ${formatCurrency(item.tarifa_alquiler_dia || 0)}/día</div>`
        : (isDigital ? '<div class="small text-success mt-1"><i class="bi bi-infinity"></i> Propiedad digital permanente en plataforma</div>' : '<div class="small text-muted mt-1"><i class="bi bi-truck"></i> Envío físico gestionado por el proveedor</div>');

      const controlsHtml = isRental
        ? `
          <div class="input-group input-group-sm" style="width: 135px;">
            <button class="btn btn-outline-secondary" onclick="changeCartRentalDays('${item.id}', ${(item.dias_alquiler_elegidos || 7) - 1}, ${item.max_dias_alquiler || 30})">-</button>
            <input type="text" class="form-control text-center" value="${item.dias_alquiler_elegidos || 7} d" readonly>
            <button class="btn btn-outline-secondary" onclick="changeCartRentalDays('${item.id}', ${(item.dias_alquiler_elegidos || 7) + 1}, ${item.max_dias_alquiler || 30})">+</button>
          </div>
        `
        : isDigital
          ? '<span class="badge bg-light text-secondary border">1 licencia digital</span>'
          : `
            <div class="input-group input-group-sm" style="width: 100px;">
              <button class="btn btn-outline-secondary" onclick="changeCartQty('${item.id}', ${item.cantidad - 1})">-</button>
              <input type="text" class="form-control text-center" value="${item.cantidad}" readonly>
              <button class="btn btn-outline-secondary" onclick="changeCartQty('${item.id}', ${item.cantidad + 1})">+</button>
            </div>
          `;

      return `
      <div class="card mb-2 border">
        <div class="card-body p-2">
          <div class="d-flex justify-content-between align-items-start">
            <div>
              <div class="fw-semibold small">${item.titulo}</div>
              <span class="badge bg-info-subtle text-dark">${item.tipo_operacion}</span>
              ${formatChosenBadgeHtml(item.formato_elegido)}
              ${!isRental ? `<span class="small text-muted ms-1">${formatCurrency(item.precio_unitario)} c/u</span>` : ''}
              ${rentalDetail}
            </div>
            <button class="btn btn-sm btn-link text-danger p-0" onclick="removeCartItem('${item.id}')">
              <i class="bi bi-trash"></i>
            </button>
          </div>
          <div class="d-flex justify-content-between align-items-center mt-2">
            ${controlsHtml}
            <strong class="small">${formatCurrency(item.subtotal)}</strong>
          </div>
        </div>
      </div>
    `;
    }).join('');
  } catch (error) {
    container.innerHTML = `<div class="alert alert-danger">${error.message}</div>`;
  }
}

function openFormatPickerModal(book, tipo, openCart = false) {
  const modalEl = document.getElementById('formatPickerModal');
  const titleEl = document.getElementById('formatPickerBookTitle');
  const subtitleEl = document.getElementById('formatPickerSubtitle');
  const optionsEl = document.getElementById('formatPickerOptions');
  if (!modalEl || !optionsEl) {
    addToCart(book.id, tipo, openCart, Number(book.stock_fisico) > 0 ? 'FISICO' : 'DIGITAL');
    return;
  }

  const price = tipo === 'ALQUILER' ? book.precio_alquiler : book.precio_venta;
  const stock = Number(book.stock_fisico) || 0;
  const hasStock = stock > 0;
  titleEl.textContent = book.titulo;
  subtitleEl.textContent = `${tipo === 'ALQUILER' ? 'Alquiler' : 'Compra'} · ${formatCurrency(price)}`;

  optionsEl.innerHTML = `
    <div class="col-6">
      <button type="button" class="btn btn-outline-primary w-100 h-100 p-3 text-start d-flex flex-column justify-content-between" id="pickFormatDigitalBtn">
        <div>
          <div class="fs-3 text-primary mb-1"><i class="bi bi-cloud-check-fill"></i></div>
          <div class="fw-bold">Compra Digital</div>
          <div class="small text-muted mt-1">Tuyo sin límite de días. Lectura exclusiva dentro de <strong>Mi Biblioteca Digital</strong> (sin envío físico).</div>
        </div>
        <div class="mt-2 pt-2 border-top small fw-semibold text-primary">Elegir Digital permanente &rarr;</div>
      </button>
    </div>
    <div class="col-6">
      <button type="button" class="btn btn-outline-dark w-100 h-100 p-3 text-start d-flex flex-column justify-content-between" id="pickFormatPhysicalBtn" ${hasStock ? '' : 'disabled'}>
        <div>
          <div class="fs-3 text-warning mb-1"><i class="bi bi-box-seam-fill"></i></div>
          <div class="fw-bold">Compra Física</div>
          <div class="small text-muted mt-1">${hasStock ? `Ejemplar físico preparado y enviado por el proveedor con seguimiento en vivo. Stock: ${stock}.` : 'Sin stock físico disponible actualmente.'}</div>
        </div>
        <div class="mt-2 pt-2 border-top small fw-semibold ${hasStock ? 'text-dark' : 'text-danger'}">${hasStock ? 'Elegir Físico con envío &rarr;' : 'Agotado'}</div>
      </button>
    </div>
  `;

  const modal = bootstrap.Modal.getOrCreateInstance(modalEl);
  document.getElementById('pickFormatDigitalBtn').onclick = async () => {
    modal.hide();
    await addToCart(book.id, tipo, openCart, 'DIGITAL');
  };
  const physBtn = document.getElementById('pickFormatPhysicalBtn');
  if (physBtn && hasStock) {
    physBtn.onclick = async () => {
      modal.hide();
      await addToCart(book.id, tipo, openCart, 'FISICO');
    };
  }
  modal.show();
}

function openRentalDaysModal(book, openCart = true, explicitFormat = null) {
  const modalEl = document.getElementById('rentalDaysModal');
  if (!modalEl) {
    addToCart(book.id, 'ALQUILER', openCart, explicitFormat || (book.formato === 'FISICO' ? 'FISICO' : 'DIGITAL'), 7);
    return;
  }

  const chosenFormat = explicitFormat || (book.formato === 'FISICO' ? 'FISICO' : 'DIGITAL');
  const dailyRate = Number(book.precio_alquiler) || 0;
  const maxDays = Math.max(Number(book.dias_alquiler) || 30, 1);
  const defaultDays = Math.min(7, maxDays);

  document.getElementById('rentalBookTitle').textContent = book.titulo;
  document.getElementById('rentalFormatInfo').innerHTML = chosenFormat === 'FISICO'
    ? '<span class="badge bg-warning-subtle text-dark border"><i class="bi bi-box-seam"></i> Alquiler Físico</span>'
    : '<span class="badge bg-primary-subtle text-primary border"><i class="bi bi-cloud-check"></i> Alquiler Digital · Visor Seguro</span>';
  document.getElementById('rentalDailyRateLabel').textContent = `${formatCurrency(dailyRate)} COP por día · Hasta ${maxDays} días`;
  document.getElementById('rentalMaxDaysLabel').textContent = `días (máx. ${maxDays})`;

  const thumbEl = document.getElementById('rentalBookThumb');
  if (thumbEl) {
    thumbEl.innerHTML = book.portada_url
      ? `<img src="${resolveAssetUrl(book.portada_url)}" alt="${book.titulo}" style="width: 56px; height: 76px; object-fit: cover; border-radius: 0.4rem;" class="border">`
      : '<div class="d-flex align-items-center justify-content-center bg-light border rounded" style="width: 56px; height: 76px;"><i class="bi bi-book text-muted fs-4"></i></div>';
  }

  const daysInput = document.getElementById('rentalDaysInput');
  daysInput.min = '1';
  daysInput.max = String(maxDays);
  daysInput.value = String(defaultDays);

  const presets = [3, 7, 15, 30].filter((d) => d <= maxDays);
  if (presets.length === 0) presets.push(maxDays);
  const presetBox = document.getElementById('rentalPresetBtns');
  presetBox.innerHTML = presets.map((d) => `
    <button type="button" class="btn btn-outline-primary btn-sm rental-preset-btn ${d === defaultDays ? 'active' : ''}" data-days="${d}">
      ${d} días
    </button>
  `).join('');

  const updateCalculation = () => {
    let d = Math.floor(Number(daysInput.value) || 1);
    if (d < 1) d = 1;
    if (d > maxDays) d = maxDays;
    const total = Math.round(dailyRate * d);
    const expDate = new Date();
    expDate.setDate(expDate.getDate() + d);

    document.getElementById('rentalSummaryRate').textContent = `${formatCurrency(dailyRate)} / día`;
    document.getElementById('rentalSummaryDays').textContent = `${d} ${d === 1 ? 'día' : 'días'}`;
    document.getElementById('rentalSummaryExpiry').textContent = expDate.toLocaleDateString('es-CO', {
      year: 'numeric',
      month: 'short',
      day: 'numeric'
    });
    document.getElementById('rentalSummaryTotal').textContent = formatCurrency(total);
    document.getElementById('confirmRentalDaysBtn').innerHTML =
      `<i class="bi bi-cart-check me-1"></i> Confirmar alquiler (${d} ${d === 1 ? 'día' : 'días'}) &middot; ${formatCurrency(total)}`;

    presetBox.querySelectorAll('.rental-preset-btn').forEach((btn) => {
      btn.classList.toggle('active', Number(btn.dataset.days) === d);
    });
  };

  daysInput.oninput = updateCalculation;
  presetBox.querySelectorAll('.rental-preset-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      daysInput.value = btn.dataset.days;
      updateCalculation();
    });
  });

  updateCalculation();

  const modal = bootstrap.Modal.getOrCreateInstance(modalEl);
  document.getElementById('confirmRentalDaysBtn').onclick = async () => {
    let chosenDays = Math.floor(Number(daysInput.value) || defaultDays);
    if (chosenDays < 1 || chosenDays > maxDays) {
      showAlert(`Elige entre 1 y ${maxDays} días de alquiler.`, 'warning');
      return;
    }
    modal.hide();
    await addToCart(book.id, 'ALQUILER', openCart, chosenFormat, chosenDays);
  };
  modal.show();
}

async function handleBookAction(bookId, tipo, openCart = false) {
  if (!getToken()) {
    new bootstrap.Modal(document.getElementById('authModal')).show();
    return;
  }
  let book = booksCacheById.get(bookId);
  if (!book) {
    try {
      const res = await apiRequest(`/books/${bookId}`);
      book = res.data;
      booksCacheById.set(bookId, book);
    } catch (error) {
      showAlert(error.message, 'danger');
      return;
    }
  }
  if (tipo === 'ALQUILER') {
    const rentalFormat = book.formato === 'FISICO' ? 'FISICO' : 'DIGITAL';
    openRentalDaysModal(book, openCart, rentalFormat);
    return;
  }
  if (book.formato === 'AMBOS') {
    openFormatPickerModal(book, tipo, openCart);
    return;
  }
  const formatoElegido = book.formato === 'FISICO' ? 'FISICO' : 'DIGITAL';
  await addToCart(bookId, tipo, openCart, formatoElegido);
}

async function handleDetailBookAction(bookId, tipo, openCart = false) {
  const book = booksCacheById.get(bookId);
  if (tipo === 'ALQUILER' && book) {
    const detailModal = bootstrap.Modal.getInstance(document.getElementById('bookDetailModal'));
    if (detailModal) detailModal.hide();
    const rentalFormat = book.formato === 'FISICO' ? 'FISICO' : 'DIGITAL';
    openRentalDaysModal(book, openCart, rentalFormat);
    return;
  }
  const selectedRadio = document.querySelector('input[name="detailChosenFormat"]:checked');
  let formatoElegido = selectedRadio ? selectedRadio.value : null;
  if (!formatoElegido && book) {
    formatoElegido = book.formato === 'FISICO' ? 'FISICO' : 'DIGITAL';
  }
  const detailModal = bootstrap.Modal.getInstance(document.getElementById('bookDetailModal'));
  if (detailModal && openCart) detailModal.hide();
  await addToCart(bookId, tipo, openCart, formatoElegido);
}

async function addToCart(bookId, tipo, openCart = false, formatoElegido = null, diasAlquiler = null) {
  if (!getToken()) {
    const modal = new bootstrap.Modal(document.getElementById('authModal'));
    modal.show();
    return;
  }

  try {
    const body = { libro_id: bookId, tipo_operacion: tipo, cantidad: 1 };
    if (formatoElegido) body.formato_elegido = formatoElegido;
    if (tipo === 'ALQUILER' && diasAlquiler) body.dias_alquiler = Number(diasAlquiler);
    await apiRequest('/cart', {
      method: 'POST',
      body: JSON.stringify(body)
    });
    await loadCart();
    if (openCart) {
      bootstrap.Offcanvas.getOrCreateInstance(document.getElementById('cartOffcanvas')).show();
    } else {
      const label = tipo === 'ALQUILER' && diasAlquiler
        ? ` (Alquiler ${diasAlquiler} días)`
        : formatoElegido === 'FISICO'
          ? ' (Físico)'
          : formatoElegido === 'DIGITAL'
            ? ' (Digital permanente)'
            : '';
      showAlert(`Libro${label} agregado al carrito.`, 'success');
    }
  } catch (error) {
    showAlert(error.message, 'danger');
  }
}

async function changeCartRentalDays(itemId, newDays, maxDays = 30) {
  if (newDays < 1) return removeCartItem(itemId);
  if (newDays > maxDays) {
    showAlert(`El máximo permitido para este libro es de ${maxDays} días.`, 'warning');
    return;
  }
  try {
    await apiRequest(`/cart/${itemId}`, {
      method: 'PUT',
      body: JSON.stringify({ dias_alquiler: newDays })
    });
    await loadCart();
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
    booksCacheById.set(book.id, book);
    titleEl.textContent = book.titulo;

    const hasStock = Number(book.stock_fisico) > 0;
    const formatSelectorHtml = book.modalidad_oferta === 'COMPARTIDO'
      ? ''
      : book.formato === 'AMBOS'
        ? `
          <div class="p-2 px-3 rounded border bg-light mb-3">
            <div class="small fw-bold mb-2" style="color: var(--pds-primary);">
              <i class="bi bi-layers text-primary me-1"></i> Formato para compra (el alquiler se configura por días):
            </div>
            <div class="d-flex flex-wrap gap-2">
              <div class="form-check form-check-inline m-0">
                <input class="btn-check" type="radio" name="detailChosenFormat" id="detailFmtDigital" value="DIGITAL" checked>
                <label class="btn btn-outline-primary btn-sm" for="detailFmtDigital">
                  <i class="bi bi-cloud-check"></i> Digital (Permanente en plataforma)
                </label>
              </div>
              <div class="form-check form-check-inline m-0">
                <input class="btn-check" type="radio" name="detailChosenFormat" id="detailFmtFisico" value="FISICO" ${hasStock ? '' : 'disabled'}>
                <label class="btn btn-outline-dark btn-sm" for="detailFmtFisico">
                  <i class="bi bi-box-seam"></i> Físico (Envío proveedor · Stock: ${book.stock_fisico})
                </label>
              </div>
            </div>
          </div>
        `
        : `<input type="radio" name="detailChosenFormat" value="${book.formato === 'FISICO' ? 'FISICO' : 'DIGITAL'}" checked class="d-none">`;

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
          ${formatSelectorHtml}
          <div class="d-flex flex-wrap gap-2 mt-2">
            ${getBookActionButtonsHtml(book, { inlineDetail: true })}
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

const authCaptchaState = {
  provider: 'svg',
  siteKey: '',
  tokens: { login: '', register: '', recover: '' },
  recaptchaWidgets: { login: null, register: null, recover: null }
};

let recaptchaScriptPromise = null;
function ensureRecaptchaScript() {
  if (window.grecaptcha && typeof window.grecaptcha.render === 'function') {
    return Promise.resolve(window.grecaptcha);
  }
  if (!recaptchaScriptPromise) {
    recaptchaScriptPromise = new Promise((resolve, reject) => {
      window.__danzaraRecaptchaOnload = () => resolve(window.grecaptcha);
      const s = document.createElement('script');
      s.src = 'https://www.google.com/recaptcha/api.js?onload=__danzaraRecaptchaOnload&render=explicit&hl=es';
      s.async = true;
      s.defer = true;
      s.onerror = () => reject(new Error('No se pudo cargar Google reCAPTCHA'));
      document.head.appendChild(s);
    });
  }
  return recaptchaScriptPromise;
}

const CAPTCHA_SLOT_DOM = {
  login: {
    svgBox: 'loginSvgCaptchaBox',
    img: 'loginCaptchaImg',
    input: 'loginCaptchaAnswer',
    refresh: 'refreshLoginCaptcha',
    recaptchaBox: 'loginRecaptchaBox'
  },
  register: {
    svgBox: 'regSvgCaptchaBox',
    img: 'regCaptchaImg',
    input: 'regCaptchaAnswer',
    refresh: 'refreshRegCaptcha',
    recaptchaBox: 'regRecaptchaBox'
  },
  recover: {
    svgBox: 'recoverSvgCaptchaBox',
    img: 'recoverCaptchaImg',
    input: 'recoverCaptchaAnswer',
    refresh: 'refreshRecoverCaptcha',
    recaptchaBox: 'recoverRecaptchaBox'
  }
};

async function loadSingleAuthCaptcha(slot) {
  const dom = CAPTCHA_SLOT_DOM[slot];
  if (!dom) return;

  const res = await apiRequest('/auth/captcha');
  const data = res.data || {};
  authCaptchaState.provider = data.provider || 'svg';

  const svgBoxEl = document.getElementById(dom.svgBox);
  const imgEl = document.getElementById(dom.img);
  const inputEl = document.getElementById(dom.input);
  const refreshEl = document.getElementById(dom.refresh);
  const recaptchaBoxEl = document.getElementById(dom.recaptchaBox);

  if (data.provider === 'recaptcha_v2' && data.siteKey) {
    authCaptchaState.siteKey = data.siteKey;
    if (svgBoxEl) svgBoxEl.classList.add('d-none');
    if (refreshEl) refreshEl.classList.add('d-none');
    if (inputEl) {
      inputEl.required = false;
      inputEl.value = '';
    }
    if (recaptchaBoxEl) {
      recaptchaBoxEl.classList.remove('d-none');
      const grecaptcha = await ensureRecaptchaScript();
      if (authCaptchaState.recaptchaWidgets[slot] === null) {
        recaptchaBoxEl.innerHTML = '';
        authCaptchaState.recaptchaWidgets[slot] = grecaptcha.render(recaptchaBoxEl, {
          sitekey: data.siteKey,
          theme: 'light'
        });
      } else {
        grecaptcha.reset(authCaptchaState.recaptchaWidgets[slot]);
      }
    }
    return;
  }

  // Modo CAPTCHA visual SVG de un solo uso
  authCaptchaState.tokens[slot] = data.captchaToken || '';
  if (svgBoxEl) svgBoxEl.classList.remove('d-none');
  if (refreshEl) refreshEl.classList.remove('d-none');
  if (recaptchaBoxEl) recaptchaBoxEl.classList.add('d-none');
  if (imgEl && data.imageDataUrl) {
    imgEl.src = data.imageDataUrl;
  }
  if (inputEl) {
    inputEl.required = true;
    inputEl.value = '';
  }
}

function getAuthCaptchaPayload(slot) {
  if (authCaptchaState.provider === 'recaptcha_v2') {
    const widgetId = authCaptchaState.recaptchaWidgets[slot];
    const token = window.grecaptcha && widgetId !== null ? window.grecaptcha.getResponse(widgetId) : '';
    return { recaptchaToken: token };
  }
  const dom = CAPTCHA_SLOT_DOM[slot];
  return {
    captchaToken: authCaptchaState.tokens[slot],
    captchaAnswer: (document.getElementById(dom.input)?.value || '').trim().toUpperCase()
  };
}

async function loadAuthCaptcha(mode = 'both') {
  try {
    const slots = mode === 'both' ? ['login', 'register', 'recover'] : [mode];
    await Promise.all(slots.map((slot) => loadSingleAuthCaptcha(slot)));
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
document.getElementById('loginCaptchaImg')?.addEventListener('click', () => loadAuthCaptcha('login'));
document.getElementById('regCaptchaImg')?.addEventListener('click', () => loadAuthCaptcha('register'));
document.getElementById('recoverCaptchaImg')?.addEventListener('click', () => loadAuthCaptcha('recover'));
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
        ...getAuthCaptchaPayload('recover')
      })
    });
    document.getElementById('resetPasswordForm').classList.remove('d-none');
    loadAuthCaptcha('recover');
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
        ...getAuthCaptchaPayload('login')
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
        ...getAuthCaptchaPayload('register')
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
                  <button class="btn btn-pds btn-sm" onclick="handleBookAction('${book.id}', 'COMPRA', true)" title="Comprar"><i class="bi bi-cart-plus"></i></button>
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

// --- Pasarela de Pagos Oficial (Mercado Pago) ---

function requiresPhysicalShipping() {
  return (currentCartItems || []).some(
    (item) => (item.formato_elegido || (item.formato === 'FISICO' ? 'FISICO' : 'DIGITAL')) === 'FISICO'
  );
}

function updateCheckoutDeliveryUI() {
  const needsPhysical = requiresPhysicalShipping();
  const digitalNotice = document.getElementById('digitalDeliveryNotice');
  const physicalBox = document.getElementById('physicalShippingBox');
  const addrInput = document.getElementById('shippingAddress');
  const cityInput = document.getElementById('shippingCity');

  if (digitalNotice) digitalNotice.classList.toggle('d-none', needsPhysical);
  if (physicalBox) physicalBox.classList.toggle('d-none', !needsPhysical);
  if (addrInput) addrInput.required = needsPhysical;
  if (cityInput) cityInput.required = needsPhysical;
}

function renderCheckoutSummary() {
  const container = document.getElementById('checkoutSummaryItems');
  if (!container) return;

  container.innerHTML = currentCartItems.map((item) => `
    <div class="d-flex justify-content-between align-items-center gap-2 py-2 border-bottom small">
      <div class="min-w-0">
        <div class="fw-semibold text-truncate">${item.titulo}</div>
        <div class="text-muted">${item.tipo_operacion} ${formatChosenBadgeHtml(item.formato_elegido)} ${item.tipo_operacion === 'ALQUILER' && item.dias_alquiler_elegidos ? `&middot; ${item.dias_alquiler_elegidos} día(s)` : item.formato_elegido === 'DIGITAL' ? '&middot; Permanente' : `&middot; Cant: ${item.cantidad}`}</div>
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
  renderCheckoutSummary();
  const offcanvas = bootstrap.Offcanvas.getInstance(document.getElementById('cartOffcanvas'));
  if (offcanvas) offcanvas.hide();
  bootstrap.Modal.getOrCreateInstance(document.getElementById('checkoutModal')).show();
});

document.getElementById('backToCartBtn').addEventListener('click', () => {
  bootstrap.Modal.getOrCreateInstance(document.getElementById('checkoutModal')).hide();
  bootstrap.Offcanvas.getOrCreateInstance(document.getElementById('cartOffcanvas')).show();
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

let activeMpPollTimer = null;
let activeMpOrderId = null;
let activeMpVerifyInFlight = false;

function stopMpPaymentPolling() {
  if (activeMpPollTimer) {
    clearInterval(activeMpPollTimer);
    activeMpPollTimer = null;
  }
  activeMpOrderId = null;
}

function getPendingMpOrder() {
  try {
    const raw = localStorage.getItem('pds_pending_mp_order');
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !parsed.order_id) return null;
    if (parsed.created_at && Date.now() - Number(parsed.created_at) > 6 * 60 * 60 * 1000) {
      localStorage.removeItem('pds_pending_mp_order');
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function clearPendingMpOrder() {
  localStorage.removeItem('pds_pending_mp_order');
}

function formatMpRejectionReason(statusDetail) {
  const code = String(statusDetail || '').toLowerCase();
  const reasons = {
    cc_rejected_insufficient_amount: 'La tarjeta no cuenta con fondos suficientes para completar la compra.',
    cc_rejected_bad_filled_security_code: 'El código de seguridad (CVV) ingresado no es válido.',
    cc_rejected_bad_filled_date: 'La fecha de vencimiento de la tarjeta no es válida.',
    cc_rejected_bad_filled_card_number: 'El número de tarjeta ingresado no es válido.',
    cc_rejected_bad_filled_other: 'Algunos datos del medio de pago están incompletos o no coinciden.',
    cc_rejected_call_for_authorize: 'Tu entidad financiera requiere autorización previa para aprobar este pago.',
    cc_rejected_card_disabled: 'La tarjeta no se encuentra habilitada para compras en línea.',
    cc_rejected_duplicated_payment: 'Se detectó un pago reciente por el mismo monto. Verifica tu historial antes de reintentar.',
    cc_rejected_high_risk: 'Por seguridad, la transacción no pudo ser autorizada por la pasarela de pagos.',
    cc_rejected_max_attempts: 'Se alcanzó el límite de intentos permitidos con esta tarjeta.',
    cc_rejected_other_reason: 'La entidad financiera no autorizó la transacción.',
    cancelled_by_user: 'El proceso de pago fue cancelado antes de completarse.'
  };
  return reasons[code] || 'No fue posible autorizar el pago con el medio seleccionado.';
}

async function handleVerifiedMpResult(verified, { silentPending = false, alertTarget = null } = {}) {
  const ord = verified?.order;
  if (verified?.gateway_status === 'approved' && ord) {
    stopMpPaymentPolling();
    clearPendingMpOrder();
    const overlay = document.getElementById('checkoutProcessingOverlay');
    const waitingActions = document.getElementById('mpWaitingActions');
    if (overlay) overlay.classList.add('d-none');
    if (waitingActions) waitingActions.classList.add('d-none');

    const checkoutModalEl = document.getElementById('checkoutModal');
    const checkoutModalInst = checkoutModalEl ? bootstrap.Modal.getInstance(checkoutModalEl) : null;
    if (checkoutModalInst) checkoutModalInst.hide();

    await Promise.all([loadCart(), loadBooks(), refreshClientLibraryBadge()]);

    document.getElementById('orderSuccessMessage').innerHTML =
      `Pago aprobado con <strong>Mercado Pago</strong>.<br>Pedido <strong>${ord.numero_orden}</strong> confirmado por <strong>${formatCurrency(ord.total)}</strong>${ord.pago?.referencia_transaccion ? `<br><span class="small text-muted">Transaccion: <strong>${ord.pago.referencia_transaccion}</strong></span>` : ''}`;
    document.getElementById('orderSuccessInvoiceLink').href = `factura.html?orderId=${ord.id}`;
    bootstrap.Modal.getOrCreateInstance(document.getElementById('orderSuccessModal')).show();
    return 'approved';
  }

  if (['rejected', 'cancelled', 'refunded', 'charged_back'].includes(verified?.gateway_status)) {
    stopMpPaymentPolling();
    clearPendingMpOrder();
    const overlay = document.getElementById('checkoutProcessingOverlay');
    const waitingActions = document.getElementById('mpWaitingActions');
    if (overlay) overlay.classList.add('d-none');
    if (waitingActions) waitingActions.classList.add('d-none');

    const checkoutModalEl = document.getElementById('checkoutModal');
    const checkoutModalInst = checkoutModalEl ? bootstrap.Modal.getInstance(checkoutModalEl) : null;
    if (checkoutModalInst) checkoutModalInst.hide();

    await Promise.all([loadCart(), loadBooks(), refreshClientLibraryBadge()]);

    const reasonText = formatMpRejectionReason(verified?.status_detail);
    const refText = ord?.pago?.referencia_transaccion
      ? `<br><span class="small text-muted">Referencia: <strong>${ord.pago.referencia_transaccion}</strong></span>`
      : '';

    const msgEl = document.getElementById('orderRejectedMessage');
    const detEl = document.getElementById('orderRejectedDetails');
    if (msgEl && detEl) {
      msgEl.innerHTML = `${reasonText}${ord ? `<br><span class="small text-muted">Orden: <strong>${ord.numero_orden}</strong></span>` : ''}${refText}`;
      detEl.innerHTML = `
        <div class="d-flex align-items-start gap-2">
          <i class="bi bi-shield-check text-success mt-1"></i>
          <div>No se realizó ningún cargo a tu medio de pago. Tus libros siguen guardados en el carrito para que puedas intentarlo nuevamente con otro método de pago.</div>
        </div>
      `;
      bootstrap.Modal.getOrCreateInstance(document.getElementById('orderRejectedModal')).show();
    } else {
      showAlert(
        `<strong>Pago no completado en Mercado Pago:</strong> ${reasonText} Tu carrito permanece guardado para intentarlo nuevamente.`,
        'danger',
        alertTarget
      );
    }
    return 'rejected';
  }

  if (!silentPending && verified?.gateway_status && verified.gateway_status !== 'none') {
    showAlert(
      `Tu pago en Mercado Pago aun se encuentra pendiente de acreditacion. En cuanto se confirme se emitira tu factura automaticamente.`,
      'warning',
      alertTarget
    );
  }
  return verified?.gateway_status || 'pending';
}

const retryRejectedPaymentBtn = document.getElementById('retryRejectedPaymentBtn');
if (retryRejectedPaymentBtn) {
  retryRejectedPaymentBtn.addEventListener('click', () => {
    bootstrap.Modal.getInstance(document.getElementById('orderRejectedModal'))?.hide();
    document.getElementById('openCheckoutModalBtn')?.click();
  });
}

async function pollActiveMpOrder(manualTrigger = false) {
  if (!activeMpOrderId || !getToken() || activeMpVerifyInFlight) return;
  activeMpVerifyInFlight = true;
  const verifyBtn = document.getElementById('verifyMpNowBtn');
  if (manualTrigger && verifyBtn) {
    verifyBtn.disabled = true;
    verifyBtn.innerHTML = '<span class="spinner-border spinner-border-sm me-1"></span> Verificando...';
  }

  try {
    const verifyRes = await apiRequest('/orders/checkout/mercadopago/verify', {
      method: 'POST',
      body: JSON.stringify({ order_id: activeMpOrderId })
    });
    const outcome = await handleVerifiedMpResult(verifyRes.data || {}, {
      silentPending: !manualTrigger,
      alertTarget: manualTrigger ? document.getElementById('checkoutAlert') : null
    });
    if (manualTrigger && outcome === 'pending') {
      const procSub = document.getElementById('processingSubtitle');
      if (procSub) {
        procSub.textContent = 'Aun no recibimos la confirmacion final de Mercado Pago. Completa el pago en la pestana abierta o vuelve a verificar en unos segundos.';
      }
    }
  } catch (error) {
    if (manualTrigger) {
      showAlert(`No se pudo verificar el estado del pago: ${error.message}`, 'danger', document.getElementById('checkoutAlert'));
    }
  } finally {
    activeMpVerifyInFlight = false;
    if (manualTrigger && verifyBtn) {
      verifyBtn.disabled = false;
      verifyBtn.innerHTML = '<i class="bi bi-arrow-repeat me-1"></i> Ya completé el pago · Verificar ahora';
    }
  }
}

function startMpPaymentWaitingUI({ orderId, numeroOrden, checkoutUrl }) {
  stopMpPaymentPolling();
  activeMpOrderId = orderId;

  const overlay = document.getElementById('checkoutProcessingOverlay');
  const procTitle = document.getElementById('processingTitle');
  const procSub = document.getElementById('processingSubtitle');
  const waitingActions = document.getElementById('mpWaitingActions');
  const reopenLink = document.getElementById('reopenMpLink');

  if (reopenLink) reopenLink.href = checkoutUrl;
  if (procTitle) procTitle.textContent = `Esperando confirmación de pago · ${numeroOrden}`;
  if (procSub) {
    procSub.textContent = 'Completa tu pago en la pestaña de Mercado Pago. Verificaremos automáticamente la aprobación para emitir tu factura al instante.';
  }
  if (overlay) overlay.classList.remove('d-none');
  if (waitingActions) waitingActions.classList.remove('d-none');

  activeMpPollTimer = setInterval(() => {
    pollActiveMpOrder(false);
  }, 4000);
}

const verifyMpNowBtn = document.getElementById('verifyMpNowBtn');
if (verifyMpNowBtn) {
  verifyMpNowBtn.addEventListener('click', () => pollActiveMpOrder(true));
}

const cancelMpWaitBtn = document.getElementById('cancelMpWaitBtn');
if (cancelMpWaitBtn) {
  cancelMpWaitBtn.addEventListener('click', () => {
    stopMpPaymentPolling();
    const overlay = document.getElementById('checkoutProcessingOverlay');
    const waitingActions = document.getElementById('mpWaitingActions');
    if (overlay) overlay.classList.add('d-none');
    if (waitingActions) waitingActions.classList.add('d-none');
    const modal = bootstrap.Modal.getInstance(document.getElementById('checkoutModal'));
    if (modal) modal.hide();
  });
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && activeMpOrderId) {
    pollActiveMpOrder(false);
  }
});

document.getElementById('checkoutForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const checkoutAlert = document.getElementById('checkoutAlert');
  checkoutAlert.innerHTML = '';

  if (!getToken()) {
    showAlert('Debes iniciar sesion para confirmar un pedido.', 'warning', checkoutAlert);
    return;
  }

  const needsPhysical = requiresPhysicalShipping();
  const direccion_envio = needsPhysical ? document.getElementById('shippingAddress').value.trim() : 'Entrega digital en plataforma';
  const ciudad = needsPhysical ? document.getElementById('shippingCity').value.trim() : 'Digital';
  const codigo_cupon = appliedCoupon ? appliedCoupon.codigo : null;

  if (needsPhysical && (!direccion_envio || !ciudad)) {
    showAlert('Ingresa la direccion y ciudad de envio para los libros fisicos de tu pedido.', 'warning', checkoutAlert);
    return;
  }

  const overlay = document.getElementById('checkoutProcessingOverlay');
  const waitingActions = document.getElementById('mpWaitingActions');
  const procTitle = document.getElementById('processingTitle');
  const procSub = document.getElementById('processingSubtitle');
  if (waitingActions) waitingActions.classList.add('d-none');
  overlay.classList.remove('d-none');
  procTitle.textContent = 'Conectando con Mercado Pago...';
  procSub.textContent = 'Generando tu orden segura y preparando el portal oficial de pagos...';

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
    localStorage.setItem('pds_pending_mp_order', JSON.stringify({
      order_id: res.data.order_id,
      numero_orden: res.data.numero_orden,
      checkout_url: res.data.checkout_url,
      created_at: Date.now()
    }));

    const isHttps = window.location.protocol === 'https:';
    if (isHttps) {
      procTitle.textContent = 'Redirigiendo a Mercado Pago...';
      procSub.textContent = `Orden ${res.data.numero_orden} registrada. Abriendo pasarela oficial...`;
      window.location.href = res.data.checkout_url;
      return;
    }

    const mpTab = window.open(res.data.checkout_url, '_blank');
    if (mpTab) {
      startMpPaymentWaitingUI({
        orderId: res.data.order_id,
        numeroOrden: res.data.numero_orden,
        checkoutUrl: res.data.checkout_url
      });
    } else {
      procTitle.textContent = 'Redirigiendo a Mercado Pago...';
      procSub.textContent = `Orden ${res.data.numero_orden} registrada. Abriendo pasarela oficial...`;
      window.location.href = res.data.checkout_url;
    }
  } catch (error) {
    overlay.classList.add('d-none');
    showAlert(error.message, 'danger', checkoutAlert);
  }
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
      await handleVerifiedMpResult(verifyRes.data || {}, { silentPending: false });
    } catch (error) {
      showAlert(`No se pudo verificar el estado de tu pago en Mercado Pago: ${error.message}`, 'danger');
    }
    return;
  }

  if (getToken()) {
    const pendingOrder = getPendingMpOrder();
    try {
      const verifyRes = await apiRequest('/orders/checkout/mercadopago/verify', {
        method: 'POST',
        body: JSON.stringify({
          order_id: pendingOrder ? pendingOrder.order_id : null
        })
      });
      await handleVerifiedMpResult(verifyRes.data || {}, { silentPending: true });
    } catch {
      // Verificacion silenciosa en segundo plano al cargar la tienda
    }
  }
}

// --- Biblioteca Digital Visual e Historial ---

let cachedLibraryItems = [];
let activeLibraryFilter = 'ALL';

async function refreshClientLibraryBadge() {
  if (!getToken() || !hasUserPerm('LEER_LIBROS_DIGITALES')) return;
  try {
    const res = await apiRequest('/orders/library/my');
    const items = res.data || [];
    cachedLibraryItems = items;
    const badge = document.getElementById('navbarLibraryBadge');
    if (badge) {
      badge.textContent = items.length;
      badge.classList.toggle('d-none', items.length === 0);
    }
  } catch {
    // Silencioso si no aplica
  }
}

function renderClientLibraryCards() {
  const grid = document.getElementById('clientLibraryGrid');
  const countLabel = document.getElementById('libraryCountLabel');
  if (!grid) return;

  let filtered = cachedLibraryItems;
  if (activeLibraryFilter === 'COMPRA') {
    filtered = cachedLibraryItems.filter((i) => i.tipo_acceso === 'COMPRA');
  } else if (activeLibraryFilter === 'ALQUILER') {
    filtered = cachedLibraryItems.filter((i) => i.tipo_acceso === 'ALQUILER');
  } else if (activeLibraryFilter === 'READING') {
    filtered = cachedLibraryItems.filter((i) => Number(i.progreso_porcentaje) > 0);
  }

  if (countLabel) {
    countLabel.textContent = `${filtered.length} libro(s) en esta vista`;
  }

  if (filtered.length === 0) {
    const emptyMsg = cachedLibraryItems.length === 0
      ? 'Aún no tienes libros digitales adquiridos o alquilados. Explora el catálogo y elige edición Digital para leer al instante.'
      : 'No hay libros en esta categoría con el filtro actual.';
    grid.innerHTML = `
      <div class="col-12">
        <div class="text-center py-5 px-3 rounded border bg-light">
          <i class="bi bi-book display-4 text-muted d-block mb-2"></i>
          <h6 class="fw-bold mb-1" style="color: var(--pds-primary);">Tu estantería digital está lista</h6>
          <p class="small text-muted mb-3">${emptyMsg}</p>
          <button type="button" class="btn btn-pds btn-sm px-4" onclick="closeClientLibrary(false)">
            <i class="bi bi-compass me-1"></i> Explorar catálogo
          </button>
        </div>
      </div>
    `;
    return;
  }

  grid.innerHTML = filtered.map((item) => {
    const pct = Math.min(Math.max(Math.round(Number(item.progreso_porcentaje) || 0), 0), 100);
    const isActive = item.estado_acceso === 'ACTIVO';
    const canOpen = isActive && item.tiene_contenido_digital;
    const typeLabel = item.tipo_acceso === 'COMPRA' ? 'Comprado' : item.tipo_acceso === 'PROPIO' ? 'Obra propia' : 'Alquilado';
    const typeColor = item.tipo_acceso === 'COMPRA' ? 'primary' : item.tipo_acceso === 'PROPIO' ? 'dark' : 'info text-dark';

    const coverHtml = item.portada_url
      ? `<img src="${resolveAssetUrl(item.portada_url)}" alt="${item.titulo}" class="library-cover-img" onerror="this.outerHTML='<div class=\\'d-flex flex-column align-items-center justify-content-center h-100 text-white-50 p-3 text-center\\'><i class=\\'bi bi-journal-bookmark fs-1 mb-2\\'></i><span class=\\'small fw-semibold\\'>${item.titulo}</span></div>'">`
      : `<div class="d-flex flex-column align-items-center justify-content-center h-100 text-white-50 p-3 text-center"><i class="bi bi-journal-bookmark fs-1 mb-2"></i><span class="small fw-semibold text-white">${item.titulo}</span></div>`;

    return `
      <div class="col-12 col-sm-6 col-md-4 col-xl-3">
        <div class="library-book-card h-100 d-flex flex-column">
          <div class="library-cover-box">
            ${coverHtml}
            <div class="library-cover-overlay"></div>
            <span class="badge bg-${typeColor} library-badge-top-left shadow-sm">${typeLabel}</span>
            <span class="badge bg-${isActive ? 'success' : 'secondary'} library-badge-top-right shadow-sm">${isActive ? 'Disponible' : 'Vencido'}</span>
            ${item.tiene_contenido_digital ? `
              <div class="library-progress-chip">
                <div class="d-flex justify-content-between small mb-1" style="font-size: 0.72rem;">
                  <span>Progreso de lectura</span>
                  <strong>${pct}%</strong>
                </div>
                <div class="progress bg-white bg-opacity-25" style="height: 6px;">
                  <div class="progress-bar bg-warning" role="progressbar" style="width: ${pct}%;"></div>
                </div>
              </div>
            ` : ''}
          </div>
          <div class="p-3 d-flex flex-column flex-grow-1">
            <h6 class="fw-bold mb-1" style="color: var(--pds-primary);">${item.titulo}</h6>
            <div class="small text-muted mb-2">${item.autor_nombre || 'Autor en catálogo Danzara'}</div>
            ${item.tipo_acceso === 'COMPRA'
              ? '<div class="small text-success mb-2"><i class="bi bi-infinity me-1"></i><strong>Acceso permanente</strong> · Solo lectura en plataforma</div>'
              : item.fecha_vencimiento
                ? `<div class="small text-muted mb-2"><i class="bi bi-calendar-event text-primary me-1"></i>Alquiler vigente hasta: <strong>${formatDate(item.fecha_vencimiento)}</strong></div>`
                : ''}
            <div class="mt-auto pt-2 border-top">
              ${canOpen
                ? `<a href="visor.html?bookId=${item.libro_id}" class="btn btn-pds btn-sm w-100 fw-semibold">
                    <i class="bi bi-book-half me-1"></i> ${pct > 0 ? 'Continuar lectura' : 'Leer en Visor Seguro'}
                  </a>`
                : `<button type="button" class="btn btn-outline-secondary btn-sm w-100" disabled>
                    <i class="bi bi-lock me-1"></i> ${!isActive ? 'Alquiler vencido' : 'Sin archivo digital'}
                  </button>`
              }
            </div>
          </div>
        </div>
      </div>
    `;
  }).join('');
}

async function loadClientLibrary() {
  const grid = document.getElementById('clientLibraryGrid');
  if (!grid) return;
  grid.innerHTML = '<div class="col-12 text-center text-muted py-5"><div class="spinner-border spinner-border-sm text-primary me-2"></div>Cargando tu biblioteca digital...</div>';

  try {
    const res = await apiRequest('/orders/library/my');
    cachedLibraryItems = res.data || [];
    const badge = document.getElementById('navbarLibraryBadge');
    if (badge) {
      badge.textContent = cachedLibraryItems.length;
      badge.classList.toggle('d-none', cachedLibraryItems.length === 0);
    }
    renderClientLibraryCards();
  } catch (error) {
    grid.innerHTML = `<div class="col-12"><div class="alert alert-danger mb-0">${error.message}</div></div>`;
  }
}

function closeClientLibrary(scrollTop = true) {
  const libSection = document.getElementById('clientLibrarySection');
  const catalogView = document.getElementById('catalogMainView');
  if (!libSection || libSection.classList.contains('d-none')) return;

  libSection.classList.add('d-none');
  if (catalogView) catalogView.classList.remove('d-none');
  if (scrollTop) window.scrollTo({ top: 0, behavior: 'smooth' });
}

function openClientLibraryView() {
  if (!getToken()) {
    new bootstrap.Modal(document.getElementById('authModal')).show();
    return;
  }
  closeProviderPortal(false);
  const catalogView = document.getElementById('catalogMainView');
  const libSection = document.getElementById('clientLibrarySection');
  if (catalogView) catalogView.classList.add('d-none');
  if (libSection) libSection.classList.remove('d-none');
  loadClientLibrary();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

document.getElementById('openLibraryBtn').addEventListener('click', (e) => {
  e.preventDefault();
  openClientLibraryView();
});

const libraryNavBtnEl = document.getElementById('libraryNavBtn');
if (libraryNavBtnEl) {
  libraryNavBtnEl.addEventListener('click', () => {
    const libSection = document.getElementById('clientLibrarySection');
    if (libSection && !libSection.classList.contains('d-none')) {
      closeClientLibrary(true);
    } else {
      openClientLibraryView();
    }
  });
}

const heroLibraryBtnEl = document.getElementById('heroLibraryBtn');
if (heroLibraryBtnEl) {
  heroLibraryBtnEl.addEventListener('click', openClientLibraryView);
}

const closeClientLibraryBtnEl = document.getElementById('closeClientLibraryBtn');
if (closeClientLibraryBtnEl) {
  closeClientLibraryBtnEl.addEventListener('click', () => closeClientLibrary(true));
}

const refreshClientLibraryBtnEl = document.getElementById('refreshClientLibraryBtn');
if (refreshClientLibraryBtnEl) {
  refreshClientLibraryBtnEl.addEventListener('click', loadClientLibrary);
}

document.querySelectorAll('#libraryFilterPills [data-lib-filter]').forEach((btn) => {
  btn.addEventListener('click', () => {
    activeLibraryFilter = btn.dataset.libFilter || 'ALL';
    document.querySelectorAll('#libraryFilterPills [data-lib-filter]').forEach((b) => {
      b.classList.toggle('active', b === btn);
    });
    renderClientLibraryCards();
  });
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
            <td><span class="badge bg-${o.estado === 'PAGADO' || o.estado === 'ENTREGADO' ? 'success' : o.estado === 'CANCELADO' ? 'danger' : 'warning text-dark'}">${o.estado}</span></td>
            <td>${o.metodo_pago || '-'}</td>
            <td>${formatCurrency(o.total)}</td>
            <td>
              <div class="d-flex flex-wrap gap-1">
                ${o.estado === 'PENDIENTE' && o.metodo_pago === 'MERCADOPAGO'
                  ? `<button type="button" class="btn btn-sm btn-success" onclick="verifyPendingOrderFromHistory('${o.id}', this)" title="Verificar pago en Mercado Pago">
                      <i class="bi bi-arrow-repeat"></i> Verificar pago
                    </button>`
                  : `<a href="factura.html?orderId=${o.id}" target="_blank" class="btn btn-sm btn-outline-primary" title="Ver factura">
                      <i class="bi bi-receipt"></i> ${o.numero_factura || 'Ver'}
                    </a>`
                }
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

async function verifyPendingOrderFromHistory(orderId, btnEl) {
  if (btnEl) {
    btnEl.disabled = true;
    btnEl.innerHTML = '<span class="spinner-border spinner-border-sm"></span>';
  }
  try {
    const verifyRes = await apiRequest('/orders/checkout/mercadopago/verify', {
      method: 'POST',
      body: JSON.stringify({ order_id: orderId })
    });
    const outcome = await handleVerifiedMpResult(verifyRes.data || {}, { silentPending: false });
    if (outcome === 'approved' || outcome === 'rejected') {
      const accountModal = bootstrap.Modal.getInstance(document.getElementById('accountModal'));
      if (accountModal) accountModal.hide();
    } else if (btnEl) {
      btnEl.disabled = false;
      btnEl.innerHTML = '<i class="bi bi-arrow-repeat"></i> Verificar pago';
    }
  } catch (error) {
    showAlert(`No se pudo verificar el pedido: ${error.message}`, 'danger');
    if (btnEl) {
      btnEl.disabled = false;
      btnEl.innerHTML = '<i class="bi bi-arrow-repeat"></i> Verificar pago';
    }
  }
}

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
  if (!hasUserPerm('PROVEEDOR_TRAZABILIDAD_VER')) {
    showAlert('No tienes el permiso de trazabilidad asignado.', 'warning', document.getElementById('pubAlert'));
    return;
  }
  const select = document.getElementById('traceBookSelect');
  if (select) select.value = bookId;
  switchProviderSection('pubTabTrace');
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

    renderProviderPercentageAgreement(proveedor);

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

function updateProposalSplitPreview() {
  const input = document.getElementById('proposalPercentageInput');
  const preview = document.getElementById('proposalSplitPreview');
  if (!input || !preview) return;
  const val = Number(input.value);
  if (!input.value || Number.isNaN(val) || val < 1 || val > 95) {
    preview.textContent = 'Ingresa un porcentaje entre 1% y 95%. El nuevo valor solo aplicara a futuras ventas cuando sea aceptado por la administracion.';
    return;
  }
  const comm = Math.round((100 - val) * 100) / 100;
  preview.innerHTML = `Si la administracion aprueba esta propuesta: <strong>${val}% para ti</strong> y <strong>${comm}% de comision para Danzara</strong>.`;
}

function renderProviderPercentageAgreement(proveedor) {
  const acceptedBadge = document.getElementById('providerAcceptedPctBadge');
  const commBadge = document.getElementById('providerCommissionPctLabel');
  const statusBox = document.getElementById('providerPercentageStatusBox');
  const propInput = document.getElementById('proposalPercentageInput');
  const reasonInput = document.getElementById('proposalReasonInput');
  const submitBtn = document.getElementById('proposalSubmitBtn');
  if (!statusBox) return;

  const accepted = Number(proveedor.porcentaje_participacion ?? 80);
  const commission = Math.round((100 - accepted) * 100) / 100;
  const proposed = proveedor.porcentaje_propuesto !== null && proveedor.porcentaje_propuesto !== undefined
    ? Number(proveedor.porcentaje_propuesto)
    : null;
  const status = proveedor.estado_propuesta_porcentaje || 'SIN_PROPUESTA';

  if (acceptedBadge) acceptedBadge.textContent = `Vigente aceptado: ${accepted}%`;
  if (commBadge) commBadge.textContent = `Comision libreria: ${commission}%`;

  if (status === 'PENDIENTE' && proposed !== null) {
    const propComm = Math.round((100 - proposed) * 100) / 100;
    statusBox.innerHTML = `
      <div class="alert alert-warning py-2 px-3 mb-0">
        <div class="fw-semibold"><i class="bi bi-hourglass-split"></i> Propuesta pendiente de revision: <strong>${proposed}% proveedor</strong> / ${propComm}% libreria</div>
        <div class="text-muted mt-1" style="font-size: 0.78rem;">
          ${proveedor.motivo_propuesta ? `Tu motivo: "${proveedor.motivo_propuesta}". ` : ''}
          Mientras la administracion responde, tus ventas y alquileres continuan liquidandose con tu porcentaje vigente aceptado (<strong>${accepted}%</strong>).
        </div>
      </div>
    `;
    if (propInput) propInput.value = proposed;
    if (reasonInput) reasonInput.value = proveedor.motivo_propuesta || '';
    if (submitBtn) submitBtn.innerHTML = '<i class="bi bi-arrow-repeat"></i> Actualizar Propuesta';
  } else if (status === 'APROBADA') {
    statusBox.innerHTML = `
      <div class="alert alert-success py-2 px-3 mb-0">
        <div class="fw-semibold"><i class="bi bi-check-circle-fill"></i> Acuerdo aprobado por la administracion · Porcentaje aceptado vigente: <strong>${accepted}%</strong></div>
        ${proveedor.observacion_admin_porcentaje
          ? `<div class="mt-1" style="font-size: 0.78rem;">Observacion administrativa: "${proveedor.observacion_admin_porcentaje}"</div>`
          : ''}
      </div>
    `;
    if (propInput) propInput.value = '';
    if (reasonInput) reasonInput.value = '';
    if (submitBtn) submitBtn.innerHTML = '<i class="bi bi-send"></i> Enviar Nueva Propuesta';
  } else if (status === 'RECHAZADA') {
    statusBox.innerHTML = `
      <div class="alert alert-danger py-2 px-3 mb-0">
        <div class="fw-semibold"><i class="bi bi-x-circle-fill"></i> Tu ultima propuesta (${proposed !== null ? `${proposed}%` : '-'}) fue rechazada · Se mantiene vigente <strong>${accepted}%</strong></div>
        ${proveedor.observacion_admin_porcentaje
          ? `<div class="mt-1" style="font-size: 0.78rem;">Motivo del administrador: "${proveedor.observacion_admin_porcentaje}"</div>`
          : ''}
      </div>
    `;
    if (propInput) propInput.value = '';
    if (reasonInput) reasonInput.value = '';
    if (submitBtn) submitBtn.innerHTML = '<i class="bi bi-send"></i> Enviar Nueva Propuesta';
  } else {
    statusBox.innerHTML = `
      <div class="text-muted" style="font-size: 0.8rem;">
        Actualmente recibes el <strong>${accepted}%</strong> de cada venta o alquiler neto y la libreria retiene el <strong>${commission}%</strong>. Puedes proponer un ajuste de porcentaje para revision del administrador.
      </div>
    `;
    if (propInput) propInput.value = '';
    if (reasonInput) reasonInput.value = '';
    if (submitBtn) submitBtn.innerHTML = '<i class="bi bi-send"></i> Enviar Propuesta';
  }

  updateProposalSplitPreview();
}

async function refreshProviderOrdersBadge() {
  if (!getToken() || !hasUserPerm('PROVEEDOR_PEDIDOS_GESTIONAR')) return;
  try {
    const res = await apiRequest('/orders/provider/my');
    const pending = Number(res.data?.resumen?.pendientes_gestion) || 0;
    const navBadge = document.getElementById('navProviderOrdersBadge');
    const navbarBadge = document.getElementById('navbarProviderBadge');
    const tabBadge = document.getElementById('providerOrdersTabBadge');
    [navBadge, navbarBadge, tabBadge].forEach((el) => {
      if (!el) return;
      el.textContent = pending;
      el.classList.toggle('d-none', pending === 0);
    });
  } catch {
    // Silencioso si no aplica
  }
}

async function loadProviderOrders() {
  const kpiEl = document.getElementById('providerOrdersKpis');
  const container = document.getElementById('providerOrdersContainer');
  if (!kpiEl || !container) return;

  const estadoFilter = document.getElementById('providerOrdersFilter')?.value || '';
  container.innerHTML = '<div class="text-center text-muted py-3 small">Cargando pedidos recibidos...</div>';

  try {
    const query = estadoFilter ? `?estado=${encodeURIComponent(estadoFilter)}` : '';
    const res = await apiRequest(`/orders/provider/my${query}`);
    const { resumen, pedidos } = res.data || { resumen: {}, pedidos: [] };

    const navBadge = document.getElementById('navProviderOrdersBadge');
    const navbarBadge = document.getElementById('navbarProviderBadge');
    const tabBadge = document.getElementById('providerOrdersTabBadge');
    const pendingCount = Number(resumen.pendientes_gestion) || 0;
    [navBadge, navbarBadge, tabBadge].forEach((el) => {
      if (!el) return;
      el.textContent = pendingCount;
      el.classList.toggle('d-none', pendingCount === 0);
    });

    kpiEl.innerHTML = `
      <div class="col-6 col-md-3">
        <div class="p-2 rounded border bg-warning-subtle h-100">
          <div class="small text-muted">Pagados (Por preparar)</div>
          <div class="fs-5 fw-bold text-dark">${resumen.por_preparar || 0}</div>
        </div>
      </div>
      <div class="col-6 col-md-3">
        <div class="p-2 rounded border bg-info-subtle h-100">
          <div class="small text-muted">En preparación</div>
          <div class="fs-5 fw-bold text-primary">${resumen.en_preparacion || 0}</div>
        </div>
      </div>
      <div class="col-6 col-md-3">
        <div class="p-2 rounded border bg-primary-subtle h-100">
          <div class="small text-muted">Enviados</div>
          <div class="fs-5 fw-bold text-primary">${resumen.enviados || 0}</div>
        </div>
      </div>
      <div class="col-6 col-md-3">
        <div class="p-2 rounded border bg-success-subtle h-100">
          <div class="small text-muted">Entregados</div>
          <div class="fs-5 fw-bold text-success">${resumen.entregados || 0}</div>
        </div>
      </div>
    `;

    if (!pedidos || pedidos.length === 0) {
      container.innerHTML = '<div class="alert alert-light border text-center small text-muted mb-0">No tienes pedidos recibidos con el filtro seleccionado. Cuando un cliente compre o alquile uno de tus libros aparecerá aquí para su seguimiento y despacho.</div>';
      return;
    }

    container.innerHTML = pedidos.map((o) => {
      const canAdvance = ['PAGADO', 'EN_PREPARACION', 'ENVIADO'].includes(o.estado);
      const nextDefault = o.estado === 'PAGADO' ? 'EN_PREPARACION' : o.estado === 'EN_PREPARACION' ? 'ENVIADO' : 'ENTREGADO';
      const badgeColor = o.estado === 'ENTREGADO' ? 'success' : o.estado === 'PAGADO' ? 'warning text-dark' : 'primary';

      const itemsList = (o.items || []).map((it) => `
        <div class="d-flex justify-content-between align-items-center py-1 border-bottom small">
          <span><strong>${it.titulo}</strong> &middot; ${it.tipo_operacion} ${formatChosenBadgeHtml(it.formato_elegido)} &middot; Cant: ${it.cantidad}</span>
          <strong class="text-nowrap">${formatCurrency(it.subtotal)}</strong>
        </div>
      `).join('');

      const lastHistory = (o.historial_estados || []).slice(-3).map((h) => `
        <div class="text-muted" style="font-size: 0.74rem;">
          <i class="bi bi-dot"></i> <strong>${h.estado_nuevo}</strong> (${formatDate(h.creado_en)}): ${h.comentario || 'Actualización'}
        </div>
      `).join('');

      return `
        <div class="card border shadow-sm mb-3">
          <div class="card-body p-3">
            <div class="d-flex flex-wrap justify-content-between align-items-center gap-2 pb-2 mb-2 border-bottom">
              <div>
                <span class="fw-bold" style="color: var(--pds-primary);">${o.numero_orden}</span>
                <span class="badge bg-${badgeColor} ms-2">${o.estado}</span>
                ${o.tiene_fisicos
                  ? '<span class="badge bg-warning-subtle text-dark border ms-1"><i class="bi bi-truck"></i> Requiere despacho físico</span>'
                  : '<span class="badge bg-primary-subtle text-primary border ms-1"><i class="bi bi-cloud-check"></i> Entrega digital</span>'}
              </div>
              <small class="text-muted">${formatDate(o.creado_en)}</small>
            </div>

            <div class="row g-3 small mb-2">
              <div class="col-md-5">
                <div class="fw-semibold text-muted mb-1">${o.tiene_fisicos ? 'Datos logísticos de envío' : 'Entrega digital (datos protegidos)'}</div>
                <div><strong>Cliente:</strong> ${o.cliente}</div>
                ${o.tiene_fisicos && o.cliente_telefono ? `<div><strong>Tel. entrega:</strong> ${o.cliente_telefono}</div>` : ''}
                <div><strong>Dirección:</strong> ${o.direccion_envio || 'Entrega digital en plataforma'}${o.ciudad ? ` - ${o.ciudad}` : ''}</div>
              </div>
              <div class="col-md-7">
                <div class="fw-semibold text-muted mb-1">Tus libros en esta orden</div>
                ${itemsList}
              </div>
            </div>

            ${lastHistory ? `<div class="bg-light rounded p-2 mb-2">${lastHistory}</div>` : ''}

            ${canAdvance ? `
              <div class="row g-2 align-items-end pt-2 border-top">
                <div class="col-sm-3">
                  <label class="form-label mb-1 small fw-semibold">Nuevo estado</label>
                  <select class="form-select form-select-sm" id="provOrderState_${o.id}">
                    ${o.estado === 'PAGADO' ? `<option value="EN_PREPARACION" ${nextDefault === 'EN_PREPARACION' ? 'selected' : ''}>En preparación</option>` : ''}
                    ${['PAGADO', 'EN_PREPARACION'].includes(o.estado) ? `<option value="ENVIADO" ${nextDefault === 'ENVIADO' ? 'selected' : ''}>Enviado</option>` : ''}
                    <option value="ENTREGADO" ${nextDefault === 'ENTREGADO' ? 'selected' : ''}>Entregado</option>
                  </select>
                </div>
                <div class="col-sm-6">
                  <label class="form-label mb-1 small fw-semibold">Nota / Número de guía (visible al cliente)</label>
                  <input type="text" class="form-control form-control-sm" id="provOrderNote_${o.id}" placeholder="Ej. Empacado en bodega / Guía Servientrega #123456">
                </div>
                <div class="col-sm-3">
                  <button type="button" class="btn btn-pds btn-sm w-100" onclick="updateProviderOrderStatusUI('${o.id}', this)">
                    <i class="bi bi-check2-circle"></i> Actualizar trazabilidad
                  </button>
                </div>
              </div>
            ` : `
              <div class="small text-muted pt-1">
                ${o.estado === 'ENTREGADO'
                  ? '<i class="bi bi-check-circle-fill text-success"></i> Pedido completado y entregado al cliente.'
                  : '<i class="bi bi-hourglass-split text-warning"></i> Esperando confirmación de pago del cliente.'}
              </div>
            `}
          </div>
        </div>
      `;
    }).join('');
  } catch (error) {
    container.innerHTML = `<div class="alert alert-danger small mb-0">${error.message}</div>`;
  }
}

async function updateProviderOrderStatusUI(orderId, btnEl) {
  const estado = document.getElementById(`provOrderState_${orderId}`)?.value;
  const comentario = document.getElementById(`provOrderNote_${orderId}`)?.value?.trim() || '';
  const pubAlert = document.getElementById('pubAlert');

  if (btnEl) {
    btnEl.disabled = true;
    btnEl.innerHTML = '<span class="spinner-border spinner-border-sm"></span> Guardando...';
  }
  try {
    await apiRequest(`/orders/provider/${orderId}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ estado, comentario })
    });
    showAlert(`Pedido actualizado a ${estado}. El cliente ya puede ver este avance en su seguimiento.`, 'success', pubAlert);
    await loadProviderOrders();
  } catch (error) {
    showAlert(error.message, 'danger', pubAlert);
    if (btnEl) {
      btnEl.disabled = false;
      btnEl.innerHTML = '<i class="bi bi-check2-circle"></i> Actualizar trazabilidad';
    }
  }
}

function switchProviderSection(sectionId) {
  const target = document.getElementById(sectionId);
  if (!target) return;

  document.querySelectorAll('#providerPortalSection .provider-section').forEach((sec) => {
    sec.classList.add('d-none');
  });
  target.classList.remove('d-none');

  document.querySelectorAll('#providerSidebarNav button.admin-nav-btn').forEach((btn) => {
    const isActive = btn.dataset.section === sectionId;
    btn.classList.toggle('active', isActive);
    if (isActive && btn.dataset.label) {
      const titleEl = document.getElementById('providerSectionTitle');
      if (titleEl) titleEl.textContent = btn.dataset.label;
    }
  });

  if (sectionId === 'pubTabCatalog' && hasUserPerm('PUBLICAR_LIBROS_PROPIOS')) loadMyPublications();
  if (sectionId === 'pubTabOrders' && hasUserPerm('PROVEEDOR_PEDIDOS_GESTIONAR')) loadProviderOrders();
  if (sectionId === 'pubTabEarnings' && hasUserPerm('PROVEEDOR_GANANCIAS_VER')) loadMySupplierDashboard();
  if (sectionId === 'pubTabCoupons' && hasUserPerm('CUPONES_PROVEEDOR_GESTIONAR')) loadProviderCoupons();
}

function applyProviderSidebarPermissions() {
  const nav = document.getElementById('providerSidebarNav');
  if (!nav) return null;

  let firstVisibleSection = null;
  const visibleGroups = new Set();

  nav.querySelectorAll('.admin-nav-btn').forEach((item) => {
    const reqs = (item.dataset.perm || '').split(',').filter(Boolean);
    const allowed = reqs.length === 0 || reqs.some((p) => hasUserPerm(p));
    item.classList.toggle('d-none', !allowed);
    if (allowed) {
      if (item.dataset.group) visibleGroups.add(item.dataset.group);
      if (!firstVisibleSection && item.dataset.section) {
        firstVisibleSection = item.dataset.section;
      }
    }
  });

  nav.querySelectorAll('.admin-sidebar-group').forEach((grp) => {
    grp.classList.toggle('d-none', !visibleGroups.has(grp.dataset.group));
  });

  return firstVisibleSection;
}

async function loadProviderCoupons() {
  const tbody = document.getElementById('providerCouponsTable');
  if (!tbody || !hasUserPerm('CUPONES_PROVEEDOR_GESTIONAR')) return;
  tbody.innerHTML = '<tr><td colspan="6" class="text-center text-muted py-3">Cargando cupones...</td></tr>';
  try {
    const res = await apiRequest('/coupons/provider/my');
    const list = res.data || [];
    if (list.length === 0) {
      tbody.innerHTML = '<tr><td colspan="6" class="text-center text-muted py-3">Aun no has creado cupones promocionales para tus libros.</td></tr>';
      return;
    }
    tbody.innerHTML = list.map((c) => `
      <tr>
        <td>
          <strong>${c.codigo}</strong>
          ${c.descripcion ? `<br><small class="text-muted">${c.descripcion}</small>` : ''}
          ${c.fecha_expiracion ? `<br><small class="text-muted">Vence: ${formatDate(c.fecha_expiracion)}</small>` : ''}
        </td>
        <td>${c.tipo === 'PORCENTAJE' ? `${Number(c.valor)}%` : formatCurrency(c.valor)}</td>
        <td>${formatCurrency(c.monto_minimo)}</td>
        <td>${c.usos_actuales} / ${c.usos_maximos || '∞'}</td>
        <td><span class="badge bg-${c.activo ? 'success' : 'secondary'}">${c.activo ? 'ACTIVO' : 'INACTIVO'}</span></td>
        <td>
          <div class="d-flex gap-1">
            <button type="button" class="btn btn-sm btn-outline-${c.activo ? 'warning' : 'success'}" onclick="toggleProviderCouponStatus(${c.id}, ${c.activo ? 0 : 1})" title="${c.activo ? 'Desactivar' : 'Activar'}">
              <i class="bi bi-${c.activo ? 'pause-circle' : 'play-circle'}"></i>
            </button>
            <button type="button" class="btn btn-sm btn-outline-danger" onclick="deleteProviderCoupon(${c.id})" title="Eliminar">
              <i class="bi bi-trash"></i>
            </button>
          </div>
        </td>
      </tr>
    `).join('');
  } catch (error) {
    tbody.innerHTML = `<tr><td colspan="6" class="text-center text-danger py-3">${error.message}</td></tr>`;
  }
}

async function toggleProviderCouponStatus(id, nextActive) {
  const pubAlert = document.getElementById('pubAlert');
  try {
    await apiRequest(`/coupons/provider/my/${id}`, {
      method: 'PUT',
      body: JSON.stringify({ activo: nextActive })
    });
    showAlert(`Cupon ${nextActive ? 'activado' : 'desactivado'} correctamente.`, 'success', pubAlert);
    await loadProviderCoupons();
  } catch (error) {
    showAlert(error.message, 'danger', pubAlert);
  }
}

async function deleteProviderCoupon(id) {
  const pubAlert = document.getElementById('pubAlert');
  try {
    await apiRequest(`/coupons/provider/my/${id}`, { method: 'DELETE' });
    showAlert('Cupon eliminado correctamente.', 'success', pubAlert);
    await loadProviderCoupons();
  } catch (error) {
    showAlert(error.message, 'danger', pubAlert);
  }
}

function closeProviderPortal(reloadCatalog = true) {
  const catalogView = document.getElementById('catalogMainView');
  const portalSection = document.getElementById('providerPortalSection');
  document.body.classList.remove('provider-portal-mode');
  if (!portalSection || portalSection.classList.contains('d-none')) return;

  portalSection.classList.add('d-none');
  if (catalogView) catalogView.classList.remove('d-none');
  window.scrollTo({ top: 0, behavior: 'smooth' });
  if (reloadCatalog) {
    loadBooks();
  }
}

function openMyPublicationsModal() {
  closeClientLibrary(false);
  document.getElementById('pubAlert').innerHTML = '';
  resetPublicationForm();

  const stored = getStoredUser();
  const provBadge = document.getElementById('providerUserBadge');
  if (provBadge && stored) {
    provBadge.textContent = `${(stored.nombre || 'Proveedor').toUpperCase()} · ${stored.rol || 'PROVEEDOR'}`;
  }

  const firstVisible = applyProviderSidebarPermissions();
  const catalogView = document.getElementById('catalogMainView');
  const portalSection = document.getElementById('providerPortalSection');
  document.body.classList.add('provider-portal-mode');
  if (catalogView) catalogView.classList.add('d-none');
  if (portalSection) portalSection.classList.remove('d-none');

  if (firstVisible) {
    switchProviderSection(firstVisible);
  }

  if (hasUserPerm('PUBLICAR_LIBROS_PROPIOS') || hasUserPerm('PROVEEDOR_TRAZABILIDAD_VER')) loadMyPublications();
  if (hasUserPerm('PROVEEDOR_PEDIDOS_GESTIONAR')) loadProviderOrders();
  if (hasUserPerm('PROVEEDOR_GANANCIAS_VER')) loadMySupplierDashboard();
  if (hasUserPerm('CUPONES_PROVEEDOR_GESTIONAR')) loadProviderCoupons();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

document.querySelectorAll('#providerSidebarNav button.admin-nav-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    if (btn.dataset.section) {
      switchProviderSection(btn.dataset.section);
    }
  });
});

const providerSidebarToggleBtn = document.getElementById('providerSidebarToggleBtn');
if (providerSidebarToggleBtn) {
  providerSidebarToggleBtn.addEventListener('click', () => {
    document.getElementById('providerSidebar')?.classList.toggle('collapsed');
  });
}

const closeProviderPortalSidebarBtn = document.getElementById('closeProviderPortalSidebarBtn');
if (closeProviderPortalSidebarBtn) {
  closeProviderPortalSidebarBtn.addEventListener('click', () => closeProviderPortal(true));
}

const providerTopProfileBtn = document.getElementById('providerTopProfileBtn');
if (providerTopProfileBtn) {
  providerTopProfileBtn.addEventListener('click', () => {
    document.getElementById('openProfileBtn')?.click();
  });
}

const providerTopLogoutBtn = document.getElementById('providerTopLogoutBtn');
if (providerTopLogoutBtn) {
  providerTopLogoutBtn.addEventListener('click', () => {
    document.getElementById('logoutBtn')?.click();
  });
}

const providerCouponForm = document.getElementById('providerCouponForm');
if (providerCouponForm) {
  providerCouponForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const pubAlert = document.getElementById('pubAlert');
    const expVal = document.getElementById('provCouponExp')?.value;
    try {
      await apiRequest('/coupons/provider/my', {
        method: 'POST',
        body: JSON.stringify({
          codigo: document.getElementById('provCouponCode').value.trim().toUpperCase(),
          tipo: document.getElementById('provCouponTipo').value,
          valor: Number(document.getElementById('provCouponValor').value),
          monto_minimo: Number(document.getElementById('provCouponMin').value) || 0,
          usos_maximos: document.getElementById('provCouponMaxUses').value ? Number(document.getElementById('provCouponMaxUses').value) : null,
          usos_por_usuario: document.getElementById('provCouponPerUser').value ? Number(document.getElementById('provCouponPerUser').value) : 1,
          fecha_expiracion: expVal ? `${expVal} 23:59:59` : null,
          descripcion: document.getElementById('provCouponDesc').value.trim() || null
        })
      });
      providerCouponForm.reset();
      document.getElementById('provCouponMin').value = 0;
      document.getElementById('provCouponPerUser').value = 1;
      showAlert('Cupon promocional creado correctamente para tus libros.', 'success', pubAlert);
      await loadProviderCoupons();
    } catch (error) {
      showAlert(error.message, 'danger', pubAlert);
    }
  });
}

const providerPortalNavBtnEl = document.getElementById('providerPortalNavBtn');
if (providerPortalNavBtnEl) {
  providerPortalNavBtnEl.addEventListener('click', () => {
    const portalSection = document.getElementById('providerPortalSection');
    if (portalSection && !portalSection.classList.contains('d-none')) {
      closeProviderPortal(true);
    } else {
      openMyPublicationsModal();
    }
  });
}

const closeProviderPortalBtn = document.getElementById('closeProviderPortalBtn');
if (closeProviderPortalBtn) {
  closeProviderPortalBtn.addEventListener('click', () => closeProviderPortal(true));
}

const searchFormEl = document.getElementById('searchForm');
if (searchFormEl) {
  searchFormEl.addEventListener('submit', () => {
    closeProviderPortal(false);
    closeClientLibrary(false);
  });
}

const providerOrdersFilter = document.getElementById('providerOrdersFilter');
if (providerOrdersFilter) {
  providerOrdersFilter.addEventListener('change', loadProviderOrders);
}
const refreshProviderOrdersBtn = document.getElementById('refreshProviderOrdersBtn');
if (refreshProviderOrdersBtn) {
  refreshProviderOrdersBtn.addEventListener('click', loadProviderOrders);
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

const proposalPctInputEl = document.getElementById('proposalPercentageInput');
if (proposalPctInputEl) {
  proposalPctInputEl.addEventListener('input', updateProposalSplitPreview);
}

const percentageProposalForm = document.getElementById('percentageProposalForm');
if (percentageProposalForm) {
  percentageProposalForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const pubAlert = document.getElementById('pubAlert');
    const pctVal = Number(document.getElementById('proposalPercentageInput')?.value);
    const motivo = document.getElementById('proposalReasonInput')?.value.trim() || '';
    try {
      const res = await apiRequest('/royalties/my/percentage-proposal', {
        method: 'POST',
        body: JSON.stringify({
          porcentaje_propuesto: pctVal,
          motivo_propuesta: motivo
        })
      });
      showAlert(res.message || 'Propuesta enviada a revision administrativa.', 'success', pubAlert);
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
