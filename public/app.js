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
