const byId = id => document.getElementById(id);
const timeline = byId('timeline');
const more = byId('more');
const detail = byId('detail');
const viewer = byId('viewer');
const select = byId('month-select');
const sort = byId('sort-select');
const dayData = new Map();
const dateFormat = new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' });
const monthFormat = new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric', timeZone: 'UTC' });
const formatDay = date => dateFormat.format(new Date(date));
const labels = { timeline: 'Timeline', photos: 'Photos', journal: 'Journal', walks: 'Walks' };
let library;
let currentView = 'timeline';
let months = [];
let monthCursor = 0;
let selection;
let loading = false;
let detailHash;
let routeMap;
sort.value = localStorage.getItem('timeline-order') === 'oldest' ? 'oldest' : 'newest';
const oldestFirst = () => currentView === 'timeline' && sort.value === 'oldest';

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}

async function get(path) {
  const response = await fetch(path);
  if (!response.ok) throw new Error('Could not load this item.');
  return response.json();
}

function loadDay(date) {
  if (!dayData.has(date)) {
    dayData.set(date, get('/api/day/' + date).catch(error => {
      dayData.delete(date);
      throw error;
    }));
  }
  return dayData.get(date);
}

function link(label, hash) {
  const anchor = element('a', label);
  anchor.href = '#' + hash;
  return anchor;
}

function viewDays() {
  switch (currentView) {
    case 'photos': return library.days.filter(day => day.photos);
    case 'journal': return library.days.filter(day => day.journal);
    case 'walks': return library.days.filter(day => day.routes);
    default: return library.days;
  }
}

function renderView() {
  const days = oldestFirst() ? viewDays().toReversed() : viewDays();
  months = [...Map.groupBy(days, day => day.date.slice(0, 7))];
  select.replaceChildren(...months.map(([month]) => {
    const option = element('option', monthFormat.format(new Date(month + '-01')));
    option.value = month;
    return option;
  }));
  byId('page-title').textContent = labels[currentView];
  byId('jump').hidden = !months.length;
  byId('sort').hidden = currentView !== 'timeline';
  const counts = [
    ['photo or video', 'photos and videos', library.media],
    ['journal entry', 'journal entries', library.journals],
    ['walk', 'walks', library.routes],
  ];
  byId('counts').textContent = counts.map(([one, plural, number]) =>
    number.toLocaleString() + ' ' + (number === 1 ? one : plural)
  ).join(' · ');
  const messages = [...library.warnings];
  if (currentView === 'walks' && !library.routes) messages.push('Import Location Tracker routes or add GPX or KML files, then reload this view.');
  if (!days.length && currentView !== 'walks') messages.push('No entries in this view.');
  byId('status').textContent = messages.join('\n');
  byId('status').hidden = !messages.length;
  startAt(0);
}

function startAt(index) {
  dayObserver.disconnect();
  timeline.replaceChildren();
  if (currentView === 'walks' && library.undated.length) {
    const section = element('section', '', 'month');
    section.append(element('h2', 'Undated walks'));
    const links = element('div', '', 'day-links');
    links.append(...library.undated.map(route => link(route.name, 'route=' + route.id)));
    section.append(links);
    timeline.append(section);
  }
  monthCursor = index;
  appendMonth();
}

function appendMonth() {
  const group = months[monthCursor];
  if (!group) {
    more.hidden = true;
    return;
  }
  const [month, days] = group;
  const section = element('section', '', 'month');
  section.append(element('h2', monthFormat.format(new Date(month + '-01'))));
  for (const day of days) {
    const node = element('article', '', 'day');
    if (oldestFirst()) node.dataset.oldestFirst = '';
    if (currentView === 'journal') node.classList.add('has-journal');
    if (day.photos && (currentView === 'timeline' || currentView === 'photos')) {
      node.classList.add('has-photos');
    }
    node.append(makeDayHeader(day));
    section.append(node);
    if (node.classList.contains('has-photos')) {
      const grid = element('div', '', 'grid');
      grid.setAttribute('aria-busy', 'true');
      for (let i = 0; i < day.photos; i++) grid.append(element('div', '', 'tile'));
      node.append(grid);
    }
    if (node.classList.contains('has-journal')) {
      const entries = element('div', '', 'journal-entries');
      entries.setAttribute('aria-busy', 'true');
      node.append(entries);
    }
    if (node.classList.contains('has-photos') || node.classList.contains('has-journal')) {
      node.dataset.date = day.date;
      dayObserver.observe(node);
    }
  }
  timeline.append(section);
  more.hidden = ++monthCursor >= months.length;
}

function makeDayHeader(day) {
  const header = element('header', '', 'day-header');
  const links = element('div', '', 'day-links');
  if (day.journal && currentView !== 'journal') links.append(link('Journal', 'journal=' + day.date));
  if (day.routes) links.append(link(day.routes === 1 ? 'Walk route' : day.routes + ' walks', 'walks=' + day.date));
  header.append(element('h3', formatDay(day.date)), links);
  return header;
}

const dayObserver = new IntersectionObserver(entries => {
  for (const entry of entries) {
    if (!entry.isIntersecting) continue;
    const node = entry.target;
    dayObserver.unobserve(node);
    if (node.classList.contains('has-photos')) fillPhotos(node);
    if (node.classList.contains('has-journal')) fillJournal(node);
  }
}, { rootMargin: '350px' });

function journalParagraphs(entries) {
  return entries.map(text => element('p', text, 'entry'));
}

async function fillJournal(node) {
  const entries = node.querySelector('.journal-entries');
  try {
    const day = await loadDay(node.dataset.date);
    entries.replaceChildren(...journalParagraphs(day.journal));
    if (day.photos.length) {
      const strip = element('div', '', 'journal-photos');
      strip.setAttribute('role', 'group');
      strip.setAttribute('aria-label', 'Photos and videos');
      strip.append(...day.photos.map((media, index) => {
        const tile = mediaTile('a', media);
        tile.href = mediaSource(media);
        tile.addEventListener('click', event => {
          if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          openMedia(node.dataset.date, day, index);
        });
        return tile;
      }));
      entries.append(strip);
    }
  } catch (error) {
    entries.replaceChildren(element('p', error.message));
  } finally {
    entries.removeAttribute('aria-busy');
  }
}

function mediaTile(tag, media) {
  const tile = element(tag, '', 'tile');
  const image = element('img');
  image.alt = '';
  image.decoding = 'async';
  image.loading = 'lazy';
  image.src = '/thumb/' + media.id;
  image.addEventListener('error', () => {
    image.hidden = true;
    tile.append(element('span', 'Preview unavailable', 'failure'));
  });
  tile.title = media.name;
  tile.setAttribute('aria-label', media.name);
  tile.append(image);
  if (media.video) tile.append(element('span', '▶', 'play'));
  return tile;
}

async function fillPhotos(node) {
  const grid = node.querySelector('.grid');
  try {
    const stored = await loadDay(node.dataset.date);
    const data = Object.hasOwn(node.dataset, 'oldestFirst') ? { ...stored, photos: stored.photos.toReversed() } : stored;
    grid.replaceChildren(...data.photos.map((media, index) => {
      const tile = mediaTile('button', media);
      tile.type = 'button';
      tile.onclick = () => openMedia(node.dataset.date, data, index);
      return tile;
    }));
  } catch (error) {
    grid.replaceChildren(element('p', error.message));
  } finally {
    grid.removeAttribute('aria-busy');
  }
}

function openMedia(date, data, index) {
  selection = { date, data, index };
  if (!viewer.open) viewer.showModal();
  showMedia();
}

function mediaSource(media) {
  return (media.converted ? '/preview/' : '/media/') + media.id;
}

function showMedia() {
  const { date, data, index } = selection;
  const item = data.photos[index];
  byId('viewer-title').textContent = item.name + ' · ' + (index + 1) + ' / ' + data.photos.length;
  const original = byId('media-original');
  original.href = '/media/' + item.id;
  original.download = item.name;
  const media = element(item.video ? 'video' : 'img');
  if (item.video) {
    media.controls = true;
    media.preload = 'metadata';
    media.poster = '/thumb/' + item.id;
  } else {
    media.alt = item.name;
  }
  media.src = mediaSource(item);
  const display = byId('media-display');
  media.addEventListener('error', () => {
    if (media.parentElement === display) {
      display.replaceChildren(element('p', 'This file could not be displayed. Use Original to open it separately.'));
    }
  });
  display.replaceChildren(media);
  byId('previous').disabled = index === 0;
  byId('next').disabled = index === data.photos.length - 1;
  const links = [];
  if (data.journal.length) links.push(link('Journal · ' + formatDay(date), 'journal=' + date));
  if (data.routes.length) links.push(link('Walk routes', 'walks=' + date));
  byId('viewer-links').replaceChildren(...links);
}

function stepMedia(delta) {
  const next = selection.index + delta;
  if (next >= 0 && next < selection.data.photos.length) {
    selection.index = next;
    showMedia();
  }
}

function drawRoute(container, status, segments) {
  const map = L.map(container, { preferCanvas: true, scrollWheelZoom: false, maxZoom: 19 });
  map.attributionControl.setPrefix(false);
  const tiles = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    referrerPolicy: 'origin',
  });
  let loaded = false;
  tiles.on('loading', () => { loaded = false; });
  tiles.on('tileload', () => {
    loaded = true;
    status.hidden = true;
  });
  tiles.on('load', () => { status.hidden = loaded; });
  tiles.addTo(map);
  const paths = segments.map(segment => segment.map(([lon, lat]) => [lat, lon]));
  L.polyline(paths, { color: '#ffffff', weight: 8, opacity: 0.92 }).addTo(map);
  const line = L.polyline(paths, { color: '#226046', weight: 4, opacity: 1 }).addTo(map);
  L.circleMarker(paths[0][0], { radius: 5, color: '#fff', weight: 2, fillColor: '#226046', fillOpacity: 1 }).addTo(map);
  L.circleMarker(paths.at(-1).at(-1), { radius: 5, color: '#fff', weight: 2, fillColor: '#9e5337', fillOpacity: 1 }).addTo(map);
  map.fitBounds(line.getBounds(), { padding: [24, 24], maxZoom: 17 });
  return map;
}

async function showDetail() {
  if (!library || loading) return;
  const hash = location.hash.slice(1);
  const [kind, value] = hash.split('=');
  routeMap?.remove();
  routeMap = undefined;
  if (!value || !['journal', 'walks', 'route'].includes(kind)) {
    if (detail.open) detail.close();
    return;
  }
  detailHash = hash;
  if (viewer.open) viewer.close();
  const content = byId('detail-content');
  const title = byId('detail-title');
  title.textContent = kind === 'journal' ? 'Journal' : 'Walk routes';
  content.replaceChildren(element('p', 'Loading…'));
  if (!detail.open) detail.showModal();
  try {
    if (kind === 'route') {
      const route = await get('/api/route/' + encodeURIComponent(value));
      if (location.hash.slice(1) !== hash || !detail.open) return;
      title.textContent = route.name;
      const download = element('a', 'Download original route');
      download.href = '/route-file/' + route.id;
      download.download = route.filename;
      const paragraph = element('p');
      paragraph.append(download);
      const map = element('div', '', 'route-map');
      map.setAttribute('aria-label', 'Walking route map');
      map.setAttribute('role', 'region');
      const status = element('p', 'Map tiles unavailable.', 'map-status');
      status.hidden = true;
      content.replaceChildren(map, status, paragraph);
      routeMap = drawRoute(map, status, route.segments);
      return;
    }
    const day = await loadDay(encodeURIComponent(value));
    if (location.hash.slice(1) !== hash || !detail.open) return;
    title.textContent += ' · ' + formatDay(value);
    if (kind === 'journal') {
      content.replaceChildren(...journalParagraphs(day.journal));
    } else if (day.routes.length === 1) {
      location.replace('#route=' + day.routes[0].id);
    } else {
      const list = element('ul');
      for (const route of day.routes) {
        const row = element('li');
        row.append(link(route.name, 'route=' + route.id));
        list.append(row);
      }
      content.replaceChildren(list);
    }
  } catch (error) {
    if (location.hash.slice(1) === hash) content.replaceChildren(element('p', error.message));
  }
}

document.querySelectorAll('nav button').forEach(button => button.addEventListener('click', () => {
  currentView = button.dataset.view;
  document.querySelectorAll('nav button').forEach(item => item.removeAttribute('aria-current'));
  button.setAttribute('aria-current', 'page');
  if (library) renderView();
  window.scrollTo(0, 0);
}));
select.addEventListener('change', () => {
  startAt(select.selectedIndex);
  window.scrollTo(0, 0);
});
sort.addEventListener('change', () => {
  localStorage.setItem('timeline-order', sort.value);
  if (library) renderView();
  window.scrollTo(0, 0);
});
more.addEventListener('click', appendMonth);
new IntersectionObserver(entries => {
  if (entries.some(entry => entry.isIntersecting)) appendMonth();
}, { rootMargin: '450px' }).observe(more);
viewer.addEventListener('keydown', event => {
  if (event.target.tagName === 'VIDEO') return;
  if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
    event.preventDefault();
    stepMedia(event.key === 'ArrowLeft' ? -1 : 1);
  }
});
viewer.addEventListener('close', () => byId('media-display').replaceChildren());
byId('previous').onclick = () => stepMedia(-1);
byId('next').onclick = () => stepMedia(1);
detail.addEventListener('close', () => {
  if (detail.open) return;
  routeMap?.remove();
  routeMap = undefined;
  if (location.hash.slice(1) === detailHash) history.replaceState(null, '', location.pathname);
});
window.addEventListener('hashchange', showDetail);

const appearance = byId('appearance');
const themeMode = byId('theme-mode');
const darkMode = byId('dark-mode-button');
const colorFields = [
  [byId('theme-background'), '--surface', '#181d1b'],
  [byId('theme-text'), '--ink', '#e7ede8'],
  [byId('theme-accent'), '--green', '#9bd4b2'],
];
const fontField = byId('theme-font');
themeMode.value = localStorage.getItem('theme-mode') === 'dark' ? 'dark' : 'light';
const colorKey = input => themeMode.value === 'dark' ? input.id + '-dark' : input.id;

function loadPalette() {
  darkMode.setAttribute('aria-pressed', String(themeMode.value === 'dark'));
  for (const [input, , darkDefault] of colorFields) {
    const defaults = themeMode.value === 'dark' ? darkDefault : input.defaultValue;
    input.value = localStorage.getItem(colorKey(input)) ?? defaults;
  }
}

function applyAppearance() {
  const styles = document.documentElement.style;
  for (const [input, property] of colorFields) styles.setProperty(property, input.value);
  const [red, green, blue] = colorFields[0][0].value.slice(1).match(/../g).map(hex => parseInt(hex, 16));
  styles.colorScheme = red * 0.299 + green * 0.587 + blue * 0.114 < 128 ? 'dark' : 'light';
  const font = fontField.value.trim() || fontField.defaultValue;
  styles.setProperty('--font-family', `${CSS.escape(font)}, "DejaVu Sans Mono", monospace`);
}

for (const [input] of colorFields) {
  input.addEventListener('input', applyAppearance);
  input.addEventListener('change', () => localStorage.setItem(colorKey(input), input.value));
}
fontField.value = localStorage.getItem(fontField.id) ?? fontField.defaultValue;
fontField.addEventListener('input', applyAppearance);
fontField.addEventListener('change', () => localStorage.setItem(fontField.id, fontField.value));
function saveThemeMode() {
  localStorage.setItem(themeMode.id, themeMode.value);
  loadPalette();
  applyAppearance();
}

themeMode.addEventListener('change', saveThemeMode);
darkMode.addEventListener('click', () => {
  themeMode.value = themeMode.value === 'dark' ? 'light' : 'dark';
  saveThemeMode();
});
loadPalette();
applyAppearance();
byId('appearance-button').addEventListener('click', () => appearance.showModal());
byId('reset-appearance').addEventListener('click', () => {
  for (const [input] of colorFields) localStorage.removeItem(colorKey(input));
  localStorage.removeItem(fontField.id);
  fontField.value = fontField.defaultValue;
  loadPalette();
  applyAppearance();
});

byId('sync-photos').addEventListener('click', async event => {
  const button = event.currentTarget;
  const status = byId('sync-result');
  button.disabled = true;
  status.hidden = false;
  status.textContent = 'Contacting FolderSync…';
  try {
    const response = await fetch('/api/sync-photos', { method: 'POST' });
    status.textContent = (await response.json()).message;
  } catch {
    status.textContent = 'Could not contact FolderSync.';
  } finally {
    button.disabled = false;
  }
});

async function start() {
  loading = true;
  try {
    const summary = await get('/api/summary');
    if (summary.loading) {
      setTimeout(start, 1000);
      return;
    }
    library = summary;
    renderView();
    loading = false;
    showDetail();
  } catch {
    byId('status').textContent = 'Could not load the timeline. Retrying…';
    setTimeout(start, 3000);
  }
}
start();
