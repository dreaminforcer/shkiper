(function(){
  'use strict';

  document.addEventListener('DOMContentLoaded', () => {
    // Debug
    const dbgEl = document.getElementById('debug-console');
    function escapeHtml(s){ return String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;'); }
    function logd(msg){
      try{
        const line = '[' + new Date().toLocaleTimeString() + '] ' + String(msg);
        console.log(line);
        dbgEl.innerHTML += escapeHtml(line) + '<br>';
        dbgEl.scrollTop = dbgEl.scrollHeight;
      } catch(e){}
    }
    function logErr(msg){
      try{
        const line = '[ERR ' + new Date().toLocaleTimeString() + '] ' + String(msg);
        console.error(line);
        dbgEl.innerHTML += '<span style="color:#fecaca">' + escapeHtml(line) + '</span><br>';
        dbgEl.scrollTop = dbgEl.scrollHeight;
      } catch(e){}
    }

    // API helper
    async function api(path, opts){
      const res = await fetch(path, Object.assign({
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' }
      }, opts || {}));
      const text = await res.text();
      let data = null;
      try{ data = text ? JSON.parse(text) : null; } catch { data = { raw: text }; }
      if(!res.ok){
        const err = new Error((data && data.error) ? data.error : ('HTTP ' + res.status));
        err.status = res.status;
        err.payload = data;
        throw err;
      }
      return data;
    }

    // State
    const state = {
      user: null,
      entries: [],
      tasks: [],
      audit: [],
      supervision: null,
      viewAs: null
    };

    function withAs(url){
      if(!state.user) return url;
      const as = state.viewAs && state.viewAs !== state.user.id ? String(state.viewAs) : '';
      if(!as) return url;
      return url + (url.includes('?') ? '&' : '?') + 'as=' + encodeURIComponent(as);
    }
    function isReadOnlyView(){
      return !!(state.user && state.viewAs && state.viewAs !== state.user.id);
    }

    // Auth UI
    const authStatus = document.getElementById('auth-status');
    const openLoginBtn = document.getElementById('open-login');
    const logoutBtn = document.getElementById('logout');
    const authModal = document.getElementById('auth-modal');
    const authCloseBtn = document.getElementById('auth-close');
    const authEmail = document.getElementById('auth-email');
    const authPassword = document.getElementById('auth-password');
    const authLoginBtn = document.getElementById('auth-login');
    const authRegisterBtn = document.getElementById('auth-register');
    const authError = document.getElementById('auth-error');

    // View-as (supervisor read-only mode)
    const viewAsWrap = document.getElementById('view-as-wrap');
    const viewAsSelect = document.getElementById('view-as');
    const viewAsBadge = document.getElementById('view-as-badge');

    // Supervisor UI
    const supervisionRequestEmail = document.getElementById('supervision-request-email');
    const supervisionRequestBtn = document.getElementById('supervision-request-btn');
    const supervisionRequestError = document.getElementById('supervision-request-error');
    const mySupervisorEl = document.getElementById('my-supervisor');
    const revokeSupervisorBtn = document.getElementById('revoke-supervisor');
    const incomingRequestsEl = document.getElementById('incoming-requests');

    function showAuthModal(){
      authError.textContent = '';
      authModal.style.display = 'flex';
      setTimeout(()=> authEmail.focus(), 50);
    }
    function hideAuthModal(){
      authModal.style.display = 'none';
    }
    function renderAuthHeader(){
      if(state.user){
        authStatus.textContent = 'Вы: ' + state.user.email;
        openLoginBtn.classList.add('hidden');
        logoutBtn.classList.remove('hidden');
      } else {
        authStatus.textContent = 'Не авторизован';
        openLoginBtn.classList.remove('hidden');
        logoutBtn.classList.add('hidden');
      }
    }

    function ensureViewAsValid(){
      if(!state.user){ state.viewAs = null; return; }
      const allowed = new Map();
      allowed.set(state.user.id, state.user.email);
      (state.supervision?.supervisees || []).forEach(s => {
        if(s && s.supervisee_id) allowed.set(s.supervisee_id, s.supervisee_email || s.supervisee_id);
      });
      if(!state.viewAs || !allowed.has(state.viewAs)) {
        state.viewAs = state.user.id;
      }
      try{ localStorage.setItem('skiper_view_as', state.viewAs); } catch(e) {}
    }

    function renderViewAs(){
      if(!state.user){
        viewAsWrap.classList.add('hidden');
        viewAsSelect.innerHTML = '';
        viewAsBadge.textContent = '';
        return;
      }

      const options = [{ id: state.user.id, label: state.user.email + ' (я)' }];
      (state.supervision?.supervisees || []).forEach(s => {
        options.push({ id: s.supervisee_id, label: (s.supervisee_email || s.supervisee_id) + ' (supervisee)' });
      });

      ensureViewAsValid();

      viewAsSelect.innerHTML = '';
      options.forEach(o => {
        const opt = document.createElement('option');
        opt.value = o.id;
        opt.textContent = o.label;
        viewAsSelect.appendChild(opt);
      });
      viewAsSelect.value = state.viewAs;
      viewAsWrap.classList.toggle('hidden', options.length <= 1);
      viewAsBadge.textContent = isReadOnlyView() ? 'read-only' : '';
    }

    viewAsSelect.addEventListener('change', async () => {
      if(!state.user) return;
      state.viewAs = viewAsSelect.value;
      try{ localStorage.setItem('skiper_view_as', state.viewAs); } catch(e) {}
      editingEntryId = null;
      saveEntryBtn.textContent = 'Добавить';
      await Promise.all([loadEntries(), loadTasks(), loadAudit(12)]);
      refreshAll();
    });

    function renderSupervisionCard(){
      // My supervisor
      const s = state.supervision?.my_supervisor;
      if(s && s.supervisor_email){
        mySupervisorEl.textContent = s.supervisor_email;
        revokeSupervisorBtn.classList.remove('hidden');
      } else {
        mySupervisorEl.textContent = '—';
        revokeSupervisorBtn.classList.add('hidden');
      }

      // Incoming requests
      const incoming = state.supervision?.incoming_requests || [];
      incomingRequestsEl.innerHTML = '';
      if(!incoming.length){
        incomingRequestsEl.innerHTML = '<div class="text-gray-500">—</div>';
      } else {
        incoming.forEach(r => {
          const row = document.createElement('div');
          row.className = 'p-2 border rounded';
          row.innerHTML = `
            <div class="font-medium">${escapeHtml(r.supervisor_email || 'unknown')}</div>
            <div class="small text-gray-500">status: ${escapeHtml(r.status)} • ${new Date(r.created_at).toLocaleString()}</div>
            <div class="flex gap-2 mt-2">
              <button class="btn bg-green-600 text-white text-sm" data-action="approve" data-id="${r.id}">Разрешить</button>
              <button class="btn bg-gray-100 text-sm" data-action="deny" data-id="${r.id}">Отклонить</button>
            </div>
          `;
          incomingRequestsEl.appendChild(row);
        });

        incomingRequestsEl.querySelectorAll('[data-action="approve"]').forEach(btn => btn.addEventListener('click', async () => {
          const id = btn.getAttribute('data-id');
          try{
            await api('/api/supervision/approve', { method:'POST', body: JSON.stringify({ request_id: id }) });
            await loadSupervision();
            renderViewAs();
            renderSupervisionCard();
          } catch(e){
            alert('Ошибка: ' + e.message);
          }
        }));

        incomingRequestsEl.querySelectorAll('[data-action="deny"]').forEach(btn => btn.addEventListener('click', async () => {
          const id = btn.getAttribute('data-id');
          try{
            await api('/api/supervision/deny', { method:'POST', body: JSON.stringify({ request_id: id }) });
            await loadSupervision();
            renderSupervisionCard();
          } catch(e){
            alert('Ошибка: ' + e.message);
          }
        }));
      }
    }

    supervisionRequestBtn.addEventListener('click', async () => {
      try{
        supervisionRequestError.textContent = '';
        const email = String(supervisionRequestEmail.value || '').trim();
        if(!email || !email.includes('@')){ supervisionRequestError.textContent = 'Нужен корректный email'; return; }
        await api('/api/supervision/request', { method:'POST', body: JSON.stringify({ user_email: email }) });
        supervisionRequestEmail.value = '';
        await loadSupervision();
        renderViewAs();
        renderSupervisionCard();
        alert('Запрос отправлен. Владелец аккаунта должен разрешить доступ.');
      } catch(e){
        supervisionRequestError.textContent = 'Ошибка: ' + e.message;
      }
    });

    revokeSupervisorBtn.addEventListener('click', async () => {
      const s = state.supervision?.my_supervisor;
      if(!s || !s.id) return;
      if(!confirm('Отозвать доступ у supervisor?')) return;
      try{
        await api('/api/supervision/revoke', { method:'POST', body: JSON.stringify({ id: s.id }) });
        await loadSupervision();
        renderSupervisionCard();
      } catch(e){
        alert('Ошибка: ' + e.message);
      }
    });

    openLoginBtn.addEventListener('click', showAuthModal);
    authCloseBtn.addEventListener('click', hideAuthModal);
    authModal.addEventListener('click', (e)=>{ if(e.target === authModal) hideAuthModal(); });

    authLoginBtn.addEventListener('click', async () => {
      try{
        authError.textContent = '';
        const email = authEmail.value.trim();
        const password = authPassword.value;
        const r = await api('/api/auth/login', { method:'POST', body: JSON.stringify({ email, password }) });
        state.user = r.user;
        renderAuthHeader();
        hideAuthModal();
        await loadAll();
        refreshAll();
      } catch(e){
        authError.textContent = 'Ошибка: ' + e.message;
      }
    });

    authRegisterBtn.addEventListener('click', async () => {
      try{
        authError.textContent = '';
        const email = authEmail.value.trim();
        const password = authPassword.value;
        const r = await api('/api/auth/register', { method:'POST', body: JSON.stringify({ email, password }) });
        state.user = r.user;
        renderAuthHeader();
        hideAuthModal();
        await loadAll();
        refreshAll();
      } catch(e){
        authError.textContent = 'Ошибка: ' + e.message;
      }
    });

    logoutBtn.addEventListener('click', async () => {
      try{
        await api('/api/auth/logout', { method:'POST' });
      } catch(e) {
        // ignore
      }
      state.user = null;
      state.entries = [];
      state.tasks = [];
      state.audit = [];
      state.supervision = null;
      state.viewAs = null;
      try{ localStorage.removeItem('skiper_view_as'); } catch(e) {}
      renderAuthHeader();
      clearUI();
      showAuthModal();
    });

    async function loadMe(){
      try{
        const r = await api('/api/me');
        state.user = r.user;
        renderAuthHeader();
        return true;
      } catch(e){
        state.user = null;
        renderAuthHeader();
        return false;
      }
    }

    async function loadEntries(){
      try{
        const r = await api(withAs('/api/entries'));
        state.entries = r.entries || [];
      } catch(e){
        if(e && e.status === 403 && state.user){
          state.viewAs = state.user.id;
          try{ localStorage.setItem('skiper_view_as', state.viewAs); } catch(err) {}
          const r = await api('/api/entries');
          state.entries = r.entries || [];
          return;
        }
        throw e;
      }
    }
    async function loadTasks(){
      try{
        const r = await api(withAs('/api/tasks'));
        state.tasks = r.tasks || [];
      } catch(e){
        if(e && e.status === 403 && state.user){
          state.viewAs = state.user.id;
          try{ localStorage.setItem('skiper_view_as', state.viewAs); } catch(err) {}
          const r = await api('/api/tasks');
          state.tasks = r.tasks || [];
          return;
        }
        throw e;
      }
    }
    async function loadAudit(limit){
      const url = '/api/audit?limit=' + (limit || 12);
      try{
        const r = await api(withAs(url));
        state.audit = r.audit || [];
      } catch(e){
        if(e && e.status === 403 && state.user){
          state.viewAs = state.user.id;
          try{ localStorage.setItem('skiper_view_as', state.viewAs); } catch(err) {}
          const r = await api(url);
          state.audit = r.audit || [];
          return;
        }
        throw e;
      }
    }
    async function loadSupervision(){
      try{
        const r = await api('/api/supervision/overview');
        state.supervision = r;
      } catch(e){
        state.supervision = null;
      }
    }

    async function loadAll(){
      await Promise.all([loadSupervision(), loadEntries(), loadTasks(), loadAudit(12)]);
    }

    // Chart
    const ctx = document.getElementById('progressChart').getContext('2d');
    let progressChart = null;
    let editingEntryId = null;
    const SCALE_LIMIT = 150;

    function formatDateISO(d){
      const dt = (typeof d === 'string') ? new Date(d) : d;
      const yyyy = dt.getFullYear(), mm = String(dt.getMonth()+1).padStart(2,'0'), dd = String(dt.getDate()).padStart(2,'0');
      return `${yyyy}-${mm}-${dd}`;
    }

    function buildSeries(entries, mode, periodDays){
      const end = new Date();
      const start = new Date(end);
      start.setDate(end.getDate() - (periodDays - 1));
      start.setHours(0,0,0,0);
      end.setHours(23,59,59,999);

      const dayMap = {};
      for(let d = new Date(start); d <= end; d.setDate(d.getDate()+1)) dayMap[formatDateISO(d)] = 0;

      entries.forEach(e => {
        const k = formatDateISO(new Date(e.date));
        if(k in dayMap) dayMap[k] += Number(e.value || 0);
      });

      const labels = Object.keys(dayMap).sort();
      const daily = labels.map(l => dayMap[l]);
      const cumulative = [];
      let s = 0;
      for(const v of daily){ s += v; cumulative.push(s); }

      return mode === 'daily' ? { labels, values: daily } : { labels, values: cumulative };
    }

    function buildChart(entries, mode, periodDays){
      const series = buildSeries(entries, mode, periodDays);
      const labels = series.labels, values = series.values;
      const last = values.length ? values[values.length-1] : 0;
      const pointColors = values.map(v => v >= 0 ? '#10B981' : '#EF4444');

      const data = {
        labels,
        datasets: [{
          label: mode === 'daily' ? 'Daily' : 'Cumulative',
          data: values,
          fill: true,
          backgroundColor: 'rgba(16,185,129,0.12)',
          borderColor: last >= 0 ? '#10B981' : '#EF4444',
          tension: 0.3,
          pointBackgroundColor: pointColors,
          pointRadius: 3
        }]
      };
      const options = {
        responsive: true,
        scales: {
          x: { ticks: { maxRotation: 0, autoSkip: true, maxTicksLimit: 12 } },
          y: { beginAtZero: false }
        },
        plugins: { tooltip: { mode: 'index', intersect: false } }
      };

      if(progressChart) progressChart.destroy();
      progressChart = new Chart(ctx, { type: 'line', data, options });
    }

    // UI nodes
    const periodSelect = document.getElementById('period-select');
    const modeSelect = document.getElementById('mode-select');
    const currentScoreEl = document.getElementById('current-score');
    const pctChangeEl = document.getElementById('pct-change');
    const countActionsEl = document.getElementById('count-actions');

    const positiveList = document.getElementById('positive-list');
    const negativeList = document.getElementById('negative-list');

    const entryDate = document.getElementById('entry-date');
    const entryDesc = document.getElementById('entry-desc');
    const entryValue = document.getElementById('entry-value');
    const entryError = document.getElementById('entry-error');
    const saveEntryBtn = document.getElementById('save-entry');
    const clearEntriesBtn = document.getElementById('clear-entries');

    const taskTitle = document.getElementById('task-title');
    const taskValue = document.getElementById('task-value');
    const taskDue = document.getElementById('task-due');
    const addTaskBtn = document.getElementById('add-task');
    const clearTasksBtn = document.getElementById('clear-tasks');
    const tasksList = document.getElementById('tasks-list');
    const taskError = document.getElementById('task-error');

    const auditList = document.getElementById('audit-list');

    const exportCsvBtn = document.getElementById('export-csv');
    const importCsvBtn = document.getElementById('import-csv');
    const csvFileInput = document.getElementById('csv-file');
    const toggleDebugBtn = document.getElementById('toggle-debug');

    const scaleMarker = document.getElementById('scale-marker');
    const scaleFillPos = document.getElementById('scale-fill-pos');
    const scaleFillNeg = document.getElementById('scale-fill-neg');
    const scaleOverflow = document.getElementById('scale-overflow');

    function clearUI(){
      positiveList.innerHTML = '';
      negativeList.innerHTML = '';
      tasksList.innerHTML = '';
      auditList.innerHTML = '';
      currentScoreEl.textContent = '0';
      pctChangeEl.textContent = 'N/A';
      countActionsEl.textContent = '0';
      renderScale(0);
      if(progressChart) progressChart.destroy();

      // supervisor UI
      viewAsWrap.classList.add('hidden');
      viewAsSelect.innerHTML = '';
      viewAsBadge.textContent = '';
      mySupervisorEl.textContent = '—';
      revokeSupervisorBtn.classList.add('hidden');
      incomingRequestsEl.innerHTML = '';
    }

    function setDisabled(el, disabled){
      if(!el) return;
      el.disabled = !!disabled;
      el.classList.toggle('opacity-60', !!disabled);
      el.classList.toggle('cursor-not-allowed', !!disabled);
    }

    function applyReadOnlyUI(){
      const ro = isReadOnlyView();
      viewAsBadge.textContent = ro ? 'read-only' : '';

      // entries
      setDisabled(entryDate, ro);
      setDisabled(entryDesc, ro);
      setDisabled(entryValue, ro);
      setDisabled(saveEntryBtn, ro);
      setDisabled(clearEntriesBtn, ro);

      // tasks
      setDisabled(taskTitle, ro);
      setDisabled(taskValue, ro);
      setDisabled(taskDue, ro);
      setDisabled(addTaskBtn, ro);
      setDisabled(clearTasksBtn, ro);

      // import is a write operation
      setDisabled(importCsvBtn, ro);
      setDisabled(csvFileInput, ro);
    }

    function renderEntriesUI(){
      const entries = state.entries.slice().sort((a,b)=> new Date(b.date) - new Date(a.date));
      positiveList.innerHTML = '';
      negativeList.innerHTML = '';

      const ro = isReadOnlyView();

      entries.forEach(e=>{
        const el = document.createElement('div');
        el.style.cursor = 'pointer';
        el.className = 'entry-row';

        const left = document.createElement('div');
        left.innerHTML = `<div class="font-medium">${escapeHtml(e.description)}</div><div class="small text-gray-500">${new Date(e.date).toLocaleString()}</div>`;

        const right = document.createElement('div');
        right.innerHTML = `<div class="${Number(e.value)>=0?'green font-bold':'red font-bold'}">${Number(e.value)}</div>`;

        const actions = document.createElement('div');
        actions.className = 'entry-actions';

        if(!ro){
          const editBtn = document.createElement('button');
          editBtn.textContent = 'Edit';
          editBtn.className = 'btn bg-yellow-100 text-sm';
          editBtn.addEventListener('click', (ev)=>{
            ev.stopPropagation();
            editingEntryId = e.id;
            entryDate.value = new Date(e.date).toISOString().slice(0,16);
            entryDesc.value = e.description;
            entryValue.value = e.value;
            saveEntryBtn.textContent = 'Сохранить изменения';
          });

          const delBtn = document.createElement('button');
          delBtn.textContent = 'Del';
          delBtn.className = 'btn bg-red-100 text-sm';
          delBtn.addEventListener('click', async (ev)=>{
            ev.stopPropagation();
            if(!confirm('Удалить запись?')) return;
            try{
              await api('/api/entries/' + e.id, { method:'DELETE' });
              await afterWrite();
            } catch(err){
              logErr(err.message);
              alert('Ошибка: ' + err.message);
            }
          });

          actions.appendChild(editBtn);
          actions.appendChild(delBtn);
        }

        el.appendChild(left);
        el.appendChild(right);
        if(!ro) el.appendChild(actions);

        if(Number(e.value) >= 0) positiveList.appendChild(el);
        else negativeList.appendChild(el);
      });
    }

    function renderTasksUI(){
      const tasks = state.tasks.slice().sort((a,b)=> new Date(b.created_at) - new Date(a.created_at));
      tasksList.innerHTML = '';
      const ro = isReadOnlyView();
      if(tasks.length === 0){
        tasksList.innerHTML = '<div class="small text-gray-500">Задач нет</div>';
        return;
      }

      tasks.forEach(t=>{
        const el = document.createElement('div');
        el.className = 'p-2 border rounded flex justify-between items-center';

        const due = t.due_date ? new Date(t.due_date).toLocaleDateString() : '';
        const doneTag = t.status === 'done' ? '<span class="small text-gray-500">(done)</span>' : '';

        el.innerHTML = `
          <div>
            <div class="font-medium">${escapeHtml(t.title)} ${doneTag}</div>
            <div class="small text-gray-500">${due} • planned: ${Number(t.planned_value || 0)}</div>
          </div>
          ${ro ? '' : `
            <div class="flex gap-2 items-center">
              ${t.status !== 'done' ? `<button class="px-2 py-1 bg-green-500 text-white rounded text-sm" data-task-id="${t.id}" data-action="mark">Mark done</button>` : ''}
              <button class="px-2 py-1 bg-gray-100 rounded text-sm" data-task-id="${t.id}" data-action="del">Delete</button>
            </div>
          `}
        `;
        tasksList.appendChild(el);
      });

      tasksList.querySelectorAll('[data-action="mark"]').forEach(btn => btn.addEventListener('click', async ()=>{
        const id = btn.getAttribute('data-task-id');
        try{
          await api('/api/tasks/' + id + '/mark_done', { method:'POST', body: JSON.stringify({ performed_date: new Date().toISOString() }) });
          await afterWrite();
        } catch(err){
          logErr(err.message);
          alert('Ошибка: ' + err.message);
        }
      }));

      tasksList.querySelectorAll('[data-action="del"]').forEach(btn => btn.addEventListener('click', async ()=>{
        const id = btn.getAttribute('data-task-id');
        if(!confirm('Удалить задачу?')) return;
        try{
          await api('/api/tasks/' + id, { method:'DELETE' });
          await afterWrite();
        } catch(err){
          logErr(err.message);
          alert('Ошибка: ' + err.message);
        }
      }));
    }

    function renderAuditUI(){
      const audit = state.audit || [];
      auditList.innerHTML = '';
      if(audit.length === 0){
        auditList.textContent = 'Пусто';
        return;
      }

      const limit = 12;
      const small = audit.slice(0, limit);

      small.forEach(a=>{
        const div = document.createElement('div');
        div.className = 'mb-2 border-b pb-1';
        div.innerHTML = `<div class="text-xs text-gray-600">${new Date(a.created_at).toLocaleString()} — <strong>${escapeHtml(a.action)}</strong></div>`;
        auditList.appendChild(div);
      });

      if(audit.length >= limit){
        const btn = document.createElement('button');
        btn.className = 'mt-2 px-2 py-1 text-sm bg-gray-100 rounded';
        btn.textContent = 'Показать всё';
        btn.addEventListener('click', async ()=>{
          try{
            await loadAudit(1000);
            auditList.innerHTML = '';
            state.audit.forEach(a=>{
              const div = document.createElement('div');
              div.className = 'mb-2 border-b pb-1';
              div.innerHTML = `<div class="text-xs text-gray-600">${new Date(a.created_at).toLocaleString()} — <strong>${escapeHtml(a.action)}</strong></div>`;
              auditList.appendChild(div);
            });
          } catch(err){
            logErr(err.message);
            alert('Ошибка: ' + err.message);
          }
        });
        auditList.appendChild(btn);
      }
    }

    function renderScale(current){
      const clamped = Number(current) || 0;
      const percent = ((clamped + SCALE_LIMIT) / (2 * SCALE_LIMIT)) * 100;
      scaleMarker.style.left = percent + '%';

      if(clamped >= 0){
        const centerPercent = 50;
        const widthPercent = Math.min(100 - centerPercent, percent - centerPercent);
        scaleFillPos.style.left = centerPercent + '%';
        scaleFillPos.style.width = (widthPercent > 0 ? widthPercent : 0) + '%';
        scaleFillNeg.style.width = '0%';
      } else {
        const centerPercent = 50;
        const widthPercent = Math.min(centerPercent, centerPercent - percent);
        scaleFillNeg.style.right = (100 - centerPercent) + '%';
        scaleFillNeg.style.width = (widthPercent > 0 ? widthPercent : 0) + '%';
        scaleFillPos.style.width = '0%';
      }

      const overflowText = (clamped > SCALE_LIMIT || clamped < -SCALE_LIMIT) ? `${clamped} / ${SCALE_LIMIT}` : '';
      scaleOverflow.textContent = overflowText;
    }

    function refreshAll(){
      if(!state.user) return;
      const entries = state.entries || [];
      const mode = modeSelect.value;
      const periodDays = Number(periodSelect.value) || 30;

      buildChart(entries, mode, periodDays);

      const series = buildSeries(entries, 'cumulative', periodDays);
      const vals = series.values;
      const current = vals.length ? vals[vals.length-1] : 0;
      currentScoreEl.textContent = Number(current.toFixed(4));
      countActionsEl.textContent = entries.length;
      renderScale(current);

      if(vals.length >= 2){
        const prev = vals[vals.length-2];
        const last = vals[vals.length-1];
        pctChangeEl.textContent = Math.abs(prev) < 1e-9 ? 'N/A' : (((last - prev) / Math.abs(prev)) * 100).toFixed(2) + '%';
      } else {
        pctChangeEl.textContent = 'N/A';
      }

      renderEntriesUI();
      renderTasksUI();
      renderAuditUI();

      // header + supervisor
      renderViewAs();
      renderSupervisionCard();
      applyReadOnlyUI();
    }

    async function afterWrite(){
      await Promise.all([loadEntries(), loadTasks(), loadAudit(12)]);
      refreshAll();
    }

    // Bind actions
    saveEntryBtn.addEventListener('click', async () => {
      try{
        if(isReadOnlyView()){
          alert('Режим read-only (supervisor). Изменения запрещены.');
          return;
        }
        entryError.textContent = '';
        const date = entryDate.value;
        const desc = entryDesc.value.trim();
        const val = parseFloat(entryValue.value);

        if(!date){ entryError.textContent = 'Дата обязательна'; return; }
        if(!desc){ entryError.textContent = 'Описание обязательно'; return; }
        if(Number.isNaN(val)){ entryError.textContent = 'Значение должно быть числом'; return; }

        if(editingEntryId){
          await api('/api/entries/' + editingEntryId, { method:'PUT', body: JSON.stringify({ date, description: desc, value: val }) });
          editingEntryId = null;
          saveEntryBtn.textContent = 'Добавить';
        } else {
          await api('/api/entries', { method:'POST', body: JSON.stringify({ date, description: desc, value: val }) });
        }

        entryDate.value = new Date().toISOString().slice(0,16);
        entryDesc.value = '';
        entryValue.value = '';
        await afterWrite();
      } catch(e){
        logErr(e.message);
        alert('Ошибка при добавлении/сохранении: ' + e.message);
      }
    });

    clearEntriesBtn.addEventListener('click', async ()=> {
      if(isReadOnlyView()){
        alert('Режим read-only (supervisor). Изменения запрещены.');
        return;
      }
      if(!confirm('Очистить все записи?')) return;
      try{
        await api('/api/entries', { method:'DELETE' });
        await afterWrite();
      } catch(e){
        logErr(e.message);
        alert('Ошибка: ' + e.message);
      }
    });

    addTaskBtn.addEventListener('click', async ()=> {
      try{
        if(isReadOnlyView()){
          alert('Режим read-only (supervisor). Изменения запрещены.');
          return;
        }
        taskError.textContent = '';
        const title = taskTitle.value.trim();
        const val = parseFloat(taskValue.value || 0);
        const due = taskDue.value || null;

        if(!title){ taskError.textContent = 'Название обязательно'; return; }
        if(Number.isNaN(val)){ taskError.textContent = 'planned value должно быть числом'; return; }

        await api('/api/tasks', { method:'POST', body: JSON.stringify({ title, planned_value: val, due_date: due }) });
        taskTitle.value = '';
        taskValue.value = '';
        taskDue.value = '';
        await afterWrite();
      } catch(e){
        logErr(e.message);
        alert('Ошибка при создании задачи: ' + e.message);
      }
    });

    clearTasksBtn.addEventListener('click', async ()=> {
      if(isReadOnlyView()){
        alert('Режим read-only (supervisor). Изменения запрещены.');
        return;
      }
      if(!confirm('Очистить все задачи?')) return;
      try{
        await api('/api/tasks', { method:'DELETE' });
        await afterWrite();
      } catch(e){
        logErr(e.message);
        alert('Ошибка: ' + e.message);
      }
    });

    exportCsvBtn.addEventListener('click', ()=> {
      try{
        const entries = state.entries || [];
        const header = ['id','date_iso','description','value','created_at','updated_at'];
        const rows = [header.join(',')].concat(entries.map(e => [
          e.id,
          `"${e.date}"`,
          `"${String(e.description).replaceAll('"','""')}"`,
          Number(e.value),
          e.created_at,
          e.updated_at
        ].join(',')));

        const blob = new Blob([rows.join('\n')], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = 'entries_export.csv';
        a.click();
        URL.revokeObjectURL(url);
        logd('Export CSV: ' + entries.length + ' rows');
      } catch(e){
        logErr(e.message);
      }
    });

    importCsvBtn.addEventListener('click', ()=> {
      if(isReadOnlyView()){
        alert('Режим read-only (supervisor). Импорт запрещён.');
        return;
      }
      csvFileInput.click();
    });

    csvFileInput.addEventListener('change', (ev) => {
      const f = ev.target.files[0];
      if(!f) return;
      const reader = new FileReader();
      reader.onload = async (e) => {
        try{
          if(isReadOnlyView()){
            alert('Режим read-only (supervisor). Импорт запрещён.');
            return;
          }
          const text = e.target.result;
          const lines = String(text || '').split(/\r?\n/).filter(Boolean);
          if(!lines.length) return;

          // drop header
          lines.shift();

          const parsed = [];
          for(const line of lines){
            const cols = line.split(',');
            const date = cols[1] ? cols[1].replace(/(^"|"$)/g,'') : new Date().toISOString();
            const desc = cols[2] ? cols[2].replace(/(^"|"$)/g,'').replaceAll('""','"') : '';
            const value = cols[3] ? parseFloat(cols[3]) : 0;
            if(desc && Number.isFinite(value)) parsed.push({ date, description: desc, value });
          }

          if(!parsed.length){ alert('В CSV нет корректных строк'); return; }

          await api('/api/entries/bulk', { method:'POST', body: JSON.stringify({ entries: parsed }) });
          alert('Импорт завершён: ' + parsed.length + ' строк');
          await afterWrite();
        } catch(err){
          logErr(err.message);
          alert('Ошибка импорта: ' + err.message);
        }
      };
      reader.readAsText(f);
    });

    toggleDebugBtn.addEventListener('click', () => {
      if(dbgEl.style.display === 'none'){
        dbgEl.style.display = 'block';
        toggleDebugBtn.textContent = 'Скрыть debug';
      } else {
        dbgEl.style.display = 'none';
        toggleDebugBtn.textContent = 'Показать debug';
      }
    });

    periodSelect.addEventListener('change', ()=> refreshAll());
    modeSelect.addEventListener('change', ()=> refreshAll());

    // Init
    (async function init(){
      entryDate.value = new Date().toISOString().slice(0,16);

      try{
        const stored = localStorage.getItem('skiper_view_as');
        if(stored) state.viewAs = stored;
      } catch(e) {}

      renderAuthHeader();
      const ok = await loadMe();

      if(!ok){
        showAuthModal();
        logd('Not authenticated');
        return;
      }

      await loadAll();
      refreshAll();
      logd('App initialized');
    })();
  });
})();
