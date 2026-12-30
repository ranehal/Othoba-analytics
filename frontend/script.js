// GroceryGOD Core Engine - SteamDB-Style Unified Market Intelligence
let allProducts = [];
let metadata = {};
let godDB = null; // persistent DuckDB connection for on-demand queries
const ASSET_VERSION = window.GOD_ASSET_VERSION || '20260814';
let favorites = JSON.parse(localStorage.getItem('god_favorites') || '[]');
let selectedForComparison = JSON.parse(localStorage.getItem('god_comparison') || '[]');
let customGroups = JSON.parse(localStorage.getItem('god_custom_groups') || '{}');
let shoppingLists = JSON.parse(localStorage.getItem('god_shopping_lists') || '{}');
let targetPriceAlerts = JSON.parse(localStorage.getItem('god_target_alerts') || '{}');

let detailChart = null;
let compareChart = null;
let currentDetailProductIndex = -1;
let currentFilteredProducts = [];

let searchQuery = '';
let sortOption = 'discount_desc';
let activeIntelFilter = 'all';
let compareModeActive = false;
let showFavoritesOnly = false;
let showNewOnly = false;
let maxPriceFilter = 10000;
let activeTimeframeRange = 'all';
let activeShopFilters = new Set(['othoba']);
let activeCategories = new Set();
let activeParentCategories = new Set();
window.loadedStores = new Set(['othoba']);

let greatDealThreshold = 0.85;
let goodBuyThreshold = 0.95;
let newDaysThreshold = parseInt(localStorage.getItem('god_new_days') || '7');
let customOverrides = JSON.parse(localStorage.getItem('god_custom_overrides') || '{}');
let priceChangeDays = 7;
let priceChangeMode = 'pct';
let todayStr = dhakaTodayStr();

const STORE_CONFIG = {
    othoba: { color: '#ff9f0a', name: 'Othoba' }
};

function toDhaka(date) {
    if (!date) date = new Date();
    return new Date(date.toLocaleString('en-US', { timeZone: 'Asia/Dhaka' }));
}

function dhakaTodayStr() {
    const d = toDhaka();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const noPhoto = p => !p.image && Boolean(window.GodKit) && GodKit.hidden(''); // light_export.py already dropped the stand-in pictures
const thumb = p => esc(p.image || (window.GodKit ? GodKit.tile(p.name) : NO_PHOTO));

function fmt(num) {
    if (num === null || num === undefined) return '0';
    return Number.isInteger(num) ? num.toString() : num.toFixed(1).replace(/\.0$/, '');
}

function formatChartDates(dates) {
    if (!dates.length) return dates;
    const years = new Set(dates.map(d => d.slice(0, 4)));
    const months = new Set(dates.map(d => d.slice(0, 7)));
    if (years.size === 1 && months.size === 1) return dates.map(d => d.slice(8, 10));
    if (months.size <= 3 && years.size === 1) return dates.map(d => { const dd = d.slice(8, 10); return dd === '01' ? d.slice(5) : dd; });
    if (years.size === 1) return dates.map(d => d.slice(5));
    return dates.map(d => d.slice(2));
}

/** Only recorded prices. A product without history gets its current price as one point, never invented older ones. */
function ensureProductHistory(p) {
    if (p.history && p.history.length) return p.history;
    const price = p.current_price || 0, norm = p.normalized_price || price;
    p.history = price > 0 ? [{ date: p.last_seen || todayStr || dhakaTodayStr(), price, normalized_price: norm }] : [];
    p.hist_count = p.history.length;
    p.minPrice = p.maxPrice = p.avgPrice = norm;
    p.hasPriceHistory = false;
    return p.history;
}

/** All-time low: at the lowest recorded price AND the price was once at least 3% and 1 taka higher.
    A price that never changed always equals its own minimum; that is not a low. */
function isRealLow(p) {
    return p.in_stock !== false && p.normalized_price > 0 && p.hist_count >= 2 && p.maxPrice >= p.minPrice * 1.03
        && p.maxPrice - p.minPrice >= 1 && p.normalized_price <= p.minPrice * 1.005;
}

document.addEventListener('DOMContentLoaded', async () => {
    let failed = false;
    try {
        document.title = "Othoba Analytics: every price, every day";
        showLoading(true, 'Loading Othoba catalog telemetry...');

        await loadProducts();
        renderSidebar();
        renderProducts();
        setupEventListeners();
        updateStoreStats();
        updateStatsBar();
        updateAlertsBadge();
    } catch (err) {
        console.error(err); failed = true;
        const el = document.getElementById('loading-text');
        if (el) el.textContent = 'The products could not be loaded (' + err.message + '). Check your connection and reload the page.';
    } finally {
        if (!failed) showLoading(false);
    }
});

/** The scrapers store -1 as the price of an item that is out of stock. */
const priced = p => p.current_price > 0;
const NO_PHOTO = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200"><rect width="200" height="200" fill="#f7f3e8"/><g fill="#161a4a" opacity=".22"><path d="M100 40l24 24-24 24-24-24zM100 112l24 24-24 24-24-24zM64 76l24 24-24 24-24-24zM136 76l24 24-24 24-24-24z"/></g></svg>');

/* light/ holds one column per field (light_export.py writes it), already in the default order: with photo, in stock, cheapest first. */
const PHOTOS = 'https://s3-ap-southeast-1.amazonaws.com/images.othoba.com/'; // the same pictures as images.othoba.com, which refuses other websites
let META = null, dayText = [];
const light = async f => { const r = await fetch('light/' + f); if (!r.ok) throw new Error(f + ': ' + r.status); return r.json(); };
const dayOf = n => n < 0 ? '' : dayText[n] || (dayText[n] = new Date(Date.parse(META.base) + n * 864e5).toISOString().slice(0, 10));
const rest = () => new Promise(r => setTimeout(r));

/** Turns one file into products, in slices, so the page keeps answering while it works. */
async function addFile(d) {
    const newFrom = Date.parse(todayStr) - newDaysThreshold * 864e5, starred = new Set(favorites), recent = Math.round((Date.parse(todayStr) - Date.parse(META.base)) / 864e5) - 14;
    let t = performance.now();
    for (let i = 0; i < d.id.length; i++) {
        if (i % 500 === 0 && performance.now() - t > 12) { await rest(); t = performance.now(); }
        const id = 'ot_' + d.id[i], [category, parent] = META.categories[d.c[i]], price = d.p[i], first = dayOf(d.f[i]);
        const p = {
            id, name: d.n[i], store: 'othoba', category, category_parent: parent, category_path: parent ? parent + ' > ' + category : category,
            unit_type: 'piece', current_price: price, normalized_price: price, old_price: d.o[i],
            discount_text: d.o[i] > price && price > 0 ? Math.round((1 - price / d.o[i]) * 100) + '% OFF' : '', rating: d.r[i] || null, sold: d.s[i],
            image: d.i[i] && !d.i[i].startsWith('http') ? PHOTOS + d.i[i] : d.i[i], url: 'https://othoba.com/search?q=' + encodeURIComponent(d.n[i]),
            first_seen: first, last_seen: dayOf(d.l[i]), in_stock: price > 0, is_out_of_stock: price <= 0,
            hist_count: d.k[i], minPrice: d.lo[i], maxPrice: d.hi[i], avgPrice: d.av[i], prevPrice: d.pv[i], changed: dayOf(d.ch[i]),
            isFavorite: starred.has(id), isNew: Date.parse(first) >= newFrom,
            listed: price > 0 && d.l[i] >= recent
        };
        allProducts.push(customOverrides[id] ? Object.assign(p, customOverrides[id]) : p);
    }
}

/** Paints after the first small file; the others follow one by one. */
async function loadProducts() {
    META = await light('meta.json');
    todayStr = META.generated;
    await addFile(await light(META.files[0]));
    (async () => {
        for (const f of META.files.slice(1)) {
            await addFile(await light(f));
            updateStatsBar(); updateStoreStats();
            if (searchQuery || activeCategories.size || activeIntelFilter !== 'all' || sortOption !== 'discount_desc') renderProducts(true); // the default view already has its first items
        }
        renderSidebar(); renderProducts(true);
        window.othobaReady = true; // god-kit.js starts here
    })().catch(e => { console.error('later files failed:', e); document.getElementById('total-items').title = 'Some products could not be loaded. Reload the page to try again.'; });
}

const historyFiles = {};
/** [[day, price], ...] of one product; -1 is out of stock. Products whose price never changed are not in the files. */
window.othobaHistory = async id => {
    const p = allProducts.find(x => x.id === id), n = id.slice(3), shard = /^\d+$/.test(n) ? Number(n) % META.hist_files : 0;
    const file = await (historyFiles[shard] = historyFiles[shard] || light(`hist_${shard}.json`).catch(e => { delete historyFiles[shard]; throw e; }));
    const h = file[n];
    if (!h) return p && p.current_price > 0 ? [[p.first_seen, p.current_price]] : [];
    return Array.from({ length: h.length / 2 }, (_, i) => [dayOf(h[2 * i]), h[2 * i + 1]]);
};

function showLoading(show, message = 'Loading...', percent = 0) {
    const loader = document.getElementById('loading-spinner');
    if (loader) {
        loader.classList.toggle('active', show);
        const text = loader.querySelector('span');
        if (text) {
            if (percent > 0) {
                const percentSpan = loader.querySelector('#loading-percent');
                if (percentSpan) percentSpan.textContent = percent;
                text.textContent = message + `: ${percent}%`;
            } else {
                text.textContent = message;
            }
        }
    }
}

const label = c => /^[a-z0-9-]+$/.test(c) ? c.replace(/-/g, ' ').replace(/^./, x => x.toUpperCase()) : c; // pots-planters-urns
function renderSidebar() {
    const list = document.getElementById('category-list');
    if (!list) return;
    list.innerHTML = '';
    const count = new Map(), fresh = new Map(), shown = allProducts.filter(p => !noPhoto(p)); // counted once, not once per category
    for (const p of shown) {
        count.set(p.category, (count.get(p.category) || 0) + 1);
        if (p.isNew) fresh.set(p.category, (fresh.get(p.category) || 0) + 1);
    }

    const groupHeader = document.createElement('div');
    groupHeader.className = 'group-header';
    groupHeader.innerHTML = '<span><i class="fas fa-folder-plus"></i> Saved Groups</span> <button id="add-group-btn" class="btn-icon"><i class="fas fa-plus"></i></button>';
    list.appendChild(groupHeader);

    const groupList = document.createElement('div');
    Object.keys(customGroups).forEach(gName => {
        const item = document.createElement('div');
        item.className = 'group-item';
        item.innerHTML = '<span>' + gName + '</span> <i class="fas fa-trash delete-group-btn" style="color:var(--danger); font-size:0.7rem; cursor:pointer;"></i>';
        item.onclick = () => filterByGroup(gName);
        item.querySelector('.delete-group-btn').onclick = (e) => {
            e.stopPropagation();
            if(confirm('Delete group "' + gName + '"?')) { delete customGroups[gName]; saveGroups(); renderSidebar(); }
        };
        groupList.appendChild(item);
    });
    list.appendChild(groupList);

    Object.keys(STORE_CONFIG).forEach(sid => {
        const shopProducts = shown;
        const hasHierarchy = shopProducts.some(p => p.category_parent);
        const group = document.createElement('div'); group.className = 'shop-group';

        const isOn = id => !activeCategories.size || activeCategories.has(id); // nothing picked means everything
        const allCatIds = [];
        const parentChildMap = {};

        if (hasHierarchy) {
            shopProducts.forEach(p => {
                const parent = p.category_parent || 'Other';
                if (!parentChildMap[parent]) parentChildMap[parent] = new Set();
                parentChildMap[parent].add(p.category);
            });
            Object.entries(parentChildMap).forEach(([parent, subs]) => {
                subs.forEach(cat => allCatIds.push(sid + '_' + cat));
            });
        } else {
            const cats = [...new Set(shopProducts.map(p => p.category))];
            cats.forEach(cat => allCatIds.push(sid + '_' + cat));
        }

        const allChecked = allCatIds.every(isOn);
        const someChecked = allCatIds.some(isOn);

        const header = document.createElement('div');
        header.className = 'shop-header active';
        header.innerHTML = `
            <div class="shop-toggle-container">
                <input type="checkbox" class="shop-checkbox" ${allChecked ? 'checked' : ''}>
                <span style="color:${STORE_CONFIG[sid].color}">${STORE_CONFIG[sid].name}</span>
            </div>
            <div style="display:flex; align-items:center; gap:12px;">
                <span style="opacity:0.4; font-size:0.7rem;">${shopProducts.length.toLocaleString()}</span>
                <i class="fas fa-chevron-down toggle-icon" style="font-size:0.7rem; padding: 10px;"></i>
            </div>
        `;
        const shopCb = header.querySelector('.shop-checkbox');
        shopCb.indeterminate = !allChecked && someChecked;

        const catList = document.createElement('ul');
        catList.className = 'shop-categories active';

        const toggleAll = (checked) => {
            activeCategories.clear(); // the shop's own box always goes back to everything
            checked = true;
            shopCb.checked = checked;
            shopCb.indeterminate = false;
            catList.querySelectorAll('.shop-parent-item').forEach(pg => {
                const pCb = pg.querySelector('.parent-checkbox');
                pCb.checked = checked;
                pCb.indeterminate = false;
                pg.querySelectorAll('.shop-cat-item').forEach(li => {
                    li.querySelector('.cat-checkbox').checked = checked;
                    li.classList.toggle('active', checked);
                });
            });
            renderProducts();
        };

        header.onclick = (e) => {
            if (e.target.closest('.toggle-icon')) {
                catList.classList.toggle('active');
                header.classList.toggle('expanded');
                return;
            }
            if (e.target !== shopCb) shopCb.checked = !shopCb.checked;
            toggleAll(shopCb.checked);
        };
        shopCb.onclick = (e) => { e.stopPropagation(); toggleAll(shopCb.checked); };

        if (hasHierarchy) {
            const parentNames = Object.keys(parentChildMap).sort();
            parentNames.forEach(parent => {
                const subCats = [...parentChildMap[parent]].sort();
                const parentCount = subCats.reduce((n, c) => n + (count.get(c) || 0), 0);
                const subCatIds = subCats.map(c => sid + '_' + c);
                const parentAllChecked = subCatIds.every(isOn);
                const parentSomeChecked = subCatIds.some(isOn);

                const parentGroup = document.createElement('li');
                parentGroup.className = 'shop-parent-item';
                const isExpanded = activeParentCategories.has(sid + '_p_' + parent);

                const parentRow = document.createElement('div');
                parentRow.className = 'parent-row';
                parentRow.innerHTML = `
                    <input type="checkbox" class="parent-checkbox" ${parentAllChecked ? 'checked' : ''}>
                    <span class="parent-toggle">${isExpanded ? '&#9660;' : '&#9654;'}</span>
                    <span class="parent-name">${esc(parent)}</span>
                    <span class="parent-count">${parentCount}</span>
                `;
                const parentCb = parentRow.querySelector('.parent-checkbox');
                parentCb.indeterminate = !parentAllChecked && parentSomeChecked;

                const childList = document.createElement('ul');
                childList.className = 'shop-child-categories' + (isExpanded ? ' active' : '');

                const toggleChildren = (checked) => {
                    if (!activeCategories.size) { subCatIds.forEach(id => activeCategories.add(id)); activeParentCategories.add(sid + '_p_' + parent); renderSidebar(); renderProducts(); return; }
                    subCatIds.forEach(id => {
                        if (checked) activeCategories.add(id);
                        else activeCategories.delete(id);
                    });
                    parentCb.checked = checked;
                    parentCb.indeterminate = false;
                    parentGroup.querySelectorAll('.shop-cat-item').forEach(li => {
                        li.querySelector('.cat-checkbox').checked = checked;
                        li.classList.toggle('active', checked);
                    });
                    shopCb.checked = allCatIds.every(id => activeCategories.has(id));
                    shopCb.indeterminate = !shopCb.checked && allCatIds.some(id => activeCategories.has(id));
                    renderProducts();
                };

                parentRow.onclick = (e) => {
                    if (e.target === parentCb) return;
                    if (e.target.closest('.parent-toggle')) {
                        childList.classList.toggle('active');
                        activeParentCategories[childList.classList.contains('active') ? 'add' : 'delete'](sid + '_p_' + parent);
                        parentRow.querySelector('.parent-toggle').innerHTML = childList.classList.contains('active') ? '&#9660;' : '&#9654;';
                        return;
                    }
                    parentCb.checked = !parentCb.checked;
                    toggleChildren(parentCb.checked);
                };
                parentCb.onclick = (e) => { e.stopPropagation(); toggleChildren(parentCb.checked); };

                subCats.forEach(cat => {
                    const newCount = fresh.get(cat) || 0;
                    const li = document.createElement('li');
                    const catId = sid + '_' + cat;
                    const isChecked = isOn(catId);
                    li.className = 'shop-cat-item' + (isChecked ? ' active' : '');
                    li.innerHTML = `
                        <div class="cat-row-content">
                            <input type="checkbox" class="cat-checkbox" ${isChecked ? 'checked' : ''}>
                            <span class="cat-name">${esc(label(cat))}</span>
                        </div>
                        <div>
                            ${newCount > 0 ? '<span class="new-tag-tiny">+' + newCount + '</span>' : ''}
                            <span class="cat-count">${count.get(cat) || 0}</span>
                        </div>
                    `;
                    const catCb = li.querySelector('.cat-checkbox');
                    const toggleCat = (checked) => {
                        if (!activeCategories.size) { activeCategories.add(catId); renderSidebar(); renderProducts(); return; } // the first pick shows only that category
                        if (checked) activeCategories.add(catId);
                        else activeCategories.delete(catId);
                        li.classList.toggle('active', checked);
                        const pAll = subCatIds.every(id => activeCategories.has(id));
                        const pSome = subCatIds.some(id => activeCategories.has(id));
                        parentCb.checked = pAll;
                        parentCb.indeterminate = !pAll && pSome;
                        shopCb.checked = allCatIds.every(id => activeCategories.has(id));
                        shopCb.indeterminate = !shopCb.checked && allCatIds.some(id => activeCategories.has(id));
                        renderProducts();
                    };
                    li.onclick = (e) => {
                        if (e.target !== catCb) catCb.checked = !catCb.checked;
                        toggleCat(catCb.checked);
                    };
                    catCb.onclick = (e) => { e.stopPropagation(); toggleCat(catCb.checked); };
                    childList.appendChild(li);
                });
                parentGroup.appendChild(parentRow);
                parentGroup.appendChild(childList);
                catList.appendChild(parentGroup);
            });
        }
        group.appendChild(header);
        group.appendChild(catList);
        list.appendChild(group);
    });

    document.getElementById('add-group-btn').onclick = () => {
        if (selectedForComparison.length === 0) return alert("Stage items in Matrix first!");
        const name = prompt("Enter group name:");
        if (name) { customGroups[name] = [...selectedForComparison]; saveGroups(); renderSidebar(); }
    };
}

function filterByGroup(name) {
    const ids = customGroups[name] || [];
    searchQuery = ''; activeIntelFilter = 'all'; activeCategories.clear();
    const grid = document.getElementById('sh-grid'); grid.innerHTML = '';
    document.getElementById('current-view-title').innerText = 'Group: ' + name;
    currentFilteredProducts = allProducts.filter(p => ids.includes(p.id));
    drawn = 0; drawMore();
}

function saveGroups() { localStorage.setItem('god_custom_groups', JSON.stringify(customGroups)); }

function updateStatsBar() {
    const filtered = allProducts;
    document.getElementById('total-items').innerText = (META ? META.total : filtered.length).toLocaleString();
    document.getElementById('in-stock-count').innerText = filtered.filter(p => p.in_stock && priced(p)).length.toLocaleString();
    document.getElementById('good-buys-count').innerText = filtered.filter(isRealLow).length.toLocaleString();
}

const drop = p => p.prevPrice > p.current_price ? 1 - p.current_price / p.prevPrice : 0;
const PAGE = 60;
let drawn = 0;

/** more: later files arrived. Keep the cards when the first page stays the same. */
function renderProducts(more) {
    const grid = document.getElementById('sh-grid');
    if (!grid) return;
    if (sortOption === 'name_asc' || searchQuery) for (const p of allProducts) p.hay = p.hay || `${p.name} ${p.category} ${p.category_parent}`.toLowerCase();
    const before = currentFilteredProducts.slice(0, PAGE), words = searchQuery.split(/\s+/).filter(Boolean);

    currentFilteredProducts = allProducts.filter(p => {
        if (noPhoto(p)) return false;
        if (activeCategories.size > 0 && !activeCategories.has(p.store + '_' + p.category)) return false;
        if (showFavoritesOnly && !p.isFavorite) return false;
        if (showNewOnly && !p.isNew) return false;
        if (maxPriceFilter < 10000 && p.current_price > maxPriceFilter) return false; // the slider's end means any price
        if (words.length) { if (!words.every(w => p.hay.includes(w))) return false; }
        if (!priced(p) && ['great', 'good', 'wait', 'low', 'pricechange'].includes(activeIntelFilter)) return false;
        if (activeIntelFilter === 'great') return p.normalized_price < (p.avgPrice * 0.80);
        if (activeIntelFilter === 'good') return p.normalized_price < (p.avgPrice * 0.95);
        if (activeIntelFilter === 'wait') return p.normalized_price > (p.avgPrice * 1.05);
        if (activeIntelFilter === 'low') return isRealLow(p);
        if (activeIntelFilter === 'new') return p.isNew;
        if (activeIntelFilter === 'pricechange') return p.prevPrice > 0 && Date.parse(p.changed) >= Date.parse(todayStr) - priceChangeDays * 864e5;
        return true;
    });

    currentFilteredProducts.sort((a, b) => {
        if (a.listed !== b.listed) return a.listed ? -1 : 1; // out of stock or not seen lately goes last
        if (sortOption === 'name_asc') return a.hay < b.hay ? -1 : 1; // plain text order: a language-aware sort takes seconds on a phone
        if (sortOption === 'unit_price_asc') return a.normalized_price - b.normalized_price;
        if (sortOption === 'unit_price_desc') return b.normalized_price - a.normalized_price;
        if (sortOption === 'discount_desc') {
            const dA = (a.old_price && a.old_price > a.current_price) ? ((a.old_price - a.current_price)/a.old_price) : 0;
            const dB = (b.old_price && b.old_price > b.current_price) ? ((b.old_price - b.current_price)/b.old_price) : 0;
            return dB - dA;
        }
        if (sortOption === 'drop_desc') return drop(b) - drop(a);
        if (sortOption === 'sold_desc') return (b.sold || 0) - (a.sold || 0);
        return 0;
    });

    if (more === true && drawn && before.length && before.every((p, i) => p === currentFilteredProducts[i])) return;
    grid.innerHTML = currentFilteredProducts.length ? '' : '<p class="empty-note">Nothing matches. Try a shorter search or another category.</p>';
    drawn = 0;
    drawMore();
}

/** Adds the next cards; called again whenever the end of the grid comes near. */
function drawMore() {
    if (drawn >= currentFilteredProducts.length) return;
    const frag = document.createDocumentFragment();
    currentFilteredProducts.slice(drawn, drawn + PAGE).forEach(p => frag.appendChild(createProductCard(p)));
    drawn += PAGE;
    document.getElementById('sh-grid').appendChild(frag);
}

document.addEventListener('godkit:pictures', () => { if (META) { renderSidebar(); renderProducts(); } });

function createProductCard(p) {
    const card = document.createElement('div');
    card.tabIndex = 0;
    card.setAttribute('role', 'button');
    card.onkeydown = e => { if (e.key === 'Enter' && e.target === card) card.click(); };
    const storeColor = STORE_CONFIG[p.store]?.color || '#ff9f0a';
    card.className = 'p-item-sh ' + (selectedForComparison.includes(p.id) ? 'selected' : '');
    card.style.setProperty('--store-color', storeColor);

    const isLow = isRealLow(p);
    const discountPct = (priced(p) && p.old_price && p.old_price > p.current_price) 
        ? Math.round(((p.old_price - p.current_price) / p.old_price) * 100)
        : 0;

    const discountPill = discountPct > 0 ? `
        <div style="position:absolute; top:8px; right:8px; font-size:0.55rem; font-weight:900; background:var(--steam-green); color:#000; padding:1px 5px; border-radius:3px; z-index:11;">
            -${discountPct}%
        </div>
    ` : '';

    const lowPill = isLow ? `
        <div style="position:absolute; top:28px; right:8px; font-size:0.52rem; font-weight:900; background:var(--steam-blue); color:#000; padding:1px 4px; border-radius:3px; z-index:11;">
            LOWEST
        </div>
    ` : '';

    const alertPill = targetPriceAlerts[p.id] ? `
        <div style="position:absolute; top:28px; left:8px; font-size:0.52rem; font-weight:900; background:var(--steam-gold); color:#000; padding:1px 4px; border-radius:3px; z-index:11;">
            🔔 ${targetPriceAlerts[p.id]}Tk
        </div>
    ` : '';

    const chg = p.prevPrice > 0 && priced(p) ? (p.current_price / p.prevPrice - 1) * 100 : 0;
    const trend = Math.abs(chg) >= 1 ? `<div class="card-trend ${chg < 0 ? 'dn' : 'up'}">${chg < 0 ? '▼' : '▲'} ${Math.abs(chg).toFixed(0)}% <span>from ${fmt(p.prevPrice)} Tk</span></div>` : '';

    card.innerHTML = `
        <div class="store-badge" style="background:${storeColor}">${p.store}</div>
        <div class="fav-btn ${p.isFavorite ? 'active' : ''}" onclick="toggleFavorite(event, '${p.id}')">
            <i class="fas fa-star"></i>
        </div>
        ${discountPill}
        ${lowPill}
        ${alertPill}
        <div class="p-img-box">
            <img src="${thumb(p)}" class="product-image" loading="lazy" decoding="async" alt="">
            ${priced(p) ? `<div class="price-tag">${Math.round(p.current_price)}</div>` : ''}
        </div>
        <div class="p-detail-sh">
            <div class="product-name" title="${esc(p.name)}">${esc(p.name)}</div>
            ${trend}
            <div class="product-meta">
                <div class="meta-row">
                    <span class="price-main" style="color:var(--steam-blue)">${priced(p) ? `${fmt(p.normalized_price)} <span class="unit-label">Tk</span>` : '<span class="oos-label">Out of stock</span>'}</span>
                    <span class="cat-tag" style="font-size:0.6rem; background:#1b2838; color:#8ba2b9; padding:1px 5px; border-radius:3px;">${esc(label(p.category))}</span>
                </div>
                <div class="meta-row">
                    <span class="pack-info">${p.listed || !priced(p) ? (p.sold ? p.sold.toLocaleString() + ' sold' : '') : 'Last seen ' + new Date(p.last_seen).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}</span>
                    ${p.old_price ? `<span style="font-size:0.65rem; color:#8ba2b9; text-decoration:line-through;">${Math.round(p.old_price)} Tk</span>` : ''}
                </div>
            </div>
        </div>
    `;
    
    card.onclick = (e) => {
        if (e.target.closest('.fav-btn')) return;
        if (compareModeActive) {
            if (selectedForComparison.includes(p.id)) {
                selectedForComparison = selectedForComparison.filter(x => x !== p.id);
                card.classList.remove('selected');
            } else if (selectedForComparison.length < 6) {
                selectedForComparison.push(p.id);
                card.classList.add('selected');
            }
            localStorage.setItem('god_comparison', JSON.stringify(selectedForComparison));
        } else {
            openDetailedChart(p);
        }
    };
    return card;
}

function toggleFavorite(e, id) {
    e.stopPropagation();
    const p = allProducts.find(x => x.id === id);
    if (favorites.includes(id)) {
        favorites = favorites.filter(f => f !== id);
        if (p) p.isFavorite = false;
    } else {
        favorites.push(id);
        if (p) p.isFavorite = true;
    }
    localStorage.setItem('god_favorites', JSON.stringify(favorites));
    if (showFavoritesOnly) renderProducts();
    else if (e.currentTarget && e.currentTarget.classList) e.currentTarget.classList.toggle('active', favorites.includes(id));
}

let typing;
function setupEventListeners() {
    const pick = f => document.querySelector(`.intel-btn[data-filter="${f}"]`).click();
    document.getElementById('stat-total-btn').onclick = () => pick('all');
    document.getElementById('stat-good-buys-btn').onclick = () => pick('low');
    document.getElementById('select-all-cat').onclick = () => { activeCategories.clear(); renderSidebar(); renderProducts(); };
    document.getElementById('bookmark-cat-btn').onclick = e => { showFavoritesOnly = !showFavoritesOnly; e.currentTarget.classList.toggle('active', showFavoritesOnly); renderProducts(); };
    document.getElementById('category-filter').oninput = e => {
        const q = e.target.value.trim().toLowerCase();
        document.querySelectorAll('.shop-parent-item').forEach(g => {
            const whole = g.querySelector('.parent-name').textContent.toLowerCase().includes(q);
            let any = false;
            g.querySelectorAll('.shop-cat-item').forEach(li => { const hit = whole || li.textContent.toLowerCase().includes(q); li.style.display = hit ? '' : 'none'; any = any || hit; });
            g.style.display = whole || any ? '' : 'none';
            if (q) g.querySelector('.shop-child-categories').classList.toggle('active', any && !whole);
        });
    };
    const end = document.createElement('div');
    document.getElementById('sh-grid').after(end);
    new IntersectionObserver(s => { if (s[0].isIntersecting) drawMore(); }, { rootMargin: '1200px' }).observe(end);
    const sidebar = document.querySelector('.sidebar');
    const overlay = document.getElementById('sidebar-overlay');
    const searchInput = document.getElementById('product-search');

    document.getElementById('sidebar-toggle').onclick = () => { sidebar.classList.add('visible'); overlay.classList.add('active'); };
    overlay.onclick = () => { sidebar.classList.remove('visible'); overlay.classList.remove('active'); };

    searchInput.oninput = (e) => {
        searchQuery = e.target.value.toLowerCase();
        document.getElementById('clear-search').classList.toggle('visible', searchQuery.length > 0);
        clearTimeout(typing);
        typing = setTimeout(() => { updateSuggestions(searchQuery); renderProducts(); }, 180); // after a pause, not on every key
    };

    document.getElementById('clear-search').onclick = () => {
        searchInput.value = '';
        searchQuery = '';
        document.getElementById('clear-search').classList.remove('visible');
        document.getElementById('search-suggestions').style.display = 'none';
        renderProducts();
        searchInput.focus();
    };

    document.getElementById('scroll-top').onclick = () => window.scrollTo({ top: 0, behavior: 'smooth' });
    document.getElementById('scroll-bottom').onclick = () => window.scrollTo({ top: document.body.scrollHeight, behavior: 'smooth' });

    document.getElementById('alerts-btn').onclick = openAlertsModal;
    document.getElementById('analytics-btn').onclick = openAnalyticsModal;
    document.getElementById('export-csv-btn').onclick = exportViewToCSV;

    const slider = document.getElementById('price-range-slider');
    if (slider) {
        slider.oninput = (e) => {
            maxPriceFilter = parseFloat(e.target.value);
            document.getElementById('price-range-val').innerText = maxPriceFilter < 10000 ? maxPriceFilter.toLocaleString() + ' Tk' : 'Any';
            clearTimeout(typing);
            typing = setTimeout(renderProducts, 120);
        };
    }

    document.querySelectorAll('.close-modal').forEach(btn => btn.onclick = () => {
        const m = btn.closest('.modal');
        if (m) m.style.display = 'none';
    });

    document.querySelectorAll('.intel-btn[data-filter]').forEach(btn => {
        btn.onclick = () => {
            activeIntelFilter = btn.dataset.filter;
            document.querySelectorAll('.intel-btn[data-filter]').forEach(b => b.classList.toggle('active', b.dataset.filter === activeIntelFilter));
            renderProducts();
        };
    });

    document.getElementById('sort-options').onchange = (e) => { sortOption = e.target.value; renderProducts(); };

    document.querySelectorAll('.steam-range-btn[data-range]').forEach(btn => {
        btn.onclick = () => {
            document.querySelectorAll('.steam-range-btn[data-range]').forEach(b => b.classList.remove('active'));
            btn.classList.add('active');
            if (currentDetailProductIndex >= 0 && currentFilteredProducts[currentDetailProductIndex]) {
                renderDetailChartTimeline(currentFilteredProducts[currentDetailProductIndex], btn.dataset.range);
            }
        };
    });

    document.getElementById('compare-btn').onclick = () => {
        if (compareModeActive && selectedForComparison.length > 0) openCompareModal();
        compareModeActive = !compareModeActive;
        document.getElementById('compare-btn').classList.toggle('active', compareModeActive);
        renderProducts();
    };

    document.getElementById('cart-comp-btn').onclick = openCartModal;
    document.getElementById('reset-cart-btn').onclick = () => {
        if(confirm('Empty Cart?')) {
            favorites = []; localStorage.setItem('god_favorites', '[]');
            allProducts.forEach(p => p.isFavorite = false);
            openCartModal(); renderProducts();
        }
    };
}

async function openDetailedChart(product) {
    if (window.GodKit) return GodKit.open(product.id, currentFilteredProducts.map(p => p.id));
    product.history = (await window.othobaHistory(product.id)).map(([date, price]) => ({ date, price, normalized_price: price }));
    currentDetailProductIndex = currentFilteredProducts.findIndex(p => p.id === product.id);
    const modal = document.getElementById('chart-modal');
    modal.classList.remove('hidden');
    modal.style.display = 'flex';

    ensureProductHistory(product);

    document.getElementById('chart-product-name').innerText = product.name;
    document.getElementById('chart-store-tag').innerText = 'OTHOBABAZAR';
    document.getElementById('chart-cat-path').innerText = product.category_path || product.category || 'Catalog';

    document.getElementById('chart-actual').innerText = priced(product) ? fmt(product.current_price) + ' Tk' : 'Out of stock';
    document.getElementById('chart-unit').innerText = '/' + product.unit_type;

    const origPrice = product.old_price ? fmt(product.old_price) + ' Tk' : '--';
    document.getElementById('chart-orig').innerText = origPrice;

    const discountPct = (priced(product) && product.old_price && product.old_price > product.current_price)
        ? Math.round(((product.old_price - product.current_price) / product.old_price) * 100)
        : 0;
    document.getElementById('chart-discount-pct').innerText = discountPct > 0 ? `${discountPct}% Discount` : 'Regular Price';

    document.getElementById('chart-min').innerText = fmt(product.minPrice) + ' Tk';
    const minH = product.history.find(h => h.normalized_price === product.minPrice);
    document.getElementById('chart-min-date').innerText = minH ? 'on ' + minH.date : 'Historical Low';

    document.getElementById('chart-max').innerText = fmt(product.maxPrice) + ' Tk';
    const maxH = product.history.find(h => h.normalized_price === product.maxPrice);
    document.getElementById('chart-max-date').innerText = maxH ? 'on ' + maxH.date : 'Historical High';

    document.getElementById('chart-avg').innerText = fmt(product.avgPrice) + ' Tk';

    // Price Spectrum Bar
    document.getElementById('spectrum-min-txt').innerText = fmt(product.minPrice);
    document.getElementById('spectrum-max-txt').innerText = fmt(product.maxPrice);
    const range = (product.maxPrice - product.minPrice) || 1;
    const posPct = Math.min(100, Math.max(0, ((product.normalized_price - product.minPrice) / range) * 100));
    document.getElementById('spectrum-fill').style.width = '100%';
    document.getElementById('spectrum-marker').style.left = posPct + '%';

    const isLow = isRealLow(product);
    document.getElementById('steam-low-badge').style.display = isLow ? 'inline-block' : 'none';

    // Modal buttons
    const alertBtn = document.getElementById('modal-alert-btn');
    alertBtn.innerHTML = targetPriceAlerts[product.id] 
        ? `<i class="fas fa-bell"></i> Alert: ${targetPriceAlerts[product.id]} Tk`
        : `<i class="fas fa-bell"></i> Set Target Alert`;
    alertBtn.classList.toggle('active', !!targetPriceAlerts[product.id]);
    alertBtn.onclick = () => setTargetAlertForProduct(product);

    const favBtn = document.getElementById('modal-fav-btn');
    favBtn.innerHTML = favorites.includes(product.id) ? `<i class="fas fa-star" style="color:var(--steam-gold);"></i> Starred` : `<i class="fas fa-star"></i> Star`;
    favBtn.onclick = (e) => {
        toggleFavorite(e, product.id);
        favBtn.innerHTML = favorites.includes(product.id) ? `<i class="fas fa-star" style="color:var(--steam-gold);"></i> Starred` : `<i class="fas fa-star"></i> Star`;
    };

    document.getElementById('copy-json-btn').onclick = () => {
        navigator.clipboard.writeText(JSON.stringify(product, null, 2));
        alert('Product telemetry JSON copied to clipboard!');
    };

    renderDetailChartTimeline(product, activeTimeframeRange);
}

function renderDetailChartTimeline(product, range) {
    activeTimeframeRange = range;
    ensureProductHistory(product);
    let history = product.history || [];

    if (range && range !== 'all') {
        const days = parseInt(range) || 30;
        const refDate = new Date((todayStr || dhakaTodayStr()) + 'T12:00:00');
        const cutoff = new Date(refDate);
        cutoff.setDate(cutoff.getDate() - days);
        const filtered = history.filter(h => new Date(h.date + 'T12:00:00') >= cutoff);
        if (filtered.length >= 2) {
            history = filtered;
        }
    }

    const ctx = document.getElementById('price-history-chart').getContext('2d');
    const labels = formatChartDates(history.map(h => h.date));

    if (detailChart) detailChart.destroy();

    const gradient = ctx.createLinearGradient(0, 0, 0, 300);
    gradient.addColorStop(0, 'rgba(102, 192, 244, 0.35)');
    gradient.addColorStop(1, 'rgba(102, 192, 244, 0.0)');

    detailChart = new Chart(ctx, {
        type: 'line',
        data: {
            labels: labels,
            datasets: [
                {
                    label: 'Unit Price (BDT)',
                    data: history.map(h => h.normalized_price > 0 ? h.normalized_price : null),
                    borderColor: '#66c0f4',
                    borderWidth: 3,
                    backgroundColor: gradient,
                    fill: true,
                    tension: 0.3,
                    pointRadius: 4,
                    pointHoverRadius: 7,
                    pointBackgroundColor: '#ffffff',
                    pointBorderColor: '#66c0f4'
                },
                {
                    label: 'Average Reference Price',
                    data: history.map(() => product.avgPrice),
                    borderColor: '#ffc107',
                    borderWidth: 1.5,
                    borderDash: [6, 6],
                    fill: false,
                    pointRadius: 0
                }
            ]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            scales: {
                y: {
                    grid: { color: '#1f2f42' },
                    ticks: { color: '#66c0f4', font: { family: 'JetBrains Mono', size: 11, weight: 'bold' } }
                },
                x: {
                    grid: { color: '#141f2c' },
                    ticks: { color: '#8ba2b9', font: { family: 'JetBrains Mono', size: 10 } }
                }
            },
            plugins: {
                legend: { labels: { color: '#ffffff', font: { family: 'Outfit', size: 11, weight: 'bold' } } },
                tooltip: {
                    backgroundColor: '#1b2838',
                    borderColor: '#2a475e',
                    borderWidth: 1,
                    titleColor: '#ffffff',
                    bodyColor: '#66c0f4',
                    titleFont: { family: 'JetBrains Mono', weight: 'bold' },
                    bodyFont: { family: 'JetBrains Mono' }
                }
            }
        }
    });
}

function closeModal() {
    const modal = document.getElementById('chart-modal');
    if (modal) {
        modal.classList.add('hidden');
        modal.style.display = 'none';
    }
}

function setTargetAlertForProduct(p) {
    const curr = Math.round(p.current_price);
    const val = prompt(`Set target price alert for "${p.name}":\n(Current price: ${curr} Tk)`, targetPriceAlerts[p.id] || curr);
    if (val !== null) {
        const num = parseFloat(val);
        if (!isNaN(num) && num > 0) {
            targetPriceAlerts[p.id] = num;
            localStorage.setItem('god_target_alerts', JSON.stringify(targetPriceAlerts));
            alert(`Target alert set at ${num} Tk!`);
            updateAlertsBadge();
            renderProducts();
            openDetailedChart(p);
        }
    }
}

function updateAlertsBadge() {
    const count = Object.keys(targetPriceAlerts).length;
    const badge = document.getElementById('alerts-badge-count');
    if (badge) badge.innerText = count;
}

function openAlertsModal() {
    const modal = document.getElementById('alerts-modal');
    modal.style.display = 'flex';
    const container = document.getElementById('alerts-list-container');
    const alertIds = Object.keys(targetPriceAlerts);

    if (alertIds.length === 0) {
        container.innerHTML = '<div style="padding:40px; text-align:center; color:#8ba2b9; font-size:0.9rem;">No target price alerts configured yet. Click "Set Target Alert" in any item\'s chart to start tracking!</div>';
        return;
    }

    container.innerHTML = alertIds.map(id => {
        const p = allProducts.find(x => x.id === id);
        if (!p) return '';
        const target = targetPriceAlerts[id];
        const isMet = priced(p) && p.current_price <= target;
        const statusBadge = isMet 
            ? `<span style="background:var(--steam-green); color:#000; font-weight:900; font-size:0.65rem; padding:2px 8px; border-radius:4px;"><i class="fas fa-check-circle"></i> TARGET MET! (${p.current_price} Tk)</span>`
            : `<span style="background:#1b2838; color:#8ba2b9; font-size:0.65rem; padding:2px 8px; border-radius:4px;">Current: ${p.current_price} Tk | Target: ${target} Tk</span>`;

        return `
            <div style="display:flex; align-items:center; justify-content:space-between; padding:12px; background:#141f2c; border:1px solid #233547; border-radius:8px;">
                <div style="display:flex; align-items:center; gap:12px;">
                    <img src="${thumb(p)}" style="width:36px; height:36px; object-fit:contain; background:#fff; border-radius:4px;">
                    <div>
                        <div style="font-size:0.82rem; font-weight:700; color:#fff; max-width:320px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${esc(p.name)}</div>
                        <div style="margin-top:4px;">${statusBadge}</div>
                    </div>
                </div>
                <button onclick="removeTargetAlert('${id}')" class="btn-icon danger" style="padding:5px 10px; font-size:0.7rem;"><i class="fas fa-trash"></i> Remove</button>
            </div>
        `;
    }).join('');
}

window.removeTargetAlert = (id) => {
    delete targetPriceAlerts[id];
    localStorage.setItem('god_target_alerts', JSON.stringify(targetPriceAlerts));
    updateAlertsBadge();
    openAlertsModal();
    renderProducts();
};

function openAnalyticsModal() {
    const modal = document.getElementById('analytics-modal');
    modal.style.display = 'flex';
    const grid = document.getElementById('analytics-content-grid');

    const totalCount = allProducts.length;
    const discounted = allProducts.filter(p => priced(p) && p.old_price && p.old_price > p.current_price);
    const avgDisc = discounted.length > 0
        ? Math.round(discounted.reduce((a, b) => a + (((b.old_price - b.current_price)/b.old_price)*100), 0) / discounted.length)
        : 0;

    const totalSavings = discounted.reduce((a, b) => a + (b.old_price - b.current_price), 0);
    const lowestCount = allProducts.filter(isRealLow).length;

    grid.innerHTML = `
        <div class="steam-stat-card">
            <div class="steam-stat-label">Total Catalog Scraped</div>
            <div class="steam-stat-val price-curr">${totalCount}</div>
            <div class="steam-stat-sub">Active Othoba Products</div>
        </div>
        <div class="steam-stat-card">
            <div class="steam-stat-label">On Sale Items</div>
            <div class="steam-stat-val price-min">${discounted.length}</div>
            <div class="steam-stat-sub">${Math.round((discounted.length/totalCount)*100)}% of catalog on sale</div>
        </div>
        <div class="steam-stat-card">
            <div class="steam-stat-label">Avg Discount Rate</div>
            <div class="steam-stat-val price-avg">${avgDisc}%</div>
            <div class="steam-stat-sub">Across discounted products</div>
        </div>
        <div class="steam-stat-card">
            <div class="steam-stat-label">Total Catalog Savings</div>
            <div class="steam-stat-val price-curr">${Math.round(totalSavings).toLocaleString()} Tk</div>
            <div class="steam-stat-sub">Combined list price discounts</div>
        </div>
        <div class="steam-stat-card">
            <div class="steam-stat-label">All-Time Low Items</div>
            <div class="steam-stat-val price-min">${lowestCount}</div>
            <div class="steam-stat-sub">Items at historic price floor</div>
        </div>
    `;
}

function exportViewToCSV() {
    if (currentFilteredProducts.length === 0) return alert('No items to export!');
    let csv = 'ID,Name,Category,Store,Current_Price_BDT,Old_Price_BDT,Unit_Type,Discount_Text,Rating,Sold\n';
    currentFilteredProducts.forEach(p => {
        const nameEsc = `"${(p.name || '').replace(/"/g, '""')}"`;
        const catEsc = `"${(p.category || '').replace(/"/g, '""')}"`;
        csv += `${p.id},${nameEsc},${catEsc},${p.store},${p.current_price},${p.old_price || ''},${p.unit_type},"${p.discount_text || ''}",${p.rating || ''},${p.sold || 0}\n`;
    });

    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `othoba_price_analytics_${dhakaTodayStr()}.csv`;
    link.click();
    URL.revokeObjectURL(url);
}

function updateStoreStats() {
    const sidebarStats = document.getElementById('store-stats-sidebar');
    if (!sidebarStats) return;
    
    let html = '<div style="font-size: 0.65rem; color: var(--steam-blue); margin-bottom: 12px; font-weight: 800; letter-spacing:1px; border-bottom:1px solid #222; padding-bottom:5px;">DATA STATUS</div>';
    html += `
        <div class="legend-item" style="display:flex; flex-direction:column; margin-bottom:10px;">
            <div style="display:flex; justify-content:space-between; font-weight:800; font-size:0.75rem;">
                <span style="color:#ff9f0a">OTHOBA</span>
                <span style="color:#eee;">${META.total.toLocaleString()} units</span>
            </div>
            <div style="font-size:0.6rem; opacity:0.6; color:#888;">Live Ingestion | API v2</div>
        </div>`;
    sidebarStats.innerHTML = html;
}

function updateSuggestions(query) {
    const box = document.getElementById('search-suggestions');
    if (!query || query.length < 2) { box.style.display = 'none'; return; }
    const matches = allProducts.reduce((a, p) => { if (a.length < 12 && p.image && p.name.toLowerCase().includes(query)) a.push(p); return a; }, []);
    if (matches.length === 0) { box.style.display = 'none'; return; }
    box.innerHTML = matches.map(p => `
        <div class="suggestion-item" tabindex="-1" data-name="${esc(p.name)}" onclick="selectSuggestion(this.dataset.name)">
            <div style="display:flex; align-items:center; gap:10px;">
                <img src="${thumb(p)}" style="width:24px; height:24px; object-fit:contain; background:#fff; border-radius:3px;">
                <span style="font-size:0.75rem; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; max-width:280px;">${esc(p.name)}</span>
            </div>
            <span style="color:var(--steam-blue); font-size:0.55rem; font-weight:900;">OTHOBA</span>
        </div>
    `).join('');
    box.style.display = 'block';
}

window.selectSuggestion = (name) => {
    document.getElementById('product-search').value = name;
    searchQuery = name.toLowerCase();
    document.getElementById('search-suggestions').style.display = 'none';
    renderProducts();
};

async function openCompareModal() {
    document.getElementById('compare-modal').style.display = 'flex';
    const products = allProducts.filter(p => selectedForComparison.includes(p.id));
    document.getElementById('selected-count').innerText = products.length + ' units staged';
    const ctrl = document.querySelector('.compare-details-grid') || document.getElementById('compare-details');
    ctrl.innerHTML = '<button id="matrix-to-cart-btn" class="btn-icon" style="margin:20px; width:200px; background:var(--steam-blue); color:#000;"><i class="' + (favorites.some(f => selectedForComparison.includes(f)) ? 'fa-solid' : 'fa-regular') + ' fa-star"></i> Move Matrix to Cart</button>';
    document.getElementById('matrix-to-cart-btn').onclick = () => {
        selectedForComparison.forEach(id => { if (!favorites.includes(id)) favorites.push(id); });
        localStorage.setItem('god_favorites', JSON.stringify(favorites));
        allProducts.forEach(p => { p.isFavorite = favorites.includes(p.id); });
        alert('Items added to Cart!'); renderProducts();
    };

    await Promise.all(products.map(async p => { p.history = await window.othobaHistory(p.id); }));
    const priceOn = (p, d) => { let v = null; for (const [day, price] of p.history) { if (day > d) break; v = price > 0 ? price : null; } return v; }; // the files hold only the days the price changed

    const ctx = document.getElementById('compare-chart').getContext('2d');
    if (compareChart) compareChart.destroy();
    const allDates = [...new Set(products.flatMap(p => p.history.map(h => h[0])).concat(todayStr))].sort();
    const cmpLabels = formatChartDates(allDates);
    compareChart = new Chart(ctx, {
        type: 'line',
        data: {
            labels: cmpLabels,
            datasets: products.map((p, idx) => ({
                label: p.name,
                data: allDates.map(d => priceOn(p, d)),
                borderColor: ['#66c0f4', '#a4d007', '#ffc107', '#ff4081', '#007aff'][idx % 5],
                borderWidth: 3, stepped: true, fill: false, pointRadius: 3, pointHoverRadius: 6
            }))
        },
        options: {
            responsive: true, maintainAspectRatio: false,
            scales: { y: { grid: { color: '#1f2f42' }, ticks: { color: '#ccc', font: { size: 11, weight: 'bold' } } }, x: { grid: { color: '#141f2c' }, ticks: { color: '#ccc', font: { size: 11, weight: 'bold' }, maxRotation: 45 } } },
            plugins: { legend: { labels: { color: '#fff', boxWidth: 10, font: { size: 10, weight: 'bold' } } } }
        }
    });
}

function openCartModal() {
    document.getElementById('cart-modal').style.display = 'flex';
    const container = document.getElementById('cart-content');
    const cartItems = allProducts.filter(p => favorites.includes(p.id));
    if (cartItems.length === 0) { container.innerHTML = '<div style="padding:100px; text-align:center; opacity:0.3; font-size:2rem;">CART_EMPTY</div>'; return; }
    let html = '<div style="display:grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap:15px;">';
    let total = 0;
    const itemsHtml = cartItems.map(item => {
        total += item.current_price;
        return `
        <div style="display:flex; align-items:center; gap:8px; padding:5px 0; border-bottom:1px solid #111;">
            <img src="${thumb(item)}" style="width:30px; height:30px; object-fit:contain; background:#fff; border-radius:4px;">
            <div style="flex:1; font-size:0.75rem; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${esc(item.name)}</div>
            <div style="font-weight:800; font-size:0.8rem; color:var(--steam-blue);">${Math.round(item.current_price)} Tk</div>
        </div>`;
    }).join('');

    html += `
    <div style="padding:15px; background:#0e141b; border-radius:12px; border:1px solid #2a475e;">
        <h3 style="color:var(--steam-blue); margin:0 0 10px 0; font-size:1rem;">Othoba Cart Staging</h3>
        <div style="max-height: 300px; overflow-y:auto;">${itemsHtml}</div>
        <div style="margin-top:15px; padding-top:10px; border-top:2px solid #222; display:flex; justify-content:space-between; font-weight:900;">
            <span>TOTAL ESTIMATE</span><span style="color:var(--steam-green)">${Math.round(total)} Tk</span>
        </div>
    </div>`;
    container.innerHTML = html + '</div>';
}


// --- Motion hook (presentation only) -----------------------------------------
// Adds .is-arriving to #sh-grid for one render when the first visible cards
// change (filter, sort, search), so CSS can animate their arrival. Re-renders
// that keep the same cards (favourite, compare, load more) stay still.
(function () {
    var grid = document.getElementById('sh-grid');
    if (!grid || typeof MutationObserver === 'undefined') return;
    var lastKey = '';
    new MutationObserver(function () {
        var names = grid.querySelectorAll(':scope > .p-item-sh .product-name');
        var key = '';
        for (var i = 0; i < names.length && i < 12; i++) key += names[i].textContent + '|';
        grid.classList.toggle('is-arriving', key !== '' && key !== lastKey);
        lastKey = key;
    }).observe(grid, { childList: true });
})();
