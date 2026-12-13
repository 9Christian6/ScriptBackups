import { Calendar } from '@fullcalendar/core'
import dayGridPlugin from '@fullcalendar/daygrid'
import timeGridPlugin from '@fullcalendar/timegrid'
import interactionPlugin from '@fullcalendar/interaction'
import ICAL from 'ical.js'
import './style.css'

const $ = selector => document.querySelector(selector)
const status = $('#status')
const login = $('#login')
const editor = $('#editor')
const form = $('#event-form')
const settings = $('#settings')
const preferencesForm = $('#preferences-form')
const settingsMessage = $('#settings-message')
const credentials = JSON.parse(sessionStorage.getItem('calendarCredentials') || 'null')
const defaultPreferences = { defaultView: 'timeGridWeek', firstDay: 1, hourCycle: '24', weekends: true }
let preferences
try {
  preferences = { ...defaultPreferences, ...JSON.parse(localStorage.getItem('calendarPreferences') || '{}') }
} catch {
  preferences = { ...defaultPreferences }
}
if (!['timeGridWeek', 'dayGridMonth', 'timeGridDay'].includes(preferences.defaultView)) preferences.defaultView = defaultPreferences.defaultView
if (![0, 1, 6].includes(preferences.firstDay)) preferences.firstDay = defaultPreferences.firstDay
if (!['12', '24'].includes(preferences.hourCycle)) preferences.hourCycle = defaultPreferences.hourCycle
if (typeof preferences.weekends !== 'boolean') preferences.weekends = defaultPreferences.weekends
let auth = credentials
let collections = []
let selectedEvent = null

function authorization() {
  return `Basic ${btoa(unescape(encodeURIComponent(`${auth.username}:${auth.token}`)))}`
}

async function request(path, options = {}) {
  const headers = new Headers(options.headers || {})
  headers.set('Authorization', authorization())
  const response = await fetch(path, { ...options, headers })
  if (!response.ok) throw new Error(`Calendar server returned ${response.status}`)
  return response
}

function elements(node, namespace, name) {
  return Array.from(node.getElementsByTagNameNS(namespace, name))
}
const dav = 'DAV:'
const caldav = 'urn:ietf:params:xml:ns:caldav'

async function loadCalendars() {
  const previous = new Map(collections.map(collection => [collection.href, collection.enabled]))
  const user = encodeURIComponent(auth.username)
  const response = await request(`/caldav/principal/${user}/`, {
    method: 'PROPFIND', headers: { Depth: '1', 'Content-Type': 'application/xml' },
    body: '<?xml version="1.0"?><d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><d:displayname/><d:resourcetype/></d:prop></d:propfind>'
  })
  const xml = new DOMParser().parseFromString(await response.text(), 'application/xml')
  collections = elements(xml, dav, 'response').filter(item => elements(item, caldav, 'calendar').length).map(item => {
    const href = elements(item, dav, 'href')[0].textContent
    const older = href.includes('/recovered-57e7dc08/')
    return { href, name: elements(item, dav, 'displayname')[0]?.textContent || (older ? 'Older calendar copy' : href.includes('/recovered-2250e733/') ? 'Personal (recovered)' : decodeURIComponent(href.split('/').filter(Boolean).at(-1))), enabled: previous.has(href) ? previous.get(href) : !older }
  })
  const list = $('#calendars')
  list.replaceChildren()
  form.elements.calendar.replaceChildren()
  for (const collection of collections) {
    const label = document.createElement('label')
    const checkbox = document.createElement('input')
    checkbox.type = 'checkbox'; checkbox.checked = collection.enabled
    checkbox.addEventListener('change', () => { collection.enabled = checkbox.checked; calendar.refetchEvents() })
    label.append(checkbox, document.createTextNode(collection.name))
    list.append(label)
    form.elements.calendar.add(new Option(collection.name, collection.href))
  }
  if (!collections.length) status.textContent = 'No calendars found. Create one in Calendar settings.'
  renderSettingsCalendars()
}

function toIcalUtc(date) {
  return date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z')
}

async function getEvents(range) {
  const events = []
  for (const collection of collections.filter(c => c.enabled)) {
    const query = `<?xml version="1.0"?><c:calendar-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><d:getetag/><c:calendar-data/></d:prop><c:filter><c:comp-filter name="VCALENDAR"><c:comp-filter name="VEVENT"><c:time-range start="${toIcalUtc(range.start)}" end="${toIcalUtc(range.end)}"/></c:comp-filter></c:comp-filter></c:filter></c:calendar-query>`
    const response = await request(collection.href, { method: 'REPORT', headers: { Depth: '1', 'Content-Type': 'application/xml' }, body: query })
    const xml = new DOMParser().parseFromString(await response.text(), 'application/xml')
    for (const item of elements(xml, dav, 'response')) {
      const data = elements(item, caldav, 'calendar-data')[0]?.textContent
      if (!data) continue
      const href = elements(item, dav, 'href')[0]?.textContent
      const etag = elements(item, dav, 'getetag')[0]?.textContent
      try {
        const component = new ICAL.Component(ICAL.parse(data))
        const subevents = component.getAllSubcomponents('vevent')
        const masterComponent = subevents.find(event => !event.hasProperty('recurrence-id'))
        if (!masterComponent) continue
        const event = new ICAL.Event(masterComponent)
        for (const exception of subevents.filter(value => value.hasProperty('recurrence-id'))) event.relateException(new ICAL.Event(exception))
        const recurring = event.isRecurring()
        const add = (start, end) => events.push({ title: event.summary || '(No title)', start: start.toJSDate(), end: end.toJSDate(), allDay: start.isDate, extendedProps: { href, etag, data, recurring, collection: collection.href } })
        if (recurring) {
          const iterator = event.iterator()
          let occurrence, count = 0
          while ((occurrence = iterator.next()) && count++ < 50000) {
            if (occurrence.toJSDate() >= range.end) break
            const details = event.getOccurrenceDetails(occurrence)
            if (details.endDate.toJSDate() > range.start) add(details.startDate, details.endDate)
          }
        } else if (event.startDate && event.endDate) add(event.startDate, event.endDate)
      } catch (error) { console.error('Unable to display a calendar event', error) }
    }
  }
  return events
}

const calendar = new Calendar($('#calendar'), {
  plugins: [dayGridPlugin, timeGridPlugin, interactionPlugin], initialView: preferences.defaultView, firstDay: preferences.firstDay,
  weekends: preferences.weekends, eventTimeFormat: { hour: 'numeric', minute: '2-digit', hour12: preferences.hourCycle === '12' },
  slotLabelFormat: { hour: 'numeric', minute: '2-digit', hour12: preferences.hourCycle === '12' },
  height: '100%', nowIndicator: true, selectable: true,
  headerToolbar: { left: 'prev,next today', center: 'title', right: 'dayGridMonth,timeGridWeek,timeGridDay' },
  events: (range, success, failure) => getEvents(range).then(success).catch(error => { status.textContent = error.message; failure(error) }),
  dateClick: info => openEditor(null, info.date),
  eventClick: info => openEditor(info.event)
})
calendar.render()

function escapeXml(value) {
  return value.replace(/[<>&"']/g, char => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[char])
}

function newId() {
  if (crypto.randomUUID) return crypto.randomUUID()
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  bytes[6] = (bytes[6] & 15) | 64
  bytes[8] = (bytes[8] & 63) | 128
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

function renderSettingsCalendars() {
  const list = $('#settings-calendars')
  list.replaceChildren()
  for (const collection of collections) {
    const row = document.createElement('form')
    row.className = 'settings-calendar-row'
    const name = document.createElement('input')
    name.value = collection.name
    name.required = true
    name.maxLength = 120
    name.setAttribute('aria-label', `Name of ${collection.name}`)
    const rename = document.createElement('button')
    rename.type = 'submit'
    rename.textContent = 'Rename'
    const exportButton = document.createElement('button')
    exportButton.type = 'button'
    exportButton.textContent = 'Export .ics'
    exportButton.addEventListener('click', async () => {
      exportButton.disabled = true
      try {
        const response = await request(collection.href)
        const blob = await response.blob()
        const url = URL.createObjectURL(blob)
        const link = document.createElement('a')
        link.href = url
        link.download = `${collection.name.replace(/[\\/\x00-\x1f]/g, '_')}.ics`
        link.click()
        setTimeout(() => URL.revokeObjectURL(url), 1000)
        settingsMessage.textContent = 'Calendar export downloaded.'
      } catch (error) {
        settingsMessage.textContent = `Export failed. ${error.message}`
      } finally {
        exportButton.disabled = false
      }
    })
    row.addEventListener('submit', async event => {
      event.preventDefault()
      const newName = name.value.trim()
      if (!newName) { name.setCustomValidity('Enter a calendar name.'); name.reportValidity(); return }
      name.setCustomValidity('')
      rename.disabled = true
      try {
        const response = await request(collection.href, {
          method: 'PROPPATCH', headers: { 'Content-Type': 'application/xml' },
          body: `<?xml version="1.0"?><d:propertyupdate xmlns:d="DAV:"><d:set><d:prop><d:displayname>${escapeXml(newName)}</d:displayname></d:prop></d:set></d:propertyupdate>`
        })
        const xml = new DOMParser().parseFromString(await response.text(), 'application/xml')
        const propertyStatus = elements(xml, dav, 'propstat').find(item => elements(item, dav, 'displayname').length)
        const statusText = propertyStatus && elements(propertyStatus, dav, 'status')[0]?.textContent
        if (!statusText || !/\s2\d\d\s/.test(statusText)) throw new Error('The server did not accept the calendar name.')
        await loadCalendars()
        settingsMessage.textContent = 'Calendar renamed.'
      } catch (error) {
        settingsMessage.textContent = `Rename failed. ${error.message}`
      } finally {
        rename.disabled = false
      }
    })
    name.addEventListener('input', () => name.setCustomValidity(''))
    row.append(name, rename, exportButton)
    list.append(row)
  }
}

$('#open-settings').addEventListener('click', () => {
  preferencesForm.elements.defaultView.value = preferences.defaultView
  preferencesForm.elements.firstDay.value = String(preferences.firstDay)
  preferencesForm.elements.hourCycle.value = preferences.hourCycle
  preferencesForm.elements.weekends.checked = preferences.weekends
  $('#caldav-url').value = `${location.origin}/caldav/principal/${encodeURIComponent(auth.username)}/`
  $('#connection-note').textContent = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)
    ? 'For another device, replace the local address with this computer’s network address.' : ''
  settingsMessage.textContent = ''
  renderSettingsCalendars()
  settings.showModal()
})
$('#close-settings').addEventListener('click', () => settings.close())
preferencesForm.addEventListener('submit', event => {
  event.preventDefault()
  preferences = { defaultView: preferencesForm.elements.defaultView.value, firstDay: Number(preferencesForm.elements.firstDay.value), hourCycle: preferencesForm.elements.hourCycle.value, weekends: preferencesForm.elements.weekends.checked }
  localStorage.setItem('calendarPreferences', JSON.stringify(preferences))
  calendar.setOption('firstDay', preferences.firstDay)
  calendar.setOption('weekends', preferences.weekends)
  calendar.setOption('eventTimeFormat', { hour: 'numeric', minute: '2-digit', hour12: preferences.hourCycle === '12' })
  calendar.setOption('slotLabelFormat', { hour: 'numeric', minute: '2-digit', hour12: preferences.hourCycle === '12' })
  calendar.changeView(preferences.defaultView)
  settingsMessage.textContent = 'Display settings saved in this browser.'
})
$('#create-calendar-form').addEventListener('submit', async event => {
  event.preventDefault()
  const name = event.target.elements.name.value.trim()
  if (!name) { event.target.elements.name.setCustomValidity('Enter a calendar name.'); event.target.elements.name.reportValidity(); return }
  const button = event.target.querySelector('button')
  button.disabled = true
  try {
    const href = `/caldav/principal/${encodeURIComponent(auth.username)}/${newId()}/`
    await request(href, { method: 'MKCALENDAR', headers: { 'Content-Type': 'application/xml' }, body: `<?xml version="1.0"?><c:mkcalendar xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:set><d:prop><d:displayname>${escapeXml(name)}</d:displayname></d:prop></d:set></c:mkcalendar>` })
    event.target.reset()
    await loadCalendars()
    settingsMessage.textContent = 'Calendar created.'
  } catch (error) {
    settingsMessage.textContent = `Creation failed. ${error.message}`
  } finally {
    button.disabled = false
  }
})
$('#create-calendar-form').elements.name.addEventListener('input', event => event.target.setCustomValidity(''))

function localInput(date) {
  const shifted = new Date(date.getTime() - date.getTimezoneOffset() * 60000)
  return shifted.toISOString().slice(0, 16)
}

function openEditor(event, date = new Date()) {
  selectedEvent = event
  form.reset(); $('#editor-error').textContent = ''
  $('#editor-title').textContent = event ? 'Edit event' : 'New event'
  $('#delete-event').hidden = !event
  if (event?.extendedProps.recurring || event?.allDay) {
    status.textContent = 'Recurring and all-day events can be viewed here. Edit them in a CalDAV client to preserve their details.'
    return
  }
  const start = event?.start || date
  form.elements.start.value = localInput(start)
  form.elements.end.value = localInput(event?.end || new Date(start.getTime() + 3600000))
  if (event) {
    const component = new ICAL.Component(ICAL.parse(event.extendedProps.data)).getFirstSubcomponent('vevent')
    form.elements.summary.value = component.getFirstPropertyValue('summary') || ''
    form.elements.location.value = component.getFirstPropertyValue('location') || ''
    form.elements.description.value = component.getFirstPropertyValue('description') || ''
    form.elements.calendar.value = event.extendedProps.collection
  }
  form.elements.calendar.disabled = Boolean(event)
  editor.showModal()
}

form.addEventListener('submit', async event => {
  event.preventDefault()
  const start = new Date(form.elements.start.value), end = new Date(form.elements.end.value)
  if (end <= start) { $('#editor-error').textContent = 'The end must be after the start.'; return }
  try {
    const doc = selectedEvent ? new ICAL.Component(ICAL.parse(selectedEvent.extendedProps.data)) : new ICAL.Component(['vcalendar', [], []])
    let item = doc.getFirstSubcomponent('vevent')
    if (!item) {
      doc.addPropertyWithValue('version', '2.0'); doc.addPropertyWithValue('prodid', '-//Standalone Calendar//EN')
      item = new ICAL.Component('vevent'); doc.addSubcomponent(item)
      item.addPropertyWithValue('uid', newId()); item.addPropertyWithValue('dtstamp', ICAL.Time.fromJSDate(new Date(), true))
    }
    for (const name of ['summary', 'location', 'description']) item.updatePropertyWithValue(name, form.elements[name].value)
    item.updatePropertyWithValue('dtstart', ICAL.Time.fromJSDate(start, true)); item.updatePropertyWithValue('dtend', ICAL.Time.fromJSDate(end, true))
    const href = selectedEvent?.extendedProps.href || `${form.elements.calendar.value.replace(/\/?$/, '/')}${newId()}.ics`
    const condition = selectedEvent ? { 'If-Match': selectedEvent.extendedProps.etag } : { 'If-None-Match': '*' }
    await request(href, { method: 'PUT', headers: { 'Content-Type': 'text/calendar; charset=utf-8', ...condition }, body: doc.toString() })
    editor.close(); calendar.refetchEvents(); status.textContent = ''
  } catch (error) { $('#editor-error').textContent = `${error.message}. Refresh and try again.` }
})
$('#delete-event').addEventListener('click', async () => {
  if (!selectedEvent || !confirm('Delete this event?')) return
  try { await request(selectedEvent.extendedProps.href, { method: 'DELETE', headers: { 'If-Match': selectedEvent.extendedProps.etag } }); editor.close(); calendar.refetchEvents() }
  catch (error) { $('#editor-error').textContent = error.message }
})
$('#cancel-event').addEventListener('click', () => editor.close())
$('#new-event').addEventListener('click', () => openEditor(null))
$('#disconnect').addEventListener('click', () => { sessionStorage.removeItem('calendarCredentials'); location.reload() })
$('#login-form').addEventListener('submit', async event => {
  event.preventDefault()
  auth = { username: event.target.elements.username.value, token: event.target.elements.token.value }
  try { await loadCalendars(); sessionStorage.setItem('calendarCredentials', JSON.stringify(auth)); login.close(); calendar.refetchEvents(); status.textContent = '' }
  catch (error) { status.textContent = error.message; alert('Could not connect. Check the username and app token.') }
})
if (auth) loadCalendars().then(() => calendar.refetchEvents()).catch(() => { sessionStorage.removeItem('calendarCredentials'); login.showModal() })
else login.showModal()
