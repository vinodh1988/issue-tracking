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

function render({ now, issues, webhookUrl, webhookPath }) {
  url.textContent = webhookUrl || new URL(webhookPath, location.origin).href;
  copy.disabled = false;
  const openDetails = new Set([...board.querySelectorAll('details[open]')].map(node => node.dataset.issueKey));
  board.replaceChildren(...levels.map((name, index) => {
    const group = issues.filter(issue => issue.level === index + 1);
    const column = element('section', null, 'column');
    const heading = element('h2', name);
    heading.append(element('span', group.length, 'count'));
    column.append(heading);
    for (const issue of group) {
      const item = element('article', null, 'issue');
      item.append(
        element('p', issue.externalId, 'issue-id'),
        element('h3', issue.title),
      );
      if (issue.service) item.append(element('p', issue.service, 'service'));
      if (issue.nextAt) {
        item.append(element('p', 'Next stage in ' + Math.ceil((issue.nextAt - now) / 60_000) + ' min', 'timing'));
      } else {
        item.append(element('p', issue.status, 'outcome ' + issue.status.toLowerCase()));
      }
      if (issue.analysis) {
        const section = element('details', null, 'analysis');
        section.dataset.issueKey = issue.source + ':' + issue.externalId;
        section.open = openDetails.has(section.dataset.issueKey);
        const davis = issue.analysis.source === 'davis';
        section.append(
          element('summary', 'Root cause analysis'),
          element('p', davis
            ? 'Dynatrace identified the root-cause entity type: ' + issue.analysis.entityType + '.'
            : 'Simulated cause: the parcel carrier adapter opened its circuit. This delivery has no Dynatrace root-cause entity.'),
        );
        item.append(section);
      }
      column.append(item);
    }
    if (!group.length) column.append(element('p', 'No issues at this stage.', 'empty'));
    return column;
  }));
}

async function refresh() {
  try {
    const response = await fetch('/api/issues');
    if (!response.ok) throw Error();
    render(await response.json());
    connection.textContent = 'Live';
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
