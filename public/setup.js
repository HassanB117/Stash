(function () {
  var account = {};
  var folder = '';
  var MIN_PASSWORD_LENGTH = 8;
  var renderProbePromise = null;
  var setupTokenRequired = false;

  fetch('/api/setup/status').then(function (res) {
    return res.ok ? res.json() : null;
  }).then(function (data) {
    setupTokenRequired = Boolean(data && data.requireSetupToken);
    var field = document.getElementById('setupTokenField');
    if (field) field.hidden = !setupTokenRequired;
  }).catch(function () {});

  function goTo(n) {
    document.querySelectorAll('.step-panel').forEach(function (p) { p.classList.remove('active'); });
    document.querySelectorAll('.step').forEach(function (s) {
      s.classList.toggle('active', +s.dataset.step <= n);
      s.classList.toggle('current', +s.dataset.step === n);
      if (+s.dataset.step === n) s.setAttribute('aria-current', 'step');
      else s.removeAttribute('aria-current');
    });
    document.getElementById('panel-' + n).classList.add('active');
  }

  function loadRenderCapabilities() {
    if (renderProbePromise) return renderProbePromise;
    var status = document.getElementById('renderProbeStatus');
    var hardwareRadio = document.querySelector('input[name="renderMode"][value="hardware"]');
    var softwareRadio = document.querySelector('input[name="renderMode"][value="software"]');
    var hardwareLabel = document.getElementById('setupHardwareLabel');
    var hardwareDesc = document.getElementById('setupHardwareDesc');
    var softwareDesc = document.getElementById('setupSoftwareDesc');
    var hardwareSelect = document.getElementById('setupHardwareDevice');
    var hardwareWrap = document.getElementById('setupHardwareDeviceWrap');

    status.textContent = 'Checking server capabilities…';
    renderProbePromise = fetch('/api/setup/render-capabilities', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ setupToken: account.setupToken }),
    }).then(async function (res) {
      var data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Capability probe failed.');
      if (data.error) throw new Error(data.error);

      hardwareSelect.innerHTML = '';
      var autoOption = document.createElement('option');
      autoOption.value = 'auto';
      autoOption.textContent = data.best ? 'Auto (' + data.best.label + ')' : 'Auto';
      hardwareSelect.appendChild(autoOption);
      (data.available || []).forEach(function (target) {
        var option = document.createElement('option');
        option.value = target.id;
        option.textContent = target.label;
        hardwareSelect.appendChild(option);
      });

      var platform = data.platform && data.platform.label ? data.platform.label : 'this server';
      var ffmpeg = data.mediaTools && data.mediaTools.ffmpeg;
      var ffprobe = data.mediaTools && data.mediaTools.ffprobe;
      if (!ffmpeg || !ffmpeg.available) {
        softwareRadio.checked = true;
        hardwareRadio.disabled = true;
        hardwareWrap.hidden = true;
        hardwareLabel.textContent = 'Unavailable';
        hardwareLabel.className = 'bui-badge';
        hardwareDesc.textContent = 'Install FFmpeg on the server to enable background rendering.';
        softwareDesc.textContent = 'Setup can continue; rendering requires FFmpeg on the server PATH.';
        status.textContent = 'Media tools not found on ' + platform + ' — setup can continue.';
        return;
      }

      softwareDesc.textContent = ffprobe && ffprobe.available
        ? 'Available through FFmpeg on ' + platform + '.'
        : 'FFmpeg detected; FFprobe is missing, so some metadata will be unavailable.';
      if (data.best) {
        hardwareRadio.disabled = false;
        hardwareRadio.checked = data.recommendedMode === 'hardware';
        if (!hardwareRadio.checked) softwareRadio.checked = true;
        hardwareWrap.hidden = false;
        hardwareLabel.textContent = data.best.label;
        hardwareLabel.className = 'bui-badge bui-badge-accent';
        hardwareDesc.textContent = 'Recommended and verified with a test encode.';
        status.textContent = 'Recommended: ' + data.best.label + '.';
      } else {
        softwareRadio.checked = true;
        hardwareRadio.disabled = true;
        hardwareWrap.hidden = true;
        hardwareLabel.textContent = 'Unavailable';
        hardwareLabel.className = 'bui-badge';
        hardwareDesc.textContent = 'No usable hardware encoder detected.';
        status.textContent = 'Recommended: Software rendering on ' + platform + '.';
      }
    }).catch(function (err) {
      softwareRadio.checked = true;
      hardwareRadio.disabled = true;
      hardwareWrap.hidden = true;
      hardwareLabel.textContent = 'Probe failed';
      hardwareLabel.className = 'bui-badge';
      hardwareDesc.textContent = 'Capabilities can be checked later from Settings.';
      status.textContent = 'Capability check failed — setup can continue with software rendering.';
      console.warn(err);
    });
    return renderProbePromise;
  }

  document.getElementById('next-1').addEventListener('click', function () {
    var u   = document.getElementById('username').value.trim();
    var p   = document.getElementById('password').value;
    var c   = document.getElementById('passwordConfirm').value;
    var t   = document.getElementById('setupToken').value.trim();
    var err = document.getElementById('error-1');
    err.textContent = '';
    if (u.length < 2)  { err.textContent = 'Username must be at least 2 characters.'; return; }
    if (u.length > 32) { err.textContent = 'Username must be at most 32 characters.'; return; }
    if (p.length < MIN_PASSWORD_LENGTH)  { err.textContent = 'Password must be at least ' + MIN_PASSWORD_LENGTH + ' characters.'; return; }
    if (p !== c)       { err.textContent = 'Passwords do not match.'; return; }
    if (setupTokenRequired && !t) { err.textContent = 'Setup token is required.'; return; }
    account = { username: u, password: p, setupToken: t };
    goTo(2);
  });

  document.getElementById('back-2').addEventListener('click', function () { goTo(1); });

  document.getElementById('next-2').addEventListener('click', async function () {
    var btn    = this;
    var fp     = document.getElementById('folderPath').value.trim();
    var err    = document.getElementById('error-2');
    var status = document.getElementById('folderStatus');
    err.textContent    = '';
    status.className   = 'bui-inline-status';
    status.textContent = 'Checking folder path…';
    btn.disabled = true;
    try {
      var check = await fetch('/api/setup/check-path', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: fp, setupToken: account.setupToken }),
      });
      var cd = await check.json();
      if (!cd.ok) { status.textContent = ''; err.textContent = cd.error || 'Invalid folder path.'; return; }
      status.className = 'bui-inline-status ok';
      status.textContent = 'Verified: ' + cd.resolved;
      folder = fp;
      goTo(3);
      loadRenderCapabilities();
    } catch {
      status.textContent = '';
      err.textContent = 'Network error — could not reach the server.';
    } finally {
      btn.disabled = false;
    }
  });

  document.getElementById('back-3').addEventListener('click', function () { goTo(2); });

  document.getElementById('next-3').addEventListener('click', async function () {
    var btn = this;
    var err = document.getElementById('error-3');
    err.textContent = '';
    var picked = document.querySelector('input[name="renderMode"]:checked');
    var mode = picked ? picked.value : 'software';
    var hardwareDevice = document.getElementById('setupHardwareDevice').value || 'auto';
    btn.disabled = true;
    try {
      var res = await fetch('/api/setup/complete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: account.username,
          password: account.password,
          setupToken: account.setupToken,
          capturesPath: folder,
          renderMode: mode,
          hardwareDevice: hardwareDevice,
        }),
      });
      var data = await res.json();
      if (res.ok) { goTo(4); }
      else { err.textContent = data.error || 'Setup failed.'; }
    } catch {
      err.textContent = 'Network error — could not reach the server.';
    } finally {
      btn.disabled = false;
    }
  });

  document.getElementById('goLogin').addEventListener('click', function () {
    window.location.href = '/login';
  });
})();
