const byId = id => document.getElementById(id);
const timeline = byId('timeline');
const older = byId('older');
const detail = byId('detail');
const viewer = byId('viewer');
const select = byId('month-select');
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
  const days = viewDays();
  months = [...Map.groupBy(days, day => day.date.slice(0, 7))];
  select.replaceChildren(...months.map(([month]) => {
    const option = element('option', monthFormat.format(new Date(month + '-01')));
    option.value = month;
    return option;
  }));
  byId('page-title').textContent = labels[currentView];
  byId('jump').hidden = !months.length;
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
    older.hidden = true;
    return;
  }
  const [month, days] = group;
  const section = element('section', '', 'month');
  section.append(element('h2', monthFormat.format(new Date(month + '-01'))));
  for (const day of days) {
    const node = element('article', '', 'day');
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
    if (day.photos || day.routes) {
      node.dataset.date = day.date;
      dayObserver.observe(node);
    }
  }
  timeline.append(section);
  older.hidden = ++monthCursor >= months.length;
}

function makeDayHeader(day) {
  const header = element('header', '', 'day-header');
  const links = element('div', '', 'day-links');
  if (day.journal) links.append(link('Journal', 'journal=' + day.date));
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
  }
}, { rootMargin: '350px' });

async function fillPhotos(node) {
  const grid = node.querySelector('.grid');
  try {
    const data = await loadDay(node.dataset.date);
    grid.replaceChildren(...data.photos.map((media, index) => {
      const tile = element('button', '', 'tile');
      const image = element('img');
      image.alt = '';
      image.decoding = 'async';
      image.loading = 'lazy';
      image.src = '/thumb/' + media.id;
      image.addEventListener('error', () => {
        image.hidden = true;
        tile.append(element('span', 'Preview unavailable', 'failure'));
      });
      tile.type = 'button';
      tile.title = media.name;
      tile.setAttribute('aria-label', media.name);
      tile.append(image);
      if (media.video) tile.append(element('span', '▶', 'play'));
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
  media.src = (item.converted ? '/preview/' : '/media/') + item.id;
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

function drawRoute(segments) {
  const canvas = element('canvas', '', 'route-chart');
  canvas.width = 900;
  canvas.height = 520;
  canvas.setAttribute('aria-label', 'Outline of the walking route');
  canvas.setAttribute('role', 'img');
  let west = Infinity, east = -Infinity, south = Infinity, north = -Infinity;
  for (const segment of segments) {
    for (const [lon, lat] of segment) {
      west = Math.min(west, lon);
      east = Math.max(east, lon);
      south = Math.min(south, lat);
      north = Math.max(north, lat);
    }
  }
  const longitudeScale = Math.cos((south + north) * Math.PI / 360);
  const scale = Math.min(800 / Math.max((east - west) * longitudeScale, 0.00001),
    420 / Math.max(north - south, 0.00001));
  const xy = ([lon, lat]) => [450 + (lon - (west + east) / 2) * longitudeScale * scale,
    260 - (lat - (south + north) / 2) * scale];
  const ctx = canvas.getContext('2d');
  ctx.strokeStyle = '#226046';
  ctx.lineWidth = 5;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  for (const segment of segments) {
    ctx.beginPath();
    ctx.moveTo(...xy(segment[0]));
    for (const point of segment.slice(1)) ctx.lineTo(...xy(point));
    ctx.stroke();
  }
  for (const [point, color] of [[segments[0][0], '#226046'], [segments.at(-1).at(-1), '#9e5337']]) {
    ctx.beginPath();
    ctx.fillStyle = color;
    ctx.arc(...xy(point), 7, 0, Math.PI * 2);
    ctx.fill();
  }
  return canvas;
}

async function showDetail() {
  if (!library || loading) return;
  const hash = location.hash.slice(1);
  const [kind, value] = hash.split('=');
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
      content.replaceChildren(drawRoute(route.segments), paragraph);
      return;
    }
    const day = await loadDay(encodeURIComponent(value));
    if (location.hash.slice(1) !== hash || !detail.open) return;
    title.textContent += ' · ' + formatDay(value);
    if (kind === 'journal') {
      content.replaceChildren(...day.journal.map(text => element('p', text, 'entry')));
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
older.addEventListener('click', appendMonth);
new IntersectionObserver(entries => {
  if (entries.some(entry => entry.isIntersecting)) appendMonth();
}, { rootMargin: '450px' }).observe(older);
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
  if (location.hash.slice(1) === detailHash) history.replaceState(null, '', location.pathname);
});
window.addEventListener('hashchange', showDetail);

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
