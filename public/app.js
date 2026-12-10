const board = document.querySelector('#board');
const connection = document.querySelector('#connection');
const url = document.querySelector('#webhook-url');
const copy = document.querySelector('#copy');
const levels = ['Open', 'Triaged', 'In progress', 'Outcome'];

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (className) node.className = className;
  return node;
}

const pageSize = 6;
const expandedAnalysis = new Set();

function issueCard(issue, now) {
  const item = element('article', null, 'issue');
  item.append(element('p', issue.externalId, 'issue-id'), element('h3', issue.title));
  if (issue.service) item.append(element('p', issue.service, 'service'));
  if (issue.nextAt) {
    item.append(element('p', 'Next stage in ' + Math.max(1, Math.ceil((issue.nextAt - now) / 60_000)) + ' min', 'timing'));
  } else {
    item.append(element('p', issue.status, 'outcome ' + issue.status.toLowerCase()));
  }
  if (issue.analysis) {
    const section = element('details', null, 'analysis');
    const key = issue.source + ':' + issue.externalId;
    section.dataset.issueKey = key;
    section.open = expandedAnalysis.has(key);
    section.addEventListener('toggle', () => {
      if (!section.isConnected) return;
      if (section.open) expandedAnalysis.add(key);
      else expandedAnalysis.delete(key);
    });
    const descriptions = {
      davis: 'Dynatrace identified the root-cause entity type: ' + issue.analysis.entityType + '.',
      'parcel-simulation': 'Simulated cause: the parcel carrier adapter opened its circuit.',
      'workshop-simulation': 'Simulated cause: the workshop availability endpoint intentionally delayed its response.',
    };
    const description = descriptions[issue.analysis.source];
    section.append(
      element('summary', 'Root cause analysis'),
      element('p', description),
    );
    item.append(section);
  }
  return item;
}

const columns = levels.map((name, index) => {
  const column = element('section', null, 'column');
  const heading = element('h2', name);
  heading.id = 'stage-' + index;
  const count = element('span', '0', 'count');
  heading.append(count);

  const scroller = element('div', null, 'issue-scroll');
  scroller.tabIndex = 0;
  scroller.setAttribute('role', 'region');
  scroller.setAttribute('aria-labelledby', heading.id);
  const list = element('div', null, 'issue-list');
  const more = element('button', 'Show more', 'show-more');
  more.type = 'button';
  more.hidden = true;
  const footer = element('div', null, 'stage-footer');
  scroller.append(list, more);
  column.append(heading, scroller, footer);
  board.append(column);

  const stage = { scroller, list, more, count, footer, limit: pageSize, issues: [], now: 0 };
  function reveal() {
    if (stage.limit >= stage.issues.length) return;
    const next = stage.issues.slice(stage.limit, stage.limit + pageSize);
    stage.limit += pageSize;
    list.append(...next.map(issue => issueCard(issue, stage.now)));
    updateFooter(stage);
  }

  more.addEventListener('click', reveal);
  if ('IntersectionObserver' in window) {
    const observer = new IntersectionObserver(entries => {
      if (!more.hidden && entries.some(entry => entry.isIntersecting)) reveal();
    }, { root: scroller, rootMargin: '0px 0px 36px 0px' });
    observer.observe(more);
  }
  return stage;
});

function updateFooter(stage) {
  const total = stage.issues.length;
  const shown = Math.min(stage.limit, total);
  stage.more.hidden = shown === total;
  stage.footer.textContent = total ? 'Showing ' + shown + ' of ' + total : '0 issues';
}

function render({ now, issues, webhookUrl, webhookPath }) {
  url.textContent = webhookUrl || new URL(webhookPath, location.origin).href;
  copy.disabled = false;
  for (const [index, stage] of columns.entries()) {
    stage.issues = issues.filter(issue => issue.level === index + 1);
    stage.now = now;
    stage.count.textContent = stage.issues.length;
    const visible = stage.issues.slice(0, stage.limit);
    const signature = JSON.stringify(visible.map(issue => [
      issue, issue.nextAt ? Math.ceil((issue.nextAt - now) / 60_000) : null,
    ]));
    if (signature !== stage.signature || stage.list.children.length !== visible.length) {
      const scrollTop = stage.scroller.scrollTop;
      const active = document.activeElement;
      const focusedKey = stage.list.contains(active) ? active.closest('details')?.dataset.issueKey : null;
      stage.list.replaceChildren(...(visible.length
        ? visible.map(issue => issueCard(issue, now))
        : [element('p', 'No issues at this stage.', 'empty')]));
      if (focusedKey) {
        const detail = [...stage.list.querySelectorAll('details')].find(node => node.dataset.issueKey === focusedKey);
        (detail?.querySelector('summary') ?? stage.scroller).focus({ preventScroll: true });
      }
      stage.scroller.scrollTop = scrollTop;
      stage.signature = signature;
    }
    updateFooter(stage);
  }
}

async function refresh() {
  try {
    const response = await fetch('/api/issues');
    if (!response.ok) throw Error();
    render(await response.json());
    connection.textContent = 'Live · refreshes every 5s';
    connection.dataset.state = 'live';
  } catch {
    connection.textContent = 'Updates unavailable';
    connection.dataset.state = 'offline';
  } finally {
    setTimeout(refresh, 5000);
  }
}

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
  setTimeout(() => { copy.textContent = 'Copy URL'; }, 2500);
});

refresh();
