const statusBox = document.querySelector('#status');
const tbody = document.querySelector('#jobs');
const send = document.querySelector('#send');

async function api(url, options) {
  const response = await fetch(url, options);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error?.message || 'Ошибка ' + response.status);
  return data;
}

function cell(text) {
  const td = document.createElement('td');
  td.textContent = text;
  return td;
}

function row(job) {
  const tr = document.createElement('tr');
  tr.append(cell(job.id), cell(job.state), cell(job.createdAt), cell(job.finishedAt ?? '—'),
            cell(JSON.stringify(job.params)));
  const last = document.createElement('td');
  if (job.error) last.textContent = job.error.code + ': ' + job.error.message;
  else if (job.summary) last.textContent = 'предупреждений: ' + job.summary.alertCount + ' ';
  for (const r of job.results) {
    const a = document.createElement('a');
    a.href = r.url;
    a.download = r.name;
    a.textContent = r.name + ' (' + r.size + ' Б)';
    last.append(a);
  }
  tr.append(last);
  return tr;
}

async function refresh() {
  try {
    const { jobs } = await api('/api/jobs');
    tbody.replaceChildren(...jobs.map(row));
  } catch (error) {
    statusBox.textContent = error.message;
  }
}

document.querySelector('#refresh').onclick = refresh;

document.querySelector('#form').onsubmit = async (event) => {
  event.preventDefault();
  const file = document.querySelector('#file').files[0];
  if (!file) { statusBox.textContent = 'Выберите файл'; return; }
  const data = new FormData();
  data.append('files', file);
  data.append('params', JSON.stringify({
    windowSeconds: Number(document.querySelector('#win').value),
    threshold: Number(document.querySelector('#thr').value),
  }));
  send.disabled = true;
  statusBox.textContent = 'Отправка…';
  try {
    const job = await api('/api/jobs', { method: 'POST', body: data });
    statusBox.textContent = 'Задание принято: ' + job.id;
  } catch (error) {
    statusBox.textContent = error.message;
  } finally {
    send.disabled = false;
    refresh();
  }
};

refresh();
setInterval(refresh, 2000);
