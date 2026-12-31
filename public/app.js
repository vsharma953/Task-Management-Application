const $ = (selector) => document.querySelector(selector);
const COLUMNS = { todo: 'To do', progress: 'In progress', done: 'Done' };

let tasks = [];
let editingId = null;
let registering = false;
let socket = null;

// ---------- API helper ----------
async function api(url, method = 'GET', body) {
  const res = await fetch(url, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined
  });
  const data = res.status === 204 ? null : await res.json().catch(() => null);
  if (!res.ok) {
    if (res.status === 401 && !url.includes('/login')) showAuth();
    throw new Error(data?.error || 'Something went wrong.');
  }
  return data;
}

// ---------- Views ----------
function showAuth() {
  if (socket) { socket.onclose = null; socket.close(); socket = null; }
  tasks = [];
  $('#board').replaceChildren();
  $('#taskDialog').close();
  $('#appView').hidden = true;
  $('#authView').hidden = false;
}

async function showApp(user) {
  $('#authView').hidden = true;
  $('#appView').hidden = false;
  $('#userName').textContent = user.name;
  connectLive();
  await loadTasks();
}

async function loadTasks() {
  try {
    tasks = await api('/api/tasks');
    $('#pageError').textContent = '';
    render();
  } catch (err) {
    $('#pageError').textContent = err.message;
  }
}

// ---------- Live updates ----------
function connectLive() {
  if (socket) { socket.onclose = null; socket.close(); }
  const protocol = location.protocol === 'https:' ? 'wss' : 'ws';
  socket = new WebSocket(`${protocol}://${location.host}/ws`);
  socket.onopen = () => { setLive(true); loadTasks(); };
  socket.onmessage = loadTasks;
  socket.onclose = (event) => {
    setLive(false);
    if (event.code === 4001) return showAuth();
    setTimeout(() => { if (!$('#appView').hidden) connectLive(); }, 3000);
  };
}

function setLive(on) {
  $('#live').textContent = on ? 'Live' : 'Offline';
  $('#live').classList.toggle('on', on);
}

// ---------- Rendering (textContent keeps user input safe from XSS) ----------
function el(tag, className, content) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (content) node.textContent = content;
  return node;
}

function today() {
  const d = new Date();
  return new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

function render() {
  const query = $('#search').value.trim().toLowerCase();
  const priority = $('#priorityFilter').value;
  const visible = tasks.filter((t) =>
    (!priority || t.priority === priority) &&
    (t.title + ' ' + t.description).toLowerCase().includes(query));

  $('#board').replaceChildren(...Object.entries(COLUMNS).map(([status, label]) => {
    const list = visible.filter((t) => t.status === status);
    const column = el('div', 'column');
    column.append(el('h2', '', `${label} (${list.length})`));
    column.append(...(list.length ? list.map(taskCard) : [el('p', 'empty', 'No tasks here')]));
    return column;
  }));

  const done = tasks.filter((t) => t.status === 'done').length;
  $('#progressText').textContent = `${done} of ${tasks.length} tasks completed`;
  $('#progressBar').style.width = tasks.length ? `${(done / tasks.length) * 100}%` : '0';
}

function taskCard(task) {
  const card = el('article', `task ${task.priority}`);
  card.append(el('h3', '', task.title));
  if (task.description) card.append(el('p', '', task.description));

  const overdue = task.due_date && task.due_date < today() && task.status !== 'done';
  const due = task.due_date ? ` · Due ${task.due_date}${overdue ? ' (overdue)' : ''}` : '';
  card.append(el('div', `meta${overdue ? ' overdue' : ''}`, `${task.priority.toUpperCase()} priority${due}`));

  const select = el('select');
  select.setAttribute('aria-label', 'Change status');
  for (const [value, label] of Object.entries(COLUMNS)) {
    select.add(new Option(label, value, false, value === task.status));
  }
  select.onchange = () => change(`/api/tasks/${task.id}`, 'PUT', { status: select.value });

  const edit = el('button', 'btn', 'Edit');
  edit.onclick = () => openDialog(task);
  const remove = el('button', 'btn', 'Delete');
  remove.onclick = () => {
    if (confirm(`Delete "${task.title}"?`)) change(`/api/tasks/${task.id}`, 'DELETE');
  };

  const actions = el('div', 'actions');
  actions.append(select, edit, remove);
  card.append(actions);
  return card;
}

async function change(url, method, body) {
  try {
    await api(url, method, body);
    await loadTasks();
  } catch (err) {
    await loadTasks();
    $('#pageError').textContent = err.message;
  }
}

// ---------- Task dialog ----------
function openDialog(task) {
  const form = $('#taskForm');
  form.reset();
  editingId = task?.id ?? null;
  if (task) {
    for (const key of ['title', 'description', 'status', 'priority', 'due_date']) {
      form.elements[key].value = task[key];
    }
  }
  $('#dialogTitle').textContent = task ? 'Edit task' : 'New task';
  $('#taskError').textContent = '';
  $('#taskDialog').showModal();
}

$('#taskForm').onsubmit = async (event) => {
  event.preventDefault();
  const body = Object.fromEntries(new FormData(event.target));
  try {
    await api(editingId ? `/api/tasks/${editingId}` : '/api/tasks', editingId ? 'PUT' : 'POST', body);
    $('#taskDialog').close();
    await loadTasks();
  } catch (err) {
    $('#taskError').textContent = err.message;
  }
};

// ---------- Auth ----------
$('#authSwitch').onclick = () => {
  registering = !registering;
  const form = $('#authForm');
  $('#nameField').hidden = !registering;
  form.elements.name.required = registering;
  form.elements.password.autocomplete = registering ? 'new-password' : 'current-password';
  $('#authSubtitle').textContent = registering ? 'Create your account.' : 'Log in to manage your tasks.';
  $('#authSubmit').textContent = registering ? 'Sign up' : 'Log in';
  $('#authSwitch').textContent = registering ? 'Already have an account? Log in' : 'New here? Create an account';
  $('#authError').textContent = '';
};

$('#authForm').onsubmit = async (event) => {
  event.preventDefault();
  const form = event.target;
  $('#authError').textContent = '';
  try {
    const body = Object.fromEntries(new FormData(form));
    const user = await api(`/api/auth/${registering ? 'register' : 'login'}`, 'POST', body);
    form.reset();
    await showApp(user);
  } catch (err) {
    $('#authError').textContent = err.message;
  }
};

$('#logoutBtn').onclick = async () => {
  try {
    await api('/api/auth/logout', 'POST');
    showAuth();
  } catch (err) {
    $('#pageError').textContent = err.message;
  }
};

$('#newBtn').onclick = () => openDialog();
$('#cancelBtn').onclick = () => $('#taskDialog').close();
$('#search').oninput = render;
$('#priorityFilter').onchange = render;

api('/api/auth/me').then(showApp).catch(showAuth);
