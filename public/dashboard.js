const nav = document.querySelector('#dashboard-nav');
const pageTitle = document.querySelector('#page-title');
const pageContent = document.querySelector('#page-content');
const notice = document.querySelector('#notice');
const dialog = document.querySelector('#record-dialog');
const dialogContent = document.querySelector('#dialog-content');
let currentType;
let activeAttendanceScanner = null;
let analyticsResizeObserver = null;
let notificationNextCursor = null;
let notificationHasMore = false;
let notificationLoading = false;
let qrLibraryPromise;

function loadQrLibrary() {
  if (typeof window.Html5Qrcode === 'function') return Promise.resolve();
  if (!qrLibraryPromise) {
    qrLibraryPromise = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = '/vendor/html5-qrcode/html5-qrcode.min.js?v=2.3.9';
      script.async = true;
      script.onload = () => typeof window.Html5Qrcode === 'function' ? resolve() : reject(new Error('The QR scanner could not be initialized.'));
      script.onerror = () => reject(new Error('The webcam scanner did not load. You can still use a USB QR scanner.'));
      document.head.append(script);
    });
  }
  return qrLibraryPromise;
}

async function stopAttendanceCamera() {
  if (!activeAttendanceScanner) return;
  try { await activeAttendanceScanner.dispose(); } catch {}
  activeAttendanceScanner = null;
}

async function api(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: { ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...options.headers }
  });
  const result = response.headers.get('content-type')?.includes('application/json') ? await response.json() : {};
  if (!response.ok) {
    const error = new Error(result.error || 'The request could not be completed.');
    error.status = response.status;
    throw error;
  }
  return result;
}

async function loadNotificationCount() {
  const { unreadCount } = await api('/api/notifications/unread-count');
  const count = document.querySelector('#notification-count');
  count.textContent = unreadCount ? (unreadCount > 99 ? '99+' : String(unreadCount)) : '';
  document.querySelector('#notification-bell').setAttribute('aria-label', unreadCount ? `${unreadCount} unread notifications` : 'Notifications');
}

async function loadNotificationPage(append = false) {
  if (notificationLoading) return;
  notificationLoading = true;
  const list = document.querySelector('#notification-list');
  const more = document.querySelector('#notification-more');
  try {
    const query = new URLSearchParams({ limit: '10' });
    if (append && notificationNextCursor) query.set('beforeId', notificationNextCursor);
    const data = await api(`/api/notifications?${query}`);
    if (!append) list.replaceChildren();
    for (const item of data.items) {
      const entry = document.createElement('button');
      entry.type = 'button';
      entry.className = `notification-entry${item.isRead ? '' : ' unread'}`;
      const title = document.createElement('strong'); title.textContent = item.title;
      const message = document.createElement('span'); message.textContent = item.message;
      const date = document.createElement('small'); date.textContent = item.createdAt ? new Date(item.createdAt).toLocaleString() : '';
      entry.append(title, message, date);
      entry.addEventListener('click', async () => {
        if (!item.isRead) {
          try { await api(`/api/notifications/${item.id}/read`, { method: 'POST' }); item.isRead = 1; await loadNotificationCount(); entry.classList.remove('unread'); }
          catch (error) { showNotice(error.message, true); }
        }
      });
      list.append(entry);
    }
    if (!list.childElementCount) { const empty = document.createElement('p'); empty.className = 'notification-empty'; empty.textContent = 'You are all caught up.'; list.append(empty); }
    notificationNextCursor = data.nextBeforeId;
    notificationHasMore = data.hasMore;
    more.hidden = !notificationHasMore;
    await loadNotificationCount();
  } catch (error) { showNotice(error.message, true); }
  finally { notificationLoading = false; }
}

function setupNotificationCenter() {
  const bell = document.querySelector('#notification-bell');
  const panel = document.querySelector('#notification-panel');
  bell.addEventListener('click', async () => {
    panel.hidden = !panel.hidden;
    bell.setAttribute('aria-expanded', String(!panel.hidden));
    if (!panel.hidden) { notificationNextCursor = null; notificationHasMore = false; await loadNotificationPage(); }
  });
  document.querySelector('#notification-more').addEventListener('click', () => loadNotificationPage(true));
  document.querySelector('#notification-read-all').addEventListener('click', async () => {
    try { await api('/api/notifications/read-all', { method: 'POST' }); await loadNotificationPage(); }
    catch (error) { showNotice(error.message, true); }
  });
  document.addEventListener('click', (event) => {
    if (!event.target.closest('.notification-center')) { panel.hidden = true; bell.setAttribute('aria-expanded', 'false'); }
  });
  window.addEventListener('focus', () => loadNotificationCount().catch(() => {}));
  loadNotificationCount().catch((error) => showNotice(error.message, true));
}

function showNotice(message = '', isError = false) {
  notice.textContent = message;
  notice.classList.toggle('error', isError);
}

function setNavigation(items) {
  nav.replaceChildren(...items.map((item, index) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `nav-button${index === 0 ? ' active' : ''}`;
    button.textContent = item.label;
    button.addEventListener('click', () => {
      stopAttendanceCamera();
      nav.classList.remove('menu-open');
      document.querySelector('#nav-toggle')?.setAttribute('aria-expanded', 'false');
      nav.querySelectorAll('button').forEach((entry) => entry.classList.toggle('active', entry === button));
      showNotice();
      item.open();
    });
    return button;
  }));
}

function escapeText(value) {
  return value == null || value === '' ? '—' : String(value);
}

function setPage(title) {
  if (analyticsResizeObserver) { analyticsResizeObserver.disconnect(); analyticsResizeObserver = null; }
  pageTitle.textContent = title;
  pageContent.replaceChildren();
}

function field(name, labelText, type, required, value = '') {
  const wrapper = document.createElement('div');
  wrapper.className = 'field';
  const label = document.createElement('label');
  const input = type === 'textarea' ? document.createElement('textarea') : document.createElement('input');
  label.htmlFor = `field-${name}`;
  label.textContent = labelText;
  input.id = `field-${name}`;
  input.name = name;
  if (type !== 'textarea') input.type = type;
  if (required) input.required = true;
  if (name === 'password') input.minLength = 10;
  if (name === 'identifier') input.maxLength = 32;
  if (name === 'fullName') input.maxLength = 120;
  if (name === 'email') input.maxLength = 254;
  if (name === 'phone') input.maxLength = 32;
  if (name === 'department') input.maxLength = 120;
  if (name === 'address') input.maxLength = 255;
  input.value = type === 'date' && value ? String(value).slice(0, 10) : value ?? '';
  wrapper.append(label, input);
  return wrapper;
}

function recordFields(type, person, isNew) {
  const fields = [
    ['fullName', 'Full name', 'text', true],
    ['email', 'Email address', 'email', true],
    ...(isNew ? [['password', 'Temporary password', 'password', true]] : []),
    ['identifier', type === 'student' ? 'Student number' : 'Employee number', 'text', true]
  ];
  if (type === 'student') fields.push(['birthDate', 'Date of birth', 'date', false], ['phone', 'Phone', 'tel', false], ['address', 'Address', 'textarea', false]);
  else fields.push(['department', 'Department', 'text', false], ['phone', 'Phone', 'tel', false]);
  return fields.map(([name, label, inputType, required], index) => {
    const element = field(name, label, inputType, required, person?.[name]);
    if (index === fields.length - 1) element.classList.add('full');
    return element;
  });
}

function openForm(type, person = null) {
  const isNew = !person;
  dialogContent.replaceChildren();
  const heading = document.createElement('h2');
  heading.textContent = `${isNew ? 'Add' : 'Edit'} ${type}`;
  const form = document.createElement('form');
  const grid = document.createElement('div');
  grid.className = 'form-grid';
  grid.append(...recordFields(type, person, isNew));
  const error = document.createElement('p');
  error.className = 'notice error';
  error.setAttribute('role', 'alert');
  const actions = document.createElement('div');
  actions.className = 'dialog-actions';
  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.className = 'secondary';
  cancel.textContent = 'Cancel';
  cancel.addEventListener('click', () => dialog.close());
  const save = document.createElement('button');
  save.type = 'submit';
  save.className = 'primary';
  save.textContent = isNew ? 'Add' : 'Save changes';
  actions.append(cancel, save);
  form.append(grid, error, actions);
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    error.textContent = '';
    const data = Object.fromEntries(new FormData(form).entries());
    try {
      await api(`/api/admin/${currentType === 'student' ? 'students' : 'teachers'}${isNew ? '' : `/${person.id}`}`, {
        method: isNew ? 'POST' : 'PUT', body: JSON.stringify(data)
      });
      dialog.close();
      showNotice(`${type[0].toUpperCase()}${type.slice(1)} ${isNew ? 'added' : 'updated'}.`);
      await loadPeople();
    } catch (requestError) {
      error.textContent = requestError.message;
    }
  });
  dialogContent.append(heading, form);
  dialog.showModal();
}

function openDetails(type, person) {
  const fields = type === 'student'
    ? [['Student number', 'identifier'], ['Full name', 'fullName'], ['Email', 'email'], ['Date of birth', 'birthDate'], ['Phone', 'phone'], ['Address', 'address'], ['Status', 'isActive']]
    : [['Employee number', 'identifier'], ['Full name', 'fullName'], ['Email', 'email'], ['Department', 'department'], ['Phone', 'phone'], ['Status', 'isActive']];
  const heading = document.createElement('h2');
  heading.textContent = `${type[0].toUpperCase()}${type.slice(1)} details`;
  const list = document.createElement('dl');
  list.className = 'detail-list';
  for (const [labelText, key] of fields) {
    const label = document.createElement('dt');
    const value = document.createElement('dd');
    label.textContent = labelText;
    value.textContent = key === 'isActive' ? (person[key] ? 'Active' : 'Inactive') : escapeText(person[key]);
    list.append(label, value);
  }
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'secondary';
  close.textContent = 'Close';
  close.addEventListener('click', () => dialog.close());
  const actions = document.createElement('div');
  actions.className = 'dialog-actions';
  actions.append(close);
  dialogContent.replaceChildren(heading, list, actions);
  dialog.showModal();
}

function actionButton(label, callback) {
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = label;
  button.addEventListener('click', callback);
  return button;
}

async function loadPeople() {
  const body = document.querySelector('#people-rows');
  if (!body) return;
  const tableName = currentType === 'student' ? 'students' : 'teachers';
  const query = document.querySelector('#people-search').value.trim();
  try {
    const { people } = await api(`/api/admin/${tableName}?search=${encodeURIComponent(query)}`);
    body.replaceChildren();
    if (!people.length) {
      const row = document.createElement('tr');
      const cell = document.createElement('td');
      cell.colSpan = 5;
      cell.className = 'empty';
      cell.textContent = `No ${tableName} found.`;
      row.append(cell);
      body.append(row);
      return;
    }
    for (const person of people) {
      const row = document.createElement('tr');
      for (const value of [person.identifier, person.fullName, person.email]) {
        const cell = document.createElement('td');
        cell.textContent = escapeText(value);
        row.append(cell);
      }
      const status = document.createElement('td');
      status.textContent = person.isActive ? 'Active' : 'Inactive';
      status.className = person.isActive ? 'status-active' : 'status-inactive';
      row.append(status);
      const actionsCell = document.createElement('td');
      const actions = document.createElement('div');
      actions.className = 'actions';
      actions.append(
        actionButton('View', async () => {
          try {
            const result = await api(`/api/admin/${tableName}/${person.id}`);
            openDetails(currentType, result.person);
          } catch (error) { showNotice(error.message, true); }
        }),
        actionButton('Edit', async () => {
          try {
            const result = await api(`/api/admin/${tableName}/${person.id}`);
            openForm(currentType, result.person);
          } catch (error) { showNotice(error.message, true); }
        }),
        actionButton(person.isActive ? 'Deactivate' : 'Activate', async () => {
          const action = person.isActive ? 'deactivate' : 'activate';
          if (!window.confirm(`${action[0].toUpperCase()}${action.slice(1)} ${person.fullName}?`)) return;
          try {
            await api(`/api/admin/${tableName}/${person.id}/status`, {
              method: 'PATCH', body: JSON.stringify({ isActive: !person.isActive })
            });
            showNotice(`${person.fullName} ${person.isActive ? 'deactivated' : 'activated'}.`);
            await loadPeople();
          } catch (error) { showNotice(error.message, true); }
        })
      );
      actionsCell.append(actions);
      row.append(actionsCell);
      body.append(row);
    }
  } catch (error) {
    showNotice(error.message, true);
  }
}

function renderManagement(type) {
  currentType = type;
  const plural = type === 'student' ? 'Students' : 'Teachers';
  setPage(plural);
  pageContent.innerHTML = `
    <section class="panel">
      <div class="toolbar">
        <div class="search"><label for="people-search">Search ${plural.toLowerCase()}</label><input id="people-search" type="search" placeholder="Name, email, or number"></div>
        <button class="primary" id="add-person" type="button">Add ${type}</button>
      </div>
      <div class="table-wrap"><table><thead><tr><th>${type === 'student' ? 'Student number' : 'Employee number'}</th><th>Name</th><th>Email</th><th>Status</th><th>Actions</th></tr></thead><tbody id="people-rows"></tbody></table></div>
    </section>`;
  document.querySelector('#add-person').addEventListener('click', () => openForm(type));
  let searchTimer;
  document.querySelector('#people-search').addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(loadPeople, 180);
  });
  loadPeople();
}

function renderProfile(profile, kind) {
  const fields = kind === 'student'
    ? [['Student number', 'studentNumber'], ['Full name', 'fullName'], ['Email', 'email'], ['Date of birth', 'birthDate'], ['Phone', 'phone'], ['Address', 'address']]
    : [['Employee number', 'employeeNumber'], ['Full name', 'fullName'], ['Email', 'email'], ['Department', 'department'], ['Phone', 'phone']];
  const card = document.createElement('section');
  card.className = 'profile-card';
  const heading = document.createElement('h2');
  heading.textContent = 'Personal information';
  const list = document.createElement('dl');
  for (const [labelText, key] of fields) {
    const label = document.createElement('dt');
    const value = document.createElement('dd');
    label.textContent = labelText;
    value.textContent = escapeText(profile[key]);
    list.append(label, value);
  }
  card.append(heading, list);
  pageContent.replaceChildren(card);
}

async function loadStudentProfile() {
  setPage('My profile');
  try {
    const { profile } = await api('/api/student/profile');
    renderProfile(profile, 'student');
  } catch (error) { showNotice(error.message, true); }
}

async function loadTeacherProfile() {
  setPage('My profile');
  try {
    const { profile } = await api('/api/teacher/profile');
    renderProfile(profile, 'teacher');
  } catch (error) { showNotice(error.message, true); }
}

async function loadAssignedStudents() {
  setPage('Assigned students');
  try {
    const result = await api('/api/teacher/students');
    if (result.students.length) {
      const panel = document.createElement('section');
      panel.className = 'panel table-wrap';
      const table = document.createElement('table');
      table.innerHTML = '<thead><tr><th>Student number</th><th>Name</th><th>Section</th><th>Subject</th><th>Academic year</th></tr></thead>';
      const body = document.createElement('tbody');
      for (const student of result.students) {
        const row = document.createElement('tr');
        for (const value of [student.studentNumber, student.fullName, student.sectionName, student.subjectName, student.yearName]) {
          const cell = document.createElement('td');
          cell.textContent = escapeText(value);
          row.append(cell);
        }
        body.append(row);
      }
      table.append(body);
      panel.append(table);
      pageContent.replaceChildren(panel);
      return;
    }
    const message = document.createElement('p');
    message.className = 'notice';
    message.textContent = result.message;
    pageContent.replaceChildren(message);
  } catch (error) { showNotice(error.message, true); }
}

const academicModules = {
  'academic-years': {
    title: 'Academic years', endpoint: '/api/admin/academic-years', entity: 'Academic year',
    columns: [['yearName', 'Year'], ['startDate', 'Starts'], ['endDate', 'Ends'], ['status', 'Status']],
    fields: [{ name: 'yearName', label: 'Year name', type: 'text', max: 30 }, { name: 'startDate', label: 'Start date', type: 'date' }, { name: 'endDate', label: 'End date', type: 'date' }],
    status: 'year'
  },
  subjects: {
    title: 'Subjects', endpoint: '/api/admin/subjects', entity: 'Subject',
    columns: [['subjectCode', 'Code'], ['subjectName', 'Name'], ['units', 'Units'], ['isActive', 'Status']],
    fields: [{ name: 'subjectCode', label: 'Subject code', type: 'text', max: 32 }, { name: 'subjectName', label: 'Subject name', type: 'text', max: 120 }, { name: 'units', label: 'Units', type: 'number', min: .1, max: 99, step: .1 }, { name: 'description', label: 'Description', type: 'textarea', max: 500 }],
    status: 'boolean'
  },
  sections: {
    title: 'Sections', endpoint: '/api/admin/sections', entity: 'Section',
    columns: [['sectionName', 'Section'], ['yearName', 'Academic year'], ['isActive', 'Status']],
    fields: [{ name: 'sectionName', label: 'Section name', type: 'text', max: 100 }, { name: 'academicYearId', label: 'Academic year', source: 'years' }],
    status: 'boolean'
  },
  enrollments: {
    title: 'Student enrollments', endpoint: '/api/admin/enrollments', entity: 'Enrollment',
    columns: [['studentNumber', 'Student number'], ['studentName', 'Student'], ['sectionName', 'Section'], ['yearName', 'Academic year'], ['status', 'Status']],
    fields: [{ name: 'studentId', label: 'Student', source: 'students' }, { name: 'sectionId', label: 'Section', source: 'sections' }, { name: 'academicYearId', label: 'Academic year', source: 'years' }, { name: 'status', label: 'Status', values: ['enrolled', 'withdrawn', 'completed'] }],
    filters: [{ name: 'yearId', label: 'Academic year', source: 'years' }, { name: 'sectionId', label: 'Section', source: 'sections' }]
  },
  'teacher-assignments': {
    title: 'Teacher subject assignments', endpoint: '/api/admin/teacher-assignments', entity: 'Assignment',
    columns: [['teacherName', 'Teacher'], ['subjectCode', 'Subject'], ['sectionName', 'Section'], ['yearName', 'Academic year'], ['status', 'Status']],
    fields: [{ name: 'teacherId', label: 'Teacher', source: 'teachers' }, { name: 'subjectId', label: 'Subject', source: 'subjects' }, { name: 'sectionId', label: 'Section', source: 'sections' }, { name: 'academicYearId', label: 'Academic year', source: 'years' }, { name: 'status', label: 'Status', values: ['active', 'inactive'] }],
    status: 'string', filters: [{ name: 'yearId', label: 'Academic year', source: 'years' }, { name: 'teacherId', label: 'Teacher', source: 'teachers' }, { name: 'sectionId', label: 'Section', source: 'sections' }]
  },
  schedules: {
    title: 'Class schedules', endpoint: '/api/admin/schedules', entity: 'Schedule',
    columns: [['subjectName', 'Subject'], ['sectionName', 'Section'], ['teacherName', 'Teacher'], ['yearName', 'Academic year'], ['dayOfWeek', 'Day'], ['startTime', 'Starts'], ['endTime', 'Ends'], ['room', 'Room'], ['isActive', 'Status']],
    fields: [{ name: 'assignmentId', label: 'Teacher / subject / section / year', source: 'assignments' }, { name: 'dayOfWeek', label: 'Day', values: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'] }, { name: 'startTime', label: 'Start time', type: 'time' }, { name: 'endTime', label: 'End time', type: 'time' }, { name: 'room', label: 'Room', type: 'text', max: 80 }],
    status: 'boolean', filters: [{ name: 'yearId', label: 'Academic year', source: 'years' }, { name: 'teacherId', label: 'Teacher', source: 'teachers' }, { name: 'sectionId', label: 'Section', source: 'sections' }]
  }
};

let currentModule;
let academicOptions;

function availableOptions(source, options, formOnly) {
  const rows = options[source] || [];
  if (!formOnly) return rows;
  if (source === 'years') return rows.filter((item) => item.status !== 'archived');
  if (source === 'subjects' || source === 'sections' || source === 'students' || source === 'teachers') return rows.filter((item) => item.isActive && (!item.yearStatus || item.yearStatus !== 'archived'));
  if (source === 'assignments') return rows.filter((item) => item.status === 'active');
  return rows;
}

function makeSelect(definition, options, selected = '', formOnly = false, includeAll = false) {
  const select = document.createElement('select');
  select.name = definition.name;
  if (!formOnly) select.id = `filter-${definition.name}`;
  if (formOnly) select.required = true;
  const placeholder = document.createElement('option');
  placeholder.value = '';
  placeholder.textContent = includeAll ? 'All' : 'Choose…';
  select.append(placeholder);
  const rows = definition.values
    ? definition.values.map((value) => ({ id: value, label: value }))
    : availableOptions(definition.source, options, formOnly);
  for (const row of rows) {
    const option = document.createElement('option');
    option.value = row.id;
    option.textContent = row.label;
    select.append(option);
  }
  select.value = selected ?? (formOnly && definition.source === 'years' ? options.defaultAcademicYearId : '') ?? '';
  return select;
}

function academicField(definition, person, options) {
  const wrapper = document.createElement('div');
  wrapper.className = 'field';
  if (definition.name === 'description' || definition.name === 'assignmentId') wrapper.classList.add('full');
  const label = document.createElement('label');
  label.htmlFor = `academic-${definition.name}`;
  label.textContent = definition.label;
  const input = definition.source || definition.values
    ? makeSelect(definition, options, person?.[definition.name], true)
    : definition.type === 'textarea' ? document.createElement('textarea') : document.createElement('input');
  input.id = `academic-${definition.name}`;
  input.name = definition.name;
  if (!definition.source && !definition.values) input.type = definition.type || 'text';
  if (input instanceof HTMLInputElement) {
    input.required = true;
    if (definition.max) input.maxLength = definition.max;
    if (definition.min != null) input.min = definition.min;
    if (definition.max != null) input.max = definition.max;
    if (definition.step != null) input.step = definition.step;
    if (definition.name === 'startTime' || definition.name === 'endTime') input.step = 60;
    let value = person?.[definition.name] ?? '';
    if (definition.type === 'date' || definition.type === 'time') value = String(value).slice(0, 10).slice(0, definition.type === 'time' ? 5 : 10);
    input.value = value;
  } else if (input instanceof HTMLTextAreaElement) {
    input.required = definition.name !== 'description';
    if (definition.max) input.maxLength = definition.max;
    input.value = person?.[definition.name] ?? '';
  }
  wrapper.append(label, input);
  return wrapper;
}

async function loadAcademicOptions() {
  if (!academicOptions) academicOptions = await api('/api/admin/academic-options');
  return academicOptions;
}

async function loadAcademic() {
  const config = academicModules[currentModule];
  const body = document.querySelector('#academic-rows');
  if (!config || !body) return;
  const query = new URLSearchParams();
  for (const filter of config.filters || []) {
    const value = document.querySelector(`#filter-${filter.name}`)?.value;
    if (value) query.set(filter.name, value);
  }
  try {
    const result = await api(`${config.endpoint}${query.size ? `?${query}` : ''}`);
    body.replaceChildren();
    if (!result.items.length) {
      const row = document.createElement('tr');
      const cell = document.createElement('td');
      cell.colSpan = config.columns.length + 1;
      cell.className = 'empty';
      cell.textContent = `No ${config.title.toLowerCase()} found.`;
      row.append(cell);
      body.append(row);
      return;
    }
    for (const item of result.items) {
      const row = document.createElement('tr');
      for (const [key] of config.columns) {
        const cell = document.createElement('td');
        if (key === 'isActive') {
          cell.textContent = item.isActive ? 'Active' : 'Inactive';
          cell.className = item.isActive ? 'status-active' : 'status-inactive';
        } else {
          cell.textContent = escapeText(item[key]);
        }
        row.append(cell);
      }
      const actionsCell = document.createElement('td');
      const actions = document.createElement('div');
      actions.className = 'actions';
      actions.append(actionButton('Edit', () => openAcademicForm(currentModule, item)));
      if (config.status === 'year') {
        if (item.status === 'active') actions.append(actionButton('Set inactive', () => changeAcademicStatus(item, 'inactive')));
        else {
          actions.append(actionButton('Activate', () => changeAcademicStatus(item, 'active')));
          if (item.status !== 'archived') actions.append(actionButton('Archive', () => changeAcademicStatus(item, 'archived')));
        }
      } else if (config.status === 'boolean' || config.status === 'string') {
        const active = config.status === 'boolean' ? Boolean(item.isActive) : item.status === 'active';
        actions.append(actionButton(active ? 'Deactivate' : 'Activate', () => changeAcademicStatus(item, active ? false : true)));
      }
      actionsCell.append(actions);
      row.append(actionsCell);
      body.append(row);
    }
  } catch (error) { showNotice(error.message, true); }
}

async function changeAcademicStatus(item, nextStatus) {
  const config = academicModules[currentModule];
  const action = nextStatus === 'archived' ? 'archive' : nextStatus === 'active' || nextStatus === true ? 'activate' : nextStatus === 'inactive' || nextStatus === false ? 'deactivate' : 'update';
  if (!window.confirm(`${action[0].toUpperCase()}${action.slice(1)} this ${config.entity.toLowerCase()}?`)) return;
  const body = config.status === 'year' ? { status: nextStatus } : config.status === 'string' ? { status: nextStatus ? 'active' : 'inactive' } : { isActive: nextStatus };
  try {
    await api(`${config.endpoint}/${item.id}/status`, { method: 'PATCH', body: JSON.stringify(body) });
    showNotice(`${config.entity} status updated.`);
    await loadAcademic();
  } catch (error) { showNotice(error.message, true); }
}

async function openAcademicForm(type, item = null) {
  const config = academicModules[type];
  try {
    const options = await loadAcademicOptions();
    dialogContent.replaceChildren();
    const heading = document.createElement('h2');
    heading.textContent = `${item ? 'Edit' : 'Add'} ${config.entity.toLowerCase()}`;
    const form = document.createElement('form');
    const grid = document.createElement('div');
    grid.className = 'form-grid';
    grid.append(...config.fields.map((definition) => academicField(definition, item, options)));
    const error = document.createElement('p');
    error.className = 'notice error';
    error.setAttribute('role', 'alert');
    const actions = document.createElement('div');
    actions.className = 'dialog-actions';
    const cancel = document.createElement('button');
    cancel.type = 'button'; cancel.className = 'secondary'; cancel.textContent = 'Cancel'; cancel.addEventListener('click', () => dialog.close());
    const save = document.createElement('button');
    save.type = 'submit'; save.className = 'primary'; save.textContent = item ? 'Save changes' : 'Add';
    actions.append(cancel, save);
    form.append(grid, error, actions);
    form.addEventListener('submit', async (event) => {
      event.preventDefault(); error.textContent = '';
      const data = Object.fromEntries(new FormData(form).entries());
      for (const definition of config.fields) {
        if (definition.source && data[definition.name]) data[definition.name] = Number(data[definition.name]);
        if (definition.type === 'number' && data[definition.name]) data[definition.name] = Number(data[definition.name]);
      }
      try {
        await api(`${config.endpoint}${item ? `/${item.id}` : ''}`, { method: item ? 'PUT' : 'POST', body: JSON.stringify(data) });
        dialog.close(); academicOptions = null;
        showNotice(`${config.entity} ${item ? 'updated' : 'added'}.`);
        await loadAcademic();
      } catch (requestError) { error.textContent = requestError.message; }
    });
    dialogContent.append(heading, form);
    dialog.showModal();
  } catch (error) { showNotice(error.message, true); }
}

async function renderAcademic(type) {
  currentModule = type;
  const config = academicModules[type];
  setPage(config.title);
  const filters = (config.filters || []).map((filter) => `<div class="search"><label for="filter-${filter.name}">${filter.label}</label><select id="filter-${filter.name}"><option value="">All</option></select></div>`).join('');
  pageContent.innerHTML = `
    <section class="panel">
      <div class="toolbar"><div class="filters">${filters}</div><button class="primary" id="add-academic" type="button">Add ${config.entity.toLowerCase()}</button></div>
      <div class="table-wrap"><table><thead><tr>${config.columns.map(([, label]) => `<th>${label}</th>`).join('')}<th>Actions</th></tr></thead><tbody id="academic-rows"></tbody></table></div>
    </section>`;
  document.querySelector('#add-academic').addEventListener('click', () => openAcademicForm(type));
  for (const filter of config.filters || []) {
    const select = document.querySelector(`#filter-${filter.name}`);
    const rows = availableOptions(filter.source, await loadAcademicOptions(), false);
    for (const row of rows) {
      const option = document.createElement('option'); option.value = row.id; option.textContent = row.label; select.append(option);
    }
    select.addEventListener('change', loadAcademic);
  }
  await loadAcademic();
}

function addTable(items, columns, actionsFor = () => []) {
  const panel = document.createElement('section');
  panel.className = 'panel table-wrap';
  const table = document.createElement('table');
  const head = document.createElement('thead');
  const headingRow = document.createElement('tr');
  for (const [, label] of columns) { const th = document.createElement('th'); th.textContent = label; headingRow.append(th); }
  if (actionsFor !== noActions) { const th = document.createElement('th'); th.textContent = 'Actions'; headingRow.append(th); }
  head.append(headingRow); table.append(head);
  const body = document.createElement('tbody');
  for (const item of items) {
    const row = document.createElement('tr');
    for (const [key] of columns) { const cell = document.createElement('td'); cell.textContent = escapeText(item[key]); row.append(cell); }
    const actions = actionsFor(item);
    if (actionsFor !== noActions) { const cell = document.createElement('td'); const group = document.createElement('div'); group.className = 'actions'; group.append(...actions); cell.append(group); row.append(cell); }
    body.append(row);
  }
  if (!items.length) { const row = document.createElement('tr'); const cell = document.createElement('td'); cell.colSpan = columns.length + (actionsFor === noActions ? 0 : 1); cell.className = 'empty'; cell.textContent = 'No records found.'; row.append(cell); body.append(row); }
  table.append(body); panel.append(table); return panel;
}
function noActions() { return []; }

function openSimpleForm(title, fields, item, saveHandler) {
  dialogContent.replaceChildren();
  const heading = document.createElement('h2'); heading.textContent = title;
  const form = document.createElement('form'); const grid = document.createElement('div'); grid.className = 'form-grid';
  for (const definition of fields) {
    const wrapper = document.createElement('div'); wrapper.className = 'field'; if (definition.full) wrapper.classList.add('full');
    const label = document.createElement('label'); label.textContent = definition.label; label.htmlFor = `phase5-${definition.name}`;
    let input;
    if (definition.values) { input = document.createElement('select'); for (const value of definition.values) { const option = document.createElement('option'); option.value = value.value ?? value; option.textContent = value.label ?? value; input.append(option); } }
    else if (definition.type === 'textarea') input = document.createElement('textarea');
    else { input = document.createElement('input'); input.type = definition.type || 'text'; }
    input.id = `phase5-${definition.name}`; input.name = definition.name; input.required = definition.required !== false;
    if (definition.maxLength) input.maxLength = definition.maxLength;
    if (definition.min != null) input.min = definition.min;
    if (definition.max != null) input.max = definition.max;
    if (definition.step) input.step = definition.step;
    input.value = item?.[definition.name] ?? definition.defaultValue ?? '';
    wrapper.append(label, input); grid.append(wrapper);
  }
  const error = document.createElement('p'); error.className = 'notice error'; error.setAttribute('role', 'alert');
  const actions = document.createElement('div'); actions.className = 'dialog-actions';
  const cancel = document.createElement('button'); cancel.type = 'button'; cancel.className = 'secondary'; cancel.textContent = 'Cancel'; cancel.addEventListener('click', () => dialog.close());
  const save = document.createElement('button'); save.type = 'submit'; save.className = 'primary'; save.textContent = 'Save'; actions.append(cancel, save);
  form.append(grid, error, actions);
  form.addEventListener('submit', async (event) => { event.preventDefault(); error.textContent = ''; const data = Object.fromEntries(new FormData(form)); try { await saveHandler(data); dialog.close(); } catch (requestError) { error.textContent = requestError.message; } });
  dialogContent.append(heading, form); dialog.showModal();
}

async function renderGradingPeriods() {
  setPage('Grading periods');
  try {
    const [{ items }, { items: years }] = await Promise.all([api('/api/admin/grading-periods'), api('/api/admin/academic-years')]);
    const panel = addTable(items, [['periodName', 'Period'], ['periodCode', 'Code'], ['yearName', 'Academic year'], ['sequenceNo', 'Order'], ['startDate', 'Starts'], ['endDate', 'Ends'], ['status', 'Status']], (item) => [
      actionButton('Edit', () => openPeriodForm(item, years)),
      actionButton(item.status === 'open' ? 'Close' : 'Open', async () => { try { await api(`/api/admin/grading-periods/${item.id}/status`, { method: 'PATCH', body: JSON.stringify({ status: item.status === 'open' ? 'closed' : 'open' }) }); await renderGradingPeriods(); } catch (error) { showNotice(error.message, true); } })
    ]);
    const toolbar = document.createElement('div'); toolbar.className = 'toolbar'; const add = document.createElement('button'); add.className = 'primary'; add.textContent = 'Add grading period'; add.addEventListener('click', () => openPeriodForm(null, years)); toolbar.append(add); pageContent.append(toolbar, panel);
  } catch (error) { showNotice(error.message, true); }
}

function openPeriodForm(item, years) {
  const yearChoices = years.filter((year) => year.status !== 'archived').map((year) => ({ value: year.id, label: year.yearName }));
  const fields = [{ name: 'academicYearId', label: 'Academic year', values: yearChoices }, { name: 'periodCode', label: 'Period code', maxLength: 32 }, { name: 'periodName', label: 'Period name', maxLength: 80 }, { name: 'sequenceNo', label: 'Order', type: 'number', min: 1, max: 12 }, { name: 'startDate', label: 'Start date', type: 'date' }, { name: 'endDate', label: 'End date', type: 'date' }];
  openSimpleForm(`${item ? 'Edit' : 'Add'} grading period`, fields, item, async (data) => {
    data.academicYearId = Number(data.academicYearId); data.sequenceNo = Number(data.sequenceNo);
    await api(`/api/admin/grading-periods${item ? `/${item.id}` : ''}`, { method: item ? 'PUT' : 'POST', body: JSON.stringify(data) });
    showNotice(`Grading period ${item ? 'updated' : 'added'}.`); await renderGradingPeriods();
  });
}

async function renderAnnouncements(adminView = false) {
  setPage('Announcements');
  try {
    const { items } = await api(adminView ? '/api/admin/announcements' : `/api/${window.campusRole}/announcements`);
    const panel = addTable(items, [['title', 'Title'], ['audience', 'Audience'], ['publishAt', 'Publication date'], ['status', 'Status']], adminView ? (item) => [
      actionButton('Edit', () => openAnnouncementForm(item)),
      actionButton(item.status === 'published' ? 'Archive' : 'Publish', async () => { if (!window.confirm(`${item.status === 'published' ? 'Archive' : 'Publish'} this announcement?`)) return; try { await api(`/api/admin/announcements/${item.id}/status`, { method: 'PATCH', body: JSON.stringify({ status: item.status === 'published' ? 'archived' : 'published' }) }); await renderAnnouncements(true); } catch (error) { showNotice(error.message, true); } })
    ] : noActions);
    if (adminView) { const toolbar = document.createElement('div'); toolbar.className = 'toolbar'; const add = document.createElement('button'); add.className = 'primary'; add.textContent = 'Create announcement'; add.addEventListener('click', () => openAnnouncementForm()); toolbar.append(add); pageContent.append(toolbar); }
    pageContent.append(panel);
    for (const item of items) {
      const card = document.createElement('section'); card.className = 'profile-card'; const title = document.createElement('h2'); title.textContent = item.title; const content = document.createElement('p'); content.textContent = item.content; const dateLine = document.createElement('p'); dateLine.className = 'notice'; dateLine.textContent = `${item.audience} · ${item.publishAt}`; card.append(title, content, dateLine); pageContent.append(card);
    }
  } catch (error) { showNotice(error.message, true); }
}

function openAnnouncementForm(item = null) {
  const publishAt = item?.publishAt ? String(item.publishAt).replace(' ', 'T').slice(0, 16) : new Date().toISOString().slice(0, 16);
  openSimpleForm(`${item ? 'Edit' : 'Create'} announcement`, [
    { name: 'title', label: 'Title', maxLength: 160 }, { name: 'audience', label: 'Audience', values: ['all', 'students', 'teachers'] },
    { name: 'publishAt', label: 'Publish date and time', type: 'datetime-local' },
    { name: 'status', label: 'Status', values: ['draft', 'published', 'archived'] },
    { name: 'content', label: 'Content', type: 'textarea', maxLength: 10000, full: true }
  ], { ...item, publishAt }, async (data) => {
    await api(`/api/admin/announcements${item ? `/${item.id}` : ''}`, { method: item ? 'PUT' : 'POST', body: JSON.stringify(data) });
    showNotice(`Announcement ${item ? 'updated' : 'created'}.`); await renderAnnouncements(true);
  });
}

async function renderTeacherGradebook() {
  setPage('Gradebook');
  try {
    const { assignments, periods } = await api('/api/teacher/gradebook/options');
    const toolbar = document.createElement('div'); toolbar.className = 'toolbar'; const filters = document.createElement('div'); filters.className = 'filters';
    const assignmentSelect = document.createElement('select'); assignmentSelect.setAttribute('aria-label', 'Assigned class');
    for (const assignment of assignments) { const option = document.createElement('option'); option.value = assignment.assignmentId; option.textContent = `${assignment.subjectCode} · ${assignment.sectionName} · ${assignment.yearName}`; assignmentSelect.append(option); }
    const periodSelect = document.createElement('select'); periodSelect.setAttribute('aria-label', 'Grading period');
    const fillPeriods = () => { const selected = assignments.find((item) => String(item.assignmentId) === assignmentSelect.value); periodSelect.replaceChildren(); for (const period of periods.filter((entry) => String(entry.academicYearId) === String(selected?.academicYearId))) { const option = document.createElement('option'); option.value = period.id; option.textContent = `${period.periodName} (${period.status})`; periodSelect.append(option); } };
    const load = async () => {
      fillPeriods();
      if (!assignmentSelect.value || !periodSelect.value) { pageContent.replaceChildren(toolbar, Object.assign(document.createElement('p'), { className: 'empty', textContent: 'Create an open grading period and assign a class to start grade entry.' })); return; }
      try {
        const { items } = await api(`/api/teacher/gradebook?assignmentId=${assignmentSelect.value}&periodId=${periodSelect.value}`);
        const rows = items.map((item) => ({ ...item, displayGrade: item.gradeValue ?? '—' }));
        const panel = addTable(rows, [['studentNumber', 'Student number'], ['studentName', 'Student'], ['displayGrade', 'Grade'], ['status', 'Status'], ['remarks', 'Remarks']], (item) => {
          const buttons = [];
          if (!item.gradeId || item.status === 'draft') buttons.push(actionButton(item.gradeId ? 'Edit draft' : 'Enter grade', () => openSimpleForm('Enter student grade', [{ name: 'gradeValue', label: 'Grade (0–100)', type: 'number', min: 0, max: 100, step: .01 }, { name: 'remarks', label: 'Remarks', type: 'textarea', maxLength: 500, required: false }], item.gradeId ? item : null, async (data) => { data.gradeValue = Number(data.gradeValue); await api('/api/teacher/grades', { method: 'PUT', body: JSON.stringify({ ...data, enrollmentId: item.enrollmentId, assignmentId: Number(assignmentSelect.value), periodId: Number(periodSelect.value) }) }); await load(); })));
          if (item.gradeId && item.status === 'draft') buttons.push(actionButton('Submit', async () => { try { await api(`/api/teacher/grades/${item.gradeId}/submit`, { method: 'POST' }); await load(); } catch (error) { showNotice(error.message, true); } }));
          if (item.gradeId && item.status === 'submitted') buttons.push(actionButton('Finalize', async () => { if (!window.confirm('Finalize and lock this grade?')) return; try { await api(`/api/teacher/grades/${item.gradeId}/finalize`, { method: 'POST' }); await load(); } catch (error) { showNotice(error.message, true); } }));
          return buttons;
        });
        pageContent.replaceChildren(toolbar, panel);
      } catch (error) { showNotice(error.message, true); }
    };
    assignmentSelect.addEventListener('change', load); periodSelect.addEventListener('change', load); filters.append(assignmentSelect, periodSelect); toolbar.append(filters);
    if (!assignments.length) { const message = document.createElement('p'); message.className = 'empty'; message.textContent = 'No assigned subjects and sections are available.'; pageContent.replaceChildren(toolbar, message); return; }
    pageContent.replaceChildren(toolbar); await load();
  } catch (error) { showNotice(error.message, true); }
}

async function renderStudentGrades() {
  setPage('My grades');
  try {
    const { items } = await api('/api/student/grades');
    pageContent.append(addTable(items, [['subjectCode', 'Code'], ['subjectName', 'Subject'], ['yearName', 'Academic year'], ['periodName', 'Period'], ['gradeValue', 'Grade'], ['status', 'Status'], ['remarks', 'Remarks']], noActions));
  } catch (error) { showNotice(error.message, true); }
}

function showQrImage(title, qrDataUrl) {
  dialogContent.replaceChildren();
  const heading = document.createElement('h2'); heading.textContent = title;
  const image = document.createElement('img'); image.src = qrDataUrl; image.alt = 'CampusHub attendance QR code'; image.width = 280; image.height = 280;
  const download = document.createElement('a'); download.href = qrDataUrl; download.download = 'CampusHub-Student-QR.png'; download.className = 'primary'; download.textContent = 'Download QR image';
  const close = document.createElement('button'); close.type = 'button'; close.className = 'secondary'; close.textContent = 'Close'; close.addEventListener('click', () => dialog.close());
  const actions = document.createElement('div'); actions.className = 'dialog-actions'; actions.append(download, close);
  dialogContent.append(heading, image, actions); dialog.showModal();
}

async function renderStudentId() {
  setPage('Digital student ID');
  try {
    const { profile, hasActiveQr } = await api('/api/student/digital-id');
    let qrIsActive = hasActiveQr;
    const card = document.createElement('section'); card.className = 'student-id-card';
    const brand = document.createElement('p'); brand.className = 'eyebrow'; brand.textContent = 'CampusHub · Student ID';
    const name = document.createElement('h2'); name.textContent = profile.fullName;
    const number = document.createElement('p'); number.textContent = `Student number: ${profile.studentNumber}`;
    const qrWrap = document.createElement('div'); qrWrap.className = 'student-qr-placeholder'; qrWrap.id = 'student-qr-preview'; qrWrap.textContent = hasActiveQr ? 'An active QR is stored securely. Reissue it to display and download the code.' : 'No QR credential has been issued yet.';
    const status = document.createElement('p'); status.className = 'notice'; status.textContent = hasActiveQr ? 'QR credential active' : 'QR credential not issued';
    const issue = document.createElement('button'); issue.type = 'button'; issue.className = 'primary'; issue.textContent = hasActiveQr ? 'Reissue QR code' : 'Generate QR code';
    issue.addEventListener('click', async () => {
      if (qrIsActive && !window.confirm('Reissue your QR ID? The currently active QR code will stop working.')) return;
      try {
        const result = await api('/api/student/digital-id/qr', { method: 'POST' });
        const image = document.createElement('img'); image.src = result.qrDataUrl; image.alt = 'Student attendance QR code'; image.width = 220; image.height = 220;
        qrWrap.replaceChildren(image);
        qrIsActive = true;
        status.textContent = 'New QR credential active. Download or print it now; the raw code is not stored for later retrieval.';
        issue.textContent = 'Reissue QR code';
        const download = document.createElement('a'); download.href = result.qrDataUrl; download.download = `CampusHub-${profile.studentNumber}-QR.png`; download.textContent = 'Download QR image'; download.className = 'primary';
        const links = document.createElement('div'); links.className = 'student-id-actions'; links.append(download);
        const existingActions = card.querySelector('.student-id-actions'); if (existingActions) existingActions.remove(); card.append(links);
      } catch (error) { showNotice(error.message, true); }
    });
    const print = document.createElement('button'); print.type = 'button'; print.className = 'secondary'; print.textContent = 'Print student ID'; print.addEventListener('click', () => window.print());
    const actions = document.createElement('div'); actions.className = 'student-id-actions'; actions.append(issue, print);
    card.append(brand, name, number, qrWrap, status, actions); pageContent.append(card);
  } catch (error) { showNotice(error.message, true); }
}

async function renderQrManagement() {
  setPage('Student QR credentials');
  try {
    const { items } = await api('/api/admin/qr-credentials');
    const panel = addTable(items.map((item) => ({ ...item, status: item.status || 'Not issued' })), [['studentNumber', 'Student number'], ['studentName', 'Student'], ['status', 'Credential status'], ['createdAt', 'Issued']], (item) => {
      const buttons = [actionButton(item.id ? 'Regenerate' : 'Generate', async () => {
        if (item.id && !window.confirm(`Regenerate QR credential for ${item.studentName}? The current code will be revoked.`)) return;
        try { const result = await api(`/api/admin/students/${item.studentId}/qr`, { method: 'POST' }); showQrImage(`QR credential · ${item.studentName}`, result.qrDataUrl); await renderQrManagement(); } catch (error) { showNotice(error.message, true); }
      })];
      if (item.id) buttons.push(actionButton('Revoke', async () => {
        if (!window.confirm(`Revoke QR credential for ${item.studentName}?`)) return;
        try { await api(`/api/admin/qr-credentials/${item.id}/revoke`, { method: 'PATCH' }); await renderQrManagement(); } catch (error) { showNotice(error.message, true); }
      }));
      return buttons;
    });
    pageContent.append(panel);
  } catch (error) { showNotice(error.message, true); }
}

async function renderAttendanceScanner() {
  setPage('Attendance scanner');
  try {
    const { items, timeZone, lateGraceMinutes } = await api('/api/attendance/scan-options');
    let qrLibraryAvailable = false;
    if (items.length) {
      try { await loadQrLibrary(); qrLibraryAvailable = true; }
      catch (error) { showNotice(error.message, true); }
    }
    const toolbar = document.createElement('div'); toolbar.className = 'toolbar scanner-toolbar';
    const filters = document.createElement('div'); filters.className = 'filters';
    const scheduleLabel = document.createElement('label'); scheduleLabel.textContent = 'Current class';
    const schedule = document.createElement('select'); schedule.setAttribute('aria-label', 'Current class schedule');
    for (const item of items) { const option = document.createElement('option'); option.value = item.scheduleId; option.textContent = `${item.subjectCode} · ${item.sectionName} · ${item.startTime}–${item.endTime} · ${item.room}`; schedule.append(option); }
    scheduleLabel.append(schedule); filters.append(scheduleLabel); toolbar.append(filters);
    const description = document.createElement('p'); description.className = 'notice'; description.textContent = `Schedules use ${timeZone}. Present is within ${lateGraceMinutes} minutes after class starts; later scans during class are late. Camera access works on localhost; production requires HTTPS.`;
    const station = document.createElement('section'); station.className = 'attendance-station';
    const cameraPanel = document.createElement('section'); cameraPanel.className = 'panel camera-panel';
    const cameraHead = document.createElement('div'); cameraHead.className = 'camera-head';
    const status = document.createElement('p'); status.className = 'scanner-status'; status.textContent = 'Checking camera support…'; status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite');
    const cameraLabel = document.createElement('label'); cameraLabel.htmlFor = 'attendance-camera'; cameraLabel.textContent = 'Camera';
    const cameraSelect = document.createElement('select'); cameraSelect.id = 'attendance-camera';
    const cameraActions = document.createElement('div'); cameraActions.className = 'camera-actions';
    const refresh = document.createElement('button'); refresh.type = 'button'; refresh.className = 'secondary'; refresh.textContent = 'Refresh cameras';
    const switchCamera = document.createElement('button'); switchCamera.type = 'button'; switchCamera.className = 'secondary'; switchCamera.textContent = 'Switch camera';
    const start = document.createElement('button'); start.type = 'button'; start.className = 'primary'; start.textContent = 'Start scanner';
    const stop = document.createElement('button'); stop.type = 'button'; stop.className = 'secondary'; stop.textContent = 'Stop scanner'; stop.disabled = true;
    cameraActions.append(refresh, switchCamera, start, stop); cameraHead.append(cameraLabel, cameraSelect, cameraActions);
    const preview = document.createElement('div'); preview.id = 'qr-reader'; preview.className = 'qr-reader'; preview.setAttribute('aria-label', 'Live QR camera preview');
    cameraPanel.append(cameraHead, status, preview);

    const side = document.createElement('div'); side.className = 'attendance-side';
    const resultPanel = document.createElement('section'); resultPanel.className = 'panel result-panel';
    const resultHeading = document.createElement('h2'); resultHeading.textContent = 'Scan result';
    const result = document.createElement('div'); result.className = 'scan-result'; result.textContent = 'Ready for a student QR code.'; result.setAttribute('role', 'status'); result.setAttribute('aria-live', 'polite');
    const latestHeading = document.createElement('h3'); latestHeading.textContent = 'Last successful scan';
    const latest = document.createElement('p'); latest.className = 'last-scan'; latest.textContent = 'No successful scans in this session.';
    resultPanel.append(resultHeading, result, latestHeading, latest);
    const usbPanel = document.createElement('section'); usbPanel.className = 'panel usb-panel';
    const usbHeading = document.createElement('h2'); usbHeading.textContent = 'Keyboard QR scanner';
    const usbLabel = document.createElement('label'); usbLabel.htmlFor = 'attendance-usb-input'; usbLabel.textContent = 'Scan using a USB scanner that types the QR value';
    const usbInput = document.createElement('input'); usbInput.id = 'attendance-usb-input'; usbInput.type = 'password'; usbInput.placeholder = 'Focus here, scan, then press Enter'; usbInput.autocomplete = 'off'; usbInput.spellcheck = false; usbLabel.append(usbInput);
    usbPanel.append(usbHeading, usbLabel); side.append(resultPanel, usbPanel);
    station.append(cameraPanel, side);

    const recentPanel = document.createElement('section'); recentPanel.className = 'panel recent-attendance';
    const recentHeading = document.createElement('h2'); recentHeading.textContent = 'Recent attendance'; recentPanel.append(recentHeading);
    const recentRows = document.createElement('div'); recentRows.textContent = 'Loading recent records…'; recentPanel.append(recentRows);
    pageContent.replaceChildren(toolbar, description, station, recentPanel);

    let busy = false;
    const seenQrFingerprints = new Set();
    async function tokenFingerprint(token) {
      if (window.crypto?.subtle && typeof TextEncoder !== 'undefined') {
        const digest = await window.crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
        return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
      }
      let hash = 2166136261;
      for (let i = 0; i < token.length; i += 1) hash = Math.imul(hash ^ token.charCodeAt(i), 16777619);
      return (hash >>> 0).toString(16);
    }
    const loadRecent = async () => {
      try {
        const { items } = await api('/api/attendance/records');
        recentRows.replaceChildren(addTable(items.slice(0, 5), [['scannedAt', 'Time'], ['studentName', 'Student'], ['subjectName', 'Subject'], ['sectionName', 'Section'], ['status', 'Status']], noActions));
      } catch { recentRows.textContent = 'Recent attendance is temporarily unavailable.'; }
    };
    const submitToken = async (token, source, allowRetry = false) => {
      if (busy || !schedule.value || !token) return;
      busy = true; result.textContent = 'Checking QR credential…'; result.className = 'scan-result';
      let fingerprint;
      try {
        fingerprint = await tokenFingerprint(token);
        if (allowRetry) seenQrFingerprints.delete(fingerprint);
        if (seenQrFingerprints.has(fingerprint)) {
          result.textContent = 'This QR was already checked during this scanner session. Scan another student or refresh the scanner.';
          result.className = 'scan-result error';
          return;
        }
        seenQrFingerprints.add(fingerprint);
        const data = await api('/api/attendance/scan', { method: 'POST', body: JSON.stringify({ token, scheduleId: Number(schedule.value), source }) });
        const scan = data.attendance;
        result.textContent = data.message;
        result.className = 'scan-result success';
        latest.textContent = `${scan.studentName} · ${scan.studentNumber} · ${scan.subjectName} · ${scan.sectionName} · ${scan.scannedAt} · ${scan.status}`;
        usbInput.value = '';
        await loadRecent();
      } catch (error) {
        result.textContent = error.message || 'Network error. To retry the same code, stop and restart the scanner.';
        result.className = 'scan-result error';
      } finally {
        busy = false;
      }
    };
    usbInput.addEventListener('keydown', (event) => { if (event.key === 'Enter') { event.preventDefault(); submitToken(usbInput.value.trim(), 'usb', true); } });

    if (!window.createCampusCameraController) {
      status.textContent = 'Camera controls are unavailable. Refresh the page or use a supported browser.';
      status.className = 'scanner-status error';
      start.disabled = true;
    } else {
      activeAttendanceScanner = window.createCampusCameraController({
        mediaDevices: navigator.mediaDevices,
        storage: window.localStorage,
        Scanner: window.Html5Qrcode,
        mountId: 'qr-reader',
        onScan: (decoded) => submitToken(decoded, 'webcam'),
        onCameras: (cameras, selectedId) => {
          cameraSelect.replaceChildren();
          for (const camera of cameras) { const option = document.createElement('option'); option.value = camera.deviceId; option.textContent = camera.label; cameraSelect.append(option); }
          cameraSelect.value = selectedId || '';
          cameraSelect.disabled = !cameras.length;
          start.disabled = !cameras.length || !items.length || !qrLibraryAvailable;
          switchCamera.disabled = cameras.length < 2;
          refresh.disabled = false;
        },
        onStatus: (message, kind) => {
          status.textContent = message;
          status.className = `scanner-status${kind === 'error' ? ' error' : kind === 'active' ? ' active' : ''}`;
          stop.disabled = !activeAttendanceScanner?.running && !activeAttendanceScanner?.starting;
          start.disabled = Boolean(activeAttendanceScanner?.running || activeAttendanceScanner?.starting) || !activeAttendanceScanner?.cameras.length || !items.length || !qrLibraryAvailable;
        }
      });
      cameraSelect.addEventListener('change', async () => {
        if (!activeAttendanceScanner || !cameraSelect.value) return;
        const wasRunning = activeAttendanceScanner.running;
        await activeAttendanceScanner.stop();
        stop.disabled = true;
        try { activeAttendanceScanner.select(cameraSelect.value); if (wasRunning) await activeAttendanceScanner.start(); }
        catch (error) { status.textContent = error.message; status.className = 'scanner-status error'; start.disabled = false; }
      });
      refresh.addEventListener('click', async () => {
        await activeAttendanceScanner.stop();
        stop.disabled = true;
        try { await activeAttendanceScanner.refresh(true); status.textContent = 'Camera list refreshed. Select a camera and start scanning.'; status.className = 'scanner-status'; }
        catch (error) { status.textContent = error.message; status.className = 'scanner-status error'; }
      });
      switchCamera.addEventListener('click', async () => {
        if (activeAttendanceScanner.cameras.length < 2) return;
        const wasRunning = activeAttendanceScanner.running;
        await activeAttendanceScanner.stop();
        const cameras = activeAttendanceScanner.cameras;
        const currentIndex = cameras.findIndex((camera) => camera.deviceId === activeAttendanceScanner.selectedId);
        const next = cameras[(currentIndex + 1 + cameras.length) % cameras.length];
        try { activeAttendanceScanner.select(next.deviceId); cameraSelect.value = next.deviceId; if (wasRunning) await activeAttendanceScanner.start(); else status.textContent = `Selected ${next.label}.`; }
        catch (error) { status.textContent = error.message; status.className = 'scanner-status error'; }
      });
      start.addEventListener('click', async () => {
        if (!items.length) { status.textContent = 'No active class schedule is running for you right now.'; status.className = 'scanner-status error'; return; }
        start.disabled = true;
        seenQrFingerprints.clear();
        try { await activeAttendanceScanner.start(); stop.disabled = false; }
        catch (error) { status.textContent = error.message; status.className = 'scanner-status error'; stop.disabled = true; start.disabled = !activeAttendanceScanner.cameras.length; }
      });
      stop.addEventListener('click', async () => { await activeAttendanceScanner.stop(); stop.disabled = true; start.disabled = !activeAttendanceScanner.cameras.length || !items.length; status.textContent = 'Scanner stopped.'; status.className = 'scanner-status'; });
      try { await activeAttendanceScanner.refresh(items.length > 0); status.textContent = items.length ? 'Select a camera and start scanning.' : 'No active class schedule is running for you right now.'; }
      catch (error) { status.textContent = error.message; status.className = 'scanner-status error'; start.disabled = true; }
    }
    if (!items.length) { schedule.disabled = true; showNotice('No current class is available. Scanning requires a schedule in progress.', true); }
    await loadRecent();
  } catch (error) { showNotice(error.message, true); }
}

async function renderAttendanceRecords(adminView) {
  setPage('Attendance records');
  try {
    const options = await api('/api/attendance/filter-options');
    const toolbar = document.createElement('div'); toolbar.className = 'toolbar'; const filters = document.createElement('div'); filters.className = 'filters';
    const filterDefinitions = [
      ['yearId', 'Academic year', options.years], ['subjectId', 'Subject', options.subjects],
      ['sectionId', 'Section', options.sections], ['teacherId', 'Teacher', options.teachers]
    ];
    for (const [name, labelText, rows] of filterDefinitions) {
      if (!adminView && name === 'teacherId') continue;
      const wrapper = document.createElement('div'); wrapper.className = 'search'; const label = document.createElement('label'); label.textContent = labelText;
      const select = document.createElement('select'); select.id = `attendance-${name}`; select.dataset.query = name;
      const all = document.createElement('option'); all.value = ''; all.textContent = 'All'; select.append(all);
      for (const row of rows) { const option = document.createElement('option'); option.value = row.id; option.textContent = row.label; select.append(option); }
      label.htmlFor = select.id; wrapper.append(label, select); filters.append(wrapper);
    }
    const dateFilter = document.createElement('div'); dateFilter.className = 'search'; const dateLabel = document.createElement('label'); dateLabel.htmlFor = 'attendance-date'; dateLabel.textContent = 'Date';
    const dateInput = document.createElement('input'); dateInput.type = 'date'; dateInput.id = 'attendance-date'; dateInput.dataset.query = 'date'; dateFilter.append(dateLabel, dateInput); filters.append(dateFilter); toolbar.append(filters);
    const summary = document.createElement('p'); summary.className = 'notice'; const results = document.createElement('div'); pageContent.replaceChildren(toolbar, summary, results);
    const load = async () => {
      const query = new URLSearchParams(); pageContent.querySelectorAll('[data-query]').forEach((control) => { if (control.value) query.set(control.dataset.query, control.value); });
      try {
        const data = await api(`/api/attendance/records${query.size ? `?${query}` : ''}`);
        summary.textContent = `Present: ${data.summary.present} · Late: ${data.summary.late} · Showing up to 500 records.`;
        const correctionActions = adminView ? (item) => [actionButton('Correct', () => openSimpleForm('Correct attendance record', [
          { name: 'status', label: 'Attendance status', values: ['present', 'late'] },
          { name: 'reason', label: 'Reason', values: [{ value: 'data_entry_error', label: 'Data entry error' }, { value: 'approved_exception', label: 'Approved exception' }, { value: 'duplicate_scan', label: 'Duplicate scan correction' }] }
        ], item, async (formData) => {
          if (!window.confirm('Save this attendance correction? The change will be recorded in the audit log.')) throw new Error('Correction cancelled.');
          await api(`/api/admin/attendance/${item.id}`, { method: 'PATCH', body: JSON.stringify(formData) });
          showNotice('Attendance record corrected.'); await load();
        }))] : noActions;
        results.replaceChildren(addTable(data.items, [['classDate', 'Date'], ['studentNumber', 'Student number'], ['studentName', 'Student'], ['subjectName', 'Subject'], ['sectionName', 'Section'], ['teacherName', 'Teacher'], ['status', 'Status'], ['scanSource', 'Source'], ['room', 'Room']], correctionActions));
      } catch (error) { showNotice(error.message, true); }
    };
    toolbar.querySelectorAll('[data-query]').forEach((control) => control.addEventListener('change', load)); await load();
  } catch (error) { showNotice(error.message, true); }
}

async function renderStudentAttendance() {
  setPage('My attendance');
  try {
    const { items } = await api('/api/student/attendance');
    pageContent.append(addTable(items, [['classDate', 'Date'], ['subjectCode', 'Code'], ['subjectName', 'Subject'], ['sectionName', 'Section'], ['yearName', 'Academic year'], ['status', 'Status'], ['scanSource', 'Source'], ['room', 'Room']], noActions));
  } catch (error) { showNotice(error.message, true); }
}

function metricCard(labelText, value, detail = '') {
  const card = document.createElement('section'); card.className = 'metric-card';
  const label = document.createElement('p'); label.textContent = labelText;
  const number = document.createElement('strong'); number.textContent = value == null ? '—' : String(value);
  card.append(label, number);
  if (detail) { const note = document.createElement('small'); note.textContent = detail; card.append(note); }
  return card;
}

async function renderUserManagement(page = 1, search = '') {
  setPage('User and role management');
  const toolbar = document.createElement('div'); toolbar.className = 'toolbar';
  const searchWrap = document.createElement('div'); searchWrap.className = 'search';
  const label = document.createElement('label'); label.textContent = 'Search users';
  const input = document.createElement('input'); input.type = 'search'; input.value = search; input.placeholder = 'Name or email'; label.append(input); searchWrap.append(label);
  const pageLabel = document.createElement('span'); pageLabel.className = 'notice';
  const results = document.createElement('div'); toolbar.append(searchWrap); pageContent.replaceChildren(toolbar, results, pageLabel);
  const load = async (targetPage = page, queryText = input.value.trim()) => {
    try {
      const query = new URLSearchParams({ page: String(targetPage) }); if (queryText) query.set('search', queryText);
      const data = await api(`/api/admin/users?${query}`);
      const table = addTable(data.items, [['fullName', 'Name'], ['email', 'Email'], ['role', 'Role'], ['isActive', 'Active'], ['createdAt', 'Created']], (item) => Number(item.id) === Number(window.campusUserId) ? [] : [
        actionButton('Change role', () => openSimpleForm(`Change role for ${item.fullName}`, [{ name: 'role', label: 'Role', values: ['admin', 'teacher', 'student'] }], item, async (formData) => {
          await api(`/api/admin/users/${item.id}/role`, { method: 'PATCH', body: JSON.stringify(formData) }); showNotice('User role updated.'); await load(targetPage);
        })),
        actionButton(item.isActive ? 'Deactivate' : 'Activate', async () => {
          if (!window.confirm(`${item.isActive ? 'Deactivate' : 'Activate'} this account?`)) return;
          try { await api(`/api/admin/users/${item.id}/status`, { method: 'PATCH', body: JSON.stringify({ isActive: !item.isActive }) }); showNotice('Account status updated.'); await load(targetPage); }
          catch (error) { showNotice(error.message, true); }
        })
      ]);
      const pager = document.createElement('div'); pager.className = 'toolbar';
      const previous = document.createElement('button'); previous.type = 'button'; previous.className = 'secondary'; previous.textContent = 'Previous'; previous.disabled = data.page <= 1; previous.addEventListener('click', () => load(targetPage - 1));
      const next = document.createElement('button'); next.type = 'button'; next.className = 'secondary'; next.textContent = 'Next'; next.disabled = targetPage * data.pageSize >= data.total; next.addEventListener('click', () => load(targetPage + 1));
      const info = document.createElement('span'); info.textContent = `Page ${data.page} · ${data.total} users`;
      pager.append(previous, info, next); results.replaceChildren(table, pager); pageLabel.textContent = 'Only administrators can manage accounts and roles.';
    } catch (error) { showNotice(error.message, true); }
  };
  let timer; input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => load(1), 250); });
  await load(page, search);
}

async function renderAuditLogs(beforeId = null) {
  setPage('Audit log');
  const toolbar = document.createElement('div'); toolbar.className = 'toolbar';
  const filter = document.createElement('div'); filter.className = 'search'; const label = document.createElement('label'); label.textContent = 'Filter by action';
  const input = document.createElement('input'); input.type = 'search'; input.placeholder = 'Example: grade.'; label.append(input); filter.append(label);
  const load = async (cursor = null) => {
    const query = new URLSearchParams({ limit: '50' }); if (cursor) query.set('beforeId', cursor); if (input.value.trim()) query.set('action', input.value.trim());
    try {
      const data = await api(`/api/admin/audit-logs?${query}`);
      const items = data.items.map((item) => ({ ...item, detailsText: item.details ? JSON.stringify(item.details) : '' }));
      const table = addTable(items, [['createdAt', 'Time'], ['userName', 'User'], ['action', 'Action'], ['recordType', 'Record type'], ['recordId', 'Record ID'], ['detailsText', 'Details'], ['ipAddress', 'IP']], noActions);
      results.replaceChildren(table);
      if (data.hasMore) { const more = document.createElement('button'); more.type = 'button'; more.className = 'secondary'; more.textContent = 'Load older'; more.addEventListener('click', () => load(data.nextBeforeId)); results.append(more); }
    } catch (error) { showNotice(error.message, true); }
  };
  const results = document.createElement('div'); toolbar.append(filter); pageContent.replaceChildren(toolbar, results);
  input.addEventListener('input', () => load(null)); await load(beforeId);
}

async function renderBackups() {
  setPage('Database backups');
  const toolbar = document.createElement('div'); toolbar.className = 'toolbar';
  const description = document.createElement('p'); description.textContent = 'Backups are stored outside the public web folder. Restore replaces database contents and requires your password plus a typed confirmation.';
  const create = document.createElement('button'); create.type = 'button'; create.className = 'primary'; create.textContent = 'Create backup';
  const results = document.createElement('div'); pageContent.replaceChildren(toolbar, results); toolbar.append(description, create);
  const load = async () => {
    try {
      const { items } = await api('/api/admin/backups');
      results.replaceChildren(addTable(items.map((item) => ({ ...item, sizeLabel: `${(item.byteSize / 1024 / 1024).toFixed(2)} MB` })), [['createdAt', 'Created'], ['fileName', 'Backup'], ['createdBy', 'Admin user ID'], ['sizeLabel', 'Size']], (item) => [
        actionButton('Download', () => window.location.assign(`/api/admin/backups/${encodeURIComponent(item.fileName)}/download`)),
        actionButton('Restore…', () => {
          if (!window.confirm(`WARNING: Restoring ${item.fileName} will replace data in the ${item.database} database. Continue to the confirmation step?`)) return;
          openSimpleForm('Confirm database restore', [
            { name: 'confirmText', label: `Type RESTORE ${item.database}` },
            { name: 'password', label: 'Current administrator password', type: 'password' }
          ], null, async (data) => {
            await api(`/api/admin/backups/${encodeURIComponent(item.fileName)}/restore`, { method: 'POST', body: JSON.stringify(data) });
            showNotice('Database restore completed.'); await load();
          });
        })
      ]));
    } catch (error) { showNotice(error.message, true); }
  };
  create.addEventListener('click', async () => {
    create.disabled = true; create.textContent = 'Creating…';
    try { await api('/api/admin/backups', { method: 'POST' }); showNotice('Backup created.'); await load(); }
    catch (error) { showNotice(error.message, true); }
    finally { create.disabled = false; create.textContent = 'Create backup'; }
  });
  await load();
}

async function renderSystemSettings() {
  setPage('System settings');
  try {
    const { settings, academicYears } = await api('/api/admin/system-settings');
    const yearOptions = [{ value: '', label: 'No default' }, ...academicYears.map((year) => ({ value: String(year.id), label: year.yearName }))];
    openSimpleForm('CampusHub system settings', [
      { name: 'institutionName', label: 'Institution name', maxLength: 120 },
      { name: 'systemName', label: 'System name', maxLength: 80 },
      { name: 'defaultAcademicYearId', label: 'Default academic year', values: yearOptions },
      { name: 'attendanceLateThreshold', label: 'Late threshold (minutes)', type: 'number', min: 0, max: 180 },
      { name: 'maintenanceMode', label: 'Maintenance mode', values: [{ value: 'false', label: 'Off' }, { value: 'true', label: 'On' }] },
      { name: 'notificationsEnabled', label: 'In-app notifications', values: [{ value: 'true', label: 'Enabled' }, { value: 'false', label: 'Disabled' }] }
    ], {
      institutionName: settings.institution_name, systemName: settings.system_name,
      defaultAcademicYearId: settings.default_academic_year_id || '', attendanceLateThreshold: settings.attendance_late_threshold,
      maintenanceMode: settings.maintenance_mode === '1' ? 'true' : 'false', notificationsEnabled: settings.notifications_enabled === '0' ? 'false' : 'true'
    }, async (formData) => {
      formData.attendanceLateThreshold = Number(formData.attendanceLateThreshold);
      formData.maintenanceMode = formData.maintenanceMode === 'true'; formData.notificationsEnabled = formData.notificationsEnabled === 'true';
      await api('/api/admin/system-settings', { method: 'PUT', body: JSON.stringify(formData) });
      showNotice('System settings updated.');
    });
  } catch (error) { showNotice(error.message, true); }
}

function drawReportBars(canvas, items, labelKey, valueKey, color = '#155eef') {
  const width = Math.max(260, canvas.clientWidth || 460); const height = 230; const ratio = window.devicePixelRatio || 1;
  canvas.width = width * ratio; canvas.height = height * ratio; canvas.style.height = `${height}px`;
  const context = canvas.getContext('2d'); if (!context) return;
  context.scale(ratio, ratio); context.clearRect(0, 0, width, height);
  const padding = { left: 34, right: 12, top: 14, bottom: 60 }; const chartWidth = width - padding.left - padding.right; const chartHeight = height - padding.top - padding.bottom;
  const values = items.map((item) => Number(item[valueKey]) || 0); const max = Math.max(1, ...values); const gap = 12;
  const barWidth = Math.max(10, (chartWidth - gap * Math.max(0, items.length - 1)) / Math.max(1, items.length));
  context.font = '12px Segoe UI, Arial'; context.textAlign = 'right'; context.fillStyle = '#667085';
  for (let tick = 0; tick <= 4; tick += 1) {
    const y = padding.top + chartHeight - chartHeight * tick / 4;
    context.fillText(String(Math.round(max * tick / 4)), padding.left - 6, y + 4);
    context.strokeStyle = '#edf0f5'; context.beginPath(); context.moveTo(padding.left, y); context.lineTo(width - padding.right, y); context.stroke();
  }
  items.forEach((item, index) => {
    const value = values[index]; const x = padding.left + index * (barWidth + gap); const barHeight = chartHeight * value / max; const y = padding.top + chartHeight - barHeight;
    context.fillStyle = color; context.fillRect(x, y, barWidth, Math.max(0, barHeight));
    context.fillStyle = '#344054'; context.textAlign = 'center'; context.fillText(String(value), x + barWidth / 2, Math.max(12, y - 5));
    context.fillStyle = '#667085'; context.font = '11px Segoe UI, Arial';
    const label = String(item[labelKey] ?? '').slice(0, 13); context.fillText(label, x + barWidth / 2, height - padding.bottom + 17);
    context.font = '12px Segoe UI, Arial';
  });
}

async function renderAnalytics() {
  setPage('Analytics overview');
  try {
    const data = await api('/api/reports/analytics');
    const cards = document.createElement('div'); cards.className = 'analytics-cards';
    const { counts } = data;
    cards.append(
      metricCard('Total students', counts.students), metricCard('Total teachers', counts.teachers),
      metricCard('Active academic years', counts.activeAcademicYears), metricCard('Subjects', counts.subjects),
      metricCard('Sections', counts.sections), metricCard('Currently enrolled students', counts.enrolledStudents),
      metricCard('Published grades', counts.publishedGrades, counts.averageGrade == null ? 'No submitted grades yet' : `Average ${counts.averageGrade}`),
      metricCard('Attendance records', Number(data.attendance.present || 0) + Number(data.attendance.late || 0), `${data.attendance.present || 0} present · ${data.attendance.late || 0} late`)
    );
    const charts = document.createElement('div'); charts.className = 'report-chart-grid';
    const chartPanel = (title, items, labelKey, valueKey, color) => {
      const panel = document.createElement('section'); panel.className = 'panel report-chart-panel';
      const heading = document.createElement('h2'); heading.textContent = title;
      const canvas = document.createElement('canvas'); canvas.className = 'report-chart'; canvas.setAttribute('role', 'img');
      canvas.setAttribute('aria-label', `${title} chart`);
      const legend = document.createElement('p'); legend.className = 'notice'; legend.textContent = items.length ? 'Figures reflect current database records.' : 'No records to chart yet.';
      panel.append(heading, canvas, legend); charts.append(panel);
      return () => drawReportBars(canvas, items, labelKey, valueKey, color);
    };
    const draws = [
      chartPanel('Enrollments by academic year', data.enrollmentsByYear, 'label', 'total', '#155eef'),
      chartPanel('Enrollment by section', data.enrollmentsBySection, 'label', 'total', '#6172f3'),
      chartPanel('Submitted grade average by subject', data.gradesBySubject.filter((item) => item.average != null), 'label', 'average', '#12b76a'),
      chartPanel('Attendance status', Object.entries(data.attendance).map(([label, total]) => ({ label, total })), 'label', 'total', '#f79009')
    ];
    const content = document.createElement('div'); content.append(cards, charts);
    pageContent.append(content);
    const draw = () => draws.forEach((render) => render());
    if (window.ResizeObserver) { analyticsResizeObserver = new ResizeObserver(draw); analyticsResizeObserver.observe(charts); }
    requestAnimationFrame(draw);
    const reports = document.createElement('button'); reports.type = 'button'; reports.className = 'primary'; reports.textContent = 'Open reports'; reports.addEventListener('click', () => renderReports('grades'));
    const toolbar = document.createElement('div'); toolbar.className = 'toolbar'; toolbar.append(reports); pageContent.prepend(toolbar);
  } catch (error) { showNotice(error.message, true); }
}

const reportDefinitions = {
  grades: { title: 'Academic grades', columns: [['studentNumber', 'Student number'], ['studentName', 'Student'], ['subjectCode', 'Code'], ['subjectName', 'Subject'], ['sectionName', 'Section'], ['academicYear', 'Academic year'], ['gradingPeriod', 'Grading period'], ['grade', 'Grade'], ['status', 'Status'], ['remarks', 'Remarks']], filters: ['yearId', 'periodId', 'subjectId', 'sectionId', 'studentId'] },
  attendance: { title: 'Attendance report', columns: [['classDate', 'Date'], ['scannedAt', 'Scanned at'], ['studentNumber', 'Student number'], ['studentName', 'Student'], ['subjectName', 'Subject'], ['sectionName', 'Section'], ['academicYear', 'Academic year'], ['teacherName', 'Teacher'], ['status', 'Status'], ['source', 'Source']], filters: ['yearId', 'subjectId', 'sectionId', 'studentId', 'teacherId'], dates: true },
  enrollments: { title: 'Enrollment report', columns: [['studentNumber', 'Student number'], ['studentName', 'Student'], ['sectionName', 'Section'], ['academicYear', 'Academic year'], ['subjects', 'Subjects'], ['status', 'Status'], ['enrolledAt', 'Enrolled at']], filters: ['yearId', 'sectionId', 'subjectId', 'studentId'], dates: true }
};

function optionSelect(name, labelText, rows) {
  const wrapper = document.createElement('div'); wrapper.className = 'search report-filter';
  const label = document.createElement('label'); label.htmlFor = `report-${name}`; label.textContent = labelText;
  const select = document.createElement('select'); select.id = `report-${name}`; select.dataset.query = name;
  const all = document.createElement('option'); all.value = ''; all.textContent = 'All'; select.append(all);
  for (const row of rows || []) { const option = document.createElement('option'); option.value = row.id; option.textContent = row.label; select.append(option); }
  wrapper.append(label, select); return wrapper;
}

async function renderReports(initialCategory = 'grades') {
  const role = window.campusRole;
  const categories = role === 'student' ? ['grades', 'attendance'] : ['grades', 'attendance', 'enrollments'];
  let category = categories.includes(initialCategory) ? initialCategory : categories[0];
  setPage('Reports');
  const layout = document.createElement('section'); layout.className = 'reports-layout';
  const tabs = document.createElement('div'); tabs.className = 'report-tabs';
  const filtersPanel = document.createElement('section'); filtersPanel.className = 'panel report-filters';
  const output = document.createElement('div'); output.className = 'report-output';
  layout.append(tabs, filtersPanel, output); pageContent.append(layout);

  const loadCategory = async () => {
    const definition = reportDefinitions[category];
    const options = await api(`/api/reports/options/${category}`);
    tabs.replaceChildren(...categories.map((name) => {
      const button = document.createElement('button'); button.type = 'button'; button.textContent = reportDefinitions[name].title;
      button.dataset.category = name; button.className = `nav-button${name === category ? ' active' : ''}`;
      button.addEventListener('click', () => { category = name; loadCategory().catch((error) => showNotice(error.message, true)); }); return button;
    }));
    filtersPanel.replaceChildren();
    const filterGrid = document.createElement('div'); filterGrid.className = 'report-filter-grid';
    const labels = { yearId: 'Academic year', periodId: 'Grading period', subjectId: 'Subject', sectionId: 'Section', studentId: 'Student', teacherId: 'Teacher' };
    const optionMap = { yearId: options.years, periodId: options.periods, subjectId: options.subjects, sectionId: options.sections, studentId: options.students, teacherId: options.teachers };
    for (const name of definition.filters) {
      if ((role !== 'admin' && name === 'teacherId') || (role === 'student' && name === 'studentId')) continue;
      filterGrid.append(optionSelect(name, labels[name], optionMap[name]));
    }
    if (definition.dates) {
      for (const [name, labelText] of [['startDate', 'From date'], ['endDate', 'To date']]) {
        const wrapper = document.createElement('div'); wrapper.className = 'search report-filter';
        const label = document.createElement('label'); label.htmlFor = `report-${name}`; label.textContent = labelText;
        const input = document.createElement('input'); input.id = `report-${name}`; input.type = 'date'; input.dataset.query = name; wrapper.append(label, input); filterGrid.append(wrapper);
      }
    }
    const controls = document.createElement('div'); controls.className = 'report-controls';
    const apply = document.createElement('button'); apply.type = 'button'; apply.className = 'primary'; apply.textContent = 'Run report';
    const pdf = document.createElement('button'); pdf.type = 'button'; pdf.className = 'secondary'; pdf.textContent = 'Export PDF';
    const excel = document.createElement('button'); excel.type = 'button'; excel.className = 'secondary'; excel.textContent = 'Export Excel';
    const print = document.createElement('button'); print.type = 'button'; print.className = 'secondary'; print.textContent = 'Print'; print.addEventListener('click', () => window.print());
    controls.append(apply, pdf, excel, print); filtersPanel.append(filterGrid, controls);
    const search = document.createElement('div'); search.className = 'search report-search';
    const searchLabel = document.createElement('label'); searchLabel.htmlFor = 'report-search-input'; searchLabel.textContent = 'Search results';
    const searchInput = document.createElement('input'); searchInput.id = 'report-search-input'; searchInput.type = 'search'; searchInput.placeholder = 'Search visible report rows'; search.append(searchLabel, searchInput);
    output.replaceChildren(search);
    let currentItems = [];
    const renderItems = () => {
      output.querySelector('.report-table')?.remove();
      const table = addTable(currentItems, definition.columns, noActions); table.classList.add('report-table'); output.append(table);
    };
    const makeQuery = () => {
      const query = new URLSearchParams(); filtersPanel.querySelectorAll('[data-query]').forEach((input) => { if (input.value) query.set(input.dataset.query, input.value); });
      if (searchInput.value.trim()) query.set('search', searchInput.value.trim());
      return query;
    };
    const download = (format) => { const query = makeQuery(); query.set('format', format); window.location.assign(`/api/reports/${category}/export?${query}`); };
    pdf.addEventListener('click', () => download('pdf')); excel.addEventListener('click', () => download('xlsx'));
    const load = async () => {
      try {
        const query = makeQuery(); const report = await api(`/api/reports/${category}${query.size ? `?${query}` : ''}`);
        currentItems = report.items; output.querySelectorAll('.report-summary, .report-group-heading, .report-group-table, .report-table').forEach((element) => element.remove());
        const summary = document.createElement('div'); summary.className = 'report-summary';
        if (category === 'attendance') {
          summary.append(metricCard('Present', report.summary.present), metricCard('Late', report.summary.late), metricCard('Absent', 'Not tracked', 'Class session history is not recorded.'));
        } else if (category === 'enrollments') summary.append(metricCard('Enrolled students', report.summary.enrolledStudents));
        else summary.append(metricCard('Visible grades', report.items.length), metricCard('Draft grades', role === 'student' ? 'Hidden' : 'Available to staff'));
        output.prepend(summary); renderItems();
        if (category === 'grades') {
          for (const [title, rows] of [['By subject', report.summary.bySubject], ['By section', report.summary.bySection], ['By grading period', report.summary.byPeriod], ['By academic year', report.summary.byYear]]) {
            const heading = document.createElement('h2'); heading.className = 'report-group-heading'; heading.textContent = title;
            const groupTable = addTable(rows, [['label', 'Group'], ['gradeCount', 'Grades'], ['average', 'Average']], noActions); groupTable.classList.add('report-group-table'); output.insertBefore(heading, output.querySelector('.report-table')); output.insertBefore(groupTable, output.querySelector('.report-table'));
          }
        } else if (category === 'attendance') {
          for (const [title, rows] of [['Daily totals', report.summary.byDate], ['Monthly totals', report.summary.byMonth], ['By subject', report.summary.bySubject], ['By section', report.summary.bySection]]) {
            const heading = document.createElement('h2'); heading.className = 'report-group-heading'; heading.textContent = title;
            const groupTable = addTable(rows, [['label', 'Group'], ['total', 'Scans'], ['present', 'Present'], ['late', 'Late']], noActions); groupTable.classList.add('report-group-table'); output.insertBefore(heading, output.querySelector('.report-table')); output.insertBefore(groupTable, output.querySelector('.report-table'));
          }
        } else {
          for (const [title, rows] of [['By academic year', report.summary.byYear], ['By section', report.summary.bySection], ['By subject class', report.summary.bySubject]]) {
            const heading = document.createElement('h2'); heading.className = 'report-group-heading'; heading.textContent = title;
            const columns = title === 'By subject class' ? [['label', 'Subject'], ['enrolled', 'Enrolled students']] : [['label', 'Group'], ['enrolled', 'Enrolled students'], ['enrollmentRecords', 'Enrollment records']];
            const groupTable = addTable(rows, columns, noActions); groupTable.classList.add('report-group-table'); output.insertBefore(heading, output.querySelector('.report-table')); output.insertBefore(groupTable, output.querySelector('.report-table'));
          }
        }
      } catch (error) { showNotice(error.message, true); }
    };
    apply.addEventListener('click', load);
    let searchTimer;
    searchInput.addEventListener('input', () => { clearTimeout(searchTimer); searchTimer = setTimeout(load, 250); });
    await load();
  };
  await loadCategory();
}

function renderRole(user) {
  setupNotificationCenter();
  window.campusUserId = user.id;
  window.campusRole = user.role;
  const roles = { admin: 'Administrator', teacher: 'Teacher', student: 'Student' };
  document.querySelector('#role-label').textContent = `${roles[user.role]} dashboard`;
  document.querySelector('#user-info').textContent = user.email;
  if (user.role === 'admin') {
    setNavigation([
      { label: 'Users and roles', open: () => renderUserManagement() },
      { label: 'Students', open: () => renderManagement('student') },
      { label: 'Teachers', open: () => renderManagement('teacher') },
      { label: 'Academic years', open: () => renderAcademic('academic-years') },
      { label: 'Subjects', open: () => renderAcademic('subjects') },
      { label: 'Sections', open: () => renderAcademic('sections') },
      { label: 'Enrollments', open: () => renderAcademic('enrollments') },
      { label: 'Teacher assignments', open: () => renderAcademic('teacher-assignments') },
      { label: 'Schedules', open: () => renderAcademic('schedules') },
      { label: 'Analytics', open: renderAnalytics },
      { label: 'Reports', open: () => renderReports('grades') },
      { label: 'Grading periods', open: renderGradingPeriods },
      { label: 'Announcements', open: () => renderAnnouncements(true) },
      { label: 'QR credentials', open: renderQrManagement },
      { label: 'Attendance scanner', open: renderAttendanceScanner },
      { label: 'Attendance records', open: () => renderAttendanceRecords(true) },
      { label: 'Audit log', open: renderAuditLogs },
      { label: 'Backups', open: renderBackups },
      { label: 'System settings', open: renderSystemSettings }
    ]);
    renderManagement('student');
  } else if (user.role === 'teacher') {
    setNavigation([
      { label: 'My profile', open: loadTeacherProfile },
      { label: 'Assigned students', open: loadAssignedStudents },
      { label: 'Gradebook', open: renderTeacherGradebook },
      { label: 'Reports', open: () => renderReports('grades') },
      { label: 'Announcements', open: () => renderAnnouncements() },
      { label: 'Attendance scanner', open: renderAttendanceScanner },
      { label: 'My class attendance', open: () => renderAttendanceRecords(false) }
    ]);
    loadTeacherProfile();
  } else {
    setNavigation([{ label: 'My profile', open: loadStudentProfile }, { label: 'My grades', open: renderStudentGrades }, { label: 'Reports', open: () => renderReports('grades') }, { label: 'Student ID', open: renderStudentId }, { label: 'My attendance', open: renderStudentAttendance }, { label: 'Announcements', open: () => renderAnnouncements() }]);
    loadStudentProfile();
  }
}

document.querySelector('#logout').addEventListener('click', async () => {
  try {
    await api('/api/auth/logout', { method: 'POST' });
    window.location.replace('/login.html');
  } catch (error) { showNotice(error.message, true); }
});

api('/api/config/public').then(({ config }) => {
  const brand = document.querySelector('#brand-name');
  const institution = document.querySelector('#institution-name');
  if (brand && config.system_name) brand.textContent = config.system_name;
  if (institution) institution.textContent = !config.institution_name || config.institution_name === 'CampusHub Institution'
    ? 'Occidental Mindoro State University'
    : config.institution_name;
}).catch(() => {});

document.querySelector('#nav-toggle').addEventListener('click', (event) => {
  const isOpen = nav.classList.toggle('menu-open');
  event.currentTarget.setAttribute('aria-expanded', String(isOpen));
});

api('/api/auth/me').then(({ user }) => renderRole(user)).catch(() => window.location.replace('/login.html'));
