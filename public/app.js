const rows = document.querySelector('#issues');
const scroller = document.querySelector('#issue-scroll');
const connection = document.querySelector('#connection');
const search = document.querySelector('#issue-search');
const project = document.querySelector('#issue-project');
const status = document.querySelector('#issue-status');
const reset = document.querySelector('#reset-filters');
const count = document.querySelector('#issue-count');
const more = document.querySelector('#more');
const loadArea = document.querySelector('#load-area');
const sort = document.querySelector('#sort-created');
const sortDirection = document.querySelector('#sort-direction');
const createdHeading = document.querySelector('#created-heading');
const url = document.querySelector('#webhook-url');
const copy = document.querySelector('#copy');
const summaryIds = ['total-count', 'active-count', 'solved-count', 'attention-count'];
const summary = summaryIds.map(id => document.getElementById(id));
const expanded = new Set();
const pageSize = 15;
const dateFormat = new Intl.DateTimeFormat(undefined, {
  month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
});
const analysisText = {
  'parcel-simulation': 'The parcel carrier adapter opened its circuit in the simulation.',
  'workshop-simulation': 'The workshop availability endpoint intentionally delayed its response.',
};
let snapshot;
let visibleLimit = pageSize;
let direction = -1;
let lastSignature;

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function analysisCell(issue, key) {
  const cell = element('td', null, 'analysis-cell');
  const entry = issue.analysis;
  const countText = entry?.failedRequests
    ? entry.failedRequests + (entry.failedRequests === 1 ? ' carrier request returned' : ' carrier requests returned') + ' HTTP 503 in the correlated outage run.'
    : '';
  const descriptions = {
    davis: 'Dynatrace identified ' + (entry?.entityName || ('a root-cause entity of type ' + entry?.entityType)) + '.',
    'parcel-telemetry': 'The simulated carrier-adapter circuit opened and tracking requests failed.',
  };
  const text = descriptions[entry?.source] || analysisText[entry?.source];
  if (!text) {
    cell.textContent = '—';
    cell.classList.add('muted');
    return cell;
  }
  const details = element('details');
  details.open = expanded.has(key);
  const label = entry.source === 'davis' ? 'Davis root cause'
    : entry.source === 'parcel-telemetry' ? 'Correlated failure evidence' : 'Simulation notes';
  const toggle = element('summary', label);
  toggle.setAttribute('aria-label', 'View root cause analysis for ' + issue.externalId);
  details.append(toggle, element('p', text + (countText ? ' ' + countText : '')));
  details.addEventListener('toggle', () => {
    if (!details.isConnected) return;
    if (details.open) expanded.add(key);
    else expanded.delete(key);
  });
  cell.append(details);
  return cell;
}

function issueRow(issue, now) {
  const row = element('tr');
  const key = issue.source + ':' + issue.externalId;
  row.dataset.issueKey = key;
  const identity = element('th', null, 'issue-identity');
  identity.scope = 'row';
  identity.append(element('span', issue.title, 'issue-title'));
  identity.append(element('span', issue.externalId + (issue.source === 'demo' ? ' · Demo' : ''), 'issue-id'));
  const state = element('td');
  const chip = element('span', issue.status, 'status-chip');
  chip.dataset.status = issue.status;
  state.append(chip);
  const created = element('td', null, 'time-cell');
  const time = element('time', dateFormat.format(issue.createdAt));
  time.dateTime = new Date(issue.createdAt).toISOString();
  time.title = new Date(issue.createdAt).toLocaleString();
  created.append(time);
  const nextMinutes = issue.nextAt && Math.max(1, Math.ceil((issue.nextAt - now) / 60_000));
  const next = element('td', nextMinutes ? 'In ' + nextMinutes + ' min' : '—', 'time-cell muted');
  row.append(identity, element('td', issue.service || '—', 'service-cell'), state, created, next, analysisCell(issue, key));
  return row;
}

function updateProjectOptions(issues) {
  const services = [...new Set(issues.map(issue => issue.service).filter(Boolean))].sort(
    (left, right) => left.localeCompare(right),
  );
  const existing = [...project.options].slice(1).map(option => option.value);
  if (JSON.stringify(services) === JSON.stringify(existing)) return;
  const selected = project.value;
  project.replaceChildren(new Option('All services', ''), ...services.map(service => new Option(service, service)));
  if (services.includes(selected)) project.value = selected;
}

function render() {
  if (!snapshot) return;
  const { now, issues } = snapshot;
  const term = search.value.trim().toLowerCase();
  reset.hidden = !term && !project.value && !status.value;
  const matches = issues.filter(issue =>
    (!project.value || issue.service === project.value)
    && (!status.value || issue.status === status.value)
    && (!term || [issue.externalId, issue.title, issue.service, issue.source].some(
      value => value?.toLowerCase().includes(term),
    )),
  ).sort((a, b) => direction * (a.createdAt - b.createdAt) || a.externalId.localeCompare(b.externalId));
  const visible = matches.slice(0, visibleLimit);
  const signature = JSON.stringify(visible.map(issue => [
    issue, issue.nextAt && Math.ceil((issue.nextAt - now) / 60_000),
  ]));
  if (signature !== lastSignature) {
    const top = scroller.scrollTop;
    const left = scroller.scrollLeft;
    const active = document.activeElement;
    const focused = rows.contains(active) ? active.closest('tr')?.dataset.issueKey : null;
    if (visible.length) {
      rows.replaceChildren(...visible.map(issue => issueRow(issue, now)));
    } else {
      const row = element('tr');
      const cell = element('td', issues.length ? 'No issues match these filters.' : 'No issues yet.', 'empty');
      cell.colSpan = 6;
      row.append(cell);
      rows.replaceChildren(row);
    }
    if (focused) {
      const row = [...rows.children].find(node => node.dataset.issueKey === focused);
      (row?.querySelector('summary') ?? scroller).focus({ preventScroll: true });
    }
    scroller.scrollTop = top;
    scroller.scrollLeft = left;
    lastSignature = signature;
  }
  count.textContent = 'Showing ' + visible.length + ' of ' + matches.length +
    (matches.length === issues.length ? ' issues' : ' matching issues · ' + issues.length + ' total');
  loadArea.hidden = visible.length >= matches.length;
}

function applyFilters() {
  visibleLimit = pageSize;
  scroller.scrollTop = 0;
  render();
}
search.addEventListener('input', applyFilters);
project.addEventListener('change', applyFilters);
status.addEventListener('change', applyFilters);
reset.addEventListener('click', () => {
  search.value = project.value = status.value = '';
  applyFilters();
  search.focus();
});
sort.addEventListener('click', () => {
  direction *= -1;
  createdHeading.setAttribute('aria-sort', direction === -1 ? 'descending' : 'ascending');
  sortDirection.textContent = direction === -1 ? '↓' : '↑';
  applyFilters();
});

function loadMore() {
  if (loadArea.hidden) return;
  const restoreFocus = document.activeElement === more;
  visibleLimit += pageSize;
  render();
  if (restoreFocus && loadArea.hidden) scroller.focus({ preventScroll: true });
}
more.addEventListener('click', loadMore);
if ('IntersectionObserver' in window) {
  const observer = new IntersectionObserver(entries => {
    if (entries.some(entry => entry.isIntersecting)) loadMore();
  }, { root: scroller, rootMargin: '0px 0px 48px 0px' });
  observer.observe(loadArea);
}

async function refresh() {
  try {
    const response = await fetch('/api/issues');
    if (!response.ok) throw new Error('Could not read issues.');
    snapshot = await response.json();
    const { issues, webhookUrl, webhookPath } = snapshot;
    updateProjectOptions(issues);
    const values = [
      issues.length,
      issues.filter(issue => issue.level < 4).length,
      issues.filter(issue => issue.status === 'Solved').length,
      issues.filter(issue => issue.status === 'Unsolved' || issue.status === 'Stalled').length,
    ];
    summary.forEach((node, index) => { node.textContent = values[index]; });
    url.textContent = webhookUrl || new URL(webhookPath, location.origin).href;
    copy.disabled = false;
    render();
    connection.textContent = 'Live · refreshes every 5s';
    connection.dataset.state = 'live';
  } catch {
    connection.textContent = snapshot ? 'Refresh unavailable · retrying' : 'Unable to load issues · retrying';
    connection.dataset.state = 'offline';
    if (!snapshot) rows.querySelector('td').textContent = 'Issues will appear once the connection recovers.';
  } finally {
    setTimeout(refresh, 5000);
  }
}

let copyReset;
copy.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(url.textContent);
    copy.textContent = 'Copied';
  } catch {
    const range = document.createRange();
    range.selectNodeContents(url);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
    copy.textContent = 'URL selected';
  }
  clearTimeout(copyReset);
  copyReset = setTimeout(() => { copy.textContent = 'Copy URL'; }, 2500);
});

refresh();
