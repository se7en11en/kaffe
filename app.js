(() => {
  'use strict';
  const $ = (s) => document.querySelector(s);
  const builtins = [
    { id: 'standard', name: 'Estándar 1:15', ratio: 15, water: 300, finishSeconds: 210, pours: Array.from({ length: 5 }, () => ({ ml: 60, interval: 45 })), builtin: true },
    { id: 'bloom50', name: 'Bloom 50 + 70', ratio: 15, water: 300, finishSeconds: 210, pours: [{ ml: 50, interval: 45 }, { ml: 70, interval: 45 }, { ml: 60, interval: 45 }, { ml: 60, interval: 45 }, { ml: 60, interval: 45 }], builtin: true },
    { id: 'bloom70', name: 'Bloom 70 + 50', ratio: 15, water: 300, finishSeconds: 210, pours: [{ ml: 70, interval: 45 }, { ml: 50, interval: 45 }, { ml: 60, interval: 45 }, { ml: 60, interval: 45 }, { ml: 60, interval: 45 }], builtin: true },
    { id: 'personal17', name: 'Tu preset 1:17', ratio: 17, water: 300, finishSeconds: 180, pours: [{ ml: 60, interval: 36 }, { ml: 60, interval: 36 }, { ml: 60, interval: 36 }, { ml: 60, interval: 36 }, { ml: 60, interval: 36 }], builtin: true }
  ];
  const read = (key, fallback) => { try { const v = JSON.parse(localStorage.getItem(key)); return v ?? fallback; } catch { return fallback; } };
  let customRecipes = read('v60.presets', []), last = read('v60.last', {}), recipes = [...builtins, ...customRecipes];
  let selectedId = last.recipeId || 'standard', wakeLock = null, wakeWanted = false;
  let timerId = null, startedAt = 0, elapsedBefore = 0, active = false, currentStep = 0, totalWater = 300, currentRecipe = null, scaledPours = [];
  let audioContext = null, editId = null;
  const persist = () => { try { localStorage.setItem('v60.presets', JSON.stringify(customRecipes)); } catch {} };
  const waterInput = $('#waterInput');
  function getSelected() { return recipes.find(r => r.id === selectedId) || recipes[0]; }
  function fmtTime(sec) { sec = Math.max(0, Math.floor(sec)); return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`; }
  function durationOf(r) {
    if (Number(r.finishSeconds) > 0) return Number(r.finishSeconds);
    return r.pours.slice(0, -1).reduce((n, p) => n + Number(p.interval || 0), 0) + 30;
  }
  function renderRecipeOptions() {
    const menu = $('#recipeMenu'); menu.innerHTML = '';
    const groups = [{ label: 'RECETAS V60', items: recipes.filter(r => r.builtin) }, { label: 'MIS RECETAS', items: recipes.filter(r => !r.builtin) }];
    groups.forEach(g => { if (!g.items.length) return; const heading = document.createElement('div'); heading.className = 'recipe-menu-heading'; heading.textContent = g.label; menu.append(heading); g.items.forEach(r => { const option = document.createElement('button'); option.type = 'button'; option.className = 'recipe-option'; option.setAttribute('role', 'option'); option.setAttribute('aria-selected', String(r.id === selectedId)); option.dataset.recipeId = r.id; option.textContent = r.name; option.addEventListener('click', () => chooseRecipe(r.id)); menu.append(option); }); });
    if (!recipes.some(r => r.id === selectedId)) selectedId = recipes[0].id;
    $('#recipeSelectedName').textContent = getSelected().name;
    menu.querySelectorAll('[role=option]').forEach(option => option.setAttribute('aria-selected', String(option.dataset.recipeId === selectedId)));
  }
  function closeRecipeMenu() { $('#recipeMenu').classList.add('hidden'); $('#recipeSelect').setAttribute('aria-expanded', 'false'); }
  function chooseRecipe(id) { selectedId = id; const r = getSelected(); totalWater = r.water; waterInput.value = totalWater; closeRecipeMenu(); renderRecipeOptions(); renderSetup(); }
  function activeRatio() { return Number(getSelected().ratio) || 15; }
  function renderSetup() {
    const r = getSelected(); currentRecipe = r;
    if (document.activeElement !== waterInput) waterInput.value = totalWater;
    $('#ratioSummary').textContent = `1:${activeRatio()}`;
    $('#durationSummary').textContent = fmtTime(durationOf(r));
    $('#coffeeGrams').textContent = (Math.max(0, Number(waterInput.value) || 0) / activeRatio()).toFixed(1);
    $('#poursPreview').innerHTML = '';
    const total = r.pours.reduce((n, p) => n + p.ml, 0) || 1;
    r.pours.forEach((p, i) => { const chip = document.createElement('span'); chip.className = 'pour-chip'; const timing = i < r.pours.length - 1 ? `${p.interval}s` : 'último'; chip.innerHTML = `${Math.round(Number(waterInput.value || r.water) * p.ml / total)} <small>ml · ${timing}</small>`; $('#poursPreview').append(chip); });
    $('#editRecipe').textContent = r.builtin ? 'Personalizar' : 'Editar';
    try { localStorage.setItem('v60.last', JSON.stringify({ recipeId: selectedId, water: Number(waterInput.value) || 300 })); } catch {}
  }
  function proportionalPours(recipe, water) {
    const raw = recipe.pours.map(p => Number(p.ml) * water / recipe.pours.reduce((n, x) => n + Number(x.ml), 0));
    const rounded = raw.map(v => Math.floor(v)); let remainder = Math.round(water) - rounded.reduce((a, b) => a + b, 0);
    const order = raw.map((v, i) => [v - rounded[i], i]).sort((a, b) => b[0] - a[0]);
    for (let i = 0; i < remainder; i++) rounded[order[i % order.length][1]]++;
    return recipe.pours.map((p, i) => ({ ml: rounded[i], interval: Number(p.interval) }));
  }
  function currentElapsed() { return elapsedBefore + (active ? (performance.now() - startedAt) / 1000 : 0); }
  function renderBrew() {
    if (!currentRecipe) return;
    const elapsed = currentElapsed(), totalDuration = durationOf(currentRecipe);
    let boundary = 0, index = 0;
    while (index < scaledPours.length - 1 && elapsed >= boundary + scaledPours[index].interval) { boundary += scaledPours[index].interval; index++; }
    if (elapsed >= totalDuration) { finishBrew(); return; }
    currentStep = index;
    const nextAt = index < scaledPours.length - 1 ? boundary + scaledPours[index].interval : totalDuration;
    const previousMl = scaledPours.slice(0, index).reduce((n, p) => n + p.ml, 0);
    const target = previousMl + scaledPours[index].ml;
    $('#elapsed').textContent = fmtTime(elapsed);
    $('#countdown').textContent = String(Math.max(0, Math.ceil(nextAt - elapsed))).padStart(2, '0');
    $('#stepKicker').textContent = `PASO ${index + 1} DE ${scaledPours.length}`;
    $('#scaleTarget').textContent = `${target} ml`;
    $('#stepAction').innerHTML = `Vierte <strong>${scaledPours[index].ml} ml</strong>`;
    $('#nextAction').textContent = index < scaledPours.length - 1 ? `En ${Math.max(0, Math.ceil(nextAt - elapsed))} s · vierte ${scaledPours[index + 1].ml} ml` : `Al terminar · retira el V60`;
    $('#progressFill').style.width = `${Math.min(100, elapsed / totalDuration * 100)}%`;
  }
  function soundAndVibrate() {
    try { const Ctx = window.AudioContext || window.webkitAudioContext; if (Ctx) { audioContext ||= new Ctx(); if (audioContext.state === 'suspended') audioContext.resume(); const osc = audioContext.createOscillator(), gain = audioContext.createGain(); osc.type = 'sine'; osc.frequency.value = 660; gain.gain.setValueAtTime(.0001, audioContext.currentTime); gain.gain.exponentialRampToValueAtTime(.075, audioContext.currentTime + .015); gain.gain.exponentialRampToValueAtTime(.0001, audioContext.currentTime + .22); osc.connect(gain); gain.connect(audioContext.destination); osc.start(); osc.stop(audioContext.currentTime + .23); } } catch {}
    try { if (navigator.vibrate) navigator.vibrate(35); } catch {}
  }
  async function requestWakeLock() {
    if (!wakeWanted || !active || !('wakeLock' in navigator)) { updateWakeIndicator(); return; }
    try { wakeLock = await navigator.wakeLock.request('screen'); wakeLock.addEventListener('release', () => { wakeLock = null; updateWakeIndicator(); }); } catch { wakeLock = null; }
    updateWakeIndicator();
  }
  function updateWakeIndicator() { const on = !!wakeLock; $('#wakeToggle').setAttribute('aria-pressed', String(on)); $('#wakeLabel').textContent = on ? 'Activa' : 'Pantalla'; $('#wakeToggle').title = on ? 'Pantalla encendida' : 'Mantener pantalla encendida'; }
  async function releaseWakeLock() { try { if (wakeLock) await wakeLock.release(); } catch {} wakeLock = null; updateWakeIndicator(); }
  function startBrew() {
    if (timerId) clearInterval(timerId);
    currentRecipe = getSelected(); totalWater = Math.max(50, Number(waterInput.value) || 300); scaledPours = proportionalPours(currentRecipe, totalWater);
    elapsedBefore = 0; startedAt = performance.now(); active = true; wakeWanted = true; currentStep = 0;
    $('#brewRecipeName').textContent = currentRecipe.name; $('#setupView').classList.add('hidden'); $('#brewView').classList.remove('hidden');
    $('#pauseBrew').innerHTML = 'Ⅱ <span>Pausar</span>'; $('#brewNote').textContent = 'Vierte en círculos suaves desde el centro hacia afuera.';
    requestWakeLock(); soundAndVibrate(); renderBrew(); timerId = setInterval(() => {
      const before = currentStep; renderBrew(); if (currentStep !== before) soundAndVibrate();
    }, 180);
  }
  function pauseBrew() {
    if (!active) { startedAt = performance.now(); active = true; $('#pauseBrew').innerHTML = 'Ⅱ <span>Pausar</span>'; requestWakeLock(); timerId = setInterval(() => { const before = currentStep; renderBrew(); if (currentStep !== before) soundAndVibrate(); }, 180); }
    else { elapsedBefore = currentElapsed(); active = false; clearInterval(timerId); timerId = null; $('#pauseBrew').innerHTML = '▶ <span>Continuar</span>'; releaseWakeLock(); renderBrew(); }
  }
  function finishBrew() { if (!active) return; elapsedBefore = durationOf(currentRecipe); active = false; clearInterval(timerId); timerId = null; releaseWakeLock(); $('#elapsed').textContent = fmtTime(elapsedBefore); $('#countdown').textContent = '✓'; $('#stepKicker').textContent = 'PREPARACIÓN COMPLETA'; $('#scaleTarget').textContent = '—'; $('#stepAction').innerHTML = '<strong>Retira el V60</strong>'; $('#nextAction').textContent = 'Preparación terminada · disfruta tu café'; $('#progressFill').style.width = '100%'; $('#pauseBrew').innerHTML = '✓ <span>Terminado</span>'; $('#brewNote').textContent = 'Tu café está listo.'; soundAndVibrate(); }
  function resetBrew() { clearInterval(timerId); timerId = null; active = false; elapsedBefore = 0; releaseWakeLock(); $('#brewView').classList.add('hidden'); $('#setupView').classList.remove('hidden'); }
  function openEditor(recipe) {
    editId = recipe && !recipe.builtin ? recipe.id : null;
    const source = recipe || { name: '', ratio: activeRatio(), water: Number(waterInput.value) || 300, finishSeconds: 210, pours: [{ ml: 60, interval: 45 }, { ml: 60, interval: 45 }, { ml: 60, interval: 45 }, { ml: 60, interval: 45 }, { ml: 60, interval: 45 }] };
    $('#dialogTitle').textContent = editId ? 'Editar receta' : 'Crear receta'; $('#recipeForm').elements.name.value = editId ? source.name : '';
    $('#recipeForm').elements.ratio.value = source.ratio; $('#recipeForm').elements.water.value = source.water;
    const finish = durationOf(source);
    $('#recipeForm').elements.finishMinutes.value = Math.floor(finish / 60); $('#recipeForm').elements.finishSeconds.value = finish % 60;
    $('#deleteRecipe').classList.toggle('hidden', !editId); $('#pourEditor').innerHTML = ''; source.pours.forEach(p => addPourRow(p)); $('#recipeDialog').showModal();
  }
  function addPourRow(p = { ml: 60, interval: 45 }) {
    const row = document.createElement('div'); row.className = 'pour-row'; row.innerHTML = `<label>Agua (ml)<input type="number" min="1" max="1500" value="${Number(p.ml) || 60}" required></label><label>Espera (s)<input type="number" min="1" max="600" value="${Number(p.interval) || 45}" required></label><button class="remove-pour" type="button" aria-label="Quitar vertido">×</button>`;
    row.querySelector('button').addEventListener('click', () => { if ($('#pourEditor').children.length > 1) row.remove(); }); $('#pourEditor').append(row);
  }
  $('#recipeSelect').addEventListener('click', () => { const menu = $('#recipeMenu'), opening = menu.classList.contains('hidden'); menu.classList.toggle('hidden', !opening); $('#recipeSelect').setAttribute('aria-expanded', String(opening)); if (opening) menu.querySelector(`[data-recipe-id="${CSS.escape(selectedId)}"]`)?.focus(); });
  $('#recipeSelect').addEventListener('keydown', e => { if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') { e.preventDefault(); $('#recipeMenu').classList.remove('hidden'); $('#recipeSelect').setAttribute('aria-expanded', 'true'); $('#recipeMenu').querySelector(`[data-recipe-id="${CSS.escape(selectedId)}"]`)?.focus(); } });
  $('#recipeMenu').addEventListener('keydown', e => { const options = [...$('#recipeMenu').querySelectorAll('[role=option]')], i = options.indexOf(document.activeElement); if (e.key === 'Escape') { closeRecipeMenu(); $('#recipeSelect').focus(); } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); options[(i + (e.key === 'ArrowDown' ? 1 : options.length - 1)) % options.length]?.focus(); } else if (e.key === 'Home' || e.key === 'End') { e.preventDefault(); options[e.key === 'Home' ? 0 : options.length - 1]?.focus(); } });
  document.addEventListener('pointerdown', e => { if (!e.target.closest('.recipe-picker')) closeRecipeMenu(); });
  waterInput.addEventListener('input', () => { totalWater = Math.max(50, Math.min(1500, Number(waterInput.value) || 300)); renderSetup(); });
  $('#waterDown').addEventListener('click', () => { totalWater = Math.max(50, (Number(waterInput.value) || 300) - 10); waterInput.value = totalWater; renderSetup(); });
  $('#waterUp').addEventListener('click', () => { totalWater = Math.min(1500, (Number(waterInput.value) || 300) + 10); waterInput.value = totalWater; renderSetup(); });
  $('#startBrew').addEventListener('click', startBrew); $('#pauseBrew').addEventListener('click', pauseBrew); $('#resetBrew').addEventListener('click', resetBrew);
  $('#backToSetup').addEventListener('click', resetBrew); $('#newRecipe').addEventListener('click', () => openEditor()); $('#editRecipe').addEventListener('click', () => openEditor(getSelected()));
  $('#addPour').addEventListener('click', () => addPourRow()); $('.close-dialog').addEventListener('click', () => $('#recipeDialog').close());
  $('#recipeForm').addEventListener('submit', e => {
    e.preventDefault(); const form = e.currentTarget; const rows = [...$('#pourEditor').querySelectorAll('.pour-row')];
    const recipe = { id: editId || `custom-${Date.now()}`, name: form.elements.name.value.trim(), ratio: Number(form.elements.ratio.value), water: Number(form.elements.water.value), finishSeconds: Number(form.elements.finishMinutes.value) * 60 + Number(form.elements.finishSeconds.value), pours: rows.map(row => ({ ml: Number(row.children[0].querySelector('input').value), interval: Number(row.children[1].querySelector('input').value) })) };
    const lastPourAt = recipe.pours.slice(0, -1).reduce((n, p) => n + p.interval, 0);
    if (!recipe.name || !recipe.pours.length || recipe.pours.some(p => p.ml <= 0 || p.interval <= 0) || recipe.finishSeconds <= lastPourAt) { form.elements.finishSeconds.setCustomValidity('El tiempo final debe ser posterior al último vertido.'); form.elements.finishSeconds.reportValidity(); form.elements.finishSeconds.setCustomValidity(''); return; }
    customRecipes = customRecipes.filter(r => r.id !== recipe.id); customRecipes.push(recipe); persist(); recipes = [...builtins, ...customRecipes]; selectedId = recipe.id; totalWater = recipe.water; $('#recipeDialog').close(); renderRecipeOptions(); waterInput.value = totalWater; renderSetup();
  });
  $('#deleteRecipe').addEventListener('click', () => { customRecipes = customRecipes.filter(r => r.id !== editId); persist(); recipes = [...builtins, ...customRecipes]; selectedId = 'standard'; totalWater = 300; $('#recipeDialog').close(); renderRecipeOptions(); renderSetup(); });
  $('#wakeToggle').addEventListener('click', async () => { if (wakeLock) { wakeWanted = false; await releaseWakeLock(); } else { wakeWanted = true; if (active) await requestWakeLock(); else { $('#wakeLabel').textContent = 'Al iniciar'; $('#wakeToggle').setAttribute('aria-pressed', 'false'); } } });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && active && wakeWanted && !wakeLock) requestWakeLock(); });
  $('#themeToggle').addEventListener('click', () => { const root = document.documentElement; const dark = root.dataset.theme === 'dark' || (!root.dataset.theme && matchMedia('(prefers-color-scheme: dark)').matches); root.dataset.theme = dark ? 'light' : 'dark'; try { localStorage.setItem('v60.theme', root.dataset.theme); } catch {} });
  const savedTheme = read('v60.theme', null); if (savedTheme) document.documentElement.dataset.theme = savedTheme;
  if ('serviceWorker' in navigator && location.protocol !== 'file:') window.addEventListener('load', () => navigator.serviceWorker.register('./sw.js').catch(() => {}));
  if (last.water) totalWater = Number(last.water); renderRecipeOptions(); waterInput.value = totalWater; renderSetup();
})();
